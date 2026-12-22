// Key estimate (Temperley's key profiles against a duration-weighted pitch-class histogram) and spelling of
// MIDI keys as note names consistent with that key (line of fifths).

export interface Key {
  /** key signature: -7 (7 flats) .. 7 (7 sharps) */
  fifths: number;
  minor: boolean;
  /** pitch class of the tonic, 0 = C */
  tonic: number;
}

// Temperley (1999) profiles, C major / C minor. Against the key signatures of the 109 library pieces that keep one:
// first 4 bars 101 right (Krumhansl-Kessler 79), first 16 bars 99 (71), whole piece 105 (91). Krumhansl-Kessler leans
// to the dominant: do re mi fa sol sol sol came out as G major.
const MAJOR = [5, 2, 3.5, 2, 4.5, 4, 2, 4.5, 2, 3.5, 1.5, 4];
const MINOR = [5, 2, 3.5, 4.5, 2, 4, 2, 4.5, 3.5, 2, 1.5, 4];

function corr(a: number[], b: number[]): number {
  const n = a.length;
  const ma = a.reduce((s, x) => s + x, 0) / n;
  const mb = b.reduce((s, x) => s + x, 0) / n;
  let num = 0, da = 0, db = 0;
  for (let i = 0; i < n; i++) {
    num += (a[i] - ma) * (b[i] - mb);
    da += (a[i] - ma) ** 2;
    db += (b[i] - mb) ** 2;
  }
  return da && db ? num / Math.sqrt(da * db) : 0;
}

/** Signature of a major key on `tonic` (-6..6; F# = 6, Db = -5). */
export function majorFifths(tonic: number): number {
  const f = (((tonic * 7) % 12) + 12) % 12;
  return f > 6 ? f - 12 : f;
}

export function keyOf(fifths: number, minor: boolean): Key {
  const majTonic = (((fifths * 7) % 12) + 12) % 12;
  return { fifths, minor, tonic: minor ? (majTonic + 9) % 12 : majTonic };
}

/** The best key for notes weighted by `weight` (default 1 each); C major when there is nothing to go by. */
export function estimateKey(notes: { pitch: number; weight?: number }[]): Key & { score: number } {
  const h = new Array(12).fill(0);
  for (const n of notes) h[n.pitch % 12] += n.weight ?? 1;
  let best = { fifths: 0, minor: false, tonic: 0, score: -2 };
  for (const minor of [false, true]) {
    for (let t = 0; t < 12; t++) {
      const prof = minor ? MINOR : MAJOR;
      const rot = h.map((_, i) => prof[(i - t + 12) % 12]);
      const s = corr(h, rot);
      // ties: fewer accidentals in the signature, then major
      const fifths = minor ? (t === 3 ? -6 : majorFifths((t + 3) % 12)) : majorFifths(t); // E flat minor, not D sharp
      if (s > best.score + 1e-9 || (Math.abs(s - best.score) <= 1e-9 && Math.abs(fifths) < Math.abs(best.fifths))) best = { fifths, minor, tonic: t, score: s };
    }
  }
  return best;
}

/** Costs of keySections: a change of signature (in log likelihood of notes weighted by quarters), sharpness of the
 * profiles, fewest bars of a part. On the tuning half of the library: 4 of 7 pieces with a change found, 1 of 55 others split. */
export const SECTION = { change: 16, power: 1.5, bars: 8 };

/**
 * Where the key signature changes: a path over the bars through the 24 keys, bar by bar likelihood of the notes against
 * the cost of a change. A passing modulation does not pay for the change; a minore / maggiore part does. Returns the
 * first bar and key of each part (one part = the estimate of the whole).
 */
