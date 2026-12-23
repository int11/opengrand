// S4 transcription (src/score/transcribe.ts, key.ts, musicxml.ts): synthetic performances - exact, humanized,
// chords, two hands, triplets, ties over a barline, rests, pickup, key and spelling, pedal, tempo estimate and drift -
// become the expected bars and notes. The MusicXML is read back with tests/_mxlnotes.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readNotes, soundingNotes } from "./_mxlnotes.ts";

const { recordingOf } = await import("../src/score/capture.ts");
const { transcribe, chooseGrid, splitHands, estimateTempo, groupOnsets } = await import("../src/score/transcribe.ts");
const { toMusicXml, noteValues } = await import("../src/score/musicxml.ts");
const { estimateKey, spell, keyName } = await import("../src/score/key.ts");

interface N { q: number; d: number; p: number | number[] }
interface PerfOpts { bpm?: number; beats?: number; beatType?: number; countIn?: number; jitter?: number; legato?: number; seed?: number; drift?: number; pedal?: { q: number; v: number }[]; noMeter?: boolean }

/** A performance of notes at quarter positions `q` (0 = bar 1), `d` quarters long, with timing jitter (uniform
 * +-jitter ms, chord notes each their own), held `legato` of their length, the tempo slowing by `drift` (fraction of a
 * beat longer at the end). */
function perf(notes: N[], o: PerfOpts = {}) {
  const bpm = o.bpm ?? 120, countIn = o.countIn ?? 1000, qms = 60000 / bpm;
  let seed = o.seed ?? 7;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  const end = Math.max(...notes.map((n) => n.q + n.d));
  const at = (q: number) => countIn + q * qms + ((o.drift ?? 0) * q * q * qms) / end / 2;
  const ev: { t: number; msg: Uint8Array }[] = [];
  for (const n of notes) {
    for (const p of Array.isArray(n.p) ? n.p : [n.p]) {
      const on = at(n.q) + rnd() * (o.jitter ?? 0);
      const off = on + (at(n.q + n.d) - at(n.q)) * (o.legato ?? 0.95);
      ev.push({ t: on, msg: Uint8Array.of(0x90, p, 80) }, { t: off, msg: Uint8Array.of(0x80, p, 0) });
    }
  }
  for (const pd of o.pedal ?? []) ev.push({ t: at(pd.q) + rnd() * (o.jitter ?? 0), msg: Uint8Array.of(0xb0, 64, pd.v) });
  return recordingOf(ev, o.noMeter ? {} : { countIn, meter: { bpm, beats: o.beats ?? 4, beatType: o.beatType ?? 4 } });
}

const C4 = 60;
const seq = (start: number, step: number, pitches: number[], d = step) => pitches.map((p, i) => ({ q: start + i * step, d, p }));
/** [t, midi, staff, dur] in quarters for comparing */
const sound = (xml: string) => soundingNotes(xml).map((n) => [n.t, n.midi, n.staff, n.dur]);

test("exact grid: a C major scale in quarters over a whole-note bass - two bars of 4/4, C major, quarters and wholes", () => {
  const rec = perf([...seq(0, 1, [60, 62, 64, 65, 67, 69, 71, 72]), { q: 0, d: 4, p: 48 }, { q: 4, d: 4, p: 43 }], { legato: 1 });
  const { xml, transcription: tr } = toMusicXml(rec);
  const { notes, measures, fifths } = readNotes(xml);
  assert.equal(fifths, 0);
  assert.equal(tr.report.key, "C major");
  assert.deepEqual(measures.map((m) => [m.number, m.len]), [["1", 4], ["2", 4]]);
  assert.deepEqual(notes.filter((n) => n.staff === 1).map((n) => [n.mi, n.pos, n.type, n.step + n.octave]),
    [[0, 0, "quarter", "C4"], [0, 1, "quarter", "D4"], [0, 2, "quarter", "E4"], [0, 3, "quarter", "F4"], [1, 0, "quarter", "G4"], [1, 1, "quarter", "A4"], [1, 2, "quarter", "B4"], [1, 3, "quarter", "C5"]]);
  assert.deepEqual(notes.filter((n) => n.staff === 2).map((n) => [n.mi, n.pos, n.type, n.step + n.octave]), [[0, 0, "whole", "C3"], [1, 0, "whole", "G2"]]);
  assert.ok(notes.every((n) => !n.accidental));
});

