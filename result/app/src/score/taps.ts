// The beat told after playing: the take is heard again and the player taps along; the taps say where the beats are.
// Pure and deterministic; transcribe.ts uses it in place of the beat tracker (option beatTimes), ui/scoreview/taps.ts
// collects the taps.
//
// A person taps with errors of their own, so the taps are read against the notes:
//  1. repairTaps: a tap that bounced goes, a tap that was missed is put in. A long wait with nothing played in it is a
//     held note, not a missed tap.
//  2. the constant delay (hearing, hand, sound path): the shift that puts the taps on the notes best.
//  3. refine: each beat goes to a note near its tap or stays between notes (Viterbi over a few places per beat).
//     Cost = distance from the tap + a jump in tempo + how well the notes between two beats fall on an even division.
//  4. notes before the first and after the last tap: the beat goes on in the tempo next to them, led a little by the notes.
import { onsetFeatures, type Group } from "./beats.ts";

/** Ticks per quarter, as in notevalues.ts DIV. */
const QUARTER = 12;

export interface TapInput {
  /** ms, in the time of the recording */
  times: number[];
  /** ticks from tap to tap (12 = a quarter) */
  unit: number;
  /** index of a tap that is beat 1 of a bar; may lie outside the taps */
  down: number;
  /** ticks of a beat: 12, or 18 where beats are dotted quarters */
  beat: number;
  /** every tap is one step from the last: none put in, none taken out */
  exact?: boolean;
}

export interface TapBeats {
  /** ms of each step, from before the first note to after the last; a step is a beat, or a tap where taps are closer */
  times: number[];
  /** ticks of a step */
  step: number;
  /** index in `times` of the beat 1 that was told */
  down: number;
  /** tick of each onset group, 0 = that beat 1 */
  ticks: number[];
  /** beat of `beat` ticks (0 = the one of that beat 1) -> its subdivision, where notes are */
  subs: Map<number, number>;
  /** ms the taps came late */
  delay: number;
  /** ms per beat over the beats that were tapped */
  period: number;
  added: number;
  removed: number;
}

export const TAP = {
  /** scatter of the taps (ms) before it is measured, and the least and most it is taken for */
  tap: 48, tapMin: 18, tapMax: 75,
  /** scatter of a note inside a beat: ms, and as a share of the beat */
  note: 22, noteShare: 0.028,
  /** change of tempo from beat to beat, standard deviation of the log; from this cost on it is a stop */
  tempo: 0.08, tempoCap: 5,
  /** a note on the beat, by how much it sounds like one */
  onBeat: 2,
  /** steps of a run of notes: standard deviation of the log */
  run: 0.17,
  /** a stop (a held note, a breath) where the notes speak for one */
  stop: 5,
  /** a tap missed; a tap doubled; a stop where the notes go on */
  missed: 3.6, bounced: 4.5, hesitate: 7,
  merge: 2.5, again: 7, cap: 6,
  /** the delay most people have here, and its spread */
  delay: 55, delaySd: 75, delayW: 1,
};
/** What the divisions of a beat cost (as in beats.ts TUNE). */
const PEN: Record<number, number> = { 1: 0, 2: 0.3, 4: 1.3, 3: 2.2, 6: 4, 8: 4.2, 12: 6.5 };
const PEN3: Record<number, number> = { 1: 0, 3: 0.2, 2: 3, 6: 1.3, 12: 4.2 };
/** What the divisions of a tapped eighth cost, in a beat of two and of three. */
const PEN_8: Record<number, number> = { 1: 0, 2: 0.5, 3: 3, 4: 3.5 }, PEN3_8: Record<number, number> = { 1: 0, 2: 0.6, 4: 3.5 };

const median = (a: number[]) => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : 0; };
/** First index with a[i] >= t. */
function from(a: number[], t: number): number {
  let lo = 0, hi = a.length;
  while (lo < hi) { const m = (lo + hi) >> 1; if (a[m] < t) lo = m + 1; else hi = m; }
  return lo;
}

