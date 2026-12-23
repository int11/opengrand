// Where the beats are in a performance: each onset group gets a score position, with the tempo followed as it goes.
// Pure and deterministic; transcribe.ts calls trackBeats (tempo given or not) and findMeter (nothing given).
//
// trackBeats = a beam of hypotheses over the onsets in time order. A hypothesis holds the position of the last onset,
// the beat's subdivision so far and a two-state Kalman filter (time of that position, ms per beat); the next onset may
// go to any grid position near where the filter expects it. Cost of a step (half of -2 log likelihood):
//   timing      squared innovation over its variance, linear when large (a wrong note must not drag the tempo)
//   grid        finer subdivisions of a beat cost more; changing between halves and thirds costs extra
//   strength    how much the onset sounds like a beat (LEVEL_W, a logistic model on local features, see onsetFeatures)
//   merge       an onset may join the last position (a chord struck unevenly)
// Hypotheses are kept per tempo class, so half / double tempo readings survive until findMeter judges whole readings:
// accents and harmony at the bar lines, how alike the bars are, an upbeat, beats of a usual length (W_METER).
// A given clock (metronome, count-in) is held to: the playing is read by several kinds of player (CLOCKS) - one who comes back
// to the click however far single notes scatter, one with a steady tempo of their own, one who plays rubato - and the last
// two need evidence that grows with the length of the playing. So bars cannot run away with a few uneven notes.
//
// Unit: 1 beat = 24 steps (halves 12, thirds 8, quarters 6, sixths 4, eighths 3, twelfths 2).
import type { PerfNote } from "./capture.ts";

export interface Group { t: number; notes: PerfNote[] }

export const BEAT = 24;

export interface TrackResult {
  /** position of each group in steps (24 = one beat) */
  pos: number[];
  /** ms per beat after the last group */
  period: number;
  /** cost of the reading, per group */
  cost: number;
  /** beats that are divided in thirds / halves */
  ternary: number;
  binary: number;
  /** subdivision of each beat */
  modes: Map<number, number>;
  /** which of FREE read it */
  kind?: number;
}

// ------------------------------------------------------------------------------------------------ onset strength
export const N_FEATURES = 8;

/** What makes an onset sound like a beat, each against its neighbours (8 groups to either side). */
export function onsetFeatures(gs: Group[]): Float64Array[] {
  const n = gs.length;
  const low = gs.map((g) => Math.min(...g.notes.map((x) => x.pitch)));
  const hold = gs.map((g) => Math.max(...g.notes.map((x) => x.off - x.on)));
  const vel = gs.map((g) => g.notes.reduce((s, x) => s + x.vel, 0) / g.notes.length);
  const ioi = gs.map((g, i) => (i + 1 < n ? gs[i + 1].t - g.t : NaN));
  const clip = (x: number, a: number, b: number) => (x < a ? a : x > b ? b : x);
  const median = (a: number[]) => { const s = a.filter((x) => !Number.isNaN(x)).sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 1; };
  return gs.map((g, i) => {
    const a = Math.max(0, i - 8), b = Math.min(n, i + 9);
    const med = Math.max(20, median(ioi.slice(a, b))), mh = Math.max(20, median(hold.slice(a, b)));
    let sz = 0, lo = 0, v = 0;
    for (let k = a; k < b; k++) { sz += gs[k].notes.length; lo += low[k]; v += vel[k]; }
    const w = b - a;
    let lowest = 1;
    for (let k = Math.max(0, i - 3); k < Math.min(n, i + 4); k++) if (low[k] < low[i]) lowest = 0;
    // harmony: pitch classes of the 5 groups before against the 5 from here
    const A = new Float64Array(12), B = new Float64Array(12);
    for (let k = Math.max(0, i - 5); k < i; k++) for (const x of gs[k].notes) A[x.pitch % 12] += 1;
    for (let k = i; k < Math.min(n, i + 5); k++) for (const x of gs[k].notes) B[x.pitch % 12] += 1;
    let ab = 0, aa = 0, bb = 0;
    for (let k = 0; k < 12; k++) { ab += A[k] * B[k]; aa += A[k] * A[k]; bb += B[k] * B[k]; }
    return Float64Array.of(
      Number.isNaN(ioi[i]) ? 0.5 : clip(Math.log(Math.max(20, ioi[i]) / med), -1.5, 1.5),
      i ? clip(Math.log(Math.max(20, ioi[i - 1]) / med), -1.5, 1.5) : 0,
      clip(g.notes.length - sz / w, -2, 3),
      clip((lo / w - low[i]) / 12, -1.5, 1.5),
      lowest,
      clip(Math.log(Math.max(20, hold[i]) / mh), -1.5, 1.5),
      clip((vel[i] - v / w) / 10, -1.5, 1.5),
      aa && bb ? 1 - ab / Math.sqrt(aa * bb) : 0.5,
    );
  });
}

