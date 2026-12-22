// Ornaments in a performance: trills, mordents, turns and grace notes are played as handfuls of very short notes; they
// are folded into the note they belong to, so that the beat tracker sees one onset and the score gets a sign instead of
// a heap of 32nds. Pure and deterministic. What tells them from a fast passage: speed (absolute, and against the notes
// around them), that they turn around one key, and that a longer note follows.
import type { PerfNote } from "./capture.ts";

export type OrnamentMark = "trill" | "mordent" | "inverted-mordent" | "turn";

export interface FoldedNote extends PerfNote {
  /** index of the (main) note in the input */
  index: number;
  mark?: OrnamentMark;
  /** grace notes before it, in order (indices in the input) */
  graces?: number[];
}

/** Longest distance of two trill notes / two grace notes (ms); the shortest one: closer keys are one chord. */
const TRILL_LONGEST = 118, TURN_LONGEST = 85, GRACE_LONGEST = 95, CLOSE_MS = 35;

/** `sixteenth` = its length in ms where the tempo is known: at a quick tempo sixteenths are no ornaments
 * (three quarters of one: at less, quick grace notes are written out; at more, uneven sixteenths are folded away). */
export function foldOrnaments(notes: PerfNote[], sixteenth = Infinity): FoldedNote[] {
  const TRILL_MS = Math.min(TRILL_LONGEST, sixteenth), TURN_MS = Math.min(TURN_LONGEST, 0.75 * sixteenth), GRACE_MS = Math.min(GRACE_LONGEST, 0.75 * sixteenth);
  const ix = notes.map((_, i) => i).sort((a, b) => notes[a].on - notes[b].on || notes[a].pitch - notes[b].pitch);
  const N = ix.map((i) => notes[i]);
  const n = N.length;
  const gone = new Uint8Array(n);
  const mark: (OrnamentMark | undefined)[] = new Array(n);
  const graces: (number[] | undefined)[] = new Array(n);
  const off = N.map((x) => x.off);
  const on = N.map((x) => x.on);

  /** the next note with one of the keys `ok`, at most `ms` after note i */
  const next = (i: number, ms: number, ok: (p: number) => boolean): number => {
    for (let j = i + 1; j < n && N[j].on - N[i].on <= ms; j++) if (!gone[j] && N[j].on - N[i].on >= 25 && ok(N[j].pitch)) return j;
    return -1;
  };
  /** is there another onset within an octave less than `ms` after / before note i, not counting notes struck with it? */
  const after = (i: number, ms: number): boolean => {
    for (let j = i + 1; j < n && N[j].on - N[i].on < ms; j++) if (!gone[j] && N[j].on - N[i].on > CLOSE_MS && Math.abs(N[j].pitch - N[i].pitch) <= 12) return true;
    return false;
  };
  const before = (i: number, ms: number): boolean => {
    for (let j = i - 1; j >= 0 && N[i].on - N[j].on < ms; j--) if (!gone[j] && N[i].on - N[j].on > CLOSE_MS && Math.abs(N[j].pitch - N[i].pitch) <= 12) return true;
    return false;
  };

  // trills: two neighbouring keys in turn, five notes or more
  for (let i = 0; i < n; i++) {
    if (gone[i]) continue;
    for (const d of [1, 2, -1, -2]) {
      const a = N[i].pitch, b = a + d;
      const chain = [i];
      for (let j = i; ; ) {
        const want = chain.length % 2 ? b : a;
        const k = next(j, TRILL_MS, (p) => p === want);
        if (k < 0) break;
        chain.push(k);
        j = k;
      }
      if (chain.length < 5) continue;
      const last = chain[chain.length - 1];
      if ((N[last].on - N[i].on) / (chain.length - 1) > TRILL_MS - 8) continue;
      // the written note is the lower one
      const main = d > 0 ? chain[0] : chain[1];
      for (const k of chain) if (k !== main) gone[k] = 1;
      on[main] = N[i].on;
      off[main] = N[last].off;
      mark[main] = "trill";
      break;
    }
  }

  // mordents (main, neighbour, main) and turns (upper, main, lower, main): the last note stays
  for (let i = 0; i < n; i++) {
    if (gone[i] || mark[i]) continue;
    const p = N[i].pitch;
    const near = (q: number) => q !== p && Math.abs(q - p) <= 2;
    const j = next(i, TURN_MS, near);
    if (j < 0 || mark[j]) continue;
    const k = next(j, TURN_MS, (q) => q !== N[j].pitch && Math.abs(q - p) <= 2);
    if (k < 0 || mark[k]) continue;
    const step = (N[k].on - N[i].on) / 2;
    if (N[k].pitch === p) {
      if (after(k, 1.8 * step) || N[k].off - N[k].on < 1.5 * step || before(i, 1.25 * step)) continue;
      gone[j] = gone[k] = 1;
      off[i] = N[k].off;
      mark[i] = N[j].pitch > p ? "inverted-mordent" : "mordent";
      continue;
    }
    // turn: i upper, j main, k lower, l main
    const main = N[j].pitch;
    if (!(p > main && N[k].pitch < main && main - N[k].pitch <= 2)) continue;
    const l = next(k, TURN_MS, (q) => q === main);
    if (l < 0 || after(l, 1.8 * step) || N[l].off - N[l].on < 1.5 * step || before(i, 1.25 * step)) continue;
    gone[i] = gone[k] = gone[l] = 1;
    on[j] = N[i].on;
    off[j] = N[l].off;
    mark[j] = "turn";
  }

  // grace notes: let go when the next note comes, which lasts clearly longer; up to four in a row
  const pred = (m: number): number => {
    let best = -1;
    for (let j = m - 1; j >= 0 && N[m].on - N[j].on <= GRACE_MS; j--) {
      if (gone[j] || mark[j] || N[m].on - N[j].on < CLOSE_MS) continue;
      if (N[j].pitch === N[m].pitch || Math.abs(N[j].pitch - N[m].pitch) > 12) continue;
      if (N[j].off > N[m].on + 60) continue;
      if (best < 0 || (N[best].on - N[j].on < 15 && Math.abs(N[j].pitch - N[m].pitch) < Math.abs(N[best].pitch - N[m].pitch))) best = j;
    }
    return best;
  };
  for (let m = n - 1; m > 0; m--) {
    if (gone[m]) continue;
    const chain: number[] = [];
    for (let h = m; chain.length < 6; ) {
      const j = pred(h);
      if (j < 0 || (chain.length && N[h].on - N[j].on > 1.6 * (N[m].on - N[chain[0]].on))) break;
      chain.push(j);
      h = j;
    }
    if (!chain.length || chain.length > 4) continue;
    const head = chain[chain.length - 1];
    const step = (N[m].on - N[head].on) / chain.length;
    if (after(m, 1.8 * step) || off[m] - N[m].on < 1.2 * step || before(head, 1.3 * step)) continue;
    // another note struck with it: a chord of a fast passage
    if (chain.some((c) => [c - 1, c + 1].some((x) => x >= 0 && x < n && !chain.includes(x) && x !== m && !gone[x] && Math.abs(N[x].on - N[c].on) < 15 && Math.abs(N[x].pitch - N[c].pitch) <= 9))) continue;
    for (const c of chain) gone[c] = 1;
    graces[m] = chain.reverse().map((c) => ix[c]);
  }

  const out: FoldedNote[] = [];
  for (let i = 0; i < n; i++) if (!gone[i]) out.push({ ...N[i], on: on[i], off: off[i], index: ix[i], ...(mark[i] ? { mark: mark[i] } : {}), ...(graces[i] ? { graces: graces[i] } : {}) });
  return out.sort((a, b) => a.on - b.on || a.pitch - b.pitch);
}
