// A song file as the transcriber's record (src/score/songrec.ts): a synthetic recorder song (SMF → smfToKso → KSO, and
// the piano-style SMF of that KSO with its empty lead bar) laid on its own grid - tempo and time signature from the
// song, bar 1 at the first bar with a note, no tempo following - and an SMF without a time signature left to the
// transcriber's tempo estimate. Notes, pedal marks and drums. Synthetic data only.
import { test } from "node:test";
import assert from "node:assert/strict";
import { soundingNotes } from "./_mxlnotes.ts";
import { buildSmf, note, sig, tempo } from "./fixtures/kso_cases.ts";

const { smfToKso, ksoToSmf, parseKso } = await import("../src/protocol/kso.ts");
const { smfToSong, ksoToSong, songFileToScore } = await import("../src/score/songrec.ts");
const { toMusicXml } = await import("../src/score/musicxml.ts");

type Ev = [number, ...number[]];
const Q = 96; // ticks per quarter (the recorder's)
/** A player against the metronome: each onset off by a few ticks (deterministic), released a little early. */
const human = [3, -4, 2, -2, 5, -3, 1, -5, 4, 0, -1, 3];
/** 3/4: right hand (ch 0) quarter, two eighths, quarter per bar; left hand (ch 1) a dotted half per bar; the damper down
 *  after each bar line and up just before the next. */
function song(o: { bars?: number; startBar?: number; tempoChange?: boolean; sig?: boolean; drums?: boolean } = {}): Uint8Array {
  const bars = o.bars ?? 4, bar = 3 * Q, at0 = (o.startBar ?? 0) * bar;
  const ev: Ev[] = [tempo(0, 90)];
  if (o.sig ?? true) ev.push(sig(0, 3, 4));
  if (o.tempoChange) ev.push(tempo(at0 + 2 * bar, 60));
  let k = 0;
  const h = () => human[k++ % human.length];
  const rh = [72, 74, 76, 79];
  for (let b = 0; b < bars; b++) {
    const s = at0 + b * bar;
    const p = rh[b % rh.length];
    ev.push(...note(0, s + h(), Q - 10, p), ...note(0, s + Q + h(), Q / 2 - 6, p + 2), ...note(0, s + 1.5 * Q + h(), Q / 2 - 6, p + 4), ...note(0, s + 2 * Q + h(), Q - 10, p));
    ev.push(...note(1, s + h(), 3 * Q - 12, 48));
    ev.push([s + 8, 0xb1, 64, 127], [s + bar - 6, 0xb1, 64, 0]);
    if (o.drums) ev.push(...note(9, s, 20, 42));
  }
  return buildSmf(0, Q, [ev]);
}
/** What the score should say: [quarter, midi, staff, quarters] */
function expected(bars = 4): number[][] {
  const out: number[][] = [];
  const rh = [72, 74, 76, 79];
  for (let b = 0; b < bars; b++) {
    const s = 3 * b, p = rh[b % rh.length];
    out.push([s, p, 1, 1], [s + 1, p + 2, 1, 0.5], [s + 1.5, p + 4, 1, 0.5], [s + 2, p, 1, 1], [s, 48, 2, 3]);
  }
  return out.sort((a, b) => a[0] - b[0] || a[2] - b[2] || a[1] - b[1]);
}
const sound = (xml: string) => soundingNotes(xml).map((n) => [n.t, n.midi, n.staff, n.dur]).sort((a, b) => a[0] - b[0] || a[2] - b[2] || a[1] - b[1]);
const pedals = (xml: string) => (xml.match(/<pedal type="(start|stop|change)"/g) ?? []).length;

test("KSO recorder song → record on the song's grid: 3/4, ♩=90, bar 1 at tick 0, no tempo following", () => {
  const kso = smfToKso(song(), { name: "Waltz" }).kso;
  const s = ksoToSong(kso);
  assert.equal(s.grid, true);
  assert.equal(s.name, "Waltz");
  assert.deepEqual(s.rec.meter, { bpm: 90, beats: 3, beatType: 4 });
  assert.equal(s.opts.follow, false);
  assert.equal(s.opts.origin, 0);
  assert.equal(s.rec.notes.length, 4 * 5);
  // pedal events kept (CC 64), on the second part's channel
  assert.equal(s.rec.pedals.filter((p) => p.cc === 64).length, 8);
  const { xml, transcription: tr } = toMusicXml(s.rec, { title: "t", ...s.opts });
  assert.equal(tr.report.tempoEstimated, false);
  assert.equal(tr.report.meter, "3/4");
  assert.deepEqual(sound(xml), expected());
  assert.ok(pedals(xml) >= 4, "damper marks");
});

test("the piano's SMF of that song (one empty lead bar) and silent bars before the playing: bar 1 = the first bar with a note", () => {
  const kso = smfToKso(song({ startBar: 2 })).kso;
  const smf = ksoToSmf(kso); // leadBar: as the piano's own "save as SMF"
  const s = smfToSong(smf);
  assert.equal(s.grid, true);
  assert.equal(s.opts.origin, 3 * 2000); // lead bar + 2 silent bars of 3/4 at ♩=90 (2 s each)
  const { xml } = toMusicXml(s.rec, s.opts);
  assert.deepEqual(sound(xml), expected());
  assert.equal(s.smf, smf, "MIDI save keeps the song's own file");
});

test("a tempo change inside the song does not move the notes off the grid", () => {
  const s = ksoToSong(smfToKso(song({ tempoChange: true })).kso);
  assert.equal(s.rec.meter!.bpm, 90);
  const { xml } = toMusicXml(s.rec, s.opts);
  assert.deepEqual(sound(xml), expected());
});