// Logistic models on onsetFeatures (constant first), fitted on every second library piece played by scripts/score_eval.ts.
const W_BEAT = [-0.99, 0.66, -0.34, 0.41, 0.41, 0.67, 2.04, 0.23, -0.25];
const W_HALF = [1.19, 0.68, 0.49, 0.27, 0.54, 0.45, 1.45, 0.03, -1.01];
const W_DOWN = [-1.59, -0.19, 0.08, 0.07, 0.22, 0.49, 0.74, 0.59, 1.23];
const logit = (w: number[], x: Float64Array) => { let s = w[0]; for (let i = 0; i < x.length; i++) s += w[i + 1] * x[i]; return 1 / (1 + Math.exp(-s)); };

export const TUNE = {
  sigma: 17, qT: 9, qP: 0.045, level: 0.7, beat: 0.25, merge: 2.5, switchMode: 0.9, keepThird: 1.1, keepFour: 0.6, cap: 9, width: 72, widthFree: 36, perTempoFree: 3,
  tempoMid: 640, tempoSd: 0.6, tempoW: 1, pen: { 1: 0, 2: 0.3, 4: 1.3, 3: 2.2, 6: 4, 8: 4.2, 12: 6.5 } as Record<number, number>,
  penT: { 1: 0, 3: 0.2, 2: 3, 6: 1.3, 4: 5, 12: 4.2, 8: 7 } as Record<number, number>,
};

/** How a player may stand to a clock that was given; trackBeats reads the playing with each and takes the cheapest. */
export interface Clock {
  /** scatter of a single onset, ms */
  sigma: number;
  /** wander of the beat, ms per beat */
  qT: number;
  /** wander of the tempo per beat, and how far off the clock's it may start, as a share */
  qP: number; d0: number;
  /** what is left after a beat of the distance to the click; none = the player does not come back to it */
  back?: number;
  /** starts anywhere from 0.7 to 1.45 times the clock's tempo, near it rather than far (standard deviation as a share) */
  spread?: number;
  /** what the evidence has to overcome, times (PRIOR + PRIOR_N * onsets) */
  prior: number;
}
/** Kinds of playing, each at several scatters (a kind's cost has one minimum over them). */
export const CLOCKS: Clock[][] = [
  // with the click, or against it: always back to it
  [10, 17, 22, 28, 35, 45, 60].map((sigma) => ({ sigma, qT: 12, qP: 0, d0: 0, back: 0.8, prior: 0 })),
  // a steady tempo of the player's own
  [12, 24, 40].map((sigma) => ({ sigma, qT: 6, qP: 0.006, d0: 0.03, spread: 0.1, prior: 1.3 })),
  // rubato
  [{ sigma: 17, qT: 9, qP: 0.045, d0: 0.02, prior: 1 }],
];

/** Without a clock: a tempo that moves little, and strong rubato. findMeter chooses among the readings of both - by cost
 *  alone the wrong one wins too often. Concert pianists' beats differ by some 17 % from one to the next. */
const FREE: Clock[] = [0.055, 0.12].map((qP) => ({ sigma: 17, qT: 11, qP, d0: 0, prior: 0 }));

const PRIOR = 3, PRIOR_N = 0.1;
/** With a clock, a new beat rarely starts off the beat: cost of its first onset on a half or third / on anything finer. */
const OFF_HALF = 0.6, OFF_FINE = 2.5;
/** With a clock, eighths of a beat and finer cost this much more per e-fold that their step is under 6 sigma. */
const TOO_FINE = 12;
/** How fast striking the keys of a chord apart gets cheaper with the scatter. */
const LOOSE_CHORD = 6;
/** A first onset up to a sixteenth before bar 1 was more likely struck early. */
const EARLY = 3;