export function keySections(bars: { pitch: number; weight: number }[][], o = SECTION): { bar: number; key: Key }[] {
  const all = bars.flat();
  const whole = (ns: { pitch: number; weight: number }[]): Key => { const { fifths, minor } = estimateKey(ns); return keyOf(fifths, minor); };
  const one = [{ bar: 0, key: whole(all) }];
  if (bars.length < 2 * o.bars) return one;
  const states: Key[] = [], logp: number[][] = [];
  for (const minor of [false, true]) for (let t = 0; t < 12; t++) {
    const prof = (minor ? MINOR : MAJOR).map((x) => x ** o.power), sum = prof.reduce((a, b) => a + b, 0);
    states.push(keyOf(minor ? (t === 3 ? -6 : majorFifths((t + 3) % 12)) : majorFifths(t), minor));
    logp.push(Array.from({ length: 12 }, (_, pc) => Math.log(prof[(pc - t + 12) % 12] / sum)));
  }
  const n = states.length;
  let cost: number[] = new Array(n).fill(0);
  const from: number[][] = [];
  for (const b of bars) {
    const h = new Array(12).fill(0);
    for (const x of b) h[((x.pitch % 12) + 12) % 12] += Math.min(2, x.weight);
    const next: number[] = [], f: number[] = [];
    for (let k = 0; k < n; k++) {
      let bi = k, bc = cost[k];
      for (let j = 0; j < n; j++) {
        if (j === k) continue;
        // relative keys share the signature
        const c = cost[j] + (states[j].fifths === states[k].fifths ? 2 : o.change);
        if (c < bc - 1e-9) { bc = c; bi = j; }
      }
      for (let pc = 0; pc < 12; pc++) if (h[pc]) bc -= h[pc] * logp[k][pc];
      next.push(bc); f.push(bi);
    }
    cost = next; from.push(f);
  }
  let k = cost.indexOf(Math.min(...cost));
  const path = new Array<number>(bars.length);
  for (let b = bars.length - 1; b >= 0; b--) { path[b] = k; k = from[b][k]; }
  // parts with one signature; a short one belongs to the part before it
  const cuts: number[] = [0];
  for (let b = 1; b < bars.length; b++) if (states[path[b]].fifths !== states[path[b - 1]].fifths) cuts.push(b);
  for (let i = 0; i < cuts.length && cuts.length > 1; ) {
    const len = (cuts[i + 1] ?? bars.length) - cuts[i];
    if (len >= o.bars) { i++; continue; }
    cuts.splice(i === 0 ? 1 : i, 1);
    i = 0;
  }
  const out: { bar: number; key: Key }[] = [];
  cuts.forEach((c, i) => {
    const key = whole(bars.slice(c, cuts[i + 1] ?? bars.length).flat());
    if (!out.length || out[out.length - 1].key.fifths !== key.fifths) out.push({ bar: c, key });
  });
  return out.length > 1 ? out : one;
}

export interface Spelled { step: string; alter: number; octave: number }

const LETTERS = "FCGDAEB";
const LETTER_PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

/** A line-of-fifths position (C = 0, G = 1, F = -1) as letter + alteration. */
export function fifthName(f: number): { step: string; alter: number } {
  return { step: LETTERS[(((f + 1) % 7) + 7) % 7], alter: Math.floor((f + 1) / 7) };
}

/**
 * Spell a MIDI key in `key`: the line-of-fifths position nearest the key's centre (major: fifths + 2, the middle of
 * its seven notes; minor: fifths + 3, which takes in the raised 6th and 7th), ties to the flat side.
 */
export function spell(midi: number, key: { fifths: number; minor: boolean }): Spelled {
  const pc = ((midi % 12) + 12) % 12;
  const centre = key.fifths + (key.minor ? 3 : 2);
  const f0 = (pc * 7) % 12; // a position with this pitch class: f = f0 + 12k
  let best = f0;
  for (let k = -2; k <= 2; k++) {
    const f = f0 + 12 * k;
    const d = Math.abs(f - centre), bd = Math.abs(best - centre);
    if (d < bd || (d === bd && f < best)) best = f;
  }
  const { step, alter } = fifthName(best);
  const octave = Math.round((midi - LETTER_PC[step] - alter) / 12) - 1;
  return { step, alter, octave };
}

/** The alteration the key signature gives each letter. */
export function signatureAlters(fifths: number): Record<string, number> {
  const out: Record<string, number> = { C: 0, D: 0, E: 0, F: 0, G: 0, A: 0, B: 0 };
  const sharps = "FCGDAEB", flats = "BEADGCF";
  for (let i = 0; i < Math.min(7, Math.abs(fifths)); i++) {
    if (fifths > 0) out[sharps[i]] = 1;
    else out[flats[i]] = -1;
  }
  return out;
}

export function keyName(k: Key): string {
  const f = k.minor ? k.fifths + 3 : k.fifths;
  const { step, alter } = fifthName(f);
  return `${step}${alter > 0 ? "#".repeat(alter) : "b".repeat(-alter)} ${k.minor ? "minor" : "major"}`;
}