/** Taps with the bounced ones out and the missed ones in. `at[i]` = where tap i stands in the result (a bounced one:
 *  where the tap it doubled stands). `onsets`: ms of the notes, sorted.
 *  A beam over the taps: each is 0 (bounced), 1, 2, 3 or 4 beats after the last, or 1 after a stop; a Kalman filter
 *  (time, ms per beat) says how well it fits. Read for steady and for loose tappers, the cheapest counts. */
export function repairTaps(taps: number[], onsets: number[] = []): { times: number[]; at: number[]; added: number; removed: number } {
  const n = taps.length;
  if (n < 3) return { times: [...taps], at: taps.map((_, i) => i), added: 0, removed: 0 };
  const BEAM = 16, { missed: MISSED, bounced: BOUNCED, hesitate: STOP } = TAP;
  const start = median(taps.slice(1, 9).map((t, i) => t - taps[i]));
  // notes from tap to tap: a missed tap has the notes of two beats in it
  const played = taps.slice(1).map((t, i) => from(onsets, t - 0.15 * start) - from(onsets, taps[i] - 0.15 * start));
  const usual = played.map((_, i) => median(played.slice(Math.max(0, i - 5), i + 6)) + 0.5);
  const notes = (i: number, m: number) => (onsets.length ? m * usual[i] - (played[i] + 0.5) * Math.log(m * usual[i]) : 0);
  const step0 = median(onsets.slice(1).map((t, i) => t - onsets[i]));
  const waits = taps.slice(1).map((t, i) => {
    let last = taps[i], w = 0;
    for (let o = from(onsets, last); o < onsets.length && onsets[o] < t; o++) { w = Math.max(w, onsets[o] - last); last = onsets[o]; }
    return Math.max(w, t - last);
  });
  interface Hyp { cost: number; t: number; p: number; a: number; b: number; c: number; step: number; up: Hyp | null }
  let best: Hyp | null = null;
  for (const sd of [15, 25, 40, 60]) {
    const R = sd * sd;
    let beam: Hyp[] = [0.5, 1].map((k) => ({ cost: k === 1 ? 0 : MISSED * 2, t: taps[0], p: start * k, a: R, b: 0, c: (0.15 * start) ** 2, step: 0, up: null }));
    for (let k = 1; k < n; k++) {
      const next: Hyp[] = [];
      // a stop: the longest silence between the two taps is what makes them so far apart, the rest is one beat
      const wait = waits[k - 1], rest = taps[k] - taps[k - 1] - wait + step0;
      const stopped = (p: number) => onsets.length > 0 && wait > 1.6 * step0 && rest < 1.35 * p;
      for (const h of beam) for (let m = 0; m <= 4; m++) {
        const t = h.t + m * h.p, a = h.a + 2 * m * h.b + m * m * h.c + m * (0.015 * h.p) ** 2, b = h.b + m * h.c, c = h.c + m * (0.05 * h.p) ** 2;
        const e = taps[k] - t, S = a + R;
        if (m === 0) {
          const gap = taps[k] - taps[k - 1];
          if (gap < 0.5 * h.p && h.step !== 0) next.push({ ...h, cost: h.cost + BOUNCED + (gap / 150) ** 2, step: 0, up: h });
          continue;
        }
        const cost = h.cost + notes(k - 1, m) + (e * e) / (2 * S) + Math.log(S / 100) / 2 + (m > 1 ? MISSED * (m - 1) : 0);
        const ka = a / S, kb = b / S;
        next.push({ cost, t: t + ka * e, p: Math.max(80, h.p + kb * e), a: a - ka * a, b: b - ka * b, c: c - kb * b, step: m, up: h });
        if (m === 1 && e > 0.35 * h.p) next.push({ cost: h.cost + notes(k - 1, 1) + (stopped(h.p) ? TAP.stop : STOP) + Math.log(S / 100) / 2, t: taps[k], p: h.p, a: R, b: 0, c, step: 1, up: h });
      }
      next.sort((x, y) => x.cost - y.cost);
      beam = next.slice(0, BEAM);
    }
    if (!best || beam[0].cost < best.cost) best = beam[0];
  }
  const step: number[] = [];
  for (let h: Hyp | null = best; h; h = h.up) step.push(h.step);
  step.reverse();
  // a gap hardly longer than those next to it is a slower beat, not two, and one hardly shorter a beat too: the filter
  // lags where the tempo swings widely
  const beside = (k: number, dir: 1 | -1) => {
    for (let j = k + dir; j > 0 && j < n; j += dir) if (step[j] === 1) return taps[j] - taps[j - 1];
    return 0;
  };
  for (;;) {
    let least = 1.5, which = 0;
    for (let k = 1; k < n; k++) if (step[k] > 1) {
      const next = Math.max(beside(k, -1), beside(k, 1)), x = next ? (taps[k] - taps[k - 1]) / next : Infinity;
      if (x < least) { least = x; which = k; }
    }
    if (!which) break;
    step[which] = 1;
  }
  for (let k = 1; k < n; k++) if (step[k] > 2) {
    const l = beside(k, -1), r = beside(k, 1), near = l && r ? (l + r) / 2 : l || r;
    if (near) step[k] = Math.max(2, Math.min(step[k], Math.round((taps[k] - taps[k - 1]) / near)));
  }
  for (let k = 1; k < n; k++) if (step[k] === 0) {
    // a tap and the one it doubled lie in one beat; two short beats are longer together
    const near = (beside(k, -1) + (k + 2 < n ? taps[k + 2] - taps[k + 1] : beside(k, -1))) / 2;
    if (taps[k] - taps[k - 1] > 0.5 * near || (k + 1 < n && taps[k + 1] - taps[k - 1] > 1.45 * near)) step[k] = 1;
  }
  // twice as long as the even beats on both sides, and played through: a missed one, stop or not
  for (let k = 2; k + 1 < n; k++) if (step[k] === 1 && step[k - 1] === 1 && step[k + 1] === 1) {
    const l = taps[k - 1] - taps[k - 2], r = taps[k + 1] - taps[k], x = (2 * (taps[k] - taps[k - 1])) / (l + r);
    if (x > 1.7 && x < 2.3 && Math.abs(Math.log(l / r)) < 0.18 && waits[k - 1] < 1.25 * Math.min(l, r)) step[k] = 2;
  }
  const times = [taps[0]], at = [0];
  let added = 0, removed = 0;
  for (let k = 1; k < n; k++) {
    const last = times[times.length - 1], m = step[k];
    if (m === 0) removed++;
    for (let j = 1; j < m; j++) { times.push(last + (j * (taps[k] - last)) / m); added++; }
    if (m) times.push(taps[k]);
    at.push(times.length - 1);
  }
  return { times, at, added, removed };
}