/** subdivision a phase of the beat needs */
const SUB = Array.from({ length: BEAT }, (_, f) => (f === 0 ? 1 : f === 12 ? 2 : f % 8 === 0 ? 3 : f % 6 === 0 ? 4 : f % 4 === 0 ? 6 : f % 3 === 0 ? 8 : f % 2 === 0 ? 12 : 0));
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);
const JOIN: number[][] = Array.from({ length: 25 }, (_, a) => Array.from({ length: 25 }, (_, b) => (a && b ? (a * b) / gcd(a, b) : 0)));

export interface TrackOptions {
  /** where the first beat is and how long beats are, when known (ms) */
  known?: { origin: number; period: number };
  /** beats are divided in thirds (6/8 ...) */
  ternary?: boolean;
  /** group i must not be written at the position of group i - 1 (the same key again) */
  apart?: boolean[];
  /** keep the known tempo exactly */
  rigid?: boolean;
}

interface H { c: number; pos: number; T: number; P: number; a: number; b: number; d: number; mode: number; last: number; up: number }

/** How far (ms) the hands may be off the beat in free playing, tried from an even hand to an uneven one. */
const UNEVEN = [17, 28, 42];

/** Readings, one per tempo class and kind of FREE, the cheapest of a kind first; with `known` only the best. */
export function trackBeats(gs: Group[], F: Float64Array[], o: TrackOptions = {}): TrackResult[] {
  if (o.rigid) return trackWith(gs, F, o, { sigma: TUNE.sigma, qT: 0, qP: 0, d0: 0, prior: 0 });
  if (!o.known) {
    // An uneven hand is far off a narrow clock everywhere, and half the tempo would pay for the finer grid that explains
    // it: the clock is widened as long as that makes the whole piece cheaper.
    let free: TrackResult[] = [], low = Infinity;
    for (const sigma of UNEVEN) {
      const r = FREE.flatMap((M, i) => trackWith(gs, F, o, { ...M, sigma }).map((x) => ({ ...x, kind: i })));
      const c = Math.min(...r.map((x) => x.cost));
      if (c >= low) break;
      low = c; free = r;
    }
    return free;
  }
  let best: TrackResult[] = [], bc = Infinity;
  for (const kind of CLOCKS) {
    const tried = kind.map((): number | undefined => undefined);
    const cost = (i: number) => {
      if (i < 0 || i >= kind.length) return Infinity;
      if (tried[i] !== undefined) return tried[i]!;
      const r = trackWith(gs, F, o, kind[i]), c = r.length ? r[0].cost + kind[i].prior * (PRIOR + PRIOR_N * gs.length) : Infinity;
      if (c < bc) { best = r; bc = c; }
      return (tried[i] = c);
    };
    let i = Math.min(1, kind.length - 1);
    const c = cost(i);
    const up = cost(i + 1) < c ? 1 : -1;
    while (cost(i + up) < cost(i)) i += up;
  }
  return best;
}

