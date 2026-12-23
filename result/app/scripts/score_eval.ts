// How well a performance comes back as a score: every piece of the score library is played by a synthetic player
// (tempo that breathes, chords that spread, uneven touch, pedal, wrong and missing notes, grace notes and trills played
// out), written down again by src/score/musicxml.ts, and compared with the piece.
//
//   node scripts/score_eval.ts [--set tune|eval|all] [--scenario m1,f1] [--piece text] [--rows] [--json out.json]
//                              [--gen] [--tempi] [--seeds n]
//                              [--impl path/to/src/score]   (another version of the transcriber, for before / after)
//
// Pieces in library order: even = tune (constants are chosen on these), odd = eval (numbers that count).
// Repeats are not played out. Tempi are made up (pickTempo). Scenarios: m* = a metronome gave tempo, meter and count-in;
// f* = nothing given (f3 = strong rubato); i10-i60 = metronome, every note off by itself by that many ms; miss, late, again, trip, lag, all = a beginner with the
// metronome; slow, slow20, fast = a player who ignores it. `--gen` plays made pieces (quarters to 16ths and triplets) at
// 60, 80, 100 and 140 instead of the library (even = tune, odd = eval too).
//
// Scores, in % of the played notes that are in the piece (100 = as written), mean over pieces:
//   rhythm  distance to the previous onset right (one factor for the whole piece allowed, e.g. halves for quarters)
//   scale   pieces written in the original note values (that factor is 1)
//   pos     place in the bar right (original note values)
//   bar     F1 of bar lines: onsets that stand on a bar line in both
//   meter   pieces whose bar has the right length
//   dur     written length right (ties joined, same factor)
//   hand    staff right           key  key signature in force right          spell  note name right
//   voice   pairs of notes sounding together on a staff: same / different voice right, length kept
//   orn     F1 of grace notes and ornaments written as such (pieces that have some)
//   place   place in the whole score right, counted from the metronome's bar 1; exact = pieces with every note there
//   bars+- / empty+   bars too many or too few, and bars without a note that had one, in % of the piece's bars
//   rest+ / tie+  visible rests and ties per 100 notes more (+) or fewer (-) than the piece has
import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { zipEntries, zipRead } from "../src/score/mxl.ts";
import { recordingOf, type Meter, type Recording, type TimedMessage } from "../src/score/capture.ts";

