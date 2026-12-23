// The app's own recordings (state/recordings.ts) kept on this device: the score and the recording itself, in IndexedDB
// (idbkept.ts). ui/musicrecs.ts shows the reason of a failure in place of the list.
import { t } from "../i18n.ts";
import { stillOn } from "../score/samescore.ts";
import { browserIdb, keptStore } from "./idbkept.ts";
import { type Corrected, type RecordingInfo, type RecordingStore, setRecordingStore } from "./recordings.ts";

/** Strings shown only when the storage fails (for the translation check). */
export const REC_STORE_STRINGS = [
  "This browser cannot keep recordings (no IndexedDB).", "The browser does not let the app store recordings: {e}",
  "This device has no room left for the recording.", "The recording is no longer there.",
  "Another window of the app holds the storage. Close it and try again.",
];

/** The store on `idb` (tests pass their own; null = the browser has none). */
export function idbRecordingStore(idb: IDBFactory | null | undefined): RecordingStore {
  const s = keptStore<RecordingInfo, { xml: string; smf: Uint8Array; corrected?: Corrected }>(idb, "ca79ng.recordings", {
    none: () => t("This browser cannot keep recordings (no IndexedDB)."),
    blocked: (e) => t("The browser does not let the app store recordings: {e}", { e }),
    full: () => t("This device has no room left for the recording."),
    gone: () => t("The recording is no longer there."),
    held: () => t("Another window of the app holds the storage. Close it and try again."),
  });
  return {
    ...s,
    async get(id) {
      const r = await s.get(id);
      return r && { info: r.info, xml: r.data.xml, smf: r.data.smf, ...(r.data.corrected && { corrected: r.data.corrected }) };
    },
    add: (r) => s.add(r.info, { xml: r.xml, smf: r.smf, ...(r.corrected && { corrected: r.corrected }) }),
    update: (id, r) => s.replace(id, r.info, { xml: r.xml, smf: r.smf, ...(r.corrected && { corrected: r.corrected }) }),
    correct: (id, c, on) => s.patch(id, { corrected: c ?? undefined }, on && ((now) => stillOn(now, c, on))),
  };
}

/** Called once by main.ts, not in the panel's bundle. */
export function initRecordingStore(): void {
  setRecordingStore(idbRecordingStore(browserIdb()));
}
