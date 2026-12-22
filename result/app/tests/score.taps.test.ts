// The beat told after playing (src/score/taps.ts): taps with a delay, scatter, missed and doubled ones put the bars where
// they were played, in a tempo no tracker follows. Synthetic data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import type { PerfNote, Recording } from "../src/score/capture.ts";
import { recordingOf } from "../src/score/capture.ts";

const { transcribe } = await import("../src/score/transcribe.ts");
const { toMusicXml } = await import("../src/score/musicxml.ts");
const { closeGaps, writeScore } = await import("../src/score/writescore.ts");
const { repairTaps, tapUnits } = await import("../src/score/taps.ts");

function rng(seed: number) {
  let a = seed >>> 0;
  const u = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { u, g: () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u()) };
}
/** Twelve bars of 4/4: [quarter, length, key]. */
const TUNE: [number, number, number][] = [];
{
  const bars = [[1, 1, 1, 1], [.5, .5, 1, 1, 1], [1, .5, .5, 1, 1], [2, 1, 1], [.5, .5, .5, .5, 1, 1], [1, 1, .5, .5, .5, .5]];
  const keys = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76];
  let k = 3;
  [...bars, ...bars].forEach((b, i) => {
    let q = i * 4;
    for (const d of b) { TUNE.push([q, d, keys[k]]); k = (k + [1, 2, 9, 3, 8][Math.floor((q * 2 + i) % 5)]) % 10; q += d; }
    TUNE.push([i * 4, 2, 48], [i * 4 + 2, 2, 43]);
  });
}
const METER = { bpm: 100, beats: 4, beatType: 4 };
/** ms of a quarter: the tempo swings by a third over two bars */
const swing = (by: number) => (q: number) => 900 + 600 * q + (600 * by * 8) / (2 * Math.PI) * (1 - Math.cos((2 * Math.PI * q) / 8));
const at = swing(0.33), gentle = swing(0.04);
function played(seed: number, tune = TUNE, time = at): Recording {
  const r = rng(seed * 101);
  const notes: PerfNote[] = tune.map(([q, d, pitch]) => { const on = time(q) + r.g() * 10; return { on, off: on + (time(q + d) - time(q)) * 0.86, pitch, vel: 64, ch: 0 }; });
  return recordingOf(notes.flatMap((n) => [{ t: n.on, msg: Uint8Array.of(0x90, n.pitch, 64) }, { t: n.off, msg: Uint8Array.of(0x80, n.pitch, 0) }]).sort((a, b) => a.t - b.t), {});
}
const taps = (seed: number, who: { delay: number; sd: number; lost?: number[]; twice?: number[] }, n = 47, step = 1, time = at) => {
  const r = rng(seed * 977 + 5);
  return Array.from({ length: n + 1 }, (_, k) => k).filter((k) => !who.lost?.includes(k)).flatMap((k) => { const t = time(k * step) + who.delay + r.g() * who.sd; return who.twice?.includes(k) ? [t, t + 110] : [t]; });
};
/** share of the notes that are written where they stand in the piece */
function right(rec: Recording, o: object, tune = TUNE, shift = 0): number {
  const tr = transcribe(rec, { follow: true, meter: METER, ...o });
  const sorted = [...tune].map(([q, , p]) => ({ q, p }));
  let ok = 0;
  for (const x of tr.placed ?? []) {
    const n = rec.notes[x.note], i = sorted.findIndex((s) => s.p === n.pitch && Math.abs(s.q + shift - x.tick / 12) < 1e-6);
    if (i >= 0) { ok++; sorted.splice(i, 1); }
  }
  return ok / tune.length;
}

test("taps late by 0-150 ms and uneven put every bar where it was played", () => {
  let free = 0, told = 0, n = 0;
  for (const delay of [0, 50, 100, 150]) for (const sd of [20, 40]) for (let seed = 1; seed <= 3; seed++) {
    const rec = played(seed);
    told += right(rec, { beatTimes: taps(seed, { delay, sd }), downbeat: 0 });
    free += right(rec, { free: true, origin: 0 });
    n++;
    const d = transcribe(rec, { meter: METER, beatTimes: taps(seed, { delay, sd }) }).taps!.delay;
    assert.ok(Math.abs(d - delay) < 25, `delay ${delay} read as ${d}`);
  }
  assert.ok(told / n > 0.95, `told ${told / n}`);
  assert.ok(told / n > free / n + 0.2, `free ${free / n}`);
});

test("missed and doubled taps are recognised, a held note is not a missed tap", () => {
  for (let seed = 1; seed <= 8; seed++) {
    const rec = played(seed, TUNE, gentle), beatTimes = taps(seed, { delay: 80, sd: 25, lost: [9, 30], twice: [20] }, 47, 1, gentle);
    const tr = transcribe(rec, { meter: METER, beatTimes });
    assert.deepEqual([tr.taps!.added, tr.taps!.removed], [2, 1], `seed ${seed}`);
    assert.ok(right(rec, { beatTimes }) > 0.93, `seed ${seed} ${right(rec, { beatTimes })}`);
  }
  // a stop of a beat and a half on the first note of bar 3: the notes go on where the next tap is
  const held = (q: number) => at(q) + (q > 8 ? 900 : 0);
  const tune = TUNE.filter(([q]) => q !== 8.5);
  const tr = transcribe(played(2, tune, held), { meter: METER, beatTimes: taps(2, { delay: 60, sd: 15 }, 47, 1, held) });
  assert.equal(tr.taps!.added, 0);
  // counted as they are
  const all = transcribe(played(1), { meter: METER, beatTimes: taps(1, { delay: 80, sd: 25, lost: [9] }), beatExact: true });
  assert.equal(all.taps!.added, 0);
});

