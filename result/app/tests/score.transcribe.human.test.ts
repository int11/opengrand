// Transcription of playing that is not on a grid: tempo that bends, an upbeat without a metronome, triplets and dots,
// grace notes and trills, two voices on a staff, staccato, a change of key, long recordings. Synthetic data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Worker } from "node:worker_threads";
import { soundingNotes } from "./_mxlnotes.ts";
import type { TimedMessage } from "../src/score/capture.ts";

const { recordingOf } = await import("../src/score/capture.ts");
const { toMusicXml } = await import("../src/score/musicxml.ts");
const { transcribe } = await import("../src/score/transcribe.ts");
const { METERS } = await import("../src/ui/scorerec.ts");

interface N { q: number; d: number; p: number | number[]; /** held part of the length */ h?: number; v?: number }
/** Notes at quarter positions played at `ms(q)`, each chord note up to `jitter` ms off. */
function play(notes: N[], ms: (q: number) => number, o: { jitter?: number; meter?: { bpm: number; beats: number; beatType: number } } = {}) {
  let seed = 11;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  const ev: TimedMessage[] = [];
  for (const n of notes) for (const p of [n.p].flat()) {
    const on = ms(n.q) + rnd() * (o.jitter ?? 0);
    ev.push({ t: on, msg: Uint8Array.of(0x90, p, n.v ?? 80) }, { t: on + (ms(n.q + n.d) - ms(n.q)) * (n.h ?? 0.95), msg: Uint8Array.of(0x80, p, 0) });
  }
  return recordingOf(ev, o.meter ? { meter: o.meter, countIn: ms(0) } : {});
}
const M44 = { bpm: 120, beats: 4, beatType: 4 };
const even = (q: number) => 1000 + q * 500;
const line = (q: number, step: number, ps: number[], x: Partial<N> = {}): N[] => ps.map((p, i) => ({ q: q + i * step, d: step, p, ...x }));
const right = (xml: string) => soundingNotes(xml).filter((n) => n.staff === 1).map((n) => [n.t, n.midi, n.dur]);
/** four bars of 4/4: eighths over half-note chords, a half note to close each phrase */
const tune = (): N[] => [0, 8, 16, 24].flatMap((b) => [
  ...line(b, 0.5, [72, 74, 76, 77, 79, 77, 76, 74]), ...line(b + 4, 1, [72, 76]), { q: b + 6, d: 2, p: 67 },
  { q: b, d: 2, p: [48, 52, 55], v: 90 }, { q: b + 2, d: 2, p: [43, 50, 53] }, { q: b + 4, d: 2, p: [48, 52, 55], v: 90 }, { q: b + 6, d: 2, p: [43, 47, 50] },
]);

test("the tempo swells and slows by a tenth and ends broad: the same score as in strict time", () => {
  const strict = soundingNotes(toMusicXml(play(tune(), even, { meter: M44 })).xml).map((n) => [n.t, n.midi, n.dur]);
  assert.equal(strict.length, 4 * (8 + 2 + 1 + 12));
  const at: number[] = [1000];
  for (let i = 0; i < 40 * 4; i++) { const q = i / 4; at.push(at[i] + 125 * (1 + 0.1 * Math.sin((2 * Math.PI * q) / 16) + (q > 28 ? 0.08 * (q - 28) : 0))); }
  const bend = (q: number) => at[Math.floor(q * 4)] + (q * 4 - Math.floor(q * 4)) * ((at[Math.floor(q * 4) + 1] ?? 0) - at[Math.floor(q * 4)]);
  const rec = play(tune(), bend, { jitter: 10, meter: M44 });
  assert.deepEqual(soundingNotes(toMusicXml(rec).xml).map((n) => [n.t, n.midi, n.dur]), strict);
  // and with the metronome off, the tempo typed in being another one
  const free = toMusicXml({ ...rec, meter: { ...M44, bpm: 100 } }, { free: true });
  assert.equal(free.transcription.report.tempoEstimated, true);
  // (whether the beat is a quarter or an eighth of it cannot be heard: all values may be half as long)
  const bpm = free.transcription.report.bpm, k = bpm < 85 ? 2 : 1;
  assert.ok(Math.abs(bpm * k - 120) < 15, String(bpm));
  assert.deepEqual(soundingNotes(free.xml).map((n) => [n.t * k, n.midi, n.dur * k]), strict);
});