test("humanized +-20 ms, eighths and 16ths, detached playing: the same notes as played exactly", () => {
  const rh = [...seq(0, 0.5, [72, 71, 69, 67, 65, 64, 62, 60]), ...seq(4, 0.25, [60, 62, 64, 65, 67, 69, 71, 72]), ...seq(6, 0.5, [74, 72, 71, 67]), { q: 8, d: 4, p: 72 }];
  const lh = [...seq(0, 1, [48, 52, 55, 52, 41, 45, 48, 45]), ...seq(8, 2, [48, 43])];
  const exact = sound(toMusicXml(perf([...rh, ...lh], { legato: 0.98 })).xml);
  for (const seed of [1, 2, 3, 4, 5]) {
    const { xml, transcription } = toMusicXml(perf([...rh, ...lh], { jitter: 20, legato: 0.8, seed }));
    assert.deepEqual(sound(xml), exact, `seed ${seed}`);
    assert.ok(transcription.report.meanErrorMs < 15);
  }
  // the 16ths are beamed in fours with two beams
  const n16 = readNotes(toMusicXml(perf([...rh, ...lh], { jitter: 20, seed: 9 })).xml).notes.filter((n) => n.type === "16th");
  assert.equal(n16.length, 8);
  assert.match(toMusicXml(perf([...rh, ...lh])).xml, /<beam number="1">begin<\/beam><beam number="2">begin<\/beam>/);
});

test("chords: notes struck within ~30 ms are one chord on one staff; a rolled chord over 40 ms is not", () => {
  const rec = perf([{ q: 0, d: 1, p: [60, 64, 67] }, { q: 1, d: 1, p: [62, 65, 69] }, { q: 2, d: 2, p: [64, 67, 72] }, { q: 0, d: 4, p: 36 }], { jitter: 15 });
  const { notes } = readNotes(toMusicXml(rec).xml);
  const rh = notes.filter((n) => n.staff === 1);
  assert.deepEqual(rh.map((n) => [n.pos, n.midi]), [[0, 60], [0, 64], [0, 67], [1, 62], [1, 65], [1, 69], [2, 64], [2, 67], [2, 72]]);
  const groups = groupOnsets([{ pitch: 60, vel: 1, on: 0, off: 1, ch: 0 }, { pitch: 64, vel: 1, on: 25, off: 1, ch: 0 }, { pitch: 67, vel: 1, on: 55, off: 1, ch: 0 }], 40);
  assert.deepEqual(groups.map((g) => g.notes.map((n) => n.pitch)), [[60, 64], [67]]);
});

test("hands: a right-hand line going below middle C stays on the treble staff (continuity, not a fixed split)", () => {
  // RH descends C5..B3 in eighths while the LH plays low; a fixed split at middle C would put B3 in the bass
  const rh = seq(0, 0.5, [72, 71, 69, 67, 65, 64, 62, 60, 59, 60, 62, 64], 0.5);
  const lh = [{ q: 0, d: 2, p: [36, 43] }, { q: 2, d: 2, p: [41, 45] }, { q: 4, d: 2, p: [43, 47] }];
  const s = soundingNotes(toMusicXml(perf([...rh, ...lh], { jitter: 10 })).xml);
  assert.ok(s.filter((n) => [72, 71, 69, 67, 65, 64, 62, 60, 59].includes(n.midi) && n.t < 6).every((n) => n.staff === 1));
  assert.ok(s.filter((n) => n.midi < 48).every((n) => n.staff === 2));
  // a left-hand line rising to E4 stays in the bass while the right hand plays an octave higher
  const lh2 = seq(0, 0.5, [48, 52, 55, 60, 64, 60, 55, 52]);
  const rh2 = [{ q: 0, d: 2, p: [72, 76] }, { q: 2, d: 2, p: [74, 77] }];
  const s2 = soundingNotes(toMusicXml(perf([...lh2, ...rh2])).xml);
  assert.ok(s2.filter((n) => n.midi <= 64).every((n) => n.staff === 2));
  assert.ok(s2.filter((n) => n.midi >= 72).every((n) => n.staff === 1));
  // a chord is cut at its widest gap: G3 B3 D4 | D5 -> the triad is the left hand's
  assert.deepEqual(splitHands([[55, 59, 62, 74]]), [[1, 1, 1, 0]]);
});

