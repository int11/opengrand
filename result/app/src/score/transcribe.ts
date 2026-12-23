// A recording (capture.ts) turned into notation data: beats, quantized notes on two staves, key, pedal marks.
// Pure and deterministic; musicxml.ts writes the result. Time unit after quantizing = a tick, DIV per quarter note;
// tick 0 = beat 1 of bar 1 (the end of the count-in), a pickup has negative ticks.
//
// Steps:
//  1. ornaments (ornaments.ts): trills, mordents, turns and grace notes become a sign on their main note.
//  2. chords: onsets within chordMs of a group's first onset are one onset (their mean); a rolled chord is one onset too.
//  3. beats (beats.ts): trackBeats follows the player from the given tempo and bar 1, or findMeter looks for beat and
//     bar. With a fixed `grid`: followTempo and chooseGrid.
//  4. hands: beam search over the onsets in time order; at each one the chord is cut at one pitch (upper part right
//     hand, lower part left - hands do not cross inside one chord), cost = distance of each hand's mean pitch from
//     where it was + a stretch penalty (> a fifth, steep > an octave) + a light pull to its side of middle C + a jump
//     penalty - a bonus for cutting at the chord's widest gap. An octave (two neighbouring notes of the chord) has the
//     widest gap of most chords, and one hand plays it as easily as two: cutting it costs when the same octave is
//     struck just before or after (less so in a chord with other notes, or with a note inside the octave between), and
//     either way of playing it costs when the octave before went the other way. A bare octave with none of these, as in
//     two hands in unison, is cut like any other chord.
//  5. voices and written lengths (voices.ts): a second voice where keys are held against moving ones.
//  6. key: Temperley's profiles on the duration-weighted pitch classes; a long part in another key gets its own signature
//     (key.ts).
//  7. damper pedal: CC 64 crossing 64 = down / up, snapped to the grid.
import { findMeter, onsetFeatures, trackBeats, type Group } from "./beats.ts";
import type { Meter, PerfNote, PerfPedal, Recording } from "./capture.ts";
import { keyName, keyOf, keySections, type Key } from "./key.ts";
import { DIV, noteValues, onTriplet } from "./notevalues.ts";
import { foldOrnaments, type FoldedNote, type OrnamentMark } from "./ornaments.ts";
import { readTaps, tickOf, type TapBeats } from "./taps.ts";
import { splitVoices, writtenEnd, type VoiceOnset } from "./voices.ts";

export { DIV };

export type Grid = "auto" | 1 | 2 | 3 | 4 | 6;

export interface TranscribeOptions {
  /** tempo + meter; default: the recording's (given at capture), else estimated */
  meter?: Meter;
  /** ms of beat 1 of bar 1; default: the recording's count-in when it has a meter, else estimated */
  origin?: number;
  /** subdivisions of a quarter note (default auto, chosen per beat) */
  grid?: Grid;
  /** onsets this close (ms) are one chord (default 40, at most half a 16th / half the fixed grid step) */
  chordMs?: number;
  /** key signature (default: estimated) */
  key?: { fifths: number; minor: boolean };
  /** damper pedal marks (default true) */
  pedal?: boolean;
  /** follow the player's tempo from the given one (default true; false = a fixed grid from the origin) */
  follow?: boolean;
  /** nobody played to the given tempo (no metronome was running): `meter` counts for its time signature only, tempo and
   * bar 1 are looked for. Without `meter` the time signature is looked for too: the recording's own is only what the setup
   * stood at */
  free?: boolean;
  /** beats tapped by the player after the take (ms, as they came in: late, uneven, some missing; taps.ts); they take the
   * place of tempo and bar 1, `meter` counts for its time signature only */
  beatTimes?: number[];
  /** ticks from tap to tap (default: the beat) */
  beatUnit?: number;
  /** the tap that is beat 1 of a bar (default 0, the first) */
  downbeat?: number;
  /** the taps are counted as they are: none was missed, none doubled */
  beatExact?: boolean;
  /** more bars than this are not written: ScoreTooLongError (default MAX_BARS) */
  maxBars?: number;
}

/** Two hours of 4/4 at 200 bpm, 100 minutes of a quick waltz. Verovio draws 6000 bars in 1 s on a desktop PC; a file of
 *  50 bytes can ask for millions (two notes a year apart). */
export const MAX_BARS = 6000;
/** No tempo that is looked for has bars longer than this (ms). */
const SLOWEST_BAR = 12_000;

/** The recording lasts too long for a score, mostly silence: see MAX_BARS. */
export class ScoreTooLongError extends Error {
  constructor() {
    super("the score would be too long");
    this.name = "ScoreTooLongError";
  }
}

export interface QChord {
  /** tick of the onset */
  start: number;
  /** ticks until it ends (the next onset of its voice at most) */
  dur: number;
  /** MIDI keys, low to high */
  pitches: number[];
  /** 2 = the staff's second (lower) voice; it may overlap the first */
  voice?: 2;
  /** grace notes before it, in order */
  graces?: number[];
  mark?: OrnamentMark;
  staccato?: boolean;
}

