// The scores brought in from elsewhere (ui/musicimport.ts), kept on this device so they stay in 「Sheet music」
// (ui/musicimported.ts). Kept is what the score view is given to open (ui/fullviews.ts), not a finished score: a file
// as its own bytes, a transcribed piano recording as the notes heard. So a better transcriber writes it better the
// next time it is opened, and nothing the user gave is lost. Not the recordings' store (state/recordings.ts): that one
// needs a performance (SMF) for each entry, which a MusicXML file has not.
import { t } from "../i18n.ts";
import type { ScoreOpen } from "../ui/fullviews.ts";
import type { Corrected } from "./recordings.ts";
import { browserIdb, type KeptInfo, type KeptStore, keptStore } from "./idbkept.ts";

export interface ImportInfo extends KeptInfo {
  /** what it was, shown in its row: "MusicXML", "MIDI", "KSO", "PDF" …; "audio" */
  from: string;
  /** its first bars, an SVG (ui/importpictures.ts); "" when they cannot be drawn, unset while nobody tried */
  picture?: string;
}
export interface ImportData { open: Extract<ScoreOpen, { kind: "file" | "source" }>; /** the user's corrections: shown instead */ corrected?: Corrected }
export type ImportStore = KeptStore<ImportInfo, ImportData>;

/** The store on `idb` (tests pass their own; null = the browser has none). */
export function idbImportStore(idb: IDBFactory | null | undefined): ImportStore {
  return keptStore(idb, "ca79ng.imports", {
    none: () => t("This browser cannot keep imported scores (no IndexedDB)."),
    blocked: (e) => t("The browser does not let the app keep imported scores: {e}", { e }),
    full: () => t("This device has no room left for the score."),
    gone: () => t("The score is no longer there."),
    held: () => t("Another window of the app holds the storage. Close it and try again."),
  });
}

let store: ImportStore | null = null;
export const importStore = (): ImportStore => (store ??= idbImportStore(browserIdb()));
export function _setImportStoreForTests(s: ImportStore | null): void {
  store = s;
}
