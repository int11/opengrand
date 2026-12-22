// The score opened last, for the card at the top of the Music tab (ui/musiclast.ts): which thing it is and the key its
// practice settings are kept under (ui/scoreview/prefs.ts), where the bar it was left at is. No title here: the lists
// know the current one, and a thing that was deleted is then not offered.
import { readJson, writeJson } from "./settings.ts";

export interface LastScore {
  /** a library piece, a recording of this app (recordings.ts), an imported score (importstore.ts) */
  kind: "library" | "recording" | "import";
  id: string;
  /** the key of its settings (prefsKey); a hash of its text when an older app wrote it */
  hash: string;
}
const KEY = "ca79ng.scoreLast";

export function loadLast(): LastScore | null {
  const v = readJson<Partial<LastScore> | null>(KEY, null);
  if (!v || typeof v.id !== "string" || (v.kind !== "library" && v.kind !== "recording" && v.kind !== "import")) return null;
  return { kind: v.kind, id: v.id, hash: typeof v.hash === "string" ? v.hash : "" };
}
export function saveLast(l: LastScore): void { writeJson(KEY, l); }