// as W_BEAT in beats.ts
const W = [-0.99, 0.66, -0.34, 0.41, 0.41, 0.67, 2.04, 0.23, -0.25];
const strength = (x: Float64Array) => { let s = W[0]; for (let i = 0; i < x.length; i++) s += W[i + 1] * x[i]; return 1 / (1 + Math.exp(-s)); };

export function readTaps(groups: Group[], input: TapInput): TapBeats | null {
  const beat = Math.min(input.unit, input.beat), ratio = input.beat / beat;
  const pens = Object.entries(input.beat === 18 ? (ratio > 1 ? PEN3_8 : PEN3) : ratio > 1 ? PEN_8 : PEN).map(([m, p]) => [Number(m), p] as const);
  const on = groups.map((g) => g.t), F = onsetFeatures(groups).map(strength);
  const apart = groups.map((g, i) => i > 0 && g.notes.some((x) => groups[i - 1].notes.some((y) => y.pitch === x.pitch)));
  const raw = [...input.times].sort((a, b) => a - b);
  if (raw.length < 2 || !groups.length) return null;
  const fixed = input.exact ? { times: raw, at: raw.map((_, i) => i), added: 0, removed: 0 } : repairTaps(raw, on);
  const at = fixed.at, n = fixed.times.length;
  // the told beat 1, counted in repaired taps
  const down = input.down < 0 ? input.down : input.down >= raw.length ? input.down - raw.length + n : at[input.down];
  const T = fixed.times, unit = input.unit;
  const usual = median(T.slice(1).map((t, i) => t - T[i])) * (beat / unit);

  // beats under the taps, in between where a tap is more than one (from here on a "beat" is a step)
  const b0 = Math.ceil(((0 - down) * unit) / beat - 1e-9), b1 = Math.floor(((n - 1 - down) * unit) / beat + 1e-9);
  const seen: number[] = [];
  for (let b = b0; b <= b1; b++) {
    const x = (b * beat) / unit + down, i = Math.min(n - 1, Math.floor(x + 1e-9)), f = x - i;
    seen.push(f < 1e-6 ? T[i] : T[i] + f * (T[i + 1] - T[i]));
  }
  if (seen.length < 2) return null;
  const between = unit > beat ? 0.05 * usual : 0;

  /** Notes [i, j) against `m` even parts of the beat from a to b. */
  const partCost = (a: number, b: number, i: number, j: number, m: number): number => {
    const len = b - a, s = Math.hypot(TAP.note, TAP.noteShare * len);
    let c = 0, prev = -1;
    // parts shorter than a hand plays (ms)
    if (len / m < 55) c += 6;
    for (let k = i; k < j; k++) {
      const x = ((on[k] - a) / len) * m, g = Math.round(x), e = ((x - g) * len) / m / s;
      c += Math.min(TAP.cap, (e * e) / 2);
      if (g === prev) c += apart[k] ? TAP.again : TAP.merge;
      prev = g;
    }
    return c;
  };
  /** As many notes as parts, one after the other: they may slow down or hurry, only each step is weighed. */
  const runCost = (a: number, b: number, i: number, j: number): number => {
    const want = (b - a) / (j - i);
    if (want < 55 || on[i] - a > 0.25 * want) return Infinity;
    let c = 0;
    for (let k = i; k < j; k++) {
      const d = (k + 1 < j ? on[k + 1] : b) - (k === i ? a : on[k]);
      const e = Math.log(Math.max(10, d) / want);
      c += Math.min(TAP.cap, (e * e) / 2 / (TAP.run ** 2 + 2 * (TAP.note / want / 1.5) ** 2));
    }
    return c;
  };
  const best = (a: number, b: number): { m: number; cost: number; run?: boolean } => {
    const i = from(on, a - 1), j = from(on, b - 1);
    if (i === j) return { m: 1, cost: 0 };
    let r: { m: number; cost: number; run?: boolean } = { m: 1, cost: Infinity };
    for (const [m, p] of pens) {
      if (p >= r.cost) continue;
      const c = p + partCost(a, b, i, j, m);
      if (c < r.cost) r = { m, cost: c };
      if (m > 2 && m === j - i) {
        const e = p + runCost(a, b, i, j);
        if (e < r.cost) r = { m, cost: e, run: true };
      }
    }
    return r;
  };

  const refine = (delay: number, sd: number, upTo = seen.length): { times: number[]; cost: number } => {
    const N = Math.min(upTo, seen.length);
    interface Place { t: number; c: number }
    const places: Place[][] = [];
    for (let k = 0; k < N; k++) {
      const t = seen[k] - delay, s = Math.hypot(sd, between);
      const room = 0.42 * Math.min(k ? seen[k] - seen[k - 1] : Infinity, k + 1 < seen.length ? seen[k + 1] - seen[k] : Infinity);
      const w = Math.min(room, 2.8 * s);
      const off = (x: number) => ((x - t) / s) ** 2 / 2;
      const ps: Place[] = [];
      for (let i = from(on, t - w); i < on.length && on[i] <= t + w; i++) ps.push({ t: on[i], c: off(on[i]) - TAP.onBeat * F[i] });
      ps.sort((a, b) => a.c - b.c);
      ps.length = Math.min(ps.length, 6);
      const notes = ps.length;
      for (const x of [-1.5, -0.75, 0, 0.75, 1.5]) {
        const v = t + Math.max(-w, Math.min(w, x * s));
        if (ps.every((p) => Math.abs(p.t - v) > 7)) {
          // a note right beside is this beat's note too
          let c = off(v), i = from(on, v - 24);
          if (notes && i < on.length && on[i] <= v + 24) c -= TAP.onBeat * F[i] * 0.8;
          ps.push({ t: v, c });
        }
      }
      places.push(ps);
    }
    // state: the places of the last two beats
    let cost = places[0].map((p) => places[1].map((q) => p.c + q.c + (q.t > p.t + 60 ? best(p.t, q.t).cost : 1e6)));
    const back: Int16Array[][] = [];
    for (let k = 2; k < N; k++) {
      const A = places[k - 2], B = places[k - 1], C = places[k];
      const next = B.map(() => C.map(() => Infinity)), bk = B.map(() => new Int16Array(C.length));
      B.forEach((b, i) => C.forEach((c, j) => {
        const len = c.t - b.t;
        const own = c.c + (len > 60 ? best(b.t, c.t).cost : 1e6);
        for (let h = 0; h < A.length; h++) {
          const before = b.t - A[h].t;
          const r = before > 60 && len > 60 ? Math.log(len / before) / TAP.tempo : 100;
          const x = cost[h][i] + own + Math.min(TAP.tempoCap, (r * r) / 2);
          if (x < next[i][j]) { next[i][j] = x; bk[i][j] = h; }
        }
      }));
      cost = next;
      back.push(bk);
    }
    let bi = 0, bj = 0;
    cost.forEach((r, i) => r.forEach((c, j) => { if (c < cost[bi][bj]) { bi = i; bj = j; } }));
    const total = cost[bi][bj], idx = [bj, bi];
    for (let k = back.length - 1; k >= 0; k--) idx.push(back[k][idx[idx.length - 1]][idx[idx.length - 2]]);
    idx.reverse();
    return { times: idx.map((x, k) => places[k][x].t), cost: total };
  };

  // the delay: where the taps, moved back by it, meet the strongest notes; the best few are read in full
  const fit = (d: number) => {
    let s = 0;
    for (const x of seen) {
      let m = 0;
      for (let i = from(on, x - d - 80); i < on.length && on[i] <= x - d + 80; i++) m = Math.max(m, (0.4 + F[i]) * Math.exp(-(((on[i] - x + d) / 35) ** 2) / 2));
      s += m;
    }
    return s / seen.length;
  };
  const away = (d: number) => ((d - TAP.delay) / TAP.delaySd) ** 2 / 2;
  const tries: { d: number; s: number }[] = [];
  for (let d = -140; d <= 260; d += 5) tries.push({ d, s: fit(d) - 0.06 * away(d) });
  const tops = tries.filter((x, i) => (i === 0 || tries[i - 1].s <= x.s) && (i === tries.length - 1 || tries[i + 1].s < x.s)).sort((a, b) => b.s - a.s).slice(0, 4);
  const LOOK = 160;
  let delay = TAP.delay, low = Infinity;
  for (const { d } of tops) {
    const c = refine(d, TAP.tap, LOOK).cost + TAP.delayW * away(d) * Math.sqrt(Math.min(LOOK, seen.length));
    if (c < low) { low = c; delay = d; }
  }
  // what is left between the taps and the beats: a better delay, and how steady this tapper is
  let sd = TAP.tap, times = refine(delay, sd).times;
  for (let r = 0; r < 2; r++) {
    const e = seen.map((x, k) => x - times[k]), m = median(e);
    delay = m;
    sd = Math.max(TAP.tapMin, Math.min(TAP.tapMax, 0.4 * TAP.tap + 0.98 * median(e.map((x) => Math.abs(x - m)))));
    times = refine(delay, sd).times;
  }

  // on beyond the taps, both ways
  const period = (times[times.length - 1] - times[0]) / (times.length - 1);
  const goOn = (edge: number, len: number, dir: 1 | -1, end: number): number[] => {
    const out: number[] = [];
    let t = edge, p = len;
    while (dir * (end - t) > 0 && out.length < 1e5) {
      const want = t + dir * p;
      let e = 0, low = Infinity;
      for (let i = from(on, want - 0.13 * p); i < on.length && on[i] <= want + 0.13 * p; i++) {
        const c = Math.abs(on[i] - want) - 40 * F[i];
        if (c < low) { low = c; e = on[i] - want; }
      }
      t = want + 0.7 * e;
      p = Math.max(0.7 * len, Math.min(1.5 * len, p + 0.25 * dir * e));
      out.push(t);
    }
    return out;
  };
  const steps = times.slice(1).map((t, i) => t - times[i]);
  const mean = (a: number[]) => a.reduce((x, y) => x + y, 0) / a.length;
  const tail = goOn(times[times.length - 1], Math.min(mean(steps.slice(-4)), 1.6 * median(steps)), 1, on[on.length - 1] + 1);
  const head = goOn(times[0], mean(steps.slice(0, 4)), -1, on[0]).reverse();
  const all = [...head, ...times, ...tail], zero = head.length - b0;
  const joined = (a: number, b: number) => (a % b === 0 ? a : b % a === 0 ? b : 12);
  const ticks: number[] = [], subs = new Map<number, number>();
  for (let k = 0; k + 1 < all.length; k++) {
    const i = from(on, all[k] - 1), j = from(on, all[k + 1] - 1);
    if (i === j) continue;
    const { m, run } = best(all[k], all[k + 1]);
    for (let x = i; x < j; x++) {
      const g = run ? x - i : Math.round(((on[x] - all[k]) / (all[k + 1] - all[k])) * m);
      ticks[x] = (k - zero) * beat + (g * beat) / m;
      if (g < m) {
        const b = Math.floor((k - zero) / ratio);
        subs.set(b, joined(subs.get(b) ?? 1, m * ratio));
      }
    }
  }
  return { times: all, step: beat, down: zero, ticks, subs, delay, period: period * ratio, added: fixed.added, removed: fixed.removed };
}

