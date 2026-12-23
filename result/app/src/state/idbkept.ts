// Things of the user's kept on this device in IndexedDB: the app's recordings (recstore.ts) and the imported scores
// (importstore.ts), a database each. localStorage is no place for them: it holds about 5 MB of text for the whole app,
// and one long recording with its score is a megabyte.
//
// Two object stores under the same id: "info" is what the Music list shows, "data" the megabytes, so drawing the list
// never reads them. Both are written and deleted in one transaction: a thing is there whole or not at all.
//
// Nothing here fails silently: every call rejects with an Error whose message says why in the user's language.

const INFO = "info";
const DATA = "data";

/** Something else was put there meanwhile (another window): nothing was written over it. */
export class ChangedError extends Error {}

export interface KeptInfo { id: string; title: string; created: number }
/** The texts of the failures; `held`: another window of the app keeps the database from being opened. */
export interface KeptWords { none(): string; blocked(e: string): string; full(): string; gone(): string; held(): string }

export interface KeptStore<I extends KeptInfo, D extends object> {
  /** newest first */
  list(): Promise<I[]>;
  get(id: string): Promise<{ info: I; data: D } | null>;
  add(info: Omit<I, "id">, data: D): Promise<I>;
  rename(id: string, title: string): Promise<void>;
  /** some of what the list shows; rejects when it is gone */
  note(id: string, part: Partial<Omit<I, "id">>): Promise<void>;
  /** some of the contents, the rest stays (undefined takes a part away); rejects when it is gone. The list is the same.
   *  `ok`: may it be written over what is there now? If not: ChangedError. */
  patch(id: string, part: Partial<D>, ok?: (now: D) => boolean): Promise<void>;
  /** other contents under the same id; rejects when it is gone */
  replace(id: string, info: Omit<I, "id">, data: D): Promise<void>;
  remove(id: string): Promise<void>;
  onChange(fn: () => void): () => void;
}

let last = 0;
/** Sortable and unique on this device: the time, never the same twice in one run, and a random tail. */
function newId(now: number): string {
  last = Math.max(now, last + 1);
  return `${last.toString(36)}-${Math.floor(Math.random() * 0x7fffffff).toString(36)}`;
}

/** The browser's IndexedDB; null where there is none (reading the property throws where the page may store nothing). */
export function browserIdb(): IDBFactory | null {
  try {
    return globalThis.indexedDB ?? null;
  } catch {
    return null; // said by the first call of the store
  }
}