function trackWith(gs: Group[], F: Float64Array[], o: TrackOptions, M: Clock): TrackResult[] {
  const n = gs.length;
  if (!n) return [];
  const K = TUNE, R = M.sigma ** 2, R0 = K.sigma ** 2;
  /** an onset this long after the last may still be the same chord */
  const near = Math.max(90, 3.5 * M.sigma);
  const width = o.known ? K.width : K.widthFree;
  const pen = o.ternary ? K.penT : K.pen;
  // the wider the scatter, the likelier a chord came apart
  const loose = Math.max(0, Math.log(M.sigma / K.sigma));
  const merge = K.merge / (1 + LOOSE_CHORD * loose);
  const penOf = (m: number, last: number) => {
    let p = (pen[m] ?? 9) + (o.known && !o.rigid && m > 6 ? TOO_FINE * Math.max(0, Math.log((6 * M.sigma * m) / o.known.period)) : 0);
    if (!o.ternary && m % 3 === 0 && last % 3 === 0) p -= K.keepThird;
    if (!o.ternary && (m === 4 || m === 8) && (last === 4 || last === 8)) p -= K.keepFour;
    if ((m === 3 || m === 6) !== (last === 3 || last === 6) && last > 1 && m > 1) p += o.ternary ? 0 : K.switchMode * 0.5;
    return p;
  };
  // level likelihood ratios; the features compare with the neighbours, so they say little in a handful of notes
  const few = K.level * Math.min(1, n / 24);
  const lev = F.map((x) => {
    const b = logit(W_BEAT, x), h = Math.max(b + 0.03, logit(W_HALF, x));
    return [Math.log(b / 0.336), Math.log((h - b) / 0.315), Math.log(Math.max(0.03, 1 - h) / 0.35)].map((v) => -few * v);
  });
  const levelOf = (f: number) => (f === 0 ? 0 : SUB[f] <= 3 && (!o.ternary || f !== 12) ? 1 : 2);
  let hyps: H[] = [];
  const parents: Int32Array[] = [], poss: Int32Array[] = [];
  const t0 = gs[0].t;
  const at = (p: number) => o.known!.origin + (p / BEAT) * o.known!.period;
  if (o.known) {
    const { origin, period } = o.known;
    for (const x of M.spread ? [0.7, 0.74, 0.78, 0.82, 0.86, 0.9, 0.95, 1, 1.05, 1.1, 1.15, 1.2, 1.26, 1.32, 1.38, 1.45] : [1])
      hyps.push({ c: M.spread ? 0.5 * (Math.log(x) / M.spread) ** 2 : 0, pos: Math.floor((t0 - origin) / period - 0.5) * BEAT, T: 0, P: x * period, a: o.rigid ? 1 : M.back ? M.qT ** 2 / (1 - M.back ** 2) : 30 ** 2, b: 0, d: o.rigid ? 1e-6 : (M.d0 * period) ** 2, mode: 1, last: 1, up: -1 });
    for (const h of hyps) h.T = at(h.pos);
  } else {
    for (let P = 280; P <= 1900; P *= 1.07) for (const f of [0, 12, 18, 16, 6, 8]) {
      const m = SUB[f];
      hyps.push({ c: penOf(m, 1) + lev[0][levelOf(f)] + (f ? 0.7 : 0) + 0.5 * K.tempoW * (Math.log(P / K.tempoMid) / K.tempoSd) ** 2, pos: f, T: t0, P, a: R, b: 0, d: (0.05 * P) ** 2, mode: m, last: 1, up: -1 });
    }
  }
  let start = 0;
  if (!o.known) {
    parents.push(Int32Array.from(hyps, () => -1)); poss.push(Int32Array.from(hyps, (h) => h.pos));
    start = 1;
  }
  const cls = (P: number) => Math.round(Math.log2(P) * 4);
  for (let i = start; i < n; i++) {
    const t = gs[i].t;
    const best = new Map<number, H>();
    for (let hi = 0; hi < hyps.length; hi++) {
      const h = hyps[hi];
      const x = h.pos + ((t - h.T) / h.P) * BEAT; // (near enough where the distance to the click fades)
      const lo = Math.max(h.pos + (i ? 0 : -48), Math.round(x) - 9), up = Math.max(lo, Math.round(x) + 9);
      for (let p = lo; p <= up; p++) {
        const f = ((p % BEAT) + BEAT) % BEAT;
        const sub = SUB[f];
        if (!sub || (o.ternary && (sub === 4 || sub === 8))) continue; // quarters of a dotted beat are not written
        const same = i > 0 && p === h.pos;
        if (same && (o.apart?.[i] || t - gs[i - 1].t > near)) continue;
        const D = (p - h.pos) / BEAT, aD = Math.abs(D);
        const keep = M.back ? M.back ** aD : 1;
        // back to the click: only the distance from it lives on
        const T1 = M.back ? (h.T - at(h.pos)) * keep + at(p) : h.T + D * h.P;
        const a = M.back ? h.a * keep * keep + (M.qT ** 2 * (1 - keep * keep)) / (1 - M.back ** 2) : h.a + 2 * D * h.b + D * D * h.d + M.qT ** 2 * aD;
        const d = h.d + (M.qP * h.P) ** 2 * Math.min(aD, 4);
        const b = h.b + D * h.d;
        const S = a + R, e = t - T1, z = (e * e) / S;
        let c = h.c + 0.5 * (z < K.cap ? z : 2 * Math.sqrt(K.cap * z) - K.cap) + 0.5 * Math.log(S / R0);
        const nb = Math.floor(p / BEAT) - Math.floor(h.pos / BEAT);
        let mode = h.mode, last = h.last;
        if (nb > 0) { last = h.mode > 1 ? h.mode : h.last; mode = 1; c += K.beat * Math.min(nb, 6) + (o.known && f ? (levelOf(f) === 1 ? OFF_HALF : OFF_FINE) : 0); }
        if (!i && o.known && p < 0 && p >= -6) c += EARLY;
        if (same) c += merge;
        else {
          const m1 = JOIN[mode][sub];
          if (m1 > 12) continue;
          if (m1 !== mode) { c += penOf(m1, last) - (mode === 1 ? 0 : penOf(mode, last)); mode = m1; }
          c += lev[i][levelOf(f)];
        }
        const g = z > K.cap ? Math.sqrt(K.cap / z) : 1;
        const kT = (g * a) / S, kP = (g * b) / S;
        let P = h.P + kP * e;
        if (o.known) P = Math.min(o.known.period * 1.9, Math.max(o.known.period / 1.7, P)); // however slow: a dotted beat at 30 is 3 s
        else if (P < 230 || P > 2600) continue;
        const key = ((cls(P) * 8 + (Math.round(Math.log2(P) * 24) & 7)) * 32 + mode) * 64 + f * 1 + (last % 3 === 0 ? 32 : 0);
        const was = best.get(key);
        if (was && was.c <= c) continue;
        best.set(key, { c, pos: p, T: T1 + kT * e, P, a: a * (1 - kT), b: b * (1 - kT), d: d - kP * b, mode, last, up: hi });
      }
    }
    const all = [...best.values()].sort((u, v) => u.c - v.c || u.pos - v.pos || u.P - v.P);
    if (!all.length) return []; // no reading fits
    const cnt = new Map<number, number>();
    const next: H[] = [];
    const c0 = all[0].c;
    for (const h of all) {
      const k = cls(h.P), m = cnt.get(k) ?? 0;
      if (next.length < width ? m < width / 3 : m < K.perTempoFree && !o.known) {
        if (h.c > c0 + 25 && (o.known || m >= 1)) continue;
        next.push(h); cnt.set(k, m + 1);
      }
    }
    parents.push(Int32Array.from(next, (h) => h.up)); poss.push(Int32Array.from(next, (h) => h.pos));
    hyps = next;
  }
  // read back
  const out: TrackResult[] = [];
  const order = hyps.map((_, i) => i).sort((a, b) => hyps[a].c - hyps[b].c || a - b);
  const seen: number[][] = [];
  for (const i of order) {
    if (out.length >= (o.known ? 1 : 10)) break;
    const pos = new Array<number>(n);
    let j = i;
    for (let k = n - 1; k >= 0; k--) { pos[k] = poss[k][j]; j = parents[k][j]; }
    // the same reading again (nearly the same length in beats)?
    const span = pos[n - 1] - pos[0], ph = ((pos[0] % BEAT) + BEAT) % BEAT;
    if (seen.some(([s, p]) => p === ph && Math.abs(s - span) <= 0.02 * span + 1)) continue;
    seen.push([span, ph]);
    const modes = new Map<number, number>();
    for (const p of pos) { const b = Math.floor(p / BEAT), f = p - b * BEAT; modes.set(b, JOIN[modes.get(b) ?? 1][SUB[f]]); }
    let ternary = 0, binary = 0;
    for (const m of modes.values()) { if (m === 3 || m === 6 || m === 12) ternary++; else if (m > 1) binary++; }
    out.push({ pos, period: hyps[i].P, cost: hyps[i].c, ternary, binary, modes });
  }
  return out;
}