test("hands: an octave played by one hand stays on one staff; two hands in unison do not share one", () => {
  // a right-hand octave struck again and again, nothing in the left hand: the first one too
  const bare = [[69, 81], [69, 81], [69, 81], [69, 81]];
  assert.deepEqual(splitHands(bare), bare.map(() => [0, 0]));
  // the same with times, and in the left hand
  const at = (gs: number[][], ms: number, held: number) => gs.map((g, i) => ({ t: i * ms, off: g.map(() => i * ms + held) }));
  assert.deepEqual(splitHands(bare, 24, at(bare, 600, 350)), bare.map(() => [0, 0]));
  const low = [[36, 48], [36, 48], [36, 48]];
  assert.deepEqual(splitHands(low, 24, at(low, 600, 350)), low.map(() => [1, 1]));
  // over a left-hand note, an inner note between
  const over = [[65, 69, 81], [74], [65, 69, 81], [74], [62, 69, 81], [72, 74], [62, 69, 81]];
  assert.deepEqual(splitHands(over, 24, at(over, 300, 250)), [[1, 0, 0], [0], [1, 0, 0], [0], [1, 0, 0], [0, 0], [1, 0, 0]]);
  // a bass key held under right-hand octaves that move
  const held = [[41], [69, 81], [71, 83], [72, 84]];
  assert.deepEqual(splitHands(held, 24, held.map((g, i) => ({ t: i * 400, off: g.map(() => (i ? i * 400 + 300 : 1600)) }))), [[1], [0, 0], [0, 0], [0, 0]]);
  // a tune in unison an octave apart, with notes struck twice
  const unison = [48, 50, 52, 53, 55, 55, 57, 55, 53, 53, 52, 50, 48].map((p) => [p, p + 12]);
  assert.deepEqual(splitHands(unison, 24, at(unison, 400, 350)), unison.map(() => [1, 0]));
});

test("grid: per beat, triplets where the onsets are in thirds, straight where in halves; written as 3:2 tuplets", () => {
  assert.deepEqual([...chooseGrid([0, 1 / 3, 2 / 3, 1, 1.5, 2, 2.25, 2.5, 2.75, 3], 500, "auto")], [[0, 3], [1, 2], [2, 4], [3, 1]]);
  const rh = [...seq(0, 1 / 3, [60, 62, 64]), ...seq(1, 0.5, [65, 67]), ...seq(2, 1 / 3, [69, 67, 65]), { q: 3, d: 1, p: 64 }];
  const rec = perf([...rh, { q: 0, d: 4, p: 48 }], { jitter: 15, legato: 0.9 });
  const { xml, transcription } = toMusicXml(rec);
  assert.deepEqual([...transcription.tripletBeats].sort(), [0, 2]);
  const ns = readNotes(xml).notes.filter((n) => n.staff === 1);
  assert.deepEqual(ns.map((n) => [Math.round(n.pos * 3) / 3, n.type]), [[0, "eighth"], [1 / 3, "eighth"], [2 / 3, "eighth"], [1, "eighth"], [1.5, "eighth"], [2, "eighth"], [7 / 3, "eighth"], [8 / 3, "eighth"], [3, "quarter"]].map(([p, t]) => [Math.round((p as number) * 3) / 3, t]));
  assert.equal((xml.match(/<tuplet type="start" bracket="yes"\/>/g) ?? []).length, 2);
  assert.equal((xml.match(/<tuplet type="stop"\/>/g) ?? []).length, 2);
  assert.equal((xml.match(/<time-modification>/g) ?? []).length, 6);
});

