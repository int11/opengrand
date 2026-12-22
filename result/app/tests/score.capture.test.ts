// S4 capture (src/score/capture.ts): what the piano sends is kept with its time, the recording becomes an SMF the
// existing reader (protocol/kso.ts readSmf) reads back to the same notes and pedal values, and BLE-MIDI timestamps
// map onto the local clock.
import { test } from "node:test";
import assert from "node:assert/strict";

const { PerformanceCapture, listenMidi, fromBar1, recordingOf, toSmf, BleClock, barMs } = await import("../src/score/capture.ts");
const { checkKso, ksoToSmf, parseKso, readSmf, smfToKso } = await import("../src/protocol/kso.ts");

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

/** The piano song a recording becomes: bars, tempos, first bar's meter, note-ons and pedals as [tick (96 a quarter), key / CC, value]. */
function songOf(rec: import("../src/score/capture.ts").Recording) {
  const { kso, bars } = smfToKso(fromBar1(toSmf(rec)));
  assert.equal(checkKso(kso), null);
  const ev = readSmf(ksoToSmf(kso, { leadBar: false })).events;
  const of = (st: number) => ev.filter((e) => (e.status & 0xf0) === st).map((e) => [e.tick, e.d1, e.d2]);
  return { bars, tempos: parseKso(kso).tempos, sig: [...ev.find((e) => e.meta === 0x58)!.data!].slice(0, 2), notes: of(0x90), offs: of(0x80), pedals: of(0xb0) };
}
const at = (t: number, ...msg: number[]) => ({ t, msg: Uint8Array.from(msg) });

test("fromBar1: a piano song begins at bar 1, not with the count-in; tempo, meter and pedal as they were there", () => {
  // field 2026-12-23: 8 bars at 100 bpm after one bar of count-in became 9 bars
  const meter = { bpm: 100, beats: 4, beatType: 4 };
  const ev = Array.from({ length: 32 }, (_, i) => [at(2400 + i * 600, 0x90, 60 + (i % 12), 80), at(2900 + i * 600, 0x80, 60 + (i % 12), 0)]).flat();
  const s = songOf(recordingOf([at(500, 0xb0, 64, 127), at(900, 0xb0, 64, 0), at(2000, 0xb0, 64, 90), at(2100, 0xb0, 67, 40), ...ev, at(3000, 0xb0, 64, 0)], { countIn: 2400, meter }));
  assert.equal(s.bars, 8);
  assert.deepEqual(s.notes.map((n) => n[0]), Array.from({ length: 32 }, (_, i) => i * 96));
  assert.deepEqual(s.tempos, [{ tick: 0, bpm: 100 }]);
  assert.deepEqual(s.sig, [4, 2]);
  assert.deepEqual(s.pedals, [[0, 64, 90], [0, 67, 40], [96, 64, 0]]);
  // 6/8, two bars of count-in, the playing begins in bar 2
  const six = songOf(recordingOf([at(4500, 0x90, 60, 80), at(5000, 0x80, 60, 0)], { countIn: 3000, meter: { bpm: 120, beats: 6, beatType: 8 } }));
  assert.deepEqual([six.bars, six.sig, six.notes], [2, [6, 3], [[288, 60, 80]]]);
});

test("fromBar1: an early key is on bar 1, an upbeat keeps its bar, nothing is lost", () => {
  const o = { countIn: 4000, meter: { bpm: 120, beats: 4, beatType: 4 } }; // two bars
  const early = songOf(recordingOf([at(3960, 0x90, 60, 80), at(3990, 0x90, 64, 81), at(3995, 0xb0, 64, 127), at(4005, 0x90, 67, 82), at(4500, 0x80, 60, 0), at(4500, 0x80, 64, 0), at(4500, 0x80, 67, 0)], o));
  assert.equal(early.bars, 1);
  assert.deepEqual(early.notes, [[0, 60, 80], [0, 64, 81], [1, 67, 82]]);
  assert.deepEqual(early.pedals, [[0, 64, 127]]);
  assert.deepEqual(early.offs.map((n) => n[0]), [96, 96, 96], "released when they were");
  const up = songOf(recordingOf([at(3750, 0x90, 60, 80), at(3900, 0x80, 60, 0), at(4000, 0x90, 64, 81), at(4500, 0x80, 64, 0)], o));
  assert.deepEqual([up.bars, up.notes], [2, [[336, 60, 80], [384, 64, 81]]], "one empty bar gone, the upbeat's stays");
  // let go before bar 1: not a note of bar 1
  const grace = songOf(recordingOf([at(3950, 0x90, 60, 80), at(3990, 0x80, 60, 0), at(4000, 0x90, 64, 81), at(4500, 0x80, 64, 0)], o));
  assert.equal(grace.notes.length, 2);
  assert.equal(grace.notes[1][0], 384);
});

test("fromBar1: without a count-in, and a file from elsewhere, as it is", () => {
  const smf = toSmf(recordingOf([at(2500, 0x90, 60, 80), at(3000, 0x80, 60, 0)], { meter: { bpm: 120, beats: 4, beatType: 4 } }));
  assert.equal(fromBar1(smf), smf);
});

test("a MID of this app on the USB memory becomes a piano song from its bar 1 on; another MID as it is", async () => {
  const { midToKsoFile } = await import("../src/ui/midikso.ts");
  const smf = toSmf(recordingOf([at(2400, 0x90, 60, 80), at(2900, 0x80, 60, 0)], { countIn: 2400, meter: { bpm: 100, beats: 4, beatType: 4 } }));
  const other = smf.slice();
  other[Buffer.from(smf).indexOf("bar 1") + 4] = 0x32; // "bar 2": not our marker
  const first = async (mid: Uint8Array) => {
    const disk = new Map<string, Uint8Array>([["TAKE.MID", mid]]);
    const fa = { read: async (n: string) => disk.get(n)!, write: async (n: string, d: Uint8Array) => disk.set(n, d), delete: async (n: string) => disk.delete(n) };
    const { name } = await midToKsoFile(fa, "TAKE.MID", ["TAKE.MID"]);
    assert.equal(disk.get("TAKE.MID"), mid, "the file itself stays");
    return readSmf(ksoToSmf(disk.get(name)!, { leadBar: false })).events.find((e) => (e.status & 0xf0) === 0x90)!.tick;
  };
  assert.equal(await first(smf), 0);
  assert.equal(await first(other), 384);
});
