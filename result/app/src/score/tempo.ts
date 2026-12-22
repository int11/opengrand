// The tempo of a score: whether the file says one, the note its number is counted in, and one put in where it says none.
// Verovio plays a score without a mark at 120 quarters a minute, whatever the piece.
import { beatQ, meterOf } from "./timeline.ts";

const MARK = /<sound\b[^>]*\btempo\s*=|<per-minute\b/;

/** The first bars of the parts: a tempo there is the one the piece starts in. */
const starts = (xml: string): string[] => xml.split(/<part\s/).slice(1).map((p) => p.slice(0, (p.indexOf("</measure>") + 1 || p.length + 1) - 1));

/** The file names the tempo it starts in. */
export const hasTempo = (xml: string): boolean => starts(xml).some((b) => MARK.test(b));

/** `xml` played from its start at `bpm` quarters a minute, when it names no tempo there. Nothing is drawn for it. */
export function withTempo(xml: string, bpm: number | undefined): string {
  if (!bpm || !(bpm > 0) || !Number.isFinite(bpm) || hasTempo(xml)) return xml;
  return xml.replace(/<part\s[^>]*>\s*<measure\b[^>]*[^/]>/, (m) => `${m}<sound tempo="${bpm}"/>`);
}

const UNITS: Record<string, number> = { whole: 4, half: 2, quarter: 1, eighth: 0.5, "16th": 0.25 };

/** The note a tempo is counted in, in quarters (1.5 = a dotted quarter): the one of the score's own metronome mark, else
 *  the beat of its first time signature. */
export function tempoUnit(xml: string): number {
  for (const b of starts(xml)) {
    const m = /<metronome\b[^>]*>\s*<beat-unit>\s*([^<\s]+)\s*<\/beat-unit>\s*(<beat-unit-dot\s*\/?>)?[\s\S]{0,200}?<per-minute/.exec(b);
    const u = m && UNITS[m[1]];
    if (u) return m[2] ? u * 1.5 : u;
  }
  return beatQ(meterOf(xml));
}
