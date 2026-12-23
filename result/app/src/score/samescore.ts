// Is it still the score a correction was made on? The title is not part of it: renaming an entry leaves the old one in
// its files. Nor is what opening it may have taken out (plainxml.ts).
import type { Corrected } from "../state/recordings.ts";
import { plainXml } from "./plainxml.ts";

const bare = (xml: string): string => xml.replace(/<movement-title>[^<]*</, "<movement-title><");
export const sameScore = (a: string, b: string): boolean => bare(a) === bare(b) || bare(plainXml(a) ?? a) === bare(plainXml(b) ?? b);

/** May the correction `c` (null: none any more) go into an entry holding `now`, read when it held `on`? (`xml` is missing
 *  where the entry keeps the file itself: an imported score.) */
export function stillOn(now: { xml?: string; corrected?: Corrected }, c: Corrected | null, on: Corrected): boolean {
  if (!sameScore(now.xml ?? now.corrected?.of ?? on.of, on.of)) return false;
  const shown = now.corrected?.xml ?? on.of;
  return sameScore(shown, on.xml) || sameScore(shown, c?.xml ?? on.of); // the second: it is there already
}