test("ties: a note held over the barline is tied; rests fill gaps; an empty bar is a bar rest", () => {
  // bar 1: quarter C, rest, then G on beat 4 held 2 beats into bar 2; bar 3 empty in the right hand
  const rec = perf([{ q: 0, d: 1, p: 72 }, { q: 3, d: 2, p: 79 }, { q: 5, d: 1, p: 77 }, { q: 0, d: 4, p: 48 }, { q: 4, d: 4, p: 43 }, { q: 8, d: 4, p: 48 }], { jitter: 10, legato: 0.97 });
  const { notes, measures } = readNotes(toMusicXml(rec).xml);
  assert.equal(measures.length, 3);
  const rh = notes.filter((n) => n.staff === 1);
  assert.deepEqual(rh.map((n) => [n.mi, n.pos, n.rest ? "rest" : n.step + n.octave, n.type, n.tieStart, n.tieStop]), [
    [0, 0, "C5", "quarter", false, false],
    [0, 1, "rest", "quarter", false, false], // no rest across the middle of the bar
    [0, 2, "rest", "quarter", false, false],
    [0, 3, "G5", "quarter", true, false],
    [1, 0, "G5", "quarter", false, true],
    [1, 1, "F5", "quarter", false, false],
    [1, 2, "rest", "half", false, false],
    [2, 0, "rest", null, false, false],
  ]);
  assert.match(toMusicXml(rec).xml, /<tied type="start"\/>/);
  assert.match(toMusicXml(rec).xml, /<rest measure="yes"\/>/);
  // an offbeat note crossing a beat is split at the beat with a tie
  assert.deepEqual(noteValues(6, 12, () => false).map((v) => [v.start, v.dur, v.type]), [[6, 6, "eighth"], [12, 6, "eighth"]]);
  assert.deepEqual(noteValues(0, 18, () => false).map((v) => [v.dur, v.type, v.dots]), [[18, "quarter", 1]]);
});

test("pickup: notes played in the count-in's last beat become an implicit bar 0", () => {
  const rec = perf([{ q: -1, d: 0.5, p: 67 }, { q: -0.5, d: 0.5, p: 69 }, ...seq(0, 1, [71, 72, 74]), { q: 0, d: 3, p: 43 }], { beats: 3, countIn: 2000 });
  const { measures, notes } = readNotes(toMusicXml(rec).xml);
  assert.deepEqual(measures.map((m) => [m.number, m.len]), [["0", 1], ["1", 3]]);
  assert.match(toMusicXml(rec).xml, /<measure number="0" implicit="yes">/);
  assert.deepEqual(notes.filter((n) => n.mi === 0 && n.staff === 1).map((n) => n.step + n.octave), ["G4", "A4"]);
});

test("key and spelling: Eb major is spelled with flats, A minor's leading tone is G#, D major's with sharps", () => {
  assert.deepEqual(spell(61, { fifths: 2, minor: false }), { step: "C", alter: 1, octave: 4 });
  assert.deepEqual(spell(61, { fifths: -4, minor: false }), { step: "D", alter: -1, octave: 4 });
  assert.deepEqual(spell(68, { fifths: 0, minor: true }), { step: "G", alter: 1, octave: 4 });
  assert.deepEqual(spell(70, { fifths: 0, minor: false }), { step: "B", alter: -1, octave: 4 });
  assert.deepEqual(spell(60, { fifths: 7, minor: false }), { step: "B", alter: 1, octave: 3 });
  const eb = [63, 65, 67, 68, 70, 72, 74, 75];
  const k = estimateKey(eb.map((p) => ({ pitch: p, weight: p === 63 || p === 75 ? 3 : 1 })));
  assert.equal(keyName(k), "Eb major");
  const rec = perf([...seq(0, 1, eb), { q: 0, d: 4, p: [39, 46] }, { q: 4, d: 4, p: [44, 51] }]);
  const { xml, transcription } = toMusicXml(rec);
  assert.equal(transcription.key.fifths, -3);
  const ns = readNotes(xml).notes.filter((n) => !n.rest);
  assert.ok(ns.every((n) => n.alter <= 0), "no sharps");
  assert.ok(ns.every((n) => !n.accidental), "all in the signature");
  // A harmonic minor: G# gets an accidental once per bar, then not again in that bar
  const am = perf([...seq(0, 0.5, [69, 71, 72, 74, 76, 77, 80, 81]), ...seq(4, 0.5, [80, 76, 80, 69]), { q: 6, d: 2, p: 69 }, { q: 0, d: 4, p: [45, 52] }, { q: 4, d: 4, p: [40, 52] }]);
  const amx = toMusicXml(am, { key: { fifths: 0, minor: true } });
  assert.equal(amx.transcription.report.key, "A minor");
  const amMelody = [69, 72, 76, 69, 71, 72, 74, 76, 77, 76, 74, 72, 71, 68, 69];
  assert.equal(keyName(estimateKey([...amMelody.map((p) => ({ pitch: p })), { pitch: 45, weight: 4 }, { pitch: 57, weight: 2 }])), "A minor");
  // a tune that rests on the fifth stays in C (device test 2026-12-22)
  assert.equal(keyName(estimateKey([60, 62, 64, 65, 67, 67, 67].map((p, i) => ({ pitch: p, weight: i === 6 ? 2 : 1 })))), "C major");
  const gs = readNotes(amx.xml).notes.filter((n) => n.step === "G");
  assert.deepEqual(gs.map((n) => [n.mi, n.alter, n.accidental]), [[0, 1, "sharp"], [1, 1, "sharp"], [1, 1, null]]);
});

