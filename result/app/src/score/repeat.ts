// Which part of the playing order a repeat of the drawn bars from .. to plays. The player looks at the score, not at the
// order Verovio unrolls it into, so a repeat always means the bars as they are written:
//  1. every bar from the first to the last, once each, in the order they are printed; the score's own repeat signs,
//     D.C., D.S. and Fine inside it are not followed;
//  2. 1st / 2nd endings (brackets that follow each other): of those the range touches only the last one is played, as
//     the last time through. A range that ends in the 1st ending plays that one;
//  3. a bar printed once but played several times sounds the same in each pass; the pass is taken in which the bars
//     follow each other, so nothing is cut at a seam where the score itself has none.
import type { Loop } from "./player.ts";
import type { Marks } from "./timeline.ts";

export interface BarRepeat {
  /** the places in the playing order that are played, in that order (never empty) */
  places: number[];
  /** the first and the last drawn bar that is played */
  from: number;
  to: number;
  /** drawn bars inside the range left out by rule 2 */
  skipped: number[];
}

/** The bracket each drawn bar is under (-1: none). Brackets of one place in the score have the same `group`. */
export interface Ending { group: number; nth: number }

export function barEndings(xml: string, bars: number): (Ending | null)[] {
  const part = /<part\s[\s\S]*?<\/part>/.exec(xml)?.[0] ?? "";
  const list = part.split(/<measure\s/).slice(1);
  if (list.length !== bars || !part.includes("<ending")) return Array.from({ length: bars }, () => null);
  const out: (Ending | null)[] = [];
  let open = false, group = -1, nth = 0;
  list.forEach((m, i) => {
    const types = [...m.matchAll(/<ending\b[^>]*?\btype=["'](\w+)["']/g)].map((x) => x[1]);
    if (types.includes("start")) {
      if (!open && !out[i - 1]) { group++; nth = 0; } else nth++;
      open = true;
    }
    out.push(open ? { group, nth } : null);
    if (types.includes("stop") || types.includes("discontinue")) open = false;
  });
  return out;
}

/** The repeat of the drawn bars `x` .. `y` (either order). `near`: a place in the playing order - of equal passes the one there. */
export function repeatOf(ms: Marks["measures"], endings: readonly (Ending | null)[], x: number, y: number, near = 0): BarRepeat | null {
  const lo = Math.min(x, y), hi = Math.max(x, y);
  const last = new Map<number, number>();
  for (let b = lo; b <= hi; b++) { const e = endings[b]; if (e) last.set(e.group, e.nth); }
  const at = new Map<number, number[]>();
  ms.forEach((m, i) => at.set(m.bar, [...(at.get(m.bar) ?? []), i]));
  const bars: number[] = [], skipped: number[] = [];
  for (let b = lo; b <= hi; b++) {
    const e = endings[b];
    if (!at.has(b)) continue;
    (e && last.get(e.group) !== e.nth ? skipped : bars).push(b);
  }
  if (!bars.length) return null;
  // the cheapest way through the passes: a seam costs 1, one that goes back a little more; then the pass near `near`
  type Way = { cost: number; place: number; from: Way | null };
  let ways: Way[] = at.get(bars[0])!.map((place) => ({ cost: Math.abs(place - near) * 1e-9, place, from: null }));
  for (const b of bars.slice(1)) {
    ways = at.get(b)!.map((place) => {
      let best: Way | null = null;
      for (const w of ways) {
        const cost = w.cost + (place === w.place + 1 ? 0 : place > w.place ? 1 : 1.01);
        if (!best || cost < best.cost) best = { cost, place, from: w };
      }
      best!.cost += Math.abs(place - near) * 1e-9;
      return best!;
    });
  }
  const places: number[] = [];
  for (let w: Way | null = ways.reduce((a, b) => (b.cost < a.cost ? b : a)); w; w = w.from) places.unshift(w.place);
  return { places, from: bars[0], to: bars[bars.length - 1], skipped };
}

/** The first bar on from `x` so that `n` bars are played from it (fewer at the end of the score). */
export function lastOf(ms: Marks["measures"], endings: readonly (Ending | null)[], x: number, n: number, bars: number): number {
  let y = Math.min(bars - 1, x + n - 1);
  while (y + 1 < bars && (repeatOf(ms, endings, x, y)?.places.length ?? 0) < n) y++;
  return y;
}

/** The stretches of the score's time the repeat plays one after the other. */
export function repeatSpans(ms: Marks["measures"], places: readonly number[], end: number): Loop[] {
  const out: Loop[] = [];
  places.forEach((p, i) => {
    const b = ms[p + 1]?.t ?? end;
    if (i && places[i - 1] + 1 === p) out[out.length - 1].b = b;
    else out.push({ a: ms[p].t, b });
  });
  return out;
}