export interface Transcription {
  meter: Meter;
  origin: number;
  /** key signature at the start */
  key: Key;
  /** parts with their own key signature, when there is more than one (the first at the start) */
  keys?: { tick: number; key: Key }[];
  /** ticks of the pickup before bar 1 (0 = none; whole beats) */
  pickup: number;
  /** ticks of a beat: a quarter, in 3/8, 6/8, 9/8, 12/8 a dotted quarter */
  beatTicks: number;
  /** ticks of a full bar */
  measureTicks: number;
  /** [right hand / treble, left hand / bass] */
  staves: [QChord[], QChord[]];
  /** quarter beats (index = floor(tick / DIV)) with triplet onsets */
  tripletBeats: Set<number>;
  /** damper pedal; a quick change (let go and down again) is an up and a down at one tick */
  pedals: { tick: number; down: boolean }[];
  /** where each recorded note is written: index in rec.notes, tick of the chord, staff (0 = right). Notes that are part
   * of an ornament are not listed. */
  placed?: { note: number; tick: number; staff: 0 | 1 }[];
  /** the tempo that was played, beat by beat (quarters a minute), where the beats were tapped */
  tempos?: { tick: number; bpm: number }[];
  /** what the taps were read as */
  taps?: { delay: number; added: number; removed: number };
  report: TranscribeReport;
}

export interface TranscribeReport {
  tempoEstimated: boolean;
  bpm: number;
  meter: string;
  key: string;
  notes: number;
  onsets: number;
  /** number of beats with each subdivision */
  grid: Record<string, number>;
  /** notes per staff */
  staffNotes: [number, number];
  /** mean distance of the onsets from an even course through their neighbours, in ms */
  meanErrorMs: number;
}

export const SIGMA_MS = 25;
const GRID_PENALTY: Record<number, number> = { 1: 0, 2: 0.3, 4: 1.2, 3: 1.6, 6: 3.5 };

/** Onset groups (chords): each note joins the group whose first onset is within chordMs. */
export function groupOnsets(notes: PerfNote[], chordMs: number): Group[] {
  const sorted = [...notes].sort((a, b) => a.on - b.on || a.pitch - b.pitch);
  const groups: Group[] = [];
  let first = -Infinity;
  for (const n of sorted) {
    const g = groups[groups.length - 1];
    if (g && n.on - first <= chordMs) g.notes.push(n);
    else {
      groups.push({ t: 0, notes: [n] });
      first = n.on;
    }
  }
  for (const g of groups) g.t = g.notes.reduce((s, n) => s + n.on, 0) / g.notes.length;
  return groups;
}

/** Simple tempo / meter estimate for a recording made without a metronome: quarter = 40..208 bpm whose eighth (or
 * triplet eighth) grid, started at the first onset, fits the onsets best, with a mild preference for ~100 bpm;
 * the meter is 3/4 when onsets and accents repeat every 3 beats more than every 4, else 4/4. */
export function estimateTempo(notes: PerfNote[]): { meter: Meter; origin: number } {
  const groups = groupOnsets(notes, 40);
  if (groups.length < 2) return { meter: { bpm: 120, beats: 4, beatType: 4 }, origin: groups[0]?.t ?? 0 };
  const t0 = groups[0].t;
  let best = { bpm: 120, s: -Infinity };
  for (let bpm = 40; bpm <= 208; bpm += 0.5) {
    const q = 60000 / bpm;
    let s = 0;
    for (const g of groups) {
      const x = (g.t - t0) / q;
      const e8 = Math.abs(x * 2 - Math.round(x * 2)) * (q / 2);
      const e3 = Math.abs(x * 3 - Math.round(x * 3)) * (q / 3);
      s += Math.max(Math.exp(-((e8 / 30) ** 2)), 0.7 * Math.exp(-((e3 / 30) ** 2)));
    }
    s = s / groups.length - 0.15 * Math.log2(bpm / 100) ** 2;
    if (s > best.s + 1e-9) best = { bpm, s };
  }
  // refine: least squares over onsets snapped to eighths
  const q0 = 60000 / best.bpm;
  let sx = 0, sy = 0, sxx = 0, sxy = 0, n = 0;
  for (const g of groups) {
    const k = Math.round(((g.t - t0) / q0) * 2) / 2;
    sx += k; sy += g.t; sxx += k * k; sxy += k * g.t; n++;
  }
  const den = n * sxx - sx * sx;
  const q = den > 0 ? (n * sxy - sx * sy) / den : q0;
  const origin = den > 0 ? (sy - q * sx) / n : t0;
  const bpm = Math.round((60000 / q) * 10) / 10;
  // meter from the weight (velocity sum) on each beat
  const w = new Map<number, number>();
  for (const g of groups) {
    const x = (g.t - origin) / q;
    if (Math.abs(x - Math.round(x)) > 0.15) continue;
    const b = Math.round(x);
    w.set(b, (w.get(b) ?? 0) + g.notes.reduce((s2, nn) => s2 + nn.vel + 20 * (nn.pitch < 60 ? 1 : 0), 0));
  }
  const strength = (m: number) => {
    let on = 0, all = 0, cOn = 0, cAll = 0;
    let last = 0;
    for (const b of w.keys()) last = Math.max(last, b);
    for (let b = 0; b <= last; b++) {
      const v = w.get(b) ?? 0;
      all += v; cAll++;
      if (b % m === 0) { on += v; cOn++; }
    }
    return cOn && all ? on / cOn / (all / cAll) : 0;
  };
  const beats = strength(3) > strength(4) * 1.05 ? 3 : 4;
  return { meter: { bpm, beats, beatType: 4 }, origin };
}

/** Subdivision for each quarter beat that has onsets (positions in quarters from the origin). */
export function chooseGrid(pos: number[], qms: number, grid: Grid): Map<number, number> {
  const byBeat = new Map<number, number[]>();
  for (const x of pos) {
    const b = Math.floor(x + 1e-9);
    (byBeat.get(b) ?? byBeat.set(b, []).get(b)!).push(x - b);
  }
  const out = new Map<number, number>();
  const subs = grid === "auto" ? [1, 2, 4, 3, 6] : [grid];
  for (const [b, xs] of byBeat) {
    let best = subs[0], bc = Infinity;
    for (const s of subs) {
      let c = GRID_PENALTY[s] ?? 0;
      for (const x of xs) c += (((x - Math.round(x * s) / s) * qms) / SIGMA_MS) ** 2;
      if (c < bc - 1e-9) { bc = c; best = s; }
    }
    out.set(b, best);
  }
  return out;
}