test("SMF without a time signature: real time from the tempo map, tempo and meter left to the transcriber; drums left out", () => {
  const s = smfToSong(song({ sig: false, drums: true }));
  assert.equal(s.grid, false);
  assert.equal(s.rec.meter, undefined);
  assert.deepEqual(s.opts, {});
  assert.equal(s.rec.notes.length, 4 * 5, "channel 10 notes are not in the score");
  assert.ok(Math.abs(s.rec.notes[0].on - 3 * (60000 / 90 / Q)) < 0.01, "ms from the tempo map");
  const { transcription: tr } = toMusicXml(s.rec, s.opts);
  assert.equal(tr.report.tempoEstimated, true);
  // the grid can also be refused for a song that has one
  assert.equal(smfToSong(song(), { grid: false }).grid, false);
});

test("songFileToScore picks the reader by the file name", () => {
  const smf = song();
  const kso = smfToKso(smf).kso;
  assert.equal(songFileToScore("a.KSO", kso).rec.notes.length, 20);
  assert.equal(songFileToScore("a.mid", smf).rec.notes.length, 20);
  assert.throws(() => songFileToScore("a.mid", Uint8Array.of(1, 2, 3)));
});

/** 4/4 at ♩=120, 24 notes: eighths filling three bars, bar `at` first; the file runs on to `bars` bars. */
function eighths(at: number, bars: number, first = 0): Uint8Array {
  const ev: Ev[] = [tempo(0, 120), sig(0, 4, 4)];
  for (let i = 0; i < 24; i++) ev.push(...note(0, at * 4 * Q + (i * Q) / 2 + (i ? 0 : first), 40, 60 + ((i * 5) % 12)));
  ev.push([bars * 4 * Q, 0xb0, 64, 0]);
  return buildSmf(0, Q, [ev]);
}
const barCount = (xml: string) => new Set([...xml.matchAll(/<measure number="(\d+)"/g)].map((m) => m[1])).size;

test("a song the piano counts as 4 bars with one silent bar, before or after the playing, is 3 bars with all 24 notes", () => {
  for (const at of [0, 1]) {
    const kso = smfToKso(eighths(at, 4)).kso;
    assert.equal(parseKso(kso).bars, 4);
    const s = ksoToSong(kso);
    assert.equal(s.rec.notes.length, 24);
    const { xml } = toMusicXml(s.rec, s.opts);
    assert.equal(barCount(xml), 3);
    const got = sound(xml);
    assert.equal(got.length, 24);
    assert.deepEqual(got.map((n) => [n[0], n[1]]), Array.from({ length: 24 }, (_, i) => [i / 2, 60 + ((i * 5) % 12)]));
  }
});

test("a first note struck just before the bar line opens that bar, not a bar of rests", () => {
  const s = ksoToSong(smfToKso(eighths(1, 4, -5)).kso);
  assert.equal(s.opts.origin, 2000);
  const { xml } = toMusicXml(s.rec, s.opts);
  assert.equal(barCount(xml), 3);
  assert.equal(sound(xml).length, 24);
  assert.equal(sound(xml)[0][0], 0);
  // an upbeat of a 16th is an upbeat
  assert.equal(ksoToSong(smfToKso(eighths(1, 4, -24)).kso).opts.origin, 0);
});

test("the same key in both parts: each part's note keeps its own length", () => {
  const smf = buildSmf(0, Q, [[tempo(0, 120), sig(0, 4, 4), ...note(0, 0, 90, 60), ...note(2, 0, 380, 60), ...note(0, Q, 90, 64), ...note(2, 2 * Q, 90, 64), ...note(0, 2 * Q + 30, 90, 64)] as Ev[]]);
  const s = smfToSong(smf);
  assert.equal(s.rec.notes.length, 5);
  const ms = (t: number) => (t * 500) / Q;
  assert.deepEqual(s.rec.notes.map((n) => [n.pitch, n.ch, Math.round(n.off - n.on)]), [[60, 0, 90], [60, 2, 380], [64, 0, 90], [64, 2, 90], [64, 0, 90]].map(([p, c, d]) => [p, c, Math.round(ms(d))]));
});

test("a song whose playing ignores its tempo (metronome off) is left to the tempo estimate; one that keeps to it is not", () => {
  // eighths at 97.3 bpm in a song that says 120
  const at = (i: number) => Math.round((i * Q * 120) / 97.3 / 2) + human[i % human.length];
  const loose: Ev[] = [tempo(0, 120), sig(0, 4, 4)], tight: Ev[] = [...loose];
  for (let i = 0; i < 64; i++) {
    loose.push(...note(0, 10 + at(i), 40, 60 + ((i * 5) % 12)));
    tight.push(...note(0, 10 + (i * Q) / 2 + human[i % human.length], 40, 60 + ((i * 5) % 12)));
  }
  const s = smfToSong(buildSmf(0, Q, [loose]));
  assert.equal(s.grid, false);
  assert.deepEqual(s.opts, {});
  const { transcription: tr } = toMusicXml(s.rec, s.opts);
  assert.equal(tr.report.tempoEstimated, true);
  assert.ok([97.3 / 2, 97.3, 97.3 * 2].some((b) => Math.abs(tr.report.bpm - b) < b * 0.02), String(tr.report.bpm));
  assert.equal(smfToSong(buildSmf(0, Q, [loose]), { grid: true }).grid, true, "asked for");
  assert.equal(smfToSong(buildSmf(0, Q, [tight])).grid, true);
});
