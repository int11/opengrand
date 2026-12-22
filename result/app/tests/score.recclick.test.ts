// Clicks while recording (score/recclick.ts) and where bar 1 begins without a count-in (ui/scoreview/written.ts originOf).
import "./_dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

const { RecClicker, beatsPerBar, isClick, recClickAt } = await import("../src/score/recclick.ts");
const { recordingOf } = await import("../src/score/capture.ts");
const { originOf } = await import("../src/ui/scoreview/written.ts");

test("recClickAt: one bar of claves, then the metronome with the accent on each bar; 6/8 counts dotted quarters", () => {
  const m = { bpm: 120, beats: 3, beatType: 4 };
  const o = { countInBars: 1, metronome: true };
  assert.deepEqual([0, 1, 2, 3, 4, 5, 6].map((k) => recClickAt(m, o, k)), [
    { t: 0, key: 0x4b }, { t: 500, key: 0x4b }, { t: 1000, key: 0x4b },
    { t: 1500, key: 0x22 }, { t: 2000, key: 0x21 }, { t: 2500, key: 0x21 }, { t: 3000, key: 0x22 },
  ]);
  assert.equal(recClickAt(m, { countInBars: 1, metronome: false }, 3), null, "count-in only: three clicks");
  assert.deepEqual(recClickAt(m, { countInBars: 0, metronome: true }, 0), { t: 0, key: 0x22 });
  const six = { bpm: 120, beats: 6, beatType: 8 };
  assert.equal(beatsPerBar(six), 2);
  assert.deepEqual(recClickAt(six, { countInBars: 0, metronome: true }, 1), { t: 750, key: 0x21 });
});

test("RecClicker: sends each click and its note off on the click channel when due; stop ends a sounding click", () => {
  let now = 0;
  const timers: { f: () => void; at: number }[] = [];
  const sent: string[] = [];
  const c = new RecClicker({
    send: (ms) => sent.push(...ms.map((m) => Array.from(m, (b) => b.toString(16).padStart(2, "0")).join(" "))),
    now: () => now,
    setTimer: (f, ms) => { const t = { f, at: now + ms }; timers.push(t); return t; },
    clearTimer: (h) => { const i = timers.indexOf(h as never); if (i >= 0) timers.splice(i, 1); },
  });
  const run = (to: number) => {
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > to) break;
      timers.shift();
      now = t.at;
      t.f();
    }
    now = to;
  };
  c.start({ bpm: 240, beats: 2, beatType: 4 }, { countInBars: 1, metronome: true }, 0);
  assert.deepEqual(sent, ["99 4b 64"]);
  run(600);
  assert.deepEqual(sent, ["99 4b 64", "89 4b 00", "99 4b 64", "89 4b 00", "99 22 64", "89 22 00"]);
  run(760);
  c.stop();
  assert.deepEqual(sent.slice(-2), ["99 21 64", "89 21 00"], "the click sounding at stop gets its off");
  assert.equal(timers.length, 0);
  assert.ok(isClick(Uint8Array.of(0x99, 0x21, 100)) && isClick(Uint8Array.of(0x89, 0x4b, 0)));
  assert.ok(!isClick(Uint8Array.of(0x90, 0x21, 100)) && !isClick(Uint8Array.of(0xb9, 64, 127)));
});

test("originOf: the count-in's end; else the first note, or with the metronome the bar of the clicks it falls in", () => {
  const m = { bpm: 120, beats: 4, beatType: 4 }; // bar = 2000 ms
  const notes = [{ t: 4900, msg: Uint8Array.of(0x90, 60, 80) }, { t: 5200, msg: Uint8Array.of(0x80, 60, 0) }];
  assert.equal(originOf(recordingOf(notes, { countIn: 2000, meter: m }), m, true), undefined);
  assert.equal(originOf(recordingOf(notes, { meter: m }), m, false), 4900);
  assert.equal(originOf(recordingOf(notes, { meter: m }), m, true), 4000);
  // a note a little before a barline (played early) belongs to that bar
  assert.equal(originOf(recordingOf([{ t: 5900, msg: Uint8Array.of(0x90, 60, 80) }], { meter: m }), m, true), 6000);
  assert.equal(originOf(recordingOf([], { meter: m }), m, true), 0);
});