interface Held { pitch: number; off: number }
interface Hyp { cost: number; posR: number; posL: number; heldR: Held[]; heldL: Held[]; cut: number; /** the last octave: 1 = in one hand, 2 = one note each, 0 = none yet; and when */ oct: 0 | 1 | 2; octAt: number; up: Hyp | null }

/** Costs of splitHands (per semitone where they multiply a distance), chosen on the tuning half of the library. */
const HANDS = { near: 0.3, keep: 0.7, stretch: 0.25, side: 0.2, off: 7, gap: 0.45, jump: 1.5, jumpAt: 12, reach: 3, cross: 1, idle: 0.5,
  // an octave cut in two: in a chord with other notes, struck again bare, struck again otherwise; cut after one that
  // was not, not cut after one that was
  octave: 0.5, again: 7, againIn: 3, toTwo: 1, toOne: 4 };
/** Octaves this far apart (ms) have nothing to do with each other. */
const OCTAVE_MS = 3000;

/** Staff (0 = right/treble, 1 = left/bass) for each note of each onset group (pitches sorted low to high). `times` = when
 * each group is struck and each of its keys let go: a hand cannot reach far from the keys it still holds. */
export function splitHands(groups: number[][], beam = 24, times?: { t: number; off: number[] }[]): number[][] {
  const MID = 60, K = HANDS;
  let hyps: Hyp[] = [{ cost: 0, posR: 67, posL: 50, heldR: [], heldL: [], cut: 0, oct: 0, octAt: 0, up: null }];
  const none: Held[] = [];
  const near = (a: number, b: number) => !times || Math.abs(times[a].t - times[b].t) < OCTAVE_MS;
  groups.forEach((ps, gi) => {
    const next: Hyp[] = [];
    const tm = times?.[gi];
    const sum = [0];
    for (const p of ps) sum.push(sum[sum.length - 1] + p);
    const n = ps.length;
    // octaves of the chord as [lower, upper] index; cutting between two neighbours costs octaveCut[upper]
    const octaves: [number, number][] = [];
    const octaveCut: number[] = [];
    ps.forEach((p, i) => {
      const j = ps.indexOf(p + 12);
      if (j < 0) return;
      octaves.push([i, j]);
      if (j > i + 1) return;
      const beside = [gi - 1, gi + 1].filter((g) => groups[g] && near(g, gi)).map((g) => groups[g]);
      // bare octaves that move are two hands in unison as often as one: a repeated one among them says nothing
      const moving = n === 2 && beside.some((g) => g.length === 2 && g[1] - g[0] === 12 && g[0] !== p);
      const again = !moving && beside.some((g) => g.includes(p) && g.includes(p + 12));
      // struck again two onsets away, with only notes inside it between: a hand that holds the octave plays them
      const inside = [-1, 1].some((d) => {
        const mid = groups[gi + d], g = groups[gi + 2 * d];
        return !!mid?.length && !!g && near(gi + 2 * d, gi) && g.includes(p) && g.includes(p + 12)
          && mid.every((x) => x >= p && x <= p + 12) && mid.some((x) => x > p && x < p + 12);
      });
      octaveCut[j] = (n > 2 ? K.octave : 0) + (again && n === 2 ? K.again : again || inside ? K.againIn : 0);
    });
    for (const h of hyps) {
      const hr = tm ? h.heldR.filter((x) => x.off > tm.t + 40) : none, hl = tm ? h.heldL.filter((x) => x.off > tm.t + 40) : none;
      // cut k: ps[0..k) left, ps[k..) right
      for (let k = 0; k <= n; k++) {
        const nR = n - k, meanR = nR ? (sum[n] - sum[k]) / nR : 0, meanL = k ? sum[k] / k : 0;
        let c = 0;
        for (const [m, cnt, lo, hi, pos, held] of [[meanR, nR, ps[k], ps[n - 1], h.posR, hr], [meanL, k, ps[0], ps[k - 1], h.posL, hl]] as const) {
          if (!cnt) continue;
          const wide = hi - lo;
          c += Math.abs(m - pos) * K.near + (wide > 12 ? (wide - 12) * 6 : 0);
          // a stretched hand costs, a compact one does not
          if (wide > 7) c += (wide - 7) * K.stretch;
          for (const x of held) {
            const reach = Math.max(hi - x.pitch, x.pitch - lo);
            if (reach > 13) c += Math.min(6, (reach - 13) * K.reach);
          }
        }
        // each hand stays on its side of middle C
        for (let i = k; i < n; i++) c += Math.max(0, MID - K.off - ps[i]) * K.side;
        for (let i = 0; i < k; i++) c += Math.max(0, ps[i] - (MID + K.off)) * K.side;
        // the cut goes where the chord has its widest gap
        if (k > 0 && k < n) c -= K.gap * (ps[k] - ps[k - 1]);
        // a hand's nearest note far from where it was is a jump
        if (nR && Math.abs(ps[k] - h.posR) > K.jumpAt) c += K.jump;
        if (k && Math.abs(ps[k - 1] - h.posL) > K.jumpAt) c += K.jump;
        // the hands seldom pass each other
        if (nR && ps[k] < h.posL) c += K.cross;
        if (k && ps[k - 1] > h.posR) c += K.cross;
        // one voice each rather than a lone hand playing chords
        if (n > 1 && (!nR || !k)) c += K.idle;
        // octaves
        let oct: 0 | 1 | 2 = 0;
        for (const [i, j] of octaves) {
          if (i >= k || j < k) oct ||= 1;
          else if (j === i + 1) oct = 2;
        }
        c += octaveCut[k] ?? 0;
        if (oct && h.oct && oct !== h.oct && (!tm || tm.t - h.octAt < OCTAVE_MS)) c += oct === 2 ? K.toTwo : K.toOne;
        const hold = (i: number): Held => ({ pitch: ps[i], off: tm!.off[i] });
        next.push({
          cost: h.cost + c,
          posR: nR ? K.keep * h.posR + (1 - K.keep) * meanR : h.posR,
          posL: k ? K.keep * h.posL + (1 - K.keep) * meanL : h.posL,
          heldR: tm && nR ? [...hr, ...ps.slice(k).map((_, i) => hold(k + i))] : hr,
          heldL: tm && k ? [...hl, ...ps.slice(0, k).map((_, i) => hold(i))] : hl,
          cut: k,
          oct: oct || h.oct,
          octAt: oct && tm ? tm.t : h.octAt,
          up: h,
        });
      }
    }
    next.sort((a, b) => a.cost - b.cost); // stable: equal costs keep the order of the search
    hyps = next.slice(0, beam);
  });
  const cuts: number[] = [];
  for (let h: Hyp | null = hyps[0]; h?.up; h = h.up) cuts.push(h.cut);
  cuts.reverse();
  return groups.map((ps, i) => ps.map((_, j) => (j < cuts[i] ? 1 : 0)));
}