/** Ticks at any time by the beats, 0 = beat `down`; past both ends in the tempo of the nearest beats. */
export function tickOf(times: number[], down: number, beat: number): (t: number) => number {
  const n = times.length;
  const a = Math.min(4, n - 1), before = (times[a] - times[0]) / a, after = (times[n - 1] - times[n - 1 - a]) / a;
  return (t) => {
    if (t <= times[0]) return ((t - times[0]) / before - down) * beat;
    if (t >= times[n - 1]) return ((t - times[n - 1]) / after + n - 1 - down) * beat;
    const i = from(times, t) - 1;
    return (i + (t - times[i]) / (times[i + 1] - times[i]) - down) * beat;
  };
}

/** What can be tapped in a meter, the beat it is felt in first: ticks from tap to tap. */
export function tapUnits(beats: number, beatType: number): number[] {
  const bar = (QUARTER * 4 * beats) / beatType;
  if (beatType === 8 && beats % 3 === 0) return [18, 6];
  if (beatType === 2) return [24, 12];
  return bar % 24 === 0 ? [12, 24, 6] : [12, bar, 6];
}

/** Taps as they were made: ms of the recording, the ticks from tap to tap, the index of one that is beat 1 of a bar. */
export interface Tapped { times: number[]; unit: number; down: number; /** every tap is one step from the last */ exact?: boolean }