/** played freely, every beat up to a fifth shorter or longer than the last ones, the setup left at 4/4 */
const RUBATO = [0, 1, -1, 1, 0, -1, 1, 1, -1, 0, 1, -1, -1];
function freely(notes: N[], beat: number, ms: number) {
  const at = [1000];
  for (let i = 0; i < 80; i++) at.push(at[i] + ms * (1 + 0.1 * RUBATO[i % RUBATO.length] + 0.08 * Math.sin(i / 3)));
  const t = (q: number) => { const x = q / beat, i = Math.floor(x + 1e-9); return at[i] + (x - i) * (at[i + 1] - at[i]); };
  return toMusicXml({ ...play(notes, t, { jitter: 10 }), meter: { ...M44, bpm: 100 } }, { free: true });
}

test("a waltz in strong rubato, no metronome: 3/4, whatever the setup stood at; a meter that was chosen is kept", () => {
  const RH = [[76, 79, 77], [74, 77, 76], [72, 76, 74], [71, 74, 72]], LH = [[48, 64, 67], [43, 59, 65], [45, 60, 64], [43, 62, 65]];
  const notes = Array.from({ length: 16 }, (_, b) => b).flatMap((b): N[] => {
    const [x, y, z] = RH[b % 4].map((p) => p + 5 * (b >> 3)), [bass, ...chord] = LH[b % 4];
    return [{ q: 3 * b, d: b % 4 === 3 ? 3 : 1.5, p: x, v: 88 }, ...(b % 4 === 3 ? [] : [{ q: 3 * b + 1.5, d: 0.5, p: y }, { q: 3 * b + 2, d: 1, p: z }]),
      { q: 3 * b, d: 1, p: bass, v: 84 }, { q: 3 * b + 1, d: 1, p: chord, v: 62 }, { q: 3 * b + 2, d: 1, p: chord, v: 62 }];
  });
  const { transcription: tr } = freely(notes, 1, 520);
  assert.equal(tr.report.meter, "3/4"); // (in quarters or in eighths, as above)
  assert.equal(tr.pickup, 0);
  const rec = { ...play(notes, (q) => 1000 + q * 520, { jitter: 10 }), meter: { ...M44, bpm: 100 } };
  assert.equal(toMusicXml(rec, { free: true, meter: { bpm: 100, beats: 4, beatType: 4 } }).transcription.report.meter, "4/4");
});

test("an uneven hand at a steady 76, no metronome: chords stay chords, and the tempo is not halved", () => {
  const notes = Array.from({ length: 12 }, (_, b) => b).flatMap((b): N[] => {
    const [x, y, z] = [[76, 79, 77], [74, 77, 76], [72, 76, 74], [71, 74, 72]][b % 4], [bass, ...chord] = [[48, 64, 67], [43, 59, 65], [45, 60, 64], [43, 62, 65]][b % 4];
    return [{ q: 3 * b, d: 1, p: x + 12, v: 88 }, { q: 3 * b + 1, d: 1, p: y + 12 }, { q: 3 * b + 2, d: 1, p: z + 12 }, { q: 3 * b, d: 1, p: bass, v: 84 }, { q: 3 * b + 1, d: 2, p: chord, v: 62 }];
  });
  const { transcription: tr, xml } = toMusicXml({ ...play(notes, (q) => 1000 + (q * 60000) / 76, { jitter: 60 }), meter: { ...M44, bpm: 100 } }, { free: true });
  assert.ok(Math.abs(tr.report.bpm - 76) < 6, String(tr.report.bpm));
  assert.doesNotMatch(xml, /<type>(16th|32nd)/);
  assert.equal(new Set(soundingNotes(xml).map((n) => n.t)).size, 36);
});

