// Spans of ticks as written note values.

/** Ticks per quarter note: 1, 2, 3, 4 and 6 subdivisions all land on whole ticks; 32nds and the sixteenths of a dotted
 * beat's triplets on halves. */
export const DIV = 12;

export interface NoteValue { start: number; dur: number; type: string; dots: number; triplet: boolean }

export interface ValueOptions {
  /** ticks of a beat: 12, or 18 in 6/8, 9/8 ... */
  beat?: number;
  /** ticks of a bar (bar lines at its multiples) */
  bar?: number;
  /** a rest: no syncopated values, none across the middle of the bar */
  rest?: boolean;
}

const STRAIGHT: [number, string, number][] = [
  [48, "whole", 0], [36, "half", 1], [24, "half", 0], [18, "quarter", 1], [12, "quarter", 0], [9, "eighth", 1], [6, "eighth", 0], [4.5, "16th", 1], [3, "16th", 0], [1.5, "32nd", 0],
];
const TRIPLET: [number, string][] = [[8, "quarter"], [4, "eighth"], [2, "16th"], [1, "32nd"]];

/** Is this place inside its quarter beat one that only a triplet has? */
export function onTriplet(tick: number): boolean {
  const f = tick - Math.floor(tick / DIV) * DIV;
  return f % 1.5 !== 0;
}

/** Note values for [start, start + dur) inside one bar: split at beats where needed; inside a triplet beat that is not
 * covered whole, triplet values. With `o.bar` an eighth-quarter-eighth syncopation is not split, except over the middle
 * of a 4/4 bar. */
export function noteValues(start: number, dur: number, triplet: (beat: number) => boolean, o: ValueOptions = {}): NoteValue[] {
  const out: NoteValue[] = [];
  const end = start + dur, beat = o.beat ?? DIV;
  let pos = start;
  const push = (d: number, type: string, dots: number, tr: boolean) => {
    out.push({ start: pos, dur: d, type, dots, triplet: tr });
    pos += d;
  };
  const mid = o.bar === 48 ? 24 : o.bar === 72 ? 36 : 0; // the middle of a 4/4 and a 12/8 bar
  while (pos < end) {
    const b = Math.floor(pos / beat);
    const bEnd = (b + 1) * beat;
    const inb = pos - b * beat;
    let v: [number, string, number] | undefined;
    if (beat === DIV && triplet(b) && !(inb === 0 && end >= bEnd)) {
      const L = Math.min(end, bEnd) - pos;
      const t = TRIPLET.find(([d]) => d <= L);
      if (t) { push(t[0], t[1], 0, true); continue; }
    } else if (inb === 0 && end >= bEnd) {
      let rem = end - pos;
      if (o.rest && mid) rem = Math.min(rem, (Math.floor(pos / mid) + 1) * mid - pos);
      v = beat === DIV
        ? STRAIGHT.find(([d]) => d <= rem && (d % DIV === 0 || !triplet(Math.floor((pos + d) / DIV))))
        : STRAIGHT.find(([d]) => (d === 36 || d === 18) && d <= rem);
    } else {
      let L = Math.min(end, bEnd) - pos;
      if (o.bar && !o.rest && beat === DIV && inb === 6 && end >= pos + 12 && !(mid && bEnd % mid === 0) && bEnd % o.bar !== 0 && !triplet(b + 1)) L = 12;
      v = STRAIGHT.find(([d]) => d <= L);
    }
    if (v) { push(v[0], v[1], v[2], false); continue; }
    // off the grid (not produced by transcribe): fold the rest into the last value
    if (out.length) out[out.length - 1].dur += end - pos;
    else out.push({ start: pos, dur: end - pos, type: "32nd", dots: 0, triplet: false });
    pos = end;
  }
  return out;
}