/** Taps made in the time signature `from`, read in `to`: the same beats with other bar lines. A tap stays a beat; where
 *  `to` has no beat of that length (3/4 as 6/8, half notes in 3/4), the time between two taps is divided. */
export function fitTaps(o: Tapped, from: readonly [number, number], to: readonly [number, number]): Tapped {
  const units = tapUnits(...to), beat = tapUnits(...from)[0];
  const same = (o.unit * from[1]) / to[1];
  if (from[0] === to[0] && units.includes(same)) return { ...o, unit: same }; // 3/8 as 3/4: only the note values
  if (units.includes(o.unit)) return o;
  const bars = from[0] * to[1] === to[0] * from[1];
  let unit = units[0], n = o.unit / beat;
  if (bars || (beat === 18) === (unit === 18) || n % 1) { // not a beat for a beat
    unit = [...units].sort((a, b) => b - a).find((u) => o.unit % u === 0) ?? QUARTER / 2;
    n = o.unit / unit;
  }
  if (n === 1 || n % 1) return { ...o, unit };
  const times = o.times.flatMap((x, i) => (i + 1 < o.times.length ? Array.from({ length: n }, (_, k) => x + ((o.times[i + 1] - x) * k) / n) : [x]));
  return { ...o, times, unit, down: o.down * n };
}
