// S4 capture (src/score/capture.ts): what the piano sends is kept with its time, the recording becomes an SMF the
// existing reader (protocol/kso.ts readSmf) reads back to the same notes and pedal values, and BLE-MIDI timestamps
// map onto the local clock.
import { test } from "node:test";
import assert from "node:assert/strict";

const { PerformanceCapture, listenMidi, recordingOf, toSmf, BleClock, barMs } = await import("../src/score/capture.ts");
const { readSmf } = await import("../src/protocol/kso.ts");

test("capture: notes and CC 64/66/67 only, time from start, count-in from the meter, held keys end at stop", () => {
  let now = 1000;
  const cap = new PerformanceCapture();
  cap.feed(Uint8Array.of(0x90, 60, 90)); // before start: dropped
  cap.start({ meter: { bpm: 120, beats: 4, beatType: 4 }, countInBars: 1, now: () => now });
  assert.ok(cap.running);
  now = 3000.25; cap.feed(Uint8Array.of(0x90, 60, 90));
  now = 3100; cap.feed(Uint8Array.of(0xb0, 64, 127));
  cap.feed(Uint8Array.of(0xb0, 7, 100)); // volume: not kept
  cap.feed(Uint8Array.of(0xf0, 0x7e, 0xf7)); // SysEx: not kept
  cap.feed(Uint8Array.of(0xfe)); // active sensing
  now = 3400; cap.feed(Uint8Array.of(0x80, 60, 0));
  cap.feed(Uint8Array.of(0x90, 64, 70), 3450.5); // a transport's own time
  now = 3500; cap.feed(Uint8Array.of(0x90, 64, 0)); // note on velocity 0 = off
  cap.feed(Uint8Array.of(0xb0, 66, 40));
  cap.feed(Uint8Array.of(0xb0, 67, 10));
  now = 3600; cap.feed(Uint8Array.of(0x90, 67, 50)); // still down at stop
  now = 4000;
  const r = cap.stop();
  assert.equal(cap.running, false);
  assert.equal(r.countIn, 2000);
  assert.equal(barMs({ bpm: 120, beats: 3, beatType: 4 }), 1500);
  assert.equal(r.length, 3000);
  assert.equal(r.events.length, 8);
  assert.deepEqual(r.notes.map((n) => [n.pitch, n.on, n.off]), [[60, 2000.25, 2400], [64, 2450.5, 2500], [67, 2600, 3000]]);
  assert.deepEqual(r.pedals.map((p) => [p.cc, p.v]), [[64, 127], [66, 40], [67, 10]]);
  now = 5000; cap.feed(Uint8Array.of(0x90, 70, 1));
  assert.equal(cap.stop().events.length, 8, "nothing after stop");
});

test("capture: listens to the app's incoming MIDI events", () => {
  const midi = new EventTarget();
  let now = 0;
  const cap = new PerformanceCapture();
  cap.start({ now: () => now });
  const stop = listenMidi(midi, cap);
  now = 10; midi.dispatchEvent(new CustomEvent("midi", { detail: Uint8Array.of(0x90, 48, 64) }));
  now = 20; midi.dispatchEvent(new CustomEvent("midi", { detail: Uint8Array.of(0x80, 48, 0) }));
  stop();
  midi.dispatchEvent(new CustomEvent("midi", { detail: Uint8Array.of(0x90, 50, 64) }));
  assert.deepEqual(cap.stop().notes.map((n) => [n.pitch, n.on, n.off]), [[48, 10, 20]]);
});

test("toSmf: format 1, 960 PPQ, tempo / meter / key / bar-1 marker, every message back at its time (< 0.6 ms)", () => {
  const ev = [];
  let t = 1234.567;
  for (let i = 0; i < 300; i++) {
    const p = 40 + ((i * 7) % 48);
    ev.push({ t, msg: Uint8Array.of(0x90, p, 30 + (i % 90)) }, { t: t + 97.3, msg: Uint8Array.of(0x80, p, 0) });
    if (i % 10 === 0) ev.push({ t: t + 13.1, msg: Uint8Array.of(0xb0, 64, (i * 13) % 128) });
    t += 61.77;
  }
  ev.push({ t: t + 5, msg: Uint8Array.of(0x90, 90, 99) }); // never released
  const rec = recordingOf(ev, { countIn: 1500, meter: { bpm: 96, beats: 3, beatType: 4 }, length: t + 400 });
  const smf = toSmf(rec, { key: { fifths: -2, minor: false } });
  const { format, ppq, events } = readSmf(smf);
  assert.equal(format, 1);
  assert.equal(ppq, 960);
  const metas = events.filter((e) => e.status === 0xff);
  const tempo = metas.find((e) => e.meta === 0x51)!.data!;
  assert.equal((tempo[0] << 16) | (tempo[1] << 8) | tempo[2], 625000);
  assert.deepEqual([...metas.find((e) => e.meta === 0x58)!.data!], [3, 2, 24, 8]);
  assert.deepEqual([...metas.find((e) => e.meta === 0x59)!.data!], [0xfe, 0]);
  const marker = metas.find((e) => e.meta === 0x06)!;
  assert.equal(new TextDecoder().decode(marker.data), "bar 1");
  assert.equal(marker.tick, 2304); // 1500 ms at 96 bpm = 2.4 quarters
  const ms = (tick: number) => (tick * 60000) / (96 * 960);
  const chan = events.filter((e) => e.status !== 0xff).sort((a, b) => a.tick - b.tick || a.seq - b.seq);
  assert.equal(chan.length, rec.events.length + 1, "plus the note off at stop");
  const sorted = [...rec.events];
  for (let i = 0; i < sorted.length; i++) {
    const e = chan.find((c) => c.status === sorted[i].msg[0] && c.d1 === sorted[i].msg[1] && c.d2 === sorted[i].msg[2] && Math.abs(ms(c.tick) - sorted[i].t) < 0.6);
    assert.ok(e, `event ${i} back`);
  }
  const last = chan[chan.length - 1];
  assert.deepEqual([last.status, last.d1], [0x80, 90]);
  assert.ok(Math.abs(ms(last.tick) - rec.length) < 0.6);
});

test("BleClock: 13-bit timestamps unwrap across 8192 ms and keep their spacing inside one late packet", () => {
  const c = new BleClock();
  assert.equal(c.at(8000, 100000), 100000);
  // the next messages arrive together 30 ms late (one connection event); their own spacing (10 ms) stays
  const a = c.at(8100, 100130), b = c.at(8110, 100130);
  assert.equal(b - a, 10);
  // wrap: 8190 -> 5 is 7 ms later
  const w1 = c.at(8190, 100200), w2 = c.at(5, 100207);
  assert.equal(w2 - w1, 7);
  // a faster delivery lowers the delay estimate: never later than arrival
  const f = c.at(200, 100380);
  assert.ok(f <= 100380);
});
