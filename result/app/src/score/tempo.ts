// The tempo of a score: whether the file says one, the note its number is counted in, and one put in where it says none.
// Verovio plays a score without a mark at 120 quarters a minute, whatever the piece.
import { beatQ, meterOf } from "./timeline.ts";

const MARK = /<sound\b[^>]*\btempo\s*=|<per-minute\b/;

const TEMPO = /<sound\b[^>]*\btempo\s*=\s*["']\s*(\d+(?:\.\d+)?)/g;

/** The first bars of the parts: a tempo there is the one the piece starts in. */
const starts = (xml: string): string[] => xml.split(/<part\s/).slice(1).map((p) => p.slice(0, (p.indexOf("</measure>") + 1 || p.length + 1) - 1));

/** The file names the tempo it starts in. */
export const hasTempo = (xml: string): boolean => starts(xml).some((b) => MARK.test(b));

/** `xml` played from its start at `bpm` quarters a minute, when it names no tempo there. Nothing is drawn for it. */
export function withTempo(xml: string, bpm: number | undefined): string {
  if (!bpm || !(bpm > 0) || !Number.isFinite(bpm) || hasTempo(xml)) return xml;
  return xml.replace(/<part\s[^>]*>\s*<measure\b[^>]*[^/]>/, (m) => `${m}<sound tempo="${bpm}"/>`);
}

/** `xml` with the tempo said again where the music goes back (D.C., D.S.: `order` has the bars as played) to a bar that
 *  was played at another one than it comes from. Nothing is drawn for it. */
export function backInTempo(xml: string, order: readonly number[]): string {
  if (!order.some((b, i) => i && b < order[i - 1])) return xml;
  if ((xml.match(TEMPO) ?? []).length < 2) return xml;
  const bars = xml.split(/(?=<measure[\s>])/); // [0] = what stands before the first one
  const starts: number[] = [], ends: number[] = [];
  let now = 120;
  for (const bar of bars.slice(1)) {
    const said = [...bar.matchAll(TEMPO)];
    if (!said.length && bar.includes("<per-minute")) return xml; // a mark without its number for playing
    starts.push(said.length && said[0].index < (bar.indexOf("<note") + 1 || Infinity) ? 0 : now); // 0: it says its own
    if (said.length) now = Number(said[said.length - 1][1]) || now;
    ends.push(now);
    if (bar.includes("</part>")) break;
  }
  const again = new Set(order.filter((b, i) => i && b < order[i - 1] && starts[b] && ends[order[i - 1]] !== starts[b]));
  for (const b of again) bars[b + 1] = bars[b + 1].replace(/^<measure\b[^>]*>/, (m) => `${m}<sound tempo="${starts[b]}"/>`);
  return bars.join("");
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