// ------------------------------------------------------------------------------------------------ MusicXML reader
export interface TNote {
  /** quarters from the start of the score */
  on: number;
  dur: number;
  midi: number;
  step: string;
  alter: number;
  staff: number;
  voice: string;
  grace: boolean;
  stacc: boolean;
  orn: "" | "trill" | "mordent" | "turn";
}
export interface Truth {
  notes: TNote[];
  /** start of each bar in quarters, and the end */
  bars: number[];
  /** nominal bar length in force at each bar, compound (x/8 in threes) */
  meters: { beats: number; beatType: number }[];
  /** key signature at each bar */
  fifths: number[];
  rests: number;
  ties: number;
}
const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** A two-staff partwise MusicXML file as plain data (a tag scanner: quick, enough for what this app and its library write). */
export function readScore(xml: string): Truth {
  const notes: TNote[] = [], bars: number[] = [], meters: Truth["meters"] = [], fifths: number[] = [];
  let div = 1, fif = 0, rests = 0, ties = 0, start = 0;
  let meter = { beats: 4, beatType: 4 };
  const open = new Map<string, TNote>();
  const val = (s: string, tag: string) => new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`).exec(s)?.[1];
  for (const m of xml.matchAll(/<measure\s[^>]*>([\s\S]*?)<\/measure>/g)) {
    let cur = 0, max = 0, last = 0;
    let first = true;
    for (const e of m[1].matchAll(/<(attributes|note|backup|forward)(?:\s[^>]*)?>([\s\S]*?)<\/\1>/g)) {
      const b = e[2];
      if (e[1] === "attributes") {
        div = Number(val(b, "divisions") ?? div);
        fif = Number(val(b, "fifths") ?? fif);
        const bt = val(b, "beats");
        if (bt) meter = { beats: Number(bt), beatType: Number(val(b, "beat-type")) };
        continue;
      }
      if (first) { bars.push(start); meters.push(meter); fifths.push(fif); first = false; }
      const d = Number(val(b, "duration") ?? 0) / div;
      if (e[1] === "backup") { cur -= d; continue; }
      if (e[1] === "forward") { cur += d; max = Math.max(max, cur); continue; }
      const chord = /<chord\s*\/>/.test(b), grace = /<grace/.test(b);
      const at = chord ? last : cur;
      if (!chord && !grace) { last = cur; cur += d; max = Math.max(max, cur); }
      if (/<rest/.test(b)) { if (!/print-object="no"/.test(e[0].slice(0, 80))) rests++; continue; }
      const step = val(b, "step");
      if (!step) continue;
      const alter = Number(val(b, "alter") ?? 0), staff = Number(val(b, "staff") ?? 1), voice = val(b, "voice") ?? "1";
      const midi = (Number(val(b, "octave")) + 1) * 12 + PC[step] + alter;
      const stop = /<tie type="stop"/.test(b), tie = /<tie type="start"/.test(b);
      if (tie) ties++;
      const k = `${staff}:${midi}`;
      const o = open.get(k);
      if (stop && o && Math.abs(o.on + o.dur - (start + at)) < 1e-3) { o.dur += d; if (!tie) open.delete(k); continue; }
      const n: TNote = {
        on: start + at, dur: d, midi, step, alter, staff, voice, grace, stacc: /<staccat|<spiccato/.test(b),
        orn: /<trill-mark/.test(b) ? "trill" : /<(inverted-)?mordent/.test(b) ? "mordent" : /<(inverted-)?turn/.test(b) ? "turn" : "",
      };
      notes.push(n);
      if (tie) open.set(k, n); else open.delete(k);
    }
    if (first) { bars.push(start); meters.push(meter); fifths.push(fif); }
    start += max;
  }
  bars.push(start);
  return { notes, bars, meters, fifths, rests, ties };
}

// ------------------------------------------------------------------------------------------------ the player
export interface Scenario {
  name: string;
  metronome: boolean;
  /** ms, standard deviations: each note, spread of a chord's notes, slow drift around the beat, left hand against right */
  jitter: number; spread: number; drift: number; hands: number;
  /** tempo: +- of the phrase curve, random walk per bar, last bars slower by */
  phrase: number; walk: number; rit: number;
  /** rubato: each phrase of 2-4 bars starts and ends slow, unlike the one before, and single beats linger or hurry by
   * half this share (0.15: tempo sd 12 % within 32 beats, 15 % from beat to beat; concert pianists 11 % and 17 %) */
  rubato?: number;
  /** held part of the written length: mean, spread */
  touch: number; touchSd: number;
  pedal: boolean;
  wrong: number; miss: number;
  /** wide chords rolled, 30-50 ms a note */
  roll: boolean;
  /** every note by itself off by this much (ms, standard deviation), hands and chords included */
  indep?: number;
  /** the left hand lags by this much (ms), wandering by as much */
  lag?: number;
  /** a steady tempo of the player's own, this many times slower than the metronome */
  slower?: number;
  /** a beat too late somewhere, and so from there on: the score has that beat */
  late?: boolean;
  /** stops: about every six bars the last beat is played again, a beat or two later on the metronome's beat */
  again?: boolean;
  /** stumbles: about every four bars a quarter to half a beat late, caught up within two beats */
  trip?: boolean;
}
const BASE = { roll: false, pedal: false, wrong: 0, miss: 0, touchSd: 0.04 };
const LOOSE = { ...BASE, metronome: true, jitter: 0, spread: 0, drift: 0, hands: 0, phrase: 0, walk: 0, rit: 0, touch: 0.86, touchSd: 0.1 };
export const SCENARIOS: Scenario[] = [
  { ...BASE, name: "m0", metronome: true, jitter: 6, spread: 5, drift: 0, hands: 0, phrase: 0, walk: 0, rit: 0, touch: 0.93 },
  { name: "m1", metronome: true, jitter: 12, spread: 10, drift: 14, hands: 8, phrase: 0, walk: 0, rit: 0, touch: 0.88, touchSd: 0.12, pedal: false, wrong: 0.01, miss: 0.01, roll: false },
  { name: "m2", metronome: true, jitter: 12, spread: 10, drift: 10, hands: 8, phrase: 0.05, walk: 0.01, rit: 0.25, touch: 0.8, touchSd: 0.15, pedal: true, wrong: 0.01, miss: 0.01, roll: true },
  { ...BASE, name: "f0", metronome: false, jitter: 6, spread: 5, drift: 0, hands: 0, phrase: 0, walk: 0, rit: 0, touch: 0.93 },
  { name: "f1", metronome: false, jitter: 12, spread: 10, drift: 5, hands: 8, phrase: 0.05, walk: 0.01, rit: 0.25, touch: 0.85, touchSd: 0.13, pedal: true, wrong: 0.01, miss: 0.01, roll: true },
  { name: "f2", metronome: false, jitter: 15, spread: 12, drift: 8, hands: 10, phrase: 0.14, walk: 0.03, rit: 0.4, touch: 0.8, touchSd: 0.15, pedal: true, wrong: 0.015, miss: 0.015, roll: true },
  // free playing with real rubato: tempo sd about 13 %, the end much slower
  { name: "f3", metronome: false, jitter: 15, spread: 12, drift: 8, hands: 12, phrase: 0, walk: 0.02, rit: 0.6, rubato: 0.15, touch: 0.85, touchSd: 0.15, pedal: true, wrong: 0.015, miss: 0.015, roll: true },
  // every note off by itself, 10-60 ms
  ...[10, 20, 30, 40, 50, 60].map((sd) => ({ ...LOOSE, name: `i${sd}`, indep: sd })),
  // a beginner with the metronome
  { ...LOOSE, name: "miss", indep: 25, miss: 0.05 },
  { ...LOOSE, name: "late", indep: 20, late: true },
  { ...LOOSE, name: "again", indep: 25, again: true },
  { ...LOOSE, name: "trip", indep: 20, trip: true },
  { ...LOOSE, name: "lag", indep: 20, lag: 35 },
  { ...LOOSE, name: "all", indep: 30, lag: 20, miss: 0.03, wrong: 0.03, again: true, trip: true },
  // the metronome runs, the player does not listen
  { ...LOOSE, name: "slow", indep: 15, slower: 1.08 },
  { ...LOOSE, name: "slow20", indep: 15, slower: 1.2 },
  { ...LOOSE, name: "fast", indep: 15, slower: 0.94 },
];

function rng(seed: number) {
  let a = seed >>> 0;
  const u = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const g = () => Math.max(-2.5, Math.min(2.5, Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u())));
  return { u, g };
}
const hash = (s: string) => { let h = 2166136261; for (const c of s) h = Math.imul(h ^ c.charCodeAt(0), 16777619); return h >>> 0; };

/** Quarter-note tempo: the piece's fast notes (15th percentile of onset distances) last 130-260 ms, the beat 45-160. */
export function pickTempo(t: Truth, id: string): number {
  const r = rng(hash(id));
  const on = [...new Set(t.notes.filter((n) => !n.grace).map((n) => n.on))].sort((a, b) => a - b);
  const d = on.slice(1).map((x, i) => x - on[i]).filter((x) => x > 0.02).sort((a, b) => a - b);
  const fast = d[Math.floor(d.length * 0.15)] ?? 0.5;
  const m = t.meters[0];
  const beat = m.beatType === 8 && m.beats % 3 === 0 ? 1.5 : m.beatType === 2 ? 2 : m.beatType === 8 ? 0.5 : 1; // quarters
  let q = (60000 * fast) / (130 + 130 * r.u());
  q = Math.min(160 * beat, Math.max(45 * beat, q));
  return Math.round(Math.min(240, Math.max(40, q)));
}

/** Lengthening of each grid step, as a share: phrase arcs (slow - quick - slow, ends slower than starts) and beats that
 * are leaned on, mean 0. */
function rubatoCurve(r: { u: () => number; g: () => number }, depth: number, barLen: number, n: number, step: number): number[] {
  const out: number[] = [];
  while (out.length < n) {
    const len = Math.max(1, Math.round((barLen * (barLen < 2.5 ? 2 : 1) * (2 + Math.floor(r.u() * 3))) / step));
    const deep = depth * (2.2 + 0.6 * r.g()), top = 0.35 + 0.25 * r.u();
    let lean = 0;
    for (let k = 0; k < len; k++) {
      const x = k / len, far = x < top ? 0.7 * ((top - x) / top) ** 2 : ((x - top) / (1 - top)) ** 2;
      if (k % Math.round(1 / step) === 0) lean = (depth / 2) * r.g();
      out.push(deep * (far - 0.3) + lean);
    }
  }
  return out.slice(0, n);
}

export interface Take { rec: Recording; /** truth note of each recorded note (index), -1 = wrong or extra; ornament notes point at their main note */ of: number[]; main: boolean[]; meter: Meter; /** what was played: the piece, with the beats a late or repeating player put in */ truth: Truth; /** ms at a place of the piece (quarters), where nothing but the beat counts */ beatAt: (q: number) => number }

/** The piece with `by` quarters put in before `from`; `again` = the notes of [from - by, from) once more in them. */
function putIn(t: Truth, from: number, by: number, again: boolean): Truth {
  const moved = t.notes.map((n) => (n.on >= from - 1e-6 ? { ...n, on: n.on + by } : n));
  const more = again ? t.notes.filter((n) => n.on >= from - by - 1e-6 && n.on < from - 1e-6).map((n) => ({ ...n, on: n.on + by })) : [];
  const last = t.bars.length - 2, m = t.meters[last], len = (m.beats * 4) / m.beatType;
  const bars = [...t.bars], meters = [...t.meters], fifths = [...t.fifths];
  const end = bars[bars.length - 1] + by;
  while (bars[bars.length - 1] < end - 1e-6) { bars.push(bars[bars.length - 1] + len); meters.push(m); fifths.push(fifths[last]); }
  return { ...t, notes: [...moved, ...more], bars, meters, fifths };
}

export function play(piece: Truth, id: string, sc: Scenario, seed = 1, tempo?: number): Take {
  const r = rng(hash(id + sc.name + (tempo ?? "")) + seed * 7919);
  let t = piece;
  const bpm = tempo ?? pickTempo(t, id);
  {
    const b0 = t.meters[0], beatQ = b0.beatType === 8 && b0.beats % 3 === 0 ? 1.5 : 4 / b0.beatType, n = t.bars.length - 1;
    if (sc.late) t = putIn(t, t.bars[Math.max(1, Math.floor(n * (0.2 + 0.4 * r.u())))] + beatQ * Math.floor(r.u() * 2), beatQ, false);
    if (sc.again) for (let b = n - 1 - Math.floor(r.u() * 3); b > 0; b -= 5 + Math.floor(r.u() * 3)) t = putIn(t, t.bars[b] + beatQ * Math.floor(r.u() * b0.beats * 0.6), beatQ * (r.u() < 0.7 ? 1 : 2), true);
  }
  const click = 60000 / bpm, q0 = click * (sc.slower ?? 1);
  const end = t.bars[t.bars.length - 1];
  const barLen = (t.meters[0].beats * 4) / t.meters[0].beatType;
  // tempo curve on a grid of 1/4 quarters
  const step = 0.25, N = Math.ceil(end / step) + 40;
  const time = new Float64Array(N + 1);
  let walk = 0;
  const phraseLen = barLen * (barLen < 2.5 ? 8 : 4), ph = r.u() * Math.PI * 2;
  const bend = sc.rubato ? rubatoCurve(r, sc.rubato, barLen, N, step) : null;
  for (let i = 0; i < N; i++) {
    const q = i * step;
    if (Math.abs(q / barLen - Math.round(q / barLen)) < 1e-6) walk = 0.92 * walk + sc.walk * r.g();
    const left = (end - q) / barLen;
    const k = 1 + sc.phrase * Math.sin((2 * Math.PI * q) / phraseLen + ph) + walk + (bend ? bend[i] : 0) + (left < 2 ? sc.rit * ((2 - left) / 2) ** 2 : 0);
    time[i + 1] = time[i] + q0 * step * k;
  }
  const at = (q: number) => { const x = Math.max(0, q) / step, i = Math.min(N - 1, Math.floor(x)); return time[i] + (x - i) * (time[i + 1] - time[i]) + Math.min(0, q) * q0; };
  const offset = t.bars.length > 2 && t.bars[1] - t.bars[0] < barLen - 1e-6 ? barLen - (t.bars[1] - t.bars[0]) : 0; // pickup
  const lead = sc.metronome ? barLen * click : 700 + 900 * r.u();

  // slow drift, one value per quarter
  const drift: number[] = [];
  for (let i = 0, d = 0; i <= end + 2; i++) { d = 0.8 * d + 0.6 * sc.drift * r.g(); drift.push(d); }

  // stumbles: ms late from the start of a stumble, gone two beats on
  const trips: { q: number; late: number }[] = [];
  if (sc.trip) for (let q = barLen * (1 + 2 * r.u()); q < end; q += barLen * (3 + 2 * r.u())) trips.push({ q: Math.round(q * 2) / 2, late: (0.25 + 0.25 * r.u()) * q0 });
  const tripAt = (q: number) => trips.reduce((s, x) => s + (q >= x.q - 1e-6 && q < x.q + 2 ? x.late * (1 - (q - x.q) / 2) : 0), 0);
  const own = () => (sc.indep ?? 0) * Math.sqrt(-2 * Math.log(1 - r.u())) * Math.cos(2 * Math.PI * r.u());
  let lagW = 0;

  interface P { on: number; off: number; midi: number; vel: number; of: number; main: boolean; staff: number }
  const out: P[] = [];
  // one sounding note per key and time
  const seen = new Map<string, number>();
  const chords = new Map<string, number[]>();
  const graces = new Map<string, number[]>(); // main position -> grace notes in order
  t.notes.forEach((n, i) => {
    if (n.grace) { const k = `${n.on.toFixed(4)}:${n.staff}`; (graces.get(k) ?? graces.set(k, []).get(k)!).push(i); return; }
    const k = `${n.on.toFixed(4)}:${n.midi}`;
    const p = seen.get(k);
    if (p !== undefined) {
      if (t.notes[p].dur >= n.dur) return;
      const c = chords.get(`${n.on.toFixed(4)}:${t.notes[p].staff}`)!;
      c.splice(c.indexOf(p), 1);
    }
    seen.set(k, i);
    const ck = `${n.on.toFixed(4)}:${n.staff}`;
    (chords.get(ck) ?? chords.set(ck, []).get(ck)!).push(i);
  });
  const touch = sc.touch + 0.05 * r.g() * (sc.touchSd > 0.05 ? 1 : 0);
  // Downbeats are only sometimes and only a little louder. A steady accent would hand the answer to anything that
  // looks for bar lines, which real playing does not do.
  const loud = 5 * r.u();
  const accent = (q: number) => (q - t.bars[barAt(t, q)] < 1e-6 ? loud * r.u() : 0);
  for (const [ck, idx] of chords) {
    if (!idx.length) continue; // its notes are in the other hand too
    const q = t.notes[idx[0]].on, staff = t.notes[idx[0]].staff;
    idx.sort((a, b) => t.notes[a].midi - t.notes[b].midi);
    const base = lead + at(q) + (drift[Math.floor(q)] ?? 0) + (staff === 2 ? sc.hands * (0.5 + 0.5 * r.g()) : 0) +
      tripAt(q) + (sc.lag && staff === 2 ? sc.lag + (lagW = 0.8 * lagW + 0.6 * sc.lag * r.g()) : 0);
    const wide = t.notes[idx[idx.length - 1]].midi - t.notes[idx[0]].midi > 16 || (idx.length >= 4 && r.u() < 0.1);
    const roll = sc.roll && wide && idx.length >= 3 ? 30 + 20 * r.u() : 0;
    const held = Math.max(0.3, touch + sc.touchSd * r.g());
    const vel0 = 62 + 8 * Math.sin(q / 7) + accent(q) + (staff === 1 ? 6 : 0);
    const g = graces.get(ck) ?? [];
    let gt = base;
    const glen = 55 + 35 * r.u();
    const rests = g.slice().reverse();
    for (const gi of rests) {
      const len = Math.min(glen, 0.3 * q0);
      gt -= len;
      out.push({ on: gt + r.g() * sc.jitter * 0.4, off: gt + len * 1.05, midi: t.notes[gi].midi, vel: vel0 - 8, of: gi, main: true, staff });
    }
    idx.forEach((ni, k) => {
      const n = t.notes[ni];
      if (r.u() < sc.miss) return;
      const on = base + r.g() * sc.jitter * 0.6 + (idx.length > 1 ? r.g() * sc.spread : 0) + roll * k + (sc.indep ? own() : 0);
      const len = at(q + n.dur) - at(q);
      const h = n.stacc ? 0.42 + 0.06 * r.g() : held + 0.03 * r.g();
      const off = Math.max(on + 30, on + len * h);
      const vel = Math.round(Math.max(12, Math.min(120, vel0 + 6 * r.g())));
      const up = diatonicUp(n.midi, t.fifths[barAt(t, q)]);
      const speed = 1000 / (9.5 + 3.5 * r.u());
      if (n.orn === "trill" && len > speed * 4) {
        const cnt = Math.floor((len * 0.8) / speed / 2) * 2 + 1;
        for (let j = 0; j < cnt; j++) {
          const o = on + j * speed + (j ? r.g() * 5 : 0);
          out.push({ on: o, off: j === cnt - 1 ? Math.max(o + 40, off) : o + speed * 0.9, midi: j % 2 ? up : n.midi, vel, of: ni, main: j === 0, staff });
        }
      } else if (n.orn && len > 170) {
        const s = Math.min(70, len / 5), pat = n.orn === "turn" ? [up, n.midi, n.midi - (up - n.midi === 1 ? 2 : 1), n.midi] : [n.midi, up, n.midi];
        pat.forEach((m, j) => out.push({ on: on + j * s, off: j === pat.length - 1 ? Math.max(on + (j + 1) * s, off) : on + (j + 0.95) * s, midi: m, vel, of: ni, main: j === 0, staff }));
      } else if (r.u() < sc.wrong) out.push({ on, off, midi: n.midi + (r.u() < 0.5 ? 1 : -1), vel, of: -1, main: false, staff });
      else out.push({ on, off, midi: n.midi, vel, of: ni, main: true, staff });
    });
  }
  out.sort((a, b) => a.on - b.on || a.midi - b.midi);
  // a key has to come up before it is struck again
  const lastOf = new Map<number, P>();
  const keep: P[] = [];
  for (const p of out) {
    const l = lastOf.get(p.midi);
    if (l) {
      if (p.on - l.on < 25) continue;
      l.off = Math.min(l.off, p.on - 8);
    }
    lastOf.set(p.midi, p);
    keep.push(p);
  }
  const ev: TimedMessage[] = [];
  for (const p of keep) ev.push({ t: p.on, msg: Uint8Array.of(0x90, p.midi, p.vel) }, { t: Math.max(p.off, p.on + 10), msg: Uint8Array.of(0x80, p.midi, 0) });
  if (sc.pedal) {
    for (let b = 0; b + 1 < t.bars.length; b++) {
      const len = t.bars[b + 1] - t.bars[b], n = len >= 3.9 ? 2 : 1;
      for (let k = 0; k < n; k++) {
        const s = t.bars[b] + (k * len) / n, e = s + len / n;
        ev.push({ t: lead + at(s) + 60 + 25 * r.u(), msg: Uint8Array.of(0xb0, 64, 100) }, { t: lead + at(e) + 10 * r.g(), msg: Uint8Array.of(0xb0, 64, 0) });
      }
    }
  }
  const m = t.meters[Math.min(1, t.meters.length - 1)];
  const meter: Meter = { bpm, beats: m.beats, beatType: m.beatType };
  const rec = recordingOf(ev, sc.metronome ? { meter, countIn: lead + (offset ? (barLen - offset) * click : 0) } : {});
  const by = new Map(keep.map((p) => [`${p.midi}@${p.on}`, p]));
  const src = rec.notes.map((n) => by.get(`${n.pitch}@${n.on}`));
  return { rec, of: src.map((p) => p?.of ?? -1), main: src.map((p) => p?.main ?? false), meter, truth: t, beatAt: (q) => lead + at(q) + (drift[Math.max(0, Math.floor(q))] ?? 0) + tripAt(q) };
}

function diatonicUp(midi: number, fifths: number): number {
  const tonic = (((fifths * 7) % 12) + 12) % 12, scale = [0, 2, 4, 5, 7, 9, 11];
  return scale.includes((midi + 1 - tonic + 144) % 12) ? midi + 1 : midi + 2;
}
function barAt(t: { bars: number[] }, q: number): number {
  let lo = 0, hi = t.bars.length - 2;
  while (lo < hi) { const m = (lo + hi + 1) >> 1; if (t.bars[m] <= q + 1e-6) lo = m; else hi = m - 1; }
  return lo;
}

// ------------------------------------------------------------------------------------------------ comparing
export interface Placed { /** index in rec.notes */ note: number; /** quarters from the start of the written score */ on: number; staff: number; midi: number }
export type Scores = Record<string, number>;

/** `placed` = where each recorded note went (undefined = written as part of an ornament, or lost). */
export function compare(take: Take, xml: string, placed: Placed[]): Scores {
  const t = take.truth;
  const got = readScore(xml);
  const key = (on: number, midi: number, staff: number) => `${Math.round(on * 96)}|${midi}|${staff}`;
  const byKey = new Map<string, TNote>();
  for (const n of got.notes) if (!n.grace) byKey.set(key(n.on, n.midi, n.staff), n);
  interface Pair { a: TNote; b: TNote }
  const pairs: Pair[] = [];
  const used = new Set<number>();
  let lost = 0, total = 0;
  const where = new Map(placed.map((p) => [p.note, p]));
  take.of.forEach((ti, i) => {
    if (ti < 0 || !take.main[i] || t.notes[ti].grace) return;
    total++;
    const p = where.get(i);
    const b = p && byKey.get(key(p.on, p.midi, p.staff));
    if (!b) { lost++; return; }
    if (used.has(ti)) return;
    used.add(ti);
    pairs.push({ a: t.notes[ti], b });
  });
  pairs.sort((x, y) => x.a.on - y.a.on || x.a.midi - y.a.midi);
  // rhythm: distance to the previous onset, one factor for the piece
  const F = [0.25, 1 / 3, 0.5, 2 / 3, 0.75, 1, 4 / 3, 1.5, 2, 3, 4];
  let bestF = 1, bestR = -1;
  for (const f of F) {
    let ok = 0, j = -1;
    for (let i = 0; i < pairs.length; i++) {
      // previous onset group: the latest pair with an earlier written onset
      if (i && pairs[i].a.on > pairs[i - 1].a.on + 1e-6) j = i - 1;
      const da = j < 0 ? 0 : pairs[i].a.on - pairs[j].a.on, db = j < 0 ? 0 : pairs[i].b.on - pairs[j].b.on;
      if (j < 0 ? Math.abs(pairs[i].b.on - pairs[0].b.on) < 1e-3 : Math.abs(db - f * da) < 0.02) ok++;
    }
    if (ok > bestR + (f === 1 ? -1 : 0)) { bestR = ok; bestF = f; }
  }
  const n = Math.max(1, total);
  const f = bestF;
  let pos = 0, dur = 0, hand = 0, spell = 0, keyOk = 0, on1 = 0, on2 = 0, both = 0, place = 0;
  /** where bar 1 starts */
  const one = (s: Truth) => (s.bars.length > 2 && s.bars[1] - s.bars[0] < (s.meters[0].beats * 4) / s.meters[0].beatType - 1e-6 ? s.bars[1] : 0);
  // bar positions are read from the end of the bar for pickups
  const barPos = (s: Truth, q: number) => {
    const b = barAt(s, q), m = s.meters[b], full = (m.beats * 4) / m.beatType, len = s.bars[b + 1] - s.bars[b];
    return b === 0 && len < full - 1e-6 ? q - s.bars[b] + full - len : q - s.bars[b];
  };
  for (const { a, b } of pairs) {
    const pa = barPos(t, a.on), pb = barPos(got, b.on);
    if (f === 1 && Math.abs(pa - pb) < 0.02) pos++;
    if (Math.abs(b.dur - a.dur * f) < 0.02) dur++;
    if (a.staff === b.staff) hand++;
    if (a.step === b.step && a.alter === b.alter) spell++;
    if (t.fifths[barAt(t, a.on)] === got.fifths[barAt(got, b.on)]) keyOk++;
    const x = pa < 1e-3, y = pb < 1e-3;
    if (x) on1++;
    if (y) on2++;
    if (x && y) both++;
    if (Math.abs(b.on - one(got) - a.on + one(t)) < 0.02) place++;
  }
  const barsOf = (s: Truth) => {
    const has = new Set(s.notes.filter((x) => !x.grace).map((x) => barAt(s, x.on))), k = Math.max(0, ...has) + 1;
    return { n: k, empty: k - has.size };
  };
  const bt = barsOf(t), bg = barsOf(got);
  // voices: pairs sounding together on a staff
  let vp = 0, vok = 0;
  for (let i = 0; i < pairs.length; i++) {
    const p = pairs[i];
    for (let j = i + 1; j < pairs.length && pairs[j].a.on < p.a.on + p.a.dur - 1e-3; j++) {
      const q = pairs[j];
      if (q.a.staff !== p.a.staff) continue;
      vp++;
      const same = p.a.voice === q.a.voice, gsame = p.b.voice === q.b.voice && p.b.staff === q.b.staff;
      const overlap = q.b.on < p.b.on + p.b.dur - 1e-3;
      if (p.b.staff === q.b.staff && overlap && same === gsame) vok++;
    }
  }
  // ornaments: grace notes and marks, matched by pitch near the main note
  const oa = t.notes.filter((x) => x.grace || x.orn), ob = got.notes.filter((x) => x.grace || x.orn);
  let orn = NaN;
  if (oa.length >= 3) {
    // where the note at that place of the piece was written (grace notes have the place of their main note)
    const placeOf = new Map(pairs.map((p) => [`${Math.round(p.a.on * 96)}|${p.a.staff}`, p.b.on]));
    const left = new Set(ob);
    let hit = 0;
    for (const x of oa) {
      const w = placeOf.get(`${Math.round(x.on * 96)}|${x.staff}`);
      if (w === undefined) continue;
      for (const y of left) if (y.midi === x.midi && Math.abs(y.on - w) < 0.51 && !!y.grace === !!x.grace) { left.delete(y); hit++; break; }
    }
    orn = (100 * 2 * hit) / (oa.length + ob.length);
  }
  const p100 = (x: number) => (100 * x) / n;
  const nt = Math.max(1, t.notes.length), ng = Math.max(1, got.notes.length);
  const m = t.meters[Math.min(1, t.meters.length - 1)], gm = got.meters[Math.min(1, got.meters.length - 1)];
  return {
    rhythm: p100(bestR), scale: f === 1 ? 100 : 0, pos: p100(pos), bar: on1 + on2 ? (200 * both) / (on1 + on2) : 100,
    meter: Math.abs((m.beats * 4) / m.beatType - (gm.beats * 4) / gm.beatType) < 1e-6 ? 100 : 0,
    dur: p100(dur), hand: p100(hand), key: p100(keyOk), spell: p100(spell), voice: vp ? (100 * vok) / vp : NaN, orn,
    "rest+": (100 * got.rests) / ng - (100 * t.rests) / nt, "tie+": (100 * got.ties) / ng - (100 * t.ties) / nt, lost: p100(lost),
    place: p100(place), exact: place === total ? 100 : 0, "bars+-": (100 * Math.abs(bg.n - bt.n)) / bt.n, "empty+": (100 * (bg.empty - bt.empty)) / bt.n,
  };
}

// ------------------------------------------------------------------------------------------------ running
export interface Piece { id: string; truth: Truth; difficulty: number }
export async function library(): Promise<Piece[]> {
  const root = join(import.meta.dirname, "..");
  const idx = JSON.parse(readFileSync(join(root, "score-library/index.json"), "utf8")).pieces as { id: string; file: string; difficulty: number }[];
  const out: Piece[] = [];
  for (const p of idx.filter((x) => x.file.endsWith(".mxl"))) {
    const buf = new Uint8Array(readFileSync(join(root, p.file)));
    const e = zipEntries(buf).find((x) => /\.(musicxml|xml)$/i.test(x.name) && !x.name.startsWith("META-INF"))!;
    out.push({ id: p.id.replace(/^mutopia-/, ""), truth: readScore(new TextDecoder().decode(await zipRead(buf, e))), difficulty: p.difficulty });
  }
  return out;
}

/** Pieces of our own making: two hands, 8-16 bars, k % 4 = quarters and halves / eighths too / 16ths too / triplets too. */
export function madePiece(k: number): Piece {
  const r = rng(hash(`made ${k}`)), level = k % 4;
  const beats = k % 3 === 2 ? 3 : 4, fifths = [0, 1, -1, 2, -2, 3][Math.floor(r.u() * 6)], nBars = level < 2 ? 8 : 16;
  const tonic = (((fifths * 7) % 12) + 12) % 12, steps = [0, 2, 4, 5, 7, 9, 11];
  const LET = "CDEFGAB", F = "FCGDAEB";
  const letterOf = (d: number) => { // scale degree (0 = tonic near C4) -> spelled note
    const oct = Math.floor(d / 7), s = d - oct * 7, midi = 60 + tonic + steps[s] + 12 * oct;
    for (const step of LET) {
      const i = F.indexOf(step), alter = fifths > i ? 1 : fifths < 0 && 6 - i < -fifths ? -1 : 0;
      if ((((PC[step] + alter - midi) % 12) + 12) % 12 === 0) return { midi, step, alter };
    }
    throw new Error("not in the key");
  };
  const notes: TNote[] = [];
  const add = (on: number, dur: number, d: number, staff: number) => notes.push({ on, dur, ...letterOf(d), staff, voice: String(staff * 4 - 3), grace: false, stacc: false, orn: "" });
  const FIG: number[][][] = [[[1], [1], [2]], [[1], [0.5, 0.5], [0.5, 0.5], [2], [1.5, 0.5]], [[1], [0.5, 0.5], [0.25, 0.25, 0.25, 0.25], [0.5, 0.25, 0.25], [0.75, 0.25]], [[1], [0.5, 0.5], [1 / 3, 1 / 3, 1 / 3], [1 / 3, 1 / 3, 1 / 3], [0.25, 0.25, 0.25, 0.25]]];
  let d = 7;
  for (let b = 0; b < nBars; b++) {
    const t0 = b * beats;
    const harm = b === nBars - 1 ? 0 : [0, 3, 4, 5][Math.floor(r.u() * 4)];
    if (b === nBars - 1) add(t0, beats, 7, 1);
    else for (let q = 0; q < beats - 1e-6; ) {
      let fig = FIG[level][Math.floor(r.u() * FIG[level].length)];
      const len = fig.reduce((x, y) => x + y, 0);
      if (q + len > beats + 1e-6) fig = [1];
      for (const x of fig) {
        d = Math.max(4, Math.min(16, d + [-2, -1, -1, 1, 1, 2][Math.floor(r.u() * 6)]));
        add(t0 + q, x, d, 1);
        q += x;
      }
      q = Math.round(q * 12) / 12;
    }
    const base = harm - 7 - (harm > 3 ? 7 : 0), left = Math.floor(r.u() * 3);
    if (b === nBars - 1 || left === 0) { add(t0, beats, base, 2); add(t0, beats, base + 4, 2); }
    else for (let q = 0; q < beats; q += left === 1 && beats === 4 ? 2 : 1) add(t0 + q, left === 1 && beats === 4 ? 2 : 1, base + [0, 4, 2, 4][q % 4], 2);
  }
  const bars = Array.from({ length: nBars + 1 }, (_, b) => b * beats);
  return { id: `made${String(k).padStart(2, "0")}`, difficulty: level < 2 ? 1 : 3, truth: { notes, bars, meters: bars.slice(1).map(() => ({ beats, beatType: 4 })), fifths: bars.slice(1).map(() => fifths), rests: 0, ties: 0 } };
}
const TEMPI = [60, 80, 100, 140];

export const COLS = ["rhythm", "scale", "pos", "bar", "meter", "dur", "hand", "key", "spell", "voice", "orn", "rest+", "tie+", "lost", "place", "exact", "bars+-", "empty+"];
export const mean = (rows: Scores[], k: string) => { const v = rows.map((r) => r[k]).filter((x) => !Number.isNaN(x)); return v.length ? v.reduce((a, b) => a + b, 0) / v.length : NaN; };
export const fmt = (label: string, s: Scores) => label.padEnd(28) + COLS.map((c) => (Number.isNaN(s[c]) ? "-" : s[c].toFixed(1)).padStart(8)).join("");

async function main(argv: string[]) {
  const arg = (n: string) => { const i = argv.indexOf(`--${n}`); return i < 0 ? undefined : argv[i + 1]; };
  const impl = resolve(arg("impl") ?? join(import.meta.dirname, "../src/score"));
  const { toMusicXml } = (await import(pathToFileURL(join(impl, "musicxml.ts")).href)) as typeof import("../src/score/musicxml.ts");
  const set = arg("set") ?? "all", only = arg("piece"), scs = arg("scenario")?.split(",");
  const made = argv.includes("--gen"), seeds = Number(arg("seeds") ?? 1);
  const pieces = (made ? Array.from({ length: 24 }, (_, k) => madePiece(k)) : await library()).filter((p, i) => (set === "all" || (i % 2 === 0) === (set === "tune")) && (!only || p.id.includes(only)));
  const all: Record<string, Record<string, Scores>> = {};
  console.log("".padEnd(28) + COLS.map((c) => c.padStart(8)).join(""));
  for (const sc of SCENARIOS) {
    if (scs && !scs.includes(sc.name)) continue;
    const rows: Scores[] = [], easy: Scores[] = [];
    let ms = 0;
    all[sc.name] = {};
    const byTempo = new Map<number, Scores[]>();
    for (const p of pieces) for (const bpm of made ? TEMPI : [undefined]) for (let seed = 1; seed <= seeds; seed++) {
      const take = play(p.truth, p.id, sc, seed, bpm);
      const t0 = performance.now();
      const { xml, transcription: tr } = toMusicXml(take.rec);
      ms += performance.now() - t0;
      const s = compare(take, xml, (tr.placed ?? []).map((x) => ({ note: x.note, on: (x.tick + tr.pickup) / 12, staff: x.staff + 1, midi: take.rec.notes[x.note].pitch })));
      rows.push(s);
      if (p.difficulty <= 2) easy.push(s);
      if (bpm) (byTempo.get(bpm) ?? byTempo.set(bpm, []).get(bpm)!).push(s);
      all[sc.name][`${p.id}${bpm ? `@${bpm}` : ""}${seed > 1 ? `#${seed}` : ""}`] = s;
      if (argv.includes("--rows")) console.log(fmt(`${sc.name} ${p.id} ${bpm ?? tr.report.meter}`, s));
    }
    const avg = (r: Scores[]) => Object.fromEntries(COLS.map((c) => [c, mean(r, c)]));
    console.log(fmt(`${sc.name} (${rows.length}, ${Math.round(ms)} ms)`, avg(rows)));
    if (easy.length && easy.length < rows.length) console.log(fmt(`${sc.name} easy (${easy.length})`, avg(easy)));
    if (argv.includes("--tempi")) for (const [bpm, v] of byTempo) console.log(fmt(`${sc.name} at ${bpm} (${v.length})`, avg(v)));
  }
  const out = arg("json");
  if (out) writeFileSync(out, JSON.stringify(all));
}
if (process.argv[1] && import.meta.filename === resolve(process.argv[1])) await main(process.argv.slice(2));