test("a time signature that was chosen is the one written, whatever is played: 30 pieces of the library, no metronome", async () => {
  const { library, play: perform, SCENARIOS } = await import("../scripts/score_eval.ts");
  const pieces = (await library()).filter((_, i) => i % 26 === 0).slice(0, 30), wrong: string[] = [];
  assert.equal(pieces.length, 30);
  for (const p of pieces) {
    const { rec } = perform(p.truth, p.id, SCENARIOS.find((s) => s.name === "f1")!);
    const cut = { ...rec, notes: rec.notes.filter((n) => n.on < 12000), pedals: rec.pedals.filter((x) => x.t < 12000) };
    for (const [beats, beatType] of [...METERS, [7, 8], [3, 2]]) {
      const tr = transcribe(cut, { free: true, meter: { bpm: 100, beats, beatType } });
      if (tr.meter.beats !== beats || tr.meter.beatType !== beatType) wrong.push(`${p.id}: ${beats}/${beatType} -> ${tr.meter.beats}/${tr.meter.beatType}`);
    }
  }
  assert.deepEqual(wrong, []);
});

test("6/8 in strong rubato, no metronome: dotted beats, not eighths written as quarters at twice the tempo", () => {
  const notes = Array.from({ length: 12 }, (_, b) => b).flatMap((b): N[] => {
    const r = [48, 41, 43, 48][b % 4];
    return [...line(3 * b, 0.5, [r, r + 7, r + 12, r + 16, r + 12, r + 7], { v: 60 }), { q: 3 * b, d: 1, p: [72, 77, 74, 72][b % 4], v: 90 }, { q: 3 * b + 1, d: 0.5, p: 74, v: 74 }, { q: 3 * b + 1.5, d: 1.5, p: [76, 72, 71, 76][b % 4], v: 84 }];
  });
  const { report } = freely(notes, 1.5, 800).transcription;
  assert.equal(report.meter, "6/8");
  assert.ok(Math.abs(report.bpm / 1.5 - 75) < 10, String(report.bpm)); // dotted quarters
});

test("triplets, dotted eighths with 16ths and straight eighths side by side", () => {
  const rh = [...line(0, 1 / 3, [72, 74, 76]), ...line(1, 0.5, [77, 76]), { q: 2, d: 0.75, p: 74 }, { q: 2.75, d: 0.25, p: 72 }, { q: 3, d: 1, p: 71 }, { q: 4, d: 1.5, p: 72 }, { q: 5.5, d: 0.5, p: 74 }, { q: 6, d: 2, p: 76 }];
  const lh = line(0, 1, [48, 52, 55, 52, 48, 52, 55, 52]);
  const { xml } = toMusicXml(play([...rh, ...lh], even, { jitter: 12, meter: M44 }));
  const third = (x: number) => Math.round(x * 1000) / 1000;
  assert.deepEqual(right(xml).map(([t, m, d]) => [third(t), m, third(d)]), rh.map((n) => [third(n.q), n.p, third(n.d)]));
});

test("a grace note and a trill are written as signs, not as a heap of short notes", () => {
  const trill = Array.from({ length: 14 }, (_, i): N => ({ q: 4 + i / 7, d: 1 / 7, p: i % 2 ? 78 : 76 }));
  const notes = [...line(0, 1, [72, 74, 76, 77]), { q: 1.88, d: 0.1, p: 77 }, ...trill, { q: 6, d: 2, p: 72 }, ...line(0, 1, [48, 52, 55, 52, 48, 52, 55, 52])];
  const { xml } = toMusicXml(play(notes, even, { meter: M44 }));
  assert.equal(xml.match(/<grace/g)?.length, 1);
  assert.equal(xml.match(/<trill-mark/g)?.length, 1);
  assert.deepEqual(right(xml), [[0, 72, 1], [1, 74, 1], [2, 76, 1], [2, 77, 0], [3, 77, 1], [4, 76, 2], [6, 72, 2]]); // the grace note has no length
  // the same two keys in eighths are a melody
  const slow = toMusicXml(play([...line(0, 0.5, [76, 78, 76, 78, 76, 78, 76, 78]), ...line(0, 1, [48, 52, 55, 52])], even, { meter: M44 })).xml;
  assert.doesNotMatch(slow, /<trill-mark|<grace/);
  assert.equal(right(slow).length, 8);
});