export interface MeterReading {
  pos: number[];
  beats: number; beatType: number;
  /** ms per beat, mean over the playing */
  period: number;
  ternary: boolean;
  modes: Map<number, number>;
}

interface Candidate { r: TrackResult; m: number; off: number; ternary: boolean; period: number; x: number[] }

// What speaks for a bar reading; order = the x of meterCandidates. Fitted (softmax over the candidates, the expected mean
// of score_eval's meter, bar, rhythm, scale and place) on its `tune` pieces in f0-f3, most of them cut to 15-60 s.
// The pedal is left out: score_eval's player changes it exactly at the bar lines, a real one does not.
const W_METER = [-0.248, 2.24, 0.79, -1.18, 1.6, 5.76, 3.71, 3.21, -3.27, 8.45, 2.58, 1.2, 1.33, 4.88, 1.56, -4.33, -10.3, -1.73, -1.62, -0.505];

/** Every bar reading of every beat reading, with what speaks for it. `told`: the only bar to try,
 *  in beats, and whether these are divided in thirds. */
function meterCandidates(gs: Group[], F: Float64Array[], runs: TrackResult[], told?: { m: number; ternary: boolean }): Candidate[] {
  const n = gs.length;
  const odds = (w: number[], add: number) => F.map((x) => { const p = logit(w, x); return Math.log(p / (1 - p)) + add; });
  const down = odds(W_DOWN, 0.45), beatL = odds(W_BEAT, 0.68);
  const bits = (x: number) => { let c = 0; while (x) { c++; x &= x - 1; } return c; };
  const far = (r: TrackResult, among: TrackResult[]) => Math.min(4, Math.sqrt((r.cost - Math.min(...among.map((q) => q.cost))) / 10));
  const out: Candidate[] = [];
  for (const r of runs) {
    const span = Math.max(1, r.pos[n - 1] - r.pos[0]);
    const period = ((gs[n - 1].t - gs[0].t) / span) * BEAT || r.period;
    const first = Math.floor(r.pos[0] / BEAT), N = Math.floor(r.pos[n - 1] / BEAT) - first + 1;
    // by beat: where its onsets are, its pitch classes, the onset on it
    const mask = new Int32Array(N), pc = new Float64Array(N * 12), on = new Int32Array(N).fill(-1);
    let nOn = 0, onS = 0, plain = 0;
    for (let i = 0; i < n; i++) {
      const b = Math.floor(r.pos[i] / BEAT) - first, f = r.pos[i] - (b + first) * BEAT;
      mask[b] |= 1 << f;
      for (const x of gs[i].notes) pc[b * 12 + (x.pitch % 12)] += 1;
      if (f === 0) { if (on[b] < 0) on[b] = i; nOn++; onS += beatL[i]; }
    }
    for (const m of r.modes.values()) if (m === 1) plain++;
    const norm = new Float64Array(N);
    for (let b = 0; b < N; b++) { let s = 0; for (let k = 0; k < 12; k++) s += pc[b * 12 + k] ** 2; norm[b] = Math.sqrt(s); }
    const cos = (b: number, c: number) => { if (!norm[b] || !norm[c]) return 0.5; let s = 0; for (let k = 0; k < 12; k++) s += pc[b * 12 + k] * pc[c * 12 + k]; return s / (norm[b] * norm[c]); };
    // how alike beats this far apart are, in rhythm and harmony
    const LAGS = 12, alike = new Float64Array(LAGS + 1), harm = new Float64Array(LAGS + 1);
    for (let L = 1; L <= LAGS; L++) {
      let s = 0, h = 0, k = 0;
      for (let b = 0; b + L < N; b++) if (mask[b] || mask[b + L]) { s += bits(mask[b] & mask[b + L]) / bits(mask[b] | mask[b + L]); h += cos(b, b + L); k++; }
      if (k) { alike[L] = s / k; harm[L] = h / k; }
    }
    /** likeness k bars of m beats apart against that at the distances around it which are no whole bars */
    const gain = (v: Float64Array, m: number, k: number) => {
      if (m * k > LAGS || m * k >= N) return 0;
      let s = 0, c = 0;
      for (let L = Math.max(1, m * k - m + 1); L <= Math.min(LAGS, N - 1, m * k + m - 1); L++) if (L % m) { s += v[L]; c++; }
      return c ? v[m * k] - s / c : 0;
    };
    const cost = far(r, runs), own = far(r, runs.filter((q) => q.kind === r.kind));
    const ternary = told?.ternary ?? (r.ternary > r.binary && r.ternary >= 2);
    for (const m of told ? [told.m] : ternary ? [1, 2, 3, 4] : [2, 3, 4]) {
      // sums by place in the bar: beats with an onset, how much it sounds like a bar's first, beats, change of harmony
      const c = new Float64Array(m), d = new Float64Array(m), beats = new Float64Array(m), turn = new Float64Array(m);
      for (let b = 0; b < N; b++) {
        const k = b % m, i = on[b];
        beats[k]++;
        if (i >= 0) { c[k]++; d[k] += down[i]; }
        if (b) turn[k] += 1 - cos(b - 1, b);
      }
      const sum = (v: Float64Array) => v.reduce((s, x) => s + x, 0);
      /** mean at the bar's first beat against that at the others */
      const against = (v: Float64Array, w: Float64Array, k: number) => (w[k] && sum(w) > w[k] ? v[k] / w[k] - (sum(v) - v[k]) / (sum(w) - w[k]) : 0);
      for (let off = 0; off < m; off++) {
        let worst = Infinity;
        for (let k = 0; k < m; k++) if (k !== off && c[k] && c[off]) worst = Math.min(worst, d[off] / c[off] - d[k] / c[k]);
        const lead = (((r.pos[0] - (first + off) * BEAT) % (m * BEAT)) + m * BEAT) % (m * BEAT), z = against(d, c, off);
        out.push({
          r, m, off: first + off, ternary, period,
          x: [
            cost, z, Math.max(-6, Math.min(6, z * Math.sqrt(Math.min(40, c[off])))), Number.isFinite(worst) ? worst : 0, against(turn, beats, off),
            gain(alike, m, 1), gain(alike, m, 2), gain(harm, m, 2), gain(alike, m, 3), alike[1],
            // starts with the bar, or shortly before it
            lead === 0 ? 1 : 0, lead > 0 && lead >= (m - 1.5) * BEAT ? 1 : 0,
            onS / Math.max(1, nOn), plain / r.modes.size,
            // beats nobody would write: much over a second (ms per beat), under 0.4 s
            ternary ? Math.log(period / 650) : 0, Math.max(0, Math.log(period / 920)), Math.max(0, Math.log(380 / period)),
            m === 2 && !ternary ? 1 : 0, ternary && m > 2 ? 1 : 0, own,
          ],
        });
      }
    }
  }
  return out;
}