/** Damper pedal down/up times (CC 64 crossing 64). */
export function damperChanges(pedals: PerfPedal[]): { t: number; down: boolean }[] {
  const out: { t: number; down: boolean }[] = [];
  let down = false;
  for (const p of [...pedals].sort((a, b) => a.t - b.t)) {
    if (p.cc !== 64) continue;
    const d = p.v >= 64;
    if (d !== down) { out.push({ t: p.t, down: d }); down = d; }
  }
  return out;
}

/**
 * Tempo following: positions in quarter notes for onset times, starting from `qms` ms per quarter at `origin`.
 * Each onset within 1/8 quarter of an eighth-note position pulls the phase (gain alpha) and the period
 * (gain beta) toward it, and the period halfway to the slope of the recent steering onsets (a sliding regression -
 * it keeps up with a ritardando); 16ths and triplets in between do not steer. Returns the position of any time (piecewise
 * linear through the onsets, the current period outside them) and the final period.
 */
export function followTempo(times: number[], qms: number, origin: number, alpha = 0.3, beta = 0.05): { q: (t: number) => number; period: number } {
  let tA = origin, qA = 0, P = qms;
  const pts: { t: number; q: number }[] = [];
  const win: { s: number; t: number }[] = []; // the last steering onsets (grid position, time)
  for (const t of times) {
    let q = qA + (t - tA) / P;
    if (pts.length && q < pts[pts.length - 1].q) q = pts[pts.length - 1].q;
    pts.push({ t, q });
    const s = Math.round(q * 2) / 2;
    if (Math.abs(q - s) >= 0.125) continue;
    const tp = tA + (s - qA) * P; // when the grid point was due
    const err = t - tp;
    if (s - qA > 0) P = Math.min(qms * 1.5, Math.max(qms / 1.5, P + (beta * err) / (s - qA)));
    tA = tp + alpha * err;
    qA = s;
    // the period also moves halfway to the slope of the last <= 8 steering onsets within 6 quarters (once they span 3)
    {
      win.push({ s, t });
      while (win.length > 1 && (win.length > 8 || win[win.length - 1].s - win[0].s > 6)) win.shift();
      if (win.length >= 4 && win[win.length - 1].s - win[0].s >= 3) {
        let sx = 0, sy = 0, sxx = 0, sxy = 0;
        for (const w of win) { sx += w.s; sy += w.t; sxx += w.s * w.s; sxy += w.s * w.t; }
        const n = win.length, den = n * sxx - sx * sx;
        const slope = (n * sxy - sx * sy) / den;
        if (den > 0 && slope > qms / 1.5 && slope < qms * 1.5) {
          P = 0.5 * P + 0.5 * slope;
        }
      }
    }
  }
  const q = (t: number): number => {
    if (!pts.length) return (t - origin) / qms;
    if (t <= pts[0].t) return pts[0].q + (t - pts[0].t) / qms;
    if (t >= pts[pts.length - 1].t) return pts[pts.length - 1].q + (t - pts[pts.length - 1].t) / P;
    let lo = 0, hi = pts.length - 1;
    while (hi - lo > 1) {
      const m = (lo + hi) >> 1;
      if (pts[m].t <= t) lo = m; else hi = m;
    }
    const a = pts[lo], b = pts[hi];
    return b.t > a.t ? a.q + ((t - a.t) / (b.t - a.t)) * (b.q - a.q) : a.q;
  };
  return { q, period: P };
}