test("a tap keeps its place through the repair", () => {
  const r = repairTaps([0, 500, 610, 1000, 1500, 2500, 3000, 3500, 4000]);
  assert.deepEqual(r.times, [0, 500, 1000, 1500, 2000, 2500, 3000, 3500, 4000]);
  assert.deepEqual(r.at, [0, 1, 1, 2, 3, 5, 6, 7, 8]);
  assert.deepEqual(repairTaps([5, 9]).times, [5, 9]);
});

test("an upbeat, taps that stop early, half notes and eighths tapped", () => {
  const rec = played(3);
  // the first tap is beat 4: beat 1 comes with the second
  const up = transcribe(rec, { meter: METER, beatTimes: taps(3, { delay: 60, sd: 15 }), downbeat: 1 });
  assert.equal(up.pickup, 12);
  // taps for five bars, the rest in the tempo they ended in: a steady player is followed to the end
  const even = (q: number) => 900 + 600 * q, steady = played(3, TUNE, even);
  assert.ok(right(steady, { beatTimes: taps(3, { delay: 60, sd: 20 }, 20, 1, even) }) > 0.97);
  // taps from bar 3 on
  assert.ok(right(steady, { beatTimes: taps(3, { delay: 60, sd: 20 }, 47, 1, even).slice(8), downbeat: 0 }, TUNE, 0) > 0.97);
  assert.ok(right(rec, { beatTimes: taps(3, { delay: 60, sd: 20 }, 23, 2), beatUnit: 24 }) > 0.9);
  assert.ok(right(rec, { beatTimes: taps(3, { delay: 60, sd: 20 }, 95, 0.5), beatUnit: 6 }) > 0.95);
});

test("6/8 tapped in dotted quarters and in eighths", () => {
  const tune: typeof TUNE = [];
  for (let i = 0; i < 48; i++) if (i % 6 !== 5) tune.push([i / 2, i % 6 === 4 ? 1 : 0.5, 60 + ((i * 5) % 13)]);
  for (let b = 0; b < 8; b++) tune.push([b * 3, 1.5, 41], [b * 3 + 1.5, 1.5, 45]);
  const m = { bpm: 100, beats: 6, beatType: 8 }, rec = played(4, tune);
  assert.ok(right(rec, { meter: m, beatTimes: taps(4, { delay: 90, sd: 25 }, 15, 1.5) }, tune) > 0.95);
  assert.ok(right(rec, { meter: m, beatTimes: taps(4, { delay: 90, sd: 25 }, 47, 0.5), beatUnit: 6 }, tune) > 0.95);
  assert.deepEqual(tapUnits(6, 8), [18, 6]);
  assert.deepEqual(tapUnits(4, 4), [12, 24, 6]);
  assert.deepEqual(tapUnits(3, 4), [12, 36, 6]);
});

test("the mark is the average, each bar carries the tempo it was played in", () => {
  const { xml, transcription } = toMusicXml(played(5), { meter: METER, beatTimes: taps(5, { delay: 50, sd: 15 }) });
  assert.ok(Math.abs(transcription.meter.bpm - 100) < 2, String(transcription.meter.bpm));
  assert.match(xml, /<per-minute>(99|100|101)<\/per-minute>/);
  const bars = [...xml.matchAll(/<measure[^>]*>\s*<sound tempo="([\d.]+)"/g)].map((x) => Number(x[1]));
  assert.ok(bars.length >= 9 && Math.max(...bars) > 115 && Math.min(...bars) < 85, bars.join(" "));
  // untapped takes are written as before
  assert.equal([...toMusicXml(played(5), { meter: METER, free: true, origin: 0 }).xml.matchAll(/<sound tempo/g)].length, 1);
});

test("two taps, one tap, taps without notes: still a score", () => {
  const rec = played(1);
  for (const beatTimes of [[], [900], [900, 1500], [900, 900, 900]]) assert.ok(toMusicXml(rec, { meter: METER, beatTimes }).xml.includes("</score-partwise>"));
  assert.ok(toMusicXml(recordingOf([], {}), { meter: METER, beatTimes: [1, 500, 1000] }).xml.includes("</score-partwise>"));
});

test("a silence that is cut out of an endless take takes its taps along", () => {
  const a = played(1), HOLE = 40 * 3600_000;
  const events = [...a.events, ...a.events.map((e) => ({ t: e.t + HOLE, msg: e.msg }))];
  const rec = recordingOf(events, {}), beatTimes = [...taps(1, { delay: 50, sd: 10 })];
  const s = writeScore(rec, { meter: METER, beatTimes, downbeat: 0 }, true);
  assert.ok(s.transcription.taps);
  assert.ok(closeGaps(rec, { meter: METER, beatTimes }).length < HOLE / 100);
});
