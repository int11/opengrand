// A recording (capture.ts) turned into notation data: beats, quantized notes on two staves, key, pedal marks.
// Pure and deterministic; musicxml.ts writes the result. Time unit after quantizing = a tick, DIV per quarter note;
// tick 0 = beat 1 of bar 1 (the end of the count-in), a pickup has negative ticks.
//
// Steps:
//  1. tempo / meter: the given ones (metronome, count-in), or estimateTempo (optional, simple grid search); then
//     followTempo adapts phase and period to the player onset by onset (a player drifts from any fixed grid).
//  2. chords: onsets within chordMs of a group's first onset are one onset (their mean).
//  3. grid per quarter beat: the subdivision (1, 2, 4 straight; 3, 6 triplets) with the least cost = squared
//     timing error (in units of SIGMA_MS) + a complexity penalty; onsets snap to it (the next downbeat included).
//  4. ends: a note held >= 3/4 of the way to the next onset on its staff lasts to it (legato); otherwise its
//     value = held / 0.9 from the snapped onset, snapped to quarters (>= 1.75 quarters) or eighths / triplet eighths.
//  5. hands: beam search over the onsets in time order; at each one the chord is cut at one pitch (upper part right
//     hand, lower part left - hands do not cross inside one chord), cost = distance of each hand's mean pitch from
//     where it was + a stretch penalty (> a fifth, steep > an octave) + a pull to its side of middle C + a jump
//     penalty - a bonus for cutting at the chord's widest gap.
//  6. key: Krumhansl-Kessler profiles on the duration-weighted pitch classes (key.ts).
//  7. damper pedal: CC 64 crossing 64 = down / up, snapped to the grid.
import type { Meter, PerfNote, PerfPedal, Recording } from "./capture.ts";
import { estimateKey, keyName, keyOf, type Key } from "./key.ts";

/** Ticks per quarter note: 1, 2, 3, 4 and 6 subdivisions all land on whole ticks. */
export const DIV = 12;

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
}

export interface QChord {
  /** tick of the onset */
  start: number;
  /** ticks until it ends (the next onset on the staff at most) */
  dur: number;
  /** MIDI keys, low to high */
  pitches: number[];
}

export interface Transcription {
  meter: Meter;
  origin: number;
  key: Key;
  /** ticks of the pickup before bar 1 (0 = none; whole beats) */
  pickup: number;
  /** ticks of a full bar */
  measureTicks: number;
  /** [right hand / treble, left hand / bass] */
  staves: [QChord[], QChord[]];
  /** quarter beats (index = floor(tick / DIV)) written with a triplet grid */
  tripletBeats: Set<number>;
  /** damper pedal changes */
  pedals: { tick: number; down: boolean }[];
  /** where each recorded note is written: index in rec.notes, tick of the chord, staff (0 = right). Notes that are part
   * of an ornament are not listed. */
  placed?: { note: number; tick: number; staff: 0 | 1 }[];
  report: TranscribeReport;
}

export interface TranscribeReport {
  tempoEstimated: boolean;
  bpm: number;
  meter: string;
  key: string;
  notes: number;
  onsets: number;
  /** number of beats with each chosen subdivision */
  grid: Record<string, number>;
  /** notes per staff */
  staffNotes: [number, number];
  /** mean |onset - grid| in ms */
  meanErrorMs: number;
}

export const SIGMA_MS = 25;
const GRID_PENALTY: Record<number, number> = { 1: 0, 2: 0.3, 4: 1.2, 3: 1.6, 6: 3.5 };

interface Group { t: number; notes: PerfNote[] }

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
    const last = Math.max(0, ...w.keys());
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

interface Hyp { cost: number; posR: number; posL: number; assign: number[] }