/** The likeliest beat and bar among free readings: positions shifted so that a bar starts at 0. `beats` / `beatType` =
 * the time signature, when only the tempo is unknown: it is the one returned, however little the playing sounds like it. */
export function findMeter(gs: Group[], F: Float64Array[], o: { apart?: boolean[]; beats?: number; beatType?: number } = {}): MeterReading | null {
  const thirds = o.beatType === 8 && o.beats! % 3 === 0;
  const m0 = o.beats ? (thirds ? o.beats / 3 : (o.beats * 4) / o.beatType!) : 0;
  const runs = trackBeats(gs, F, { apart: o.apart, ternary: thirds });
  if (!runs.length) return null;
  let best: Candidate | null = null, bs = -Infinity;
  // (a bar of 7/8 is no whole number of beats: its beat is looked for as if nothing were known)
  for (const c of meterCandidates(gs, F, runs, m0 && Number.isInteger(m0) ? { m: m0, ternary: thirds } : undefined)) {
    const s = c.x.reduce((sum, x, i) => sum + W_METER[i] * x, 0);
    if (s > bs + 1e-9) { bs = s; best = c; }
  }
  const { r, m, off, ternary, period } = best!;
  const pos = r.pos.map((p) => p - off * BEAT);
  const modes = new Map([...r.modes].map(([b, v]) => [b - off, v]));
  return { pos, beats: o.beats ?? (ternary ? 3 * m : m), beatType: o.beatType ?? (ternary ? 8 : 4), period, ternary, modes };
}