/** Opens nothing yet: the first call does. */
export function keptStore<I extends KeptInfo, D extends object>(idb: IDBFactory | null | undefined, name: string, say: KeptWords): KeptStore<I, D> {
  const reason = (e: unknown): Error => {
    const x = e as { name?: string; message?: string } | null;
    return new Error(x?.name === "QuotaExceededError" ? say.full() : say.blocked(x?.message || x?.name || "?"));
  };
  let db: Promise<IDBDatabase> | null = null;
  const open = (): Promise<IDBDatabase> => db ?? (db = connect());
  const connect = (): Promise<IDBDatabase> => {
    const forget = () => { if (db === mine) db = null; }; // a newer connection stays
    const mine: Promise<IDBDatabase> = new Promise<IDBDatabase>((res, rej) => {
      if (!idb) return rej(new Error(say.none()));
      let req: IDBOpenDBRequest;
      try {
        req = idb.open(name, 1); // throws in a sandboxed page
      } catch (e) {
        return rej(reason(e));
      }
      req.onupgradeneeded = () => {
        for (const s of [INFO, DATA]) req.result.createObjectStore(s, { keyPath: "id" });
      };
      req.onerror = () => rej(reason(req.error));
      // a window that does not let go of an older version: without this the call would wait for it, saying nothing
      let gaveUp = false;
      req.onblocked = () => { gaveUp = true; rej(new Error(say.held())); };
      req.onsuccess = () => {
        if (gaveUp) return req.result.close(); // the next call opens its own
        // another window with a newer app upgrades, or the browser drops the connection: open again at the next call
        req.result.onversionchange = () => { req.result.close(); forget(); };
        req.result.onclose = forget;
        res(req.result);
      };
    }).catch((e) => {
      forget(); // asked again next time
      throw e;
    });
    return mine;
  };

  /** One transaction; the result is what `f` put into its box when the transaction is complete (on disk). */
  const tx = async <T>(mode: IDBTransactionMode, stores: string[], f: (get: (s: string) => IDBObjectStore, box: { v: T }) => void, init: T): Promise<T> => {
    const d = await open();
    return new Promise<T>((res, rej) => {
      const box = { v: init };
      try {
        const x = d.transaction(stores, mode);
        x.oncomplete = () => res(box.v);
        // a failed request's error comes first, when the transaction has none yet; the abort that follows ends it
        let why: unknown = null;
        x.onerror = (e) => { why ??= (e.target as IDBRequest | null)?.error; };
        x.onabort = () => rej(reason(x.error ?? why));
        f((s) => x.objectStore(s), box);
      } catch (e) {
        db = null;
        rej(reason(e));
      }
    });
  };

  const subs = new Set<() => void>();
  const tell = () => {
    for (const f of [...subs]) f();
  };
  // another window of the app shows the same list: it hears of a change here, and this one of a change there
  let bus: BroadcastChannel | null | undefined;
  const channel = (): BroadcastChannel | null => {
    if (bus !== undefined) return bus;
    bus = null;
    if (idb && typeof BroadcastChannel === "function") {
      try {
        bus = new BroadcastChannel(name);
        bus.onmessage = tell;
        (bus as { unref?(): void }).unref?.(); // Node (the tests): it does not keep the process running
      } catch {
        bus = null; // a page that may store nothing: this window only
      }
    }
    return bus;
  };
  const changed = () => {
    tell();
    channel()?.postMessage(1);
  };

  return {
    async list() {
      const all = await tx<I[]>("readonly", [INFO], (s, box) => {
        const r = s(INFO).getAll() as IDBRequest<I[]>;
        r.onsuccess = () => { box.v = r.result; };
      }, []);
      return all.sort((a, b) => b.created - a.created || (a.id < b.id ? 1 : -1));
    },
    async get(id) {
      const got = await tx<{ info?: I; data?: D }>("readonly", [INFO, DATA], (s, box) => {
        const i = s(INFO).get(id) as IDBRequest<I | undefined>;
        i.onsuccess = () => { box.v.info = i.result; };
        const d = s(DATA).get(id) as IDBRequest<D | undefined>;
        d.onsuccess = () => { box.v.data = d.result; };
      }, {});
      return got.info && got.data ? { info: got.info, data: got.data } : null;
    },
    async add(given, data) {
      const info = { ...given, id: newId(Date.now()) } as I;
      await tx("readwrite", [INFO, DATA], (s) => {
        s(INFO).put(info);
        s(DATA).put({ ...data, id: info.id });
      }, null);
      // ask the browser not to clear it when the disk runs low (granted or not, nothing else changes)
      void (globalThis as { navigator?: Navigator }).navigator?.storage?.persist?.().catch(() => false);
      changed();
      return info;
    },
    rename(id, title) { return this.note(id, { title } as Partial<Omit<I, "id">>); },
    async note(id, part) {
      const found = await tx<boolean>("readwrite", [INFO], (s, box) => {
        const r = s(INFO).get(id) as IDBRequest<I | undefined>;
        r.onsuccess = () => {
          if (!r.result) return;
          box.v = true;
          s(INFO).put({ ...r.result, ...part });
        };
      }, false);
      changed();
      if (!found) throw new Error(say.gone());
    },
    async patch(id, part, ok) {
      const at = await tx<"gone" | "other" | "done">("readwrite", [DATA], (s, box) => {
        const r = s(DATA).get(id) as IDBRequest<D | undefined>;
        r.onsuccess = () => {
          if (!r.result) return;
          if (ok && !ok(r.result)) return void (box.v = "other");
          box.v = "done";
          s(DATA).put({ ...r.result, ...part });
        };
      }, "gone");
      if (at === "gone") throw new Error(say.gone());
      if (at === "other") throw new ChangedError("changed meanwhile");
    },
    async replace(id, info, data) {
      const found = await tx<boolean>("readwrite", [INFO, DATA], (s, box) => {
        const r = s(INFO).get(id);
        r.onsuccess = () => {
          if (!r.result) return;
          box.v = true;
          s(INFO).put({ ...info, id });
          s(DATA).put({ ...data, id });
        };
      }, false);
      changed();
      if (!found) throw new Error(say.gone());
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
      channel();
      return () => subs.delete(fn);
    },
  };
}
