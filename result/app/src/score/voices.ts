// One or two voices on a staff, and how long the notes are written. Pure and deterministic. Unit: ticks (transcribe.ts).
import type { OrnamentMark } from "./ornaments.ts";

export interface VoiceNote {
  pitch: number;
  /** how long the key was held, in ticks */
  hold: number;
}
export interface VoiceOnset { tick: number; notes: VoiceNote[]; mark?: OrnamentMark; graces?: number[] }

interface Chord { tick: number; hold: number; short: number; low: number; high: number }
interface State { c: number; u: Chord | null; l: Chord | null; cut: number; up: State | null }

/** A key held on past the next note of its voice is evidence for another voice. */
function cutOff(ch: Chord | null, tick: number): number {
  if (!ch) return 0;
  const r = (ch.hold - 1) / Math.max(1, tick - ch.tick);
  return r < 1.2 ? 0 : Math.min(3, 1.7 * Math.log2(r));
}

/**
 * For each onset (notes low to high) how many of its lowest notes belong to the second voice. A beam over the onsets:
 * keys held past the next note of their voice cost, keys of one chord held differently cost, a second voice costs - so
 * it appears only where notes are held against moving ones.
 */
export function splitVoices(ons: VoiceOnset[], beam = 16): number[] {
  let states: State[] = [{ c: 0, u: null, l: null, cut: 0, up: null }];
  const chord = (o: VoiceOnset, a: number, b: number): Chord => {
    let hold = 0, short = Infinity;
    for (let i = a; i < b; i++) { hold = Math.max(hold, o.notes[i].hold); short = Math.min(short, o.notes[i].hold); }
    return { tick: o.tick, hold, short, low: o.notes[a].pitch, high: o.notes[b - 1].pitch };
  };
  for (const o of ons) {
    const n = o.notes.length;
    const next = new Map<string, State>();
    for (const s of states) {
      const uOn = !!s.u && s.u.tick + s.u.hold > o.tick + 1.5, lOn = !!s.l && s.l.tick + s.l.hold > o.tick + 1.5;
      for (let k = 0; k <= n; k++) {
        const u = k < n ? chord(o, k, n) : null, l = k ? chord(o, 0, k) : null;
        let c = s.c;
        for (const x of [u, l]) if (x && x.short < 0.55 * x.hold && x.hold > 5) c += 0.9;
        if (u) {
          c += cutOff(s.u, o.tick);
          if (lOn && u.low <= s.l!.high) c += 1.5;
          if (s.u) c += 0.015 * Math.min(24, Math.abs(u.high - s.u.high));
        }
        if (l) {
          c += cutOff(s.l, o.tick) + 0.8;
          if (!s.l || o.tick - s.l.tick > 48) c += 0.5;
          if (!u) c += uOn ? 0 : 1.6;
          if (uOn && !u && l.high >= s.u!.low) c += 1.5;
          if (s.l) c += 0.015 * Math.min(24, Math.abs(l.low - s.l.low));
        }
        const nu = u ?? s.u, nl = l ?? s.l;
        const key = `${nu?.tick}:${nu?.low}:${nu?.high}|${nl?.tick}:${nl?.low}:${nl?.high}`;
        const was = next.get(key);
        if (!was || c < was.c - 1e-9) next.set(key, { c, u: nu, l: nl, cut: k, up: s });
      }
    }
    states = [...next.values()].sort((a, b) => a.c - b.c || a.cut - b.cut).slice(0, beam);
  }
  const out: number[] = [];
  for (let s: State | null = states[0]; s?.up; s = s.up) out.push(s.cut);
  return out.reverse();
}

export interface LengthOptions {
  /** ends a note may have after `from`, up to `to` */
  ends: (from: number, to: number) => number[];
  /** how many note values / rests a span takes */
  pieces: (from: number, to: number) => number;
  restPieces: (from: number, to: number) => number;
  /** held part of the written length this player has */
  touch: number;
  /** ms per tick */
  ms: number;
  /** ticks of a beat */
  beat: number;
}

/**
 * The written end of a note struck at `tick`, held `hold` ticks, with the next note of its voice at `next` (Infinity =
 * none): the note value that explains the touch with the fewest ties and rests; a short touch may be a staccato dot
 * rather than a rest.
 */
export function writtenEnd(tick: number, hold: number, next: number, o: LengthOptions & { pedal: boolean; second: boolean }): { end: number; stacc: boolean } {
  const limit = Math.min(next, tick + Math.max(hold / o.touch, 1) * 2 + o.beat);
  let best = { end: Math.min(next, tick + o.beat), stacc: false }, bc = Infinity;
  for (const e of o.ends(tick, limit)) {
    const v = e - tick;
    const sd = (share: number) => Math.hypot(0.2, 22 / Math.max(20, share * v * o.ms));
    let z = Math.log(Math.max(0.2, hold) / (o.touch * v)) / sd(o.touch);
    if (z > 0 && e === next) z = 0; // held on into the next note
    if (z < 0 && o.pedal) z *= 0.6; // the pedal holds what the finger lets go
    const plain = 0.5 * Math.min(16, z * z);
    const zs = Math.log(Math.max(0.2, hold) / (0.42 * v)) / sd(0.42);
    const dot = o.touch > 0.6 && v <= o.beat && !o.pedal ? 0.5 * zs * zs + 1.2 : Infinity;
    let c = Math.min(plain, dot) + 0.8 * (o.pieces(tick, e) - 1);
    if (next !== Infinity && e < next) c += (o.second ? 0.3 : 0.9) * o.restPieces(e, next) + 0.3;
    if (c < bc - 1e-9) { bc = c; best = { end: e, stacc: dot < plain }; }
  }
  return best;
}