test("a held note under a moving one is a second voice; both keep their lengths", () => {
  const top = line(0, 0.5, [76, 77, 79, 77, 76, 74, 72, 74]), under = [{ q: 0, d: 2, p: 67 }, { q: 2, d: 2, p: 65 }];
  const { xml, transcription: tr } = toMusicXml(play([...top, ...under, ...line(0, 1, [48, 43, 48, 43])], even, { meter: M44 }));
  assert.ok(tr.staves[0].some((c) => c.voice === 2));
  assert.deepEqual(right(xml).filter((n) => n[1] < 70), [[0, 67, 2], [2, 65, 2]]);
  assert.ok(right(xml).filter((n) => n[1] > 70).every((n) => n[2] === 0.5));
});

test("short quarters are staccato quarters, not 16ths and rests", () => {
  const { xml, transcription: tr } = toMusicXml(play([...line(0, 1, [72, 74, 76, 77, 79, 77, 76, 74], { h: 0.35 }), ...line(0, 4, [48, 43])], even, { meter: M44 }));
  // (nothing follows the last one)
  assert.ok(right(xml).slice(0, -1).every((n) => n[2] === 1), JSON.stringify(right(xml)));
  assert.ok(tr.staves[0].slice(0, -1).every((c) => c.staccato));
});

test("a long middle part in another key stands under its own signature; a short visit does not", () => {
  const scale = (tonic: number) => [0, 4, 7, 12, 11, 7, 5, 2, 0, 2, 4, 5, 7, 5, 4, 0].map((x) => tonic + x);
  const piece = (keys: number[]) => keys.flatMap((k, i) => [...line(i * 8, 0.5, scale(k)), { q: i * 8, d: 4, p: [k - 24, k - 17] }, { q: i * 8 + 4, d: 4, p: [k - 17, k - 13] }]);
  const C = 72, E = 76, long = toMusicXml(play(piece([C, C, C, C, C, C, E, E, E, E, E, E, C, C, C, C, C, C]), even, { meter: M44 }));
  assert.deepEqual([...long.xml.matchAll(/<fifths>(-?\d+)<\/fifths>/g)].map((m) => +m[1]), [0, 4, 0]);
  assert.deepEqual(long.transcription.keys?.map((k) => k.tick / 48), [0, 12, 24]);
  const short = toMusicXml(play(piece([C, C, C, C, E, C, C, C]), even, { meter: M44 }));
  assert.equal([...short.xml.matchAll(/<fifths>/g)].length, 1);
});

test("long recordings: every note has a place, a worker thread gives the same score", async () => {
  const notes = Array.from({ length: 40 }, (_, k) => tune().map((n) => ({ ...n, q: n.q + k * 32 }))).flat();
  const rec = play(notes, (q) => even(q) + 40 * Math.sin(q / 5), { jitter: 10 });
  assert.equal(rec.notes.length, 40 * 92);
  const { xml, transcription: tr } = toMusicXml(rec);
  assert.equal(new Set(tr.placed!.map((p) => p.note)).size, rec.notes.length);
  assert.equal(toMusicXml(rec).xml, xml);
  const w = new Worker(`import { parentPort, workerData } from "node:worker_threads";
    const { toMusicXml } = await import(workerData.mod); parentPort.postMessage(toMusicXml(workerData.rec));`,
  { eval: true, workerData: { rec, mod: new URL("../src/score/musicxml.ts", import.meta.url).href } });
  const out = await new Promise<{ xml: string }>((res, rej) => { w.once("message", res); w.once("error", rej); });
  await w.terminate();
  assert.ok(out.xml === xml);
});

test("nothing, one note, or notes at once do not fail", () => {
  for (const free of [false, true]) {
    const o = free ? {} : { meter: M44 };
    assert.equal(transcribe(play([], even, o)).report.notes, 0);
    assert.equal(right(toMusicXml(play([{ q: 0, d: 1, p: 72 }], even, o)).xml).length, 1);
    assert.equal(right(toMusicXml(play([{ q: 0, d: 1, p: [72, 76, 79] }], even, o)).xml).length, 3);
  }
});
