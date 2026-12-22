// Playing to a metronome, note by note uneven: the bars stay those of the click, whatever single notes do. Someone who
// plays steadily past the click is still read. Pedal lines. Synthetic data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PerfNote, Recording } from "../src/score/capture.ts";

const { transcribe } = await import("../src/score/transcribe.ts");
const { toMusicXml } = await import("../src/score/musicxml.ts");

function rng(seed: number): () => number {
  let a = seed >>> 0;
  const u = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u());
}
/** [quarter, length, key]: eight bars of quarters, eighths and halves over two half notes a bar, 54 notes */
const TUNE: [number, number, number][] = [];
{
  const bars = [[1, 1, 1, 1], [.5, .5, 1, 1, 1], [1, .5, .5, 1, 1], [2, 1, 1], [.5, .5, .5, .5, 1, 1], [1, 1, .5, .5, .5, .5], [.5, .5, 1, .5, .5, 1], [1, 1, 2]];
  const keys = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79];
  let k = 3;
  bars.forEach((b, i) => {
    let q = i * 4;
    for (const d of b) { TUNE.push([q, d, keys[k]]); k = (k + [1, 2, -1, 3, -2][Math.floor((q * 2 + i) % 5)] + 12) % 12; q += d; }
    TUNE.push([i * 4, 2, 48], [i * 4 + 2, 2, 43]);
  });
}
const ORIGIN = 2400, METER = { bpm: 100, beats: 4, beatType: 4 };
/** `at` = ms of a quarter position */
function played(sd: number, seed: number, at = (q: number) => ORIGIN + q * 600, pedals: Recording["pedals"] = []): Recording {
  const g = rng(seed * 7919 + sd);
  const notes: PerfNote[] = TUNE.map(([q, d, pitch]) => { const on = at(q) + g() * sd; return { on, off: on + (at(q + d) - at(q)) * 0.86, pitch, vel: 64, ch: 0 }; });
  return { events: [], notes, pedals, length: at(33), meter: METER, countIn: ORIGIN };
}
const asApp = { follow: true, meter: METER, origin: ORIGIN, free: false };
function read(rec: Recording) {
  const tr = transcribe(rec, asApp);
  const at = new Map((tr.placed ?? []).map((x) => [x.note, x.tick / 12]));
  return {
    bars: Math.max(...tr.staves.flat().map((c) => Math.floor(c.start / 48))) + 1,
    wrong: TUNE.filter(([q], i) => at.get(i) !== q).length,
    /** notes more than an eighth from their place: a beat that slipped */
    far: TUNE.filter(([q], i) => Math.abs((at.get(i) ?? 99) - q) > 0.5).length,
  };
}

test("notes scattered one by one around the click: eight bars stay eight bars", () => {
  assert.equal(TUNE.length, 54);
  const wrong: Record<number, number> = {};
  for (const sd of [0, 10, 20, 30, 40, 60]) {
    wrong[sd] = 0;
    for (let seed = 1; seed <= 12; seed++) {
      const r = read(played(sd, seed));
      assert.equal(r.bars, 8, `sd ${sd} seed ${seed}`);
      assert.ok(r.far <= (sd < 60 ? 0 : 3), `sd ${sd} seed ${seed}: ${r.far} notes a beat off`);
      wrong[sd] += r.wrong / 12 / 54;
    }
  }
  assert.equal(wrong[0], 0);
  assert.ok(wrong[20] < 0.01 && wrong[30] < 0.05 && wrong[40] < 0.08, JSON.stringify(wrong));
});

test("a steady player who ignores the click is read in their own tempo", () => {
  for (const k of [0.85, 0.94, 1.08, 1.2]) for (let seed = 1; seed <= 4; seed++) {
    const r = read(played(8, seed, (q) => ORIGIN + q * 600 * k));
    assert.ok(r.bars === 8 && r.wrong <= 1, `${k} seed ${seed}: ${JSON.stringify(r)}`);
  }
});

test("after a missed beat the playing is with the click again: one beat more, nothing else moves", () => {
  for (let seed = 1; seed <= 4; seed++) {
    const tr = transcribe(played(10, seed, (q) => ORIGIN + (q >= 13 ? q + 1 : q) * 600), asApp);
    const at = new Map((tr.placed ?? []).map((x) => [x.note, x.tick / 12]));
    assert.equal(TUNE.filter(([q], i) => at.get(i) !== (q >= 13 ? q + 1 : q)).length, 0, `seed ${seed}`);
  }
});

test("the same recording gives the same score", () => {
  assert.equal(toMusicXml(played(30, 3), asApp).xml, toMusicXml(played(30, 3), asApp).xml);
});

test("pedal: a quick change is one line ending where the next begins, a real lift leaves a gap", () => {
  // pressed with the first note, changed just after every bar line but the fourth, up for bar 5, down again for bar 6
  const bar = 2400, p: Recording["pedals"] = [{ t: ORIGIN + 20, cc: 64, v: 127, ch: 0 }];
  const put = (t: number, v: number) => p.push({ t, cc: 64, v, ch: 0 });
  for (const b of [1, 2, 3]) { put(ORIGIN + b * bar + 30, 0); put(ORIGIN + b * bar + 190, 127); }
  put(ORIGIN + 4 * bar, 0); put(ORIGIN + 5 * bar, 127); put(ORIGIN + 8 * bar, 0);
  const rec = played(0, 1, undefined, p);
  const tr = transcribe(rec, asApp);
  assert.deepEqual(tr.pedals.map((x) => [x.tick / 48, x.down ? "down" : "up"]),
    [[0, "down"], [1, "up"], [1, "down"], [2, "up"], [2, "down"], [3, "up"], [3, "down"], [4, "up"], [5, "down"], [8, "up"]]);
  const types = [...toMusicXml(rec, asApp).xml.matchAll(/<pedal type="(\w+)" line="yes"/g)].map((m) => m[1]);
  assert.deepEqual(types, Array.from({ length: 5 }, () => ["start", "stop"]).flat());
});

test("the first note stands on the beat, the last one is a plain note up to its bar line, however long it is held", () => {
  const tune: [number, number, number][] = [[0, 1, 60], [1, 1, 62], [2, 1, 64], [3, 1, 65], [4, 1, 67], [5, 1, 67], [6, 2, 67], [8, .5, 69], [8.5, .5, 67], [9, 1, 65], [10, 1, 64], [11, 1, 62], [12, 4, 60]];
  for (const late of [-30, 0, 40, 80]) for (const held of [0.8, 1, 1.15, 1.4]) {
    const notes: PerfNote[] = tune.map(([q, d, pitch]) => { const on = ORIGIN + q * 600 + late; return { on, off: on + d * 600 * (q === 12 ? held : 0.88), pitch, vel: 64, ch: 0 }; });
    const { xml, transcription: tr } = toMusicXml({ events: [], notes, pedals: [], length: ORIGIN + 20 * 600, meter: METER, countIn: ORIGIN }, asApp);
    const all = tr.staves.flat().sort((a, b) => a.start - b.start), what = `${late} ms, held ${held}`;
    assert.equal(all[0].start, 0, what);
    assert.deepEqual([all[all.length - 1].start, all[all.length - 1].dur], [144, 48], what);
    assert.ok(!/<tie |<type>32nd/.test(xml), what);
  }
});
