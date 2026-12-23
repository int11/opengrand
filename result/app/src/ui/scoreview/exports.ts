// What can be done with a score made on this device (a recording, a piano song written down): save it as a file, and
// put it into a song of the piano (ui/scoreview/topiano.ts).
import { t } from "../../i18n.ts";
import { fileName, saveBytes, saveMessage } from "../savefile.ts";

export interface Written { title: string; xml: string; smf: Uint8Array }

export async function exportFile(w: Written, kind: "xml" | "mid"): Promise<string> {
  const name = fileName(w.title, kind === "xml" ? "musicxml" : "mid");
  const r = kind === "xml"
    ? await saveBytes(name, new TextEncoder().encode(w.xml), "application/vnd.recordare.musicxml+xml")
    : await saveBytes(name, w.smf, "audio/midi");
  return saveMessage(name, r);
}

/** `corrected`: the MIDI file has the score's notes then, not the playing. */
export const exportNames = (corrected = false) => ({ xml: t("Sheet music (MusicXML)"), mid: corrected ? t("MIDI of the corrected score") : t("MIDI file") });

/** Bars drawn in a MusicXML score (the parts have the same number). */
export function barCount(xml: string): number {
  const first = /<part\b[\s\S]*?<\/part>/.exec(xml)?.[0] ?? xml;
  return (first.match(/<measure\b/g) ?? []).length;
}
