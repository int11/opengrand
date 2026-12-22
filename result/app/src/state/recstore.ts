// The app's own recordings (state/recordings.ts) kept on this device in IndexedDB. localStorage is no place for them:
// it holds about 5 MB of text for the whole app, and one long recording with its score is a megabyte.
//
// Two object stores under the same id: "info" is what the Music list shows, "data" the score and the recording
// itself, so drawing the list never reads the megabytes. Both are written and deleted in one transaction: a
// recording is there whole or not at all.
//
// Nothing here fails silently: every call rejects with an Error whose message says why in the user's language (no
// IndexedDB, blocked by the browser, storage full), and ui/musicrecs.ts shows it in place of the list.
import { t } from "../i18n.ts";
import { type RecordingData, type RecordingInfo, type RecordingStore, setRecordingStore } from "./recordings.ts";

/** Strings shown only when the storage fails (for the translation check). */
export const REC_STORE_STRINGS = [
  "This browser cannot keep recordings (no IndexedDB).", "The browser does not let the app store recordings: {e}",
  "This device has no room left for the recording.", "The recording is no longer there.",
];

const DB_NAME = "ca79ng.recordings";
const INFO = "info";
const DATA = "data";

interface DataRow { id: string; xml: string; smf: Uint8Array }

/** An IndexedDB error as an Error the list can show. */
function reason(e: unknown): Error {
  const x = e as { name?: string; message?: string } | null;
  if (x?.name === "QuotaExceededError") return new Error(t("This device has no room left for the recording."));
  return new Error(t("The browser does not let the app store recordings: {e}", { e: x?.message || x?.name || "?" }));
}

let last = 0;
/** Sortable and unique on this device: the time, never the same twice in one run, and a random tail. */
function newId(now: number): string {
  last = Math.max(now, last + 1);
  return `${last.toString(36)}-${Math.floor(Math.random() * 0x7fffffff).toString(36)}`;
}

/** The store on `idb` (tests pass their own; null = the browser has none). */
export function idbRecordingStore(idb: IDBFactory | null | undefined): RecordingStore {
  let db: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => (db ??= new Promise<IDBDatabase>((res, rej) => {
    if (!idb) return rej(new Error(t("This browser cannot keep recordings (no IndexedDB).")));
    let req: IDBOpenDBRequest;
    try {
      req = idb.open(DB_NAME, 1); // throws in a sandboxed page
    } catch (e) {
      return rej(reason(e));
    }
    req.onupgradeneeded = () => {
      for (const s of [INFO, DATA]) req.result.createObjectStore(s, { keyPath: "id" });
    };
    req.onerror = () => rej(reason(req.error));
    req.onsuccess = () => {
      // another window with a newer app upgrades, or the browser drops the connection: open again at the next call
      req.result.onversionchange = () => { req.result.close(); db = null; };
      req.result.onclose = () => { db = null; };
      res(req.result);
    };
  }).catch((e) => {
    db = null; // asked again next time
    throw e;
  }));

  /** One transaction; the result is what `f` put into its box when the transaction is complete (on disk). */
  const tx = async <T>(mode: IDBTransactionMode, stores: string[], f: (get: (s: string) => IDBObjectStore, box: { v: T }) => void, init: T): Promise<T> => {
    const d = await open();
    return new Promise<T>((res, rej) => {
      const box = { v: init };
      try {
        const x = d.transaction(stores, mode);
        x.oncomplete = () => res(box.v);
        x.onabort = x.onerror = () => rej(reason(x.error));
        f((s) => x.objectStore(s), box);
      } catch (e) {
        db = null;
        rej(reason(e));
      }
    });
  };

  const subs = new Set<() => void>();
  const changed = () => {
    for (const f of [...subs]) f();
  };

  return {
    async list() {
      const all = await tx<RecordingInfo[]>("readonly", [INFO], (s, box) => {
        const r = s(INFO).getAll() as IDBRequest<RecordingInfo[]>;
        r.onsuccess = () => { box.v = r.result; };
      }, []);
      return all.sort((a, b) => b.created - a.created || (a.id < b.id ? 1 : -1));
    },
    async get(id) {
      const got = await tx<{ info?: RecordingInfo; data?: DataRow }>("readonly", [INFO, DATA], (s, box) => {
        const i = s(INFO).get(id) as IDBRequest<RecordingInfo | undefined>;
        i.onsuccess = () => { box.v.info = i.result; };
        const d = s(DATA).get(id) as IDBRequest<DataRow | undefined>;
        d.onsuccess = () => { box.v.data = d.result; };
      }, {});
      return got.info && got.data ? { info: got.info, xml: got.data.xml, smf: got.data.smf } satisfies RecordingData : null;
    },
    async add(r) {
      const info: RecordingInfo = { ...r.info, id: newId(Date.now()) };
      await tx("readwrite", [INFO, DATA], (s) => {
        s(INFO).put(info);
        s(DATA).put({ id: info.id, xml: r.xml, smf: r.smf } satisfies DataRow);
      }, null);
      // ask the browser not to clear the recordings when the disk runs low (granted or not, nothing else changes)
      void (globalThis as { navigator?: Navigator }).navigator?.storage?.persist?.().catch(() => false);
      changed();
      return info;
    },
    async rename(id, title) {
      const found = await tx<boolean>("readwrite", [INFO], (s, box) => {
        const r = s(INFO).get(id) as IDBRequest<RecordingInfo | undefined>;
        r.onsuccess = () => {
          if (!r.result) return;
          box.v = true;
          s(INFO).put({ ...r.result, title });
        };
      }, false);
      changed();
      if (!found) throw new Error(t("The recording is no longer there."));
    },
    async remove(id) {
      await tx("readwrite", [INFO, DATA], (s) => {
        s(INFO).delete(id);
        s(DATA).delete(id);
      }, null);
      changed();
    },
    onChange(fn) {
      subs.add(fn);
      return () => subs.delete(fn);
    },
  };
}

/** Called once by main.ts, not in the panel's bundle. Opens nothing yet: the first list() or add() does. */
export function initRecordingStore(): void {
  let idb: IDBFactory | null = null;
  try {
    idb = globalThis.indexedDB ?? null; // reading the property throws where the page's origin may store nothing
  } catch {
    // said by the first call
  }
  setRecordingStore(idbRecordingStore(idb));
}