test("pedal: CC 64 down / up become pedal lines under the bass staff, at the snapped beat", () => {
  const rec = perf([...seq(0, 1, [64, 65, 67, 69, 71, 72, 74, 76]), { q: 0, d: 4, p: 48 }, { q: 4, d: 4, p: 43 }], {
    jitter: 10, pedal: [{ q: 0.05, v: 40 }, { q: 0.1, v: 90 }, { q: 0.12, v: 127 }, { q: 1.95, v: 30 }, { q: 2.0, v: 0 }, { q: 2.05, v: 127 }, { q: 7.9, v: 0 }],
  });
  const { xml, transcription } = toMusicXml(rec);
  assert.deepEqual(transcription.pedals, [{ tick: 0, down: true }, { tick: 24, down: false }, { tick: 24, down: true }, { tick: 96, down: false }]);
  assert.deepEqual([...xml.matchAll(/<pedal type="(\w+)" line="yes" sign="no"/g)].map((m) => m[1]), ["start", "stop", "start", "stop"]);
  assert.ok(!toMusicXml(rec, { pedal: false }).xml.includes("<pedal"));
});

test("tempo: estimated when no metronome was given; a player slowing 10 % is followed", () => {
  const notes = [...seq(0, 0.5, [67, 69, 71, 72, 74, 72, 71, 69, 67, 66, 67, 69, 71, 69, 67, 66]), ...seq(8, 1, [67, 71, 74, 79]), ...seq(0, 1, [43, 50, 47, 50, 43, 50, 47, 50, 43, 47, 50, 55])];
  const est = estimateTempo(perf(notes, { bpm: 92, jitter: 15, noMeter: true }).notes);
  assert.ok(Math.abs(est.meter.bpm - 92) / 92 < 0.02, `estimated ${est.meter.bpm}`);
  assert.equal(est.meter.beats, 4);
  const exact = sound(toMusicXml(perf(notes, { bpm: 92 })).xml);
  assert.deepEqual(sound(toMusicXml(perf(notes, { bpm: 92, jitter: 15, noMeter: true })).xml), exact, "estimated tempo, same notes");
  assert.deepEqual(sound(toMusicXml(perf(notes, { bpm: 92, jitter: 15, drift: 0.1 })).xml), exact, "slowing 10 %");
  assert.notDeepEqual(sound(toMusicXml(perf(notes, { bpm: 92, jitter: 15, drift: 0.1 }), { follow: false }).xml), exact, "a fixed grid loses the player");
  // deterministic
  const r = perf(notes, { jitter: 20 });
  assert.equal(toMusicXml(r).xml, toMusicXml(r).xml);
  assert.equal(transcribe(r).report.notes, notes.length);
});

test("a time signature that was chosen is the one written, also played freely", () => {
  const events = Array.from({ length: 40 }, (_, i) => [{ t: 500 + i * 500, msg: Uint8Array.of(0x90, 60 + (i % 7), 90) }, { t: 900 + i * 500, msg: Uint8Array.of(0x80, 60 + (i % 7), 0) }]).flat();
  for (const [beats, beatType] of [[2, 4], [3, 4], [4, 4], [5, 4], [3, 8], [6, 8], [9, 8], [12, 8], [2, 2]]) {
    const { meter } = transcribe(recordingOf(events), { free: true, origin: 500, meter: { bpm: 100, beats, beatType } });
    assert.deepEqual([meter.beats, meter.beatType], [beats, beatType]);
  }
});