/** Rolled chords as one onset: three keys or more struck upwards one after the other and all held. */
export function joinRolled(groups: Group[]): Group[] {
  const out: Group[] = [];
  const low = (g: Group) => Math.min(...g.notes.map((n) => n.pitch)), high = (g: Group) => Math.max(...g.notes.map((n) => n.pitch));
  for (let i = 0; i < groups.length; ) {
    let j = i;
    while (j + 1 < groups.length && groups[j + 1].t - groups[j].t <= 62 && high(groups[j]) < high(groups[j + 1]) && low(groups[i]) < low(groups[j + 1])) j++;
    for (; j > i; j--) {
      const notes = groups.slice(i, j + 1).flatMap((g) => g.notes);
      const last = groups[j].t, step = (last - groups[i].t) / (j - i);
      const alone = j + 1 >= groups.length || groups[j + 1].t - last > 1.6 * step;
      if (alone && notes.length >= 3 && new Set(notes.map((n) => n.pitch)).size === notes.length && notes.every((n) => n.off > last + 70)) {
        out.push({ t: groups[i].t, notes });
        break;
      }
    }
    if (j === i) out.push(groups[i]);
    i = j + 1;
  }
  return out;
}

interface Timing {
  /** tick of each onset group */
  ticks: number[];
  /** ticks at any time */
  tickAt: (t: number) => number;
  /** subdivisions of each beat that has onsets */
  subs: Map<number, number>;
  ternary: boolean;
}

/** Ticks of the groups by tracker position (24 per beat), linear in between. */
function timing(groups: Group[], r: { pos: number[]; modes: Map<number, number> }, period: number, beat: number, ternary: boolean): Timing {
  const ticks = r.pos.map((p) => (p * beat) / 24);
  const ts: number[] = [], ks: number[] = [];
  groups.forEach((g, i) => { if (!i || (g.t > ts[ts.length - 1] && ticks[i] > ks[ks.length - 1])) { ts.push(g.t); ks.push(ticks[i]); } });
  const rate = beat / period;
  // the tempo after the last onset: that of the last four beats
  const n = ts.length - 1;
  let j = n;
  while (j > 0 && ks[n] - ks[j] < 4 * beat) j--;
  const after = n > 0 ? (ks[n] - ks[j]) / (ts[n] - ts[j]) : rate;
  const tickAt = (t: number) => {
    if (n < 0) return t * rate;
    if (t <= ts[0]) return ks[0] + (t - ts[0]) * rate;
    if (t >= ts[n]) return ks[n] + (t - ts[n]) * after;
    let lo = 0, hi = n;
    while (hi - lo > 1) { const m = (lo + hi) >> 1; if (ts[m] <= t) lo = m; else hi = m; }
    return ks[lo] + ((t - ts[lo]) / (ts[hi] - ts[lo])) * (ks[hi] - ks[lo]);
  };
  return { ticks, tickAt, subs: r.modes, ternary };
}

/** The tempo of each beat that was tapped. */
function playedTempos({ times, step, down }: TapBeats, beat: number): { tick: number; bpm: number }[] {
  const n = beat / step, out: { tick: number; bpm: number }[] = [];
  for (let i = down % n; i + n < times.length; i += n) out.push({ tick: (i - down) * step, bpm: Math.round((600000 * beat) / DIV / (times[i + n] - times[i])) / 10 });
  return out;
}

/** The most (ms) that the parts of one chord come apart under an uneven hand. */
const LOOSE = 110;
/** An uneven hand's chords joined, whose parts came one after another: apart from what is around them, no step between
    their notes (a run or a grace note), and only when this happens again and again in the piece. */
function joinLoose(gs: Group[]): Group[] {
  const gap = (i: number) => (i > 0 && i < gs.length ? gs[i].t - gs[i - 1].t : Infinity);
  const joins = gs.map((_, i) => {
    if (gap(i) > LOOSE || !i) return false;
    let a = i - 1, b = i;
    while (a > 0 && gap(a) <= LOOSE) a--;
    while (b + 1 < gs.length && gap(b + 1) <= LOOSE) b++;
    const len = gs[b].t - gs[a].t;
    if (len > 1.6 * LOOSE || gap(a) < 1.5 * len || gap(b + 1) < 1.5 * len) return false;
    const ps = gs.slice(a, b + 1).flatMap((x) => x.notes.map((n) => n.pitch)).sort((p, q) => p - q);
    return ps.every((p, k) => !k || p - ps[k - 1] > 2);
  });
  const loose = joins.filter(Boolean).length, tight = gs.filter((x) => x.notes.length > 1).length;
  if (loose < 3 || loose < 0.25 * (tight + loose)) return gs;
  const out: Group[] = [];
  gs.forEach((x, i) => {
    if (!joins[i]) { out.push(x); return; }
    const l = out[out.length - 1];
    out[out.length - 1] = { t: l.t + (x.t - l.t) * x.notes.length / (l.notes.length + x.notes.length), notes: [...l.notes, ...x.notes] };
  });
  return out;
}

/** A foot that is down again this soon only changed the pedal (ms). */
const PEDAL_CHANGE_MS = 350;

