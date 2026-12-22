// Playing and writing down, where they once went wrong: very slow dotted meters, the first note of a bar left out of a
// start or a loop there, a change during the count-in, pieces whose time signature changes.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { barMs, recordingOf, type Meter, type TimedMessage } from "../src/score/capture.ts";
import { createEngine } from "../src/score/engine.ts";
import { readScoreFile } from "../src/score/mxl.ts";
import { toMusicXml } from "../src/score/musicxml.ts";
import { ScorePlayer } from "../src/score/player.ts";
import type { ScoreEvent } from "../src/score/timeline.ts";
import { mergeEvents, smfToEvents, timemapMarks } from "../src/score/timeline.ts";

/** `bars` bars of `m` after a bar of count-in, an octave a beat apart from the `step`-th note, a little off the clock. */
function played(m: Meter, bars: number, step: number) {
  const bar = barMs(m), ev: TimedMessage[] = [];
  let k = 0;
  for (let t = bar; t < bar * (bars + 1) - 1; t += (bar / m.beats) * step, k++) {
    const at = t + ((k * 37) % 23) - 11;
    for (const p of [48, 60 + (k % 12)]) ev.push({ t: at, msg: Uint8Array.of(0x90, p, 80) }, { t: at + 150, msg: Uint8Array.of(0x80, p, 0) });
  }
  return recordingOf(ev, { countIn: bar, meter: m, length: bar * (bars + 1) });
}

test("the slowest tempos in every meter are written down", () => {
  for (const [beats, beatType] of [[3, 8], [6, 8], [9, 8], [12, 8], [2, 2], [4, 4]] as const) {
    for (const bpm of [30, 32, 34, 40]) {
      for (const step of [1, 3]) {
        const meter = { bpm, beats, beatType };
        const x = toMusicXml(played(meter, 4, step), { grid: "auto", pedal: true, follow: true, meter });
        const heads = [...x.xml.matchAll(/<note\b[\s\S]*?<\/note>/g)].filter((n) => n[0].includes("<pitch>") && !n[0].includes('<tie type="stop"')).length;
        const want = played(meter, 4, step).notes.length;
        assert.equal(heads, want, `${beats}/${beatType} at ${bpm}, every ${step}: ${heads} of ${want} notes`);
      }
    }
  }
});

/** The player on a clock of its own. */
function rig() {
  let now = 0;
  let timer: { at: number; f: () => void } | null = null;
  const log: { t: number; key: number; ch: number; on: boolean }[] = [];
  const p = new ScorePlayer({
    send: (m) => {
      const k = m[0]! & 0xf0;
      if (k === 0x90 || k === 0x80) log.push({ t: now, key: m[1]!, ch: m[0]! & 15, on: k === 0x90 && m[2]! > 0 });
    },
    now: () => now,
    setTimer: (f, ms) => (timer = { at: now + ms, f }),
    clearTimer: () => { timer = null; },
  });
  const run = (ms: number) => {
    const end = now + ms;
    while (timer && timer.at <= end) {
      now = timer.at;
      const f = timer.f;
      timer = null;
      f();
    }
    now = end;
  };
  return { p, run, log };
}

const isOn = (e: ScoreEvent) => (e.msg[0]! & 0xf0) === 0x90 && e.msg[2]! > 0;

test("every bar begins with its own notes, also in the scores written down here", async () => {
  const engine = await createEngine();
  const lib = (f: string) => readScoreFile(new Uint8Array(readFileSync(new URL(`../score-library/${f}`, import.meta.url))));
  const scores: [string, string][] = [
    ["Chopin op. 15 no. 2", await lib("nifc/nifc-chopin-op15-2.mxl")],
    ...[67, 83, 97, 113].map((bpm): [string, string] => {
      const meter = { bpm, beats: 4, beatType: 4 };
      return [`written down at ${bpm}`, toMusicXml(played(meter, 24, 1), { grid: "auto", pedal: true, follow: true, meter }).xml];
    }),
  ];
  for (const [name, xml] of scores) {
    const r = engine.load(xml, { width: 1000, scale: 40 })!;
    const marks = timemapMarks(r.timemap, r.expansion);
    const events = smfToEvents(r.midi, { at: marks.qt });
    const starts = new Map(marks.notes.map((n) => [n.t, n.on.length]));
    let tried = 0;
    for (const [i, m] of marks.measures.entries()) {
      if (!starts.get(m.t)) continue; // a rest
      const early = events.filter((e) => isOn(e) && e.t < m.t && e.t > m.t - 8).length;
      assert.equal(early, 0, `${name}, bar ${i + 1}: ${early} notes are timed just before it`);
      // repeat this bar three times: its first note sounds each time, and never at the end of the round before
      const b = marks.measures[i + 1]?.t ?? marks.end;
      const { p, run, log } = rig();
      p.load(events, marks.end);
      p.setLoop({ a: m.t, b });
      p.seek(m.t);
      p.play();
      run((b - m.t) * 2.5);
      p.stop();
      const inBar = events.filter((e) => isOn(e) && e.t >= m.t && e.t < b).length;
      const first = log.filter((x) => x.on && x.t < b - m.t - 0.01).length;
      assert.equal(first, inBar, `${name}, bar ${i + 1}: ${first} of ${inBar} notes in the first round`);
      assert.ok(log.some((x) => x.on && x.t < 1), `${name}, bar ${i + 1} begins with its note`);
      tried++;
    }
    assert.ok(tried > 10, name);
  }
});

test("a change during the count-in counts in again from the same place", () => {
  const { p, run, log } = rig();
  const note = (t: number, k: number): ScoreEvent[] => [{ t, msg: Uint8Array.of(0x90, k, 80) }, { t: t + 200, msg: Uint8Array.of(0x80, k, 0) }];
  const both = mergeEvents([...note(1000, 60), ...note(1500, 62)], []);
  const count = { ms: 1000, events: [0, 500].map((t) => ({ t, msg: Uint8Array.of(0x99, 76, 100) })) };
  p.load(both, 3000);
  p.seek(1000);
  p.play(count);
  run(700); // two clicks
  const from = log.length;
  p.setEvents(both.filter((e) => e.msg[1] !== 62), true); // the other hand off
  assert.equal(p.position, 1000, "still at its start point");
  run(1100);
  const after = log.slice(from).filter((x) => x.on);
  assert.deepEqual(after.map((x) => [x.t, x.ch, x.key]), [[700, 9, 76], [1200, 9, 76], [1700, 0, 60]]);
  p.stop();
  // the metronome alone changes what has not gone out yet: the count goes on, the first note stays
  const b = rig();
  b.p.load(both, 3000);
  b.p.seek(1000);
  b.p.play(count);
  b.run(700);
  b.p.setEvents(mergeEvents(both, []), false);
  b.run(1200);
  assert.deepEqual(b.log.filter((x) => x.on && !x.ch).map((x) => [x.t, x.key]), [[1000, 60], [1500, 62]]);
});
