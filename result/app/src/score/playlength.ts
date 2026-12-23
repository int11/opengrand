// How much there is to play in a MusicXML score. The engraver writes out every repeat (repeat barlines with their
// `times`, D.C. / D.S.) as copies of the bars, on the page's own thread: a few hundred bytes can ask for hours of work
// and gigabytes. This reads the text once, before the engraver gets it.

import { countJumps, playOrder } from "./order.ts";

export interface PlayLength {
  /** measures of the longest part, each repeat counted: what is played (order.ts), or a little more */
  bars: number;
  /** notes and rests of all parts, each repeat counted; a bar full of other things counts for its size */
  notes: number;
  /** jumps back */
  jumps: number;
  /** the engraver goes through the copies a note has for every new one: notes x passes x passes */
  copies: number;
}

/** Limits. The library's longest piece has 8,800 notes, 14 jumps and 15,000 copies (its test opens every piece);
 *  a score at a limit takes the engraver 5 to 15 s on a desktop computer. */
export const MAX_PLAYED = { notes: 80_000, jumps: 2000, copies: 1_000_000 };

export const tooLongToPlay = (n: PlayLength): boolean =>
  !(n.notes <= MAX_PLAYED.notes && n.jumps <= MAX_PLAYED.jumps && n.copies <= MAX_PLAYED.copies);

/** Text of a note with all it carries is some 350 characters in the library's scores. */
const NOTE_CHARS = 400;

/** The engraver fills the time a note, a rest, a <forward> or a <backup> takes with written values, whatever the bar is:
 *  5,000 quarters in one take it 0.2 s, 50,000 5 s, and a number near 2^31 all the memory there is. Longer than LONG
 *  quarters (the library's longest has 36) it counts for more than one note. */
const LONG = 16, PER_QUARTER = 4;

/** The number in an element as the engraver reads it (the digits in front). Anything but plain text in there no program
 *  writes: too large, so that the score is refused. */
const TEXT = /(?:"[^"]{0,999}"|'[^']{0,999}'|[^<>"']){0,999}>\s*([^<&]{0,64})(<\/)?/y;
function numberAt(xml: string, at: number): number {
  TEXT.lastIndex = at;
  const m = TEXT.exec(xml);
  if (!m) return Infinity;
  if (!m[2]) return xml[at] === "/" || /\/>\s*$/.test(m[0]) ? 0 : Infinity;
  const n = m[1].trim(); // "1e300" is 1 to the engraver and 1e300 to tuplets.ts
  return !n ? 0 : /^[+-]?\d+(?:\.\d*)?$/.test(n) ? parseInt(n, 10) : Infinity;
}

/** Numbers with which the engraver never ends, or takes gigabytes: [least, most]. */
const RANGE: Record<string, [number, number]> = {
  divisions: [1, 1e9], duration: [-1e15, 1e15], // (how long: playLength)
  "beat-type": [1, 1024], staves: [1, 100], "staff-lines": [0, 100], "multiple-rest": [0, 10_000], string: [0, 1000], fret: [0, 1000],
};

/** A score with a number in it no music has. */
export function impossible(xml: string): boolean {
  const tags = /<(divisions|duration|beat-type|staves|staff-lines|multiple-rest|string|fret)(?=[\s/>])/g;
  for (let m = tags.exec(xml); m; m = tags.exec(xml)) {
    const n = numberAt(xml, tags.lastIndex), [least, most] = RANGE[m[1]];
    if (!(n >= least && n <= most)) return true;
  }
  return false;
}

const attr = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);

export function playLength(xml: string): PlayLength {
  const total: PlayLength = { bars: 0, notes: 0, jumps: 0, copies: 0 };
  let notes: number[] = [];   // per measure of this part
  let more: number[] = [];    // passes added from this measure on (a running sum gives the passes of a measure)
  let from = 0;               // where a backward repeat goes back to
  let open = false, started = 0, divisions = 1;
  const again = (first: number, times: number) => {
    const last = notes.length - 1;
    if (last < 0) return;
    total.jumps += times;
    more[first] += times;
    more[last + 1] = (more[last + 1] ?? 0) - times;
  };
  const played: number[] = []; // the times each measure is played in the order with its jumps
  const partEnd = () => {
    let sum = 1, bars = 0;
    for (let i = 0; i < notes.length; i++) {
      sum += more[i];
      const passes = Math.max(sum, played[i] ?? 0);
      bars += passes;
      total.notes += passes * notes[i];
      total.copies += passes * passes * notes[i];
    }
    total.bars = Math.max(total.bars, bars);
    notes = [];
    more = [];
    from = 0;
  };
  const marks = countJumps(xml);
  if (marks > MAX_PLAYED.jumps) total.jumps = marks;
  else if (marks) for (const b of playOrder(xml)) played[b] = (played[b] ?? 0) + 1;
  const tags = /<(?:note|duration|divisions|\/?measure|part|repeat|sound)(?=[\s/>])[^<>]*/g;
  for (let m = tags.exec(xml); m; m = tags.exec(xml)) {
    const t = m[0];
    if (t.startsWith("<note")) {
      if (notes.length) notes[notes.length - 1] += 1;
    } else if (t.startsWith("<divisions")) {
      const n = numberAt(xml, m.index + 10);
      divisions = n >= 1 && n < Infinity ? n : 1; // others are refused by impossible()
    } else if (t.startsWith("<duration")) {
      const quarters = Math.abs(numberAt(xml, m.index + 9)) / divisions;
      if (notes.length && quarters > LONG) notes[notes.length - 1] += quarters * PER_QUARTER;
    } else if (t.startsWith("<measure")) {
      notes.push(1); // an empty bar is work too
      more[notes.length - 1] ??= 0;
      open = true;
      started = m.index;
    } else if (t.startsWith("</measure")) {
      if (open) notes[notes.length - 1] = Math.max(notes[notes.length - 1], Math.round((m.index - started) / NOTE_CHARS));
      open = false;
    }
    else if (t.startsWith("<part")) {
      if (!open) partEnd();
    } else if (t.startsWith("<repeat")) {
      const d = attr(t, "direction");
      if ((d?.[1] ?? d?.[2]) === "forward") from = Math.max(0, notes.length - 1);
      else {
        const n = attr(t, "times");
        const v = (n?.[1] ?? n?.[2] ?? "2").trim();
        again(from, /^\d+$/.test(v) ? Math.max(0, Number(v) - 1) : v.includes("&") ? 1e9 : 1); // a number no program writes as a reference
      }
    } else if (/\s(?:dacapo|dalsegno)\s*=/.test(t)) again(0, 1);
  }
  partEnd();
  return total;
}