export function transcribe(rec: Recording, o: TranscribeOptions = {}): Transcription {
  const given = o.meter ?? rec.meter;
  let meter = given;
  let origin = o.origin ?? (meter ? rec.countIn : undefined);
  const tapped = [...o.beatTimes ?? []].sort((a, b) => a - b);
  // fewer than two, or all at once: no beat in them
  const taps = given && rec.notes.length && tapped.length > 1 && tapped[tapped.length - 1] - tapped[0] > 60 * (tapped.length - 1) ? tapped : null;
  const compound = (m: Meter) => m.beatType === 8 && m.beats % 3 === 0;
  if (taps) {
    // the tempo in between; exact below, when the taps are read
    const beat = compound(given!) ? 18 : DIV, d = taps.slice(1).map((t, i) => t - taps[i]).sort((a, b) => a - b);
    meter = { ...given!, bpm: Math.min(400, Math.max(10, (60000 * (o.beatUnit ?? beat)) / DIV / Math.max(1, d[d.length >> 1]))) };
    origin = Math.min(...rec.notes.map((n) => n.on), taps[0]);
  }
  const free = !taps && (!meter || origin === undefined || !!o.free);
  const steps = typeof o.grid === "number" ? o.grid : 0;
  // too long for a score: seen before the work where the tempo is given, or for any tempo (and again below)
  const maxBars = o.maxBars ?? MAX_BARS;
  let from = Infinity, to = -Infinity;
  for (const n of rec.notes) { from = Math.min(from, n.on); to = Math.max(to, n.off); }
  if (o.pedal ?? true) for (const p of rec.pedals) to = Math.max(to, p.t);
  if (!free) from = Math.min(from, origin!);
  const slowest = free ? SLOWEST_BAR : (240_000 / meter!.bpm) * (meter!.beats / meter!.beatType);
  if (to - from > slowest * maxBars) throw new ScoreTooLongError();

  // onsets: ornaments folded, chords and rolled chords together
  const notes = foldOrnaments(rec.notes.filter((n) => n.off >= n.on), free ? undefined : 15000 / meter!.bpm);
  const widest = !free ? (60000 / meter!.bpm) * (steps ? 0.5 / steps : 0.125) : Infinity;
  const struck = joinRolled(groupOnsets(notes, Math.min(o.chordMs ?? 40, widest)));
  const groups = free ? joinLoose(struck) : struck;

  let time: Timing;
  const F = onsetFeatures(groups);
  // the same key again is a new onset
  const apart = groups.map((g, i) => i > 0 && g.notes.some((x) => groups[i - 1].notes.some((y) => y.pitch === x.pitch)));
  let found: Timing | null = null;
  if (free) {
    const f = groups.length >= 4 ? findMeter(groups, F, { apart, beats: o.meter?.beats, beatType: o.meter?.beatType }) : null;
    if (f) {
      const quarter = f.ternary ? f.period / 1.5 : f.period;
      const same = given && given.beats * f.beatType === f.beats * given.beatType;
      meter = { bpm: Math.round(600000 / quarter) / 10, beats: same ? given.beats : f.beats, beatType: same ? given.beatType : f.beatType };
      found = timing(groups, f, f.period, f.ternary ? 18 : DIV, f.ternary);
      origin = groups[0].t - (f.pos[0] / 24) * f.period;
    } else {
      const e = estimateTempo(notes);
      meter = given ? { ...given, bpm: e.meter.bpm } : e.meter;
      origin = e.origin;
    }
  }
  const told = taps && readTaps(groups, { times: taps, unit: o.beatUnit ?? (compound(meter!) ? 18 : DIV), down: o.downbeat ?? 0, beat: compound(meter!) ? 18 : DIV, exact: o.beatExact });
  if (told) {
    const b = compound(meter!) ? 18 : DIV;
    meter = { ...meter!, bpm: Math.round((600000 * b) / DIV / told.period) / 10 };
    origin = told.times[Math.max(0, Math.min(told.times.length - 1, told.down))];
    found = { ticks: told.ticks, tickAt: tickOf(told.times, told.down, told.step), subs: told.subs, ternary: b === 18 };
  }
  const mt = meter!;
  const qms = 60000 / mt.bpm;
  if (steps && !told) {
    // a fixed grid
    const fixed = (t: number) => (t - origin!) / qms;
    const q = o.follow === false ? fixed : followTempo(groups.map((g) => g.t), qms, origin!).q;
    const subs = chooseGrid(groups.map((g) => q(g.t)), qms, steps as Grid);
    const ticks = groups.map((g) => (Math.round(q(g.t) * steps) * DIV) / steps);
    time = { ticks, tickAt: (t) => q(t) * DIV, subs, ternary: false };
  } else if (found) time = found;
  else {
    const ternary = compound(mt), period = ternary ? qms * 1.5 : qms;
    const r = trackBeats(groups, F, { known: { origin: origin!, period }, ternary, apart, rigid: o.follow === false })[0]
      // no reading of the playing: the clock it was given, to the nearest quarter of a beat
      ?? { pos: groups.map((g) => Math.round(((g.t - origin!) / period) * 4) * 6), modes: new Map<number, number>() };
    time = timing(groups, r, period, ternary ? 18 : DIV, ternary);
    if (o.follow === false) time.tickAt = (t) => ((t - origin!) / qms) * DIV;
  }
  const beat = time.ternary ? 18 : DIV;
  const measureTicks = (DIV * 4 * mt.beats) / mt.beatType;
  if (groups.length && time.tickAt(to) - Math.min(0, time.ticks[0]) > maxBars * measureTicks) throw new ScoreTooLongError();
  const subOf = (tick: number) => time.subs.get(Math.floor(tick / beat + 1e-9)) ?? 1;

  // notes at each tick; the same key twice at one tick is one note
  const byTick = new Map<number, Map<number, FoldedNote & { all: number[] }>>();
  groups.forEach((g, i) => {
    const m = byTick.get(time.ticks[i]) ?? byTick.set(time.ticks[i], new Map()).get(time.ticks[i])!;
    for (const n of g.notes as FoldedNote[]) {
      const p = m.get(n.pitch);
      if (!p) m.set(n.pitch, { ...n, all: [n.index] });
      else { p.on = Math.min(p.on, n.on); p.off = Math.max(p.off, n.off); p.all.push(n.index); }
    }
  });
  const ticks = [...byTick.keys()].sort((a, b) => a - b);
  const columns = ticks.map((t) => [...byTick.get(t)!.values()].sort((a, b) => a.pitch - b.pitch));
  const hands = splitHands(columns.map((c) => c.map((n) => n.pitch)), 24, columns.map((c) => ({ t: Math.min(...c.map((n) => n.on)), off: c.map((n) => n.off) })));

  // voices and lengths
  const downs = damperChanges(rec.pedals);
  const pedalled = (t: number) => {
    let lo = 0, hi = downs.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (downs[m].t <= t) lo = m + 1; else hi = m; }
    return lo > 0 && downs[lo - 1].down;
  };
  // how many note values a span takes. Bars it fills whole are counted, not written out: a key held for an hour has
  // thousands of places to end
  const pieces = (rest: boolean) => {
    const inBar = (s: number, e: number, tri: (b: number) => boolean) => noteValues(s, e - s, tri, { beat, bar: measureTicks, rest }).length;
    // whole bars from bar 0 on; bars that are no whole number of beats (7/8) come round again after `round` bars
    let round = 1;
    while ((round * measureTicks) % beat && round < 48) round++;
    const upTo = [0];
    for (let b = 0; b < round; b++) upTo.push(upTo[b] + inBar(b * measureTicks, (b + 1) * measureTicks, () => false));
    const whole = (b: number) => Math.floor(b / round) * upTo[round] + upTo[b - Math.floor(b / round) * round];
    return (from: number, to: number) => {
      const bf = Math.floor(from / DIV), bt = Math.floor(to / DIV), tf = onTriplet(from), tt = onTriplet(to);
      const tri = (b: number) => (b === bf && tf) || (b === bt && tt);
      const next = Math.floor(from / measureTicks + 1e-9) + 1, last = Math.ceil(to / measureTicks - 1e-9) - 1;
      if (next > last) return to > from ? inBar(from, to, tri) : 0;
      return inBar(from, next * measureTicks, tri) + whole(last) - whole(next) + inBar(last * measureTicks, to, tri);
    };
  };
  const ends = (from: number, to: number): number[] => {
    const out: number[] = [];
    for (let b = Math.floor(from / beat + 1e-9); b * beat < to; b++) {
      let m = time.subs.get(b) ?? 1;
      m = time.ternary ? Math.max(m, 3) : m === 1 ? 2 : m;
      if (steps && !told) m = steps;
      for (let k = 1; k <= m; k++) { const e = b * beat + (k * beat) / m; if (e > from + 1e-9 && e < to - 1e-9) out.push(e); }
    }
    if (to !== Infinity) out.push(to);
    return out;
  };
  const cols: { col: number; onset: VoiceOnset }[][] = [[], []];
  columns.forEach((c, i) => {
    for (const st of [0, 1]) {
      const ns = c.filter((_, j) => hands[i][j] === st);
      if (!ns.length) continue;
      cols[st].push({ col: i, onset: {
        tick: ticks[i],
        notes: ns.map((n) => ({ pitch: n.pitch, hold: time.tickAt(n.off) - time.tickAt(n.on) })),
        mark: ns.find((n) => n.mark)?.mark,
        graces: ns.flatMap((n) => n.graces ?? []).map((x) => rec.notes[x].pitch),
      } });
    }
  });
  interface Part { tick: number; next: number; col: number; second: boolean; pitches: number[]; hold: number; off: number; onset: VoiceOnset; top: boolean }
  const parts: Part[][] = cols.map((os) => {
    const cuts = splitVoices(os.map((x) => x.onset));
    const out: Part[] = [];
    os.forEach(({ col, onset }, i) => {
      for (const second of [false, true]) {
        const ns = second ? onset.notes.slice(0, cuts[i]) : onset.notes.slice(cuts[i]);
        if (!ns.length) continue;
        const hs = ns.map((n) => n.hold).sort((a, b) => a - b);
        const offs = columns[col].filter((n) => ns.some((x) => x.pitch === n.pitch)).map((n) => n.off).sort((a, b) => a - b);
        out.push({ tick: onset.tick, next: Infinity, col, second, pitches: ns.map((n) => n.pitch), hold: hs[hs.length >> 1], off: offs[offs.length >> 1], onset, top: !second || cuts[i] === onset.notes.length });
      }
    });
    for (const second of [false, true]) {
      const v = out.filter((p) => p.second === second);
      v.forEach((p, i) => { if (i + 1 < v.length) p.next = v[i + 1].tick; });
    }
    return out;
  });
  // the share of a written value this player holds: from the notes that follow each other closely
  const shares = parts.flat().filter((p) => p.next - p.tick <= beat && p.hold < 1.05 * (p.next - p.tick)).map((p) => p.hold / (p.next - p.tick)).sort((a, b) => a - b);
  const touch = shares.length >= 8 ? Math.min(0.95, Math.max(0.55, shares[shares.length >> 1])) : 0.87;
  const staves = parts.map((ps) => {
    const len = { ends, pieces: pieces(false), restPieces: pieces(true), touch, ms: qms / DIV, beat };
    // nothing follows a staff's last chord: it is weighed against the rests up to its bar line, and a key held on past
    // that line is no reason for a tie unless it sounds more than twice as long as the bar has room
    const lastBar = (p: Part) => {
      let end = (Math.floor(p.tick / measureTicks + 1e-9) + 1) * measureTicks;
      while (p.hold / touch > 2 * (end - p.tick)) end += measureTicks;
      return end;
    };
    const nextOf = (p: Part) => (p.next === Infinity && !p.second ? lastBar(p) : p.next);
    const out = ps.map((p) => ({ p, ...writtenEnd(p.tick, p.hold, nextOf(p), { ...len, pedal: pedalled(p.off), second: p.second }) }));
    // a second voice that nothing sounds against is the first voice
    const first = out.filter((x) => !x.p.second);
    const chords: QChord[] = [];
    let i = 0;
    for (const x of out) {
      const { p } = x;
      let second = p.second;
      if (second) {
        while (i < first.length && first[i].end <= p.tick) i++;
        if (i >= first.length || first[i].p.tick >= x.end) second = false;
      }
      const g = p.top ? p.onset.graces : undefined, mark = p.top ? p.onset.mark : undefined;
      chords.push({ start: p.tick, dur: x.end - p.tick, pitches: p.pitches, ...(second ? { voice: 2 as const } : {}), ...(g?.length ? { graces: g } : {}), ...(mark ? { mark } : {}), ...(x.stacc && !mark ? { staccato: true } : {}) });
    }
    return chords.sort((a, b) => a.start - b.start || (a.voice ?? 1) - (b.voice ?? 1));
  }) as [QChord[], QChord[]];

  // bars
  const countTicks = time.ternary && mt.beatType === 8 ? beat / 3 : (DIV * 4) / mt.beatType;
  const first = Math.min(0, ...staves.map((s) => s[0]?.start ?? 0));
  let pickup = first < 0 ? Math.ceil(-first / countTicks) * countTicks : 0;
  // a "pickup" of a whole bar or more is played bars before bar 1: keep it as full bars (pickup = the remainder)
  const shift = Math.floor(pickup / measureTicks) * measureTicks;
  pickup -= shift;
  if (shift > 0) {
    for (const s of staves) for (const c of s) c.start += shift;
    origin = origin! - (shift / DIV) * qms;
  }
  const placed: { note: number; tick: number; staff: 0 | 1 }[] = [];
  columns.forEach((c, i) => c.forEach((n, j) => { for (const x of n.all) placed.push({ note: x, tick: ticks[i] + shift, staff: hands[i][j] as 0 | 1 }); }));

  // key: one for the piece, more when parts of it stand in their own
  let keys: { tick: number; key: Key }[];
  if (o.key) keys = [{ tick: 0 - pickup, key: keyOf(o.key.fifths, o.key.minor) }];
  else {
    const lead = pickup > 0 ? 1 : 0;
    const last = ticks.length ? ticks[ticks.length - 1] + shift : 0;
    const perBar: { pitch: number; weight: number }[][] = Array.from({ length: Math.floor(last / measureTicks) + 1 + lead }, () => []);
    columns.forEach((c, i) => {
      for (const n of c) perBar[Math.floor((ticks[i] + shift) / measureTicks) + lead].push({ pitch: n.pitch, weight: Math.min(2000, Math.max(50, n.off - n.on)) / qms });
    });
    keys = keySections(perBar).map((k) => ({ tick: k.bar ? (k.bar - lead) * measureTicks : 0 - pickup, key: k.key }));
  }
  const key = keys[0].key;

  // pedal
  const pedals: Transcription["pedals"] = [];
  if (o.pedal ?? true) {
    let liftedAt = -Infinity;
    for (const p of downs) {
      const x = time.tickAt(p.t), m = time.ternary ? 3 : Math.min(Math.max(2, subOf(x)), 4);
      const tick = Math.max(-pickup, Math.round((x / beat) * m) * (beat / m) + shift);
      const last = pedals[pedals.length - 1];
      if (!p.down) {
        liftedAt = p.t;
        if (last?.down && last.tick === tick) pedals.pop(); // down and up at once: nothing
        else pedals.push({ tick, down: false });
      } else if (last && !last.down && (last.tick === tick || p.t - liftedAt <= PEDAL_CHANGE_MS)) {
        // on the beat where one of the two is, else where the foot went up
        const on = (tick - shift) % beat === 0 ? tick : last.tick;
        last.tick = on;
        pedals.push({ tick: on, down: true });
      } else pedals.push({ tick, down: true });
    }
  }

  const tripletBeats = new Set<number>();
  if (!time.ternary) for (const t of ticks) if (onTriplet(t)) tripletBeats.add(Math.floor((t + shift) / DIV));
  const grid: Record<string, number> = {};
  for (const s of time.subs.values()) grid[s] = (grid[s] ?? 0) + 1;
  let err = 0, errs = 0;
  for (let i = 1; i + 1 < groups.length; i++) {
    const d = time.ticks[i + 1] - time.ticks[i - 1];
    if (d <= 0) continue;
    err += Math.abs(groups[i].t - groups[i - 1].t - ((time.ticks[i] - time.ticks[i - 1]) / d) * (groups[i + 1].t - groups[i - 1].t));
    errs++;
  }
  const count = (s: QChord[]) => s.reduce((a, c) => a + c.pitches.length, 0);
  return {
    meter: mt,
    origin: origin!,
    key,
    ...(keys.length > 1 ? { keys } : {}),
    pickup,
    beatTicks: beat,
    measureTicks,
    staves,
    tripletBeats,
    pedals,
    placed,
    ...(told ? {
      tempos: playedTempos(told, beat).map((x) => ({ ...x, tick: x.tick + shift })).filter((x) => x.tick >= -pickup),
      taps: { delay: Math.round(told.delay), added: told.added, removed: told.removed },
    } : {}),
    report: {
      tempoEstimated: free,
      bpm: mt.bpm,
      meter: `${mt.beats}/${mt.beatType}`,
      key: keyName(key),
      notes: rec.notes.length,
      onsets: groups.length,
      grid,
      staffNotes: [count(staves[0]), count(staves[1])],
      meanErrorMs: errs ? Math.round((err / errs) * 10) / 10 : 0,
    },
  };
}