/** Staff (0 = right/treble, 1 = left/bass) for each note of each onset group (pitches sorted low to high). */
export function splitHands(groups: number[][], beam = 24): number[][] {
  const MID = 60;
  let hyps: Hyp[] = [{ cost: 0, posR: 67, posL: 50, assign: [] }];
  for (const ps of groups) {
    const next: Hyp[] = [];
    for (const h of hyps) {
      // cut k: ps[0..k) left, ps[k..) right
      for (let k = 0; k <= ps.length; k++) {
        const L = ps.slice(0, k), R = ps.slice(k);
        const mean = (a: number[]) => a.reduce((s, x) => s + x, 0) / a.length;
        let c = 0;
        if (R.length) c += Math.abs(mean(R) - h.posR) * 0.5 + (R[R.length - 1] - R[0] > 12 ? (R[R.length - 1] - R[0] - 12) * 6 : 0);
        if (L.length) c += Math.abs(mean(L) - h.posL) * 0.5 + (L[L.length - 1] - L[0] > 12 ? (L[L.length - 1] - L[0] - 12) * 6 : 0);
        // a stretched hand costs, a compact one does not
        if (R.length > 1 && R[R.length - 1] - R[0] > 7) c += (R[R.length - 1] - R[0] - 7) * 0.4;
        if (L.length > 1 && L[L.length - 1] - L[0] > 7) c += (L[L.length - 1] - L[0] - 7) * 0.4;
        // each hand stays on its side of middle C
        for (const p of R) c += Math.max(0, MID - 5 - p) * 1.5;
        for (const p of L) c += Math.max(0, p - (MID + 4)) * 1.5;
        // the cut goes where the chord has its widest gap
        if (k > 0 && k < ps.length) c -= 0.3 * (ps[k] - ps[k - 1]);
        // a hand's nearest note far from where it was is a jump
        if (R.length && Math.abs(R[0] - h.posR) > 12) c += 3;
        if (L.length && Math.abs(L[L.length - 1] - h.posL) > 12) c += 3;
        next.push({
          cost: h.cost + c,
          posR: R.length ? 0.4 * h.posR + 0.6 * mean(R) : h.posR,
          posL: L.length ? 0.4 * h.posL + 0.6 * mean(L) : h.posL,
          assign: [...h.assign, k],
        });
      }
    }
    next.sort((a, b) => a.cost - b.cost || a.assign.join().localeCompare(b.assign.join()));
    hyps = next.slice(0, beam);
  }
  const best = hyps[0].assign;
  return groups.map((ps, i) => ps.map((_, j) => (j < best[i] ? 1 : 0)));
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

export function transcribe(rec: Recording, o: TranscribeOptions = {}): Transcription {
  let meter = o.meter ?? rec.meter;
  let origin = o.origin ?? (meter ? rec.countIn : undefined);
  let estimated = false;
  if (!meter || origin === undefined) {
    const e = estimateTempo(rec.notes);
    estimated = !meter;
    meter ??= e.meter;
    origin ??= e.origin;
  }
  const qms = 60000 / meter.bpm;
  const minStep = o.grid && o.grid !== "auto" ? qms / o.grid : qms / 6;
  const chordMs = Math.min(o.chordMs ?? 40, 0.5 * (o.grid === "auto" || !o.grid ? qms / 4 : minStep));
  const notes = rec.notes.filter((n) => n.off > n.on || n.off === n.on);
  const groups = groupOnsets(notes, chordMs);
  const fixed = (t: number) => (t - origin!) / qms;
  const qOf = o.follow === false ? fixed : followTempo(groups.map((g) => g.t), qms, origin).q;
  const subs = chooseGrid(groups.map((g) => qOf(g.t)), qms, o.grid ?? "auto");
  const snap = (x: number, s: number) => {
    const b = Math.floor(x + 1e-9);
    return Math.round((b + Math.round((x - b) * s) / s) * DIV);
  };

  // onsets on the grid; groups landing on one tick merge (a key struck twice keeps its longer note)
  const byTick = new Map<number, Map<number, { off: number; on: number }>>();
  let errSum = 0;
  for (const g of groups) {
    const x = qOf(g.t);
    const s = subs.get(Math.floor(x + 1e-9)) ?? 2;
    const tick = snap(x, s);
    errSum += Math.abs(tick / DIV - x) * qms;
    const m = byTick.get(tick) ?? byTick.set(tick, new Map()).get(tick)!;
    for (const n of g.notes) {
      const prev = m.get(n.pitch);
      if (!prev || n.off - n.on > prev.off - prev.on) m.set(n.pitch, { on: n.on, off: n.off });
    }
  }
  const ticks = [...byTick.keys()].sort((a, b) => a - b);
  const pitchGroups = ticks.map((t) => [...byTick.get(t)!.keys()].sort((a, b) => a - b));
  const hands = splitHands(pitchGroups);

  const triplet = (b: number) => {
    const s = subs.get(b);
    return s === 3 || s === 6;
  };
  const staves: [QChord[], QChord[]] = [[], []];
  for (const st of [0, 1] as const) {
    const ons: { tick: number; notes: { pitch: number; on: number; off: number }[] }[] = [];
    ticks.forEach((t, i) => {
      const ns = pitchGroups[i].filter((_, j) => hands[i][j] === st).map((p) => ({ pitch: p, ...byTick.get(t)!.get(p)! }));
      if (ns.length) ons.push({ tick: t, notes: ns });
    });
    ons.forEach((c, i) => {
      const nextTick = i + 1 < ons.length ? ons[i + 1].tick : Infinity;
      const off = Math.max(...c.notes.map((n) => n.off));
      const on = Math.min(...c.notes.map((n) => n.on));
      // releases come early (detached playing, ~75-100 % of the value): the value is taken as held / 0.9 from the
      // snapped onset, on quarters for values of 1.75 quarters and more, else on eighths (triplet eighths)
      const held = qOf(off) - qOf(on);
      const value = held / 0.9;
      let end: number;
      if (nextTick !== Infinity && held >= (0.75 * (nextTick - c.tick)) / DIV) end = nextTick;
      else {
        const x = c.tick / DIV + value;
        end = snap(x, value >= 1.75 ? 1 : triplet(Math.floor(x + 1e-9)) ? 3 : 2);
      }
      const s0 = subs.get(Math.floor(c.tick / DIV)) ?? 2;
      end = Math.max(end, c.tick + DIV / Math.min(s0, 4));
      end = Math.min(end, nextTick);
      staves[st].push({ start: c.tick, dur: end - c.tick, pitches: c.notes.map((n) => n.pitch).sort((a, b) => a - b) });
    });
  }

  // key
  const key = o.key
    ? keyOf(o.key.fifths, o.key.minor)
    : estimateKey(notes.map((n) => ({ pitch: n.pitch, weight: Math.min(2000, Math.max(50, n.off - n.on)) })));

  // bars
  const measureTicks = (DIV * 4 * meter.beats) / meter.beatType;
  const beatTicks = (DIV * 4) / meter.beatType;
  const first = Math.min(0, ...staves.flat().map((c) => c.start));
  let pickup = first < 0 ? Math.ceil(-first / beatTicks) * beatTicks : 0;
  // a "pickup" of a whole bar or more is played bars before bar 1: keep it as full bars (pickup = the remainder)
  const fullBefore = Math.floor(pickup / measureTicks);
  pickup -= fullBefore * measureTicks;
  if (fullBefore > 0) {
    const shift = fullBefore * measureTicks;
    for (const s of staves) for (const c of s) c.start += shift;
    origin -= shift / DIV * qms;
  }
  const shiftTicks = fullBefore * measureTicks;

  // pedal
  const pedals: { tick: number; down: boolean }[] = [];
  if (o.pedal ?? true) {
    for (const p of damperChanges(rec.pedals)) {
      const x = qOf(p.t) + shiftTicks / DIV;
      const s = Math.min(subs.get(Math.floor(x + 1e-9)) ?? 2, 4);
      const tick = Math.max(-pickup, snap(x, s));
      const last = pedals[pedals.length - 1];
      if (last && last.tick === tick && last.down !== p.down && !p.down) { pedals.pop(); continue; } // down and up at once: nothing
      pedals.push({ tick, down: p.down });
    }
  }

  const tripletBeats = new Set<number>();
  for (const [b, s] of subs) if (s === 3 || s === 6) tripletBeats.add(b + shiftTicks / DIV);
  const grid: Record<string, number> = {};
  for (const s of subs.values()) grid[s] = (grid[s] ?? 0) + 1;
  return {
    meter,
    origin,
    key,
    pickup,
    measureTicks,
    staves,
    tripletBeats,
    pedals,
    report: {
      tempoEstimated: estimated,
      bpm: meter.bpm,
      meter: `${meter.beats}/${meter.beatType}`,
      key: keyName(key),
      notes: notes.length,
      onsets: groups.length,
      grid,
      staffNotes: [staves[0].reduce((s, c) => s + c.pitches.length, 0), staves[1].reduce((s, c) => s + c.pitches.length, 0)],
      meanErrorMs: groups.length ? Math.round((errSum / groups.length) * 10) / 10 : 0,
    },
  };
}
