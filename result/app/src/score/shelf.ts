// Drawings of the library's long pieces, kept on this device so that a piece opened again is there at once: Verovio needs
// seconds for them on a slow tablet. What is kept is what the engine gave (its pages, timemap and MIDI), under a key made
// of everything it came from: the app's version, the engine's file (its name has the hash of its contents), the layout
// and the score's text. Another version's drawings are never found and are removed when the next one is put away.
//
// It is only ever a copy. Without IndexedDB, compression or crypto.subtle, and on any error, the engine draws as if there
// were no shelf; nothing here is told to the user.
import type { ScoreDesk, Watch } from "./desk.ts";
import type { Head, LayoutOptions, Rendered, ScorePage } from "./load.ts";

/** all drawings together, compressed; the ones not opened for the longest time go first */
export const SHELF_BYTES = 40e6;
export const SHELF_COUNT = 24;
/** a shorter score is drawn about as fast as it is read back */
export const SHELF_MIN = 100_000;

const DB = "opengrand-drawings";
const INFO = "info";
const PARTS = "parts";
/** `made`: the versions it was made by; `count`: pages */
interface Info { id: string; made: string; used: number; size: number; count: number }
interface Part { id: string; gz: ArrayBuffer }

const wait = <T>(r: IDBRequest<T>) => new Promise<T>((ok, no) => { r.onsuccess = () => ok(r.result); r.onerror = () => no(r.error); });
const pipe = (data: BlobPart, how: GenericTransformStream) => new Response(new Blob([data]).stream().pipeThrough(how)).arrayBuffer();
const pack = (v: unknown) => pipe(JSON.stringify(v), new CompressionStream("gzip"));
const unpack = async <T>(gz: ArrayBuffer): Promise<T> => JSON.parse(new TextDecoder().decode(await pipe(gz, new DecompressionStream("gzip")))) as T;
const b64 = (u: Uint8Array) => { let s = ""; for (const x of u) s += String.fromCharCode(x); return btoa(s); };
/** (AbortSignal.throwIfAborted is not in Chrome 89) */
const wanted = (s?: AbortSignal) => { if (s?.aborted) throw s.reason ?? new DOMException("taken back", "AbortError"); };
const bytes = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));

export interface Shelf {
  /** Show a kept drawing through `w`, as the engine would; null when there is none (then `w` heard nothing but
   *  perhaps `first`). Rejected with the signal's reason when it was taken back. */
  take(xml: string, o: LayoutOptions, w: Watch, adopt: (s: Rendered) => void): Promise<Rendered | null>;
  put(xml: string, o: LayoutOptions, head: Head, pages: readonly ScorePage[]): Promise<void>;
}

/** `made`: the app's version and the engine's file */
export function shelf(idb: IDBFactory | null, made: string): Shelf | null {
  if (!idb || typeof CompressionStream !== "function" || typeof DecompressionStream !== "function" || !globalThis.crypto?.subtle) return null;
  let db: Promise<IDBDatabase> | null = null;
  const open = () => (db ??= new Promise<IDBDatabase>((ok, no) => {
    const r = idb.open(DB, 1);
    r.onupgradeneeded = () => { for (const s of [INFO, PARTS]) r.result.createObjectStore(s, { keyPath: "id" }); };
    r.onerror = () => no(r.error);
    r.onsuccess = () => {
      r.result.onversionchange = () => { r.result.close(); db = null; };
      r.result.onclose = () => { db = null; };
      ok(r.result);
    };
  }).catch((e) => { db = null; throw e; }));
  const key = async (xml: string, o: LayoutOptions) => {
    const from = JSON.stringify([made, Object.entries(o).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)), xml]);
    return Array.from(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(from))), (x) => x.toString(16).padStart(2, "0")).join("");
  };
  /** `f` asks, then the transaction is on disk */
  const change = async (f: (info: IDBObjectStore, parts: IDBObjectStore) => void) => {
    const x = (await open()).transaction([INFO, PARTS], "readwrite");
    await new Promise<void>((ok, no) => {
      x.oncomplete = () => ok();
      x.onabort = () => no(x.error);
      f(x.objectStore(INFO), x.objectStore(PARTS));
    });
  };
  const remove = (i: Info, info: IDBObjectStore, parts: IDBObjectStore) => {
    info.delete(i.id);
    for (let n = 0; n <= i.count; n++) parts.delete(`${i.id}/${n}`);
  };

  return {
    async take(xml, o, w, adopt) {
      let info: Info | undefined;
      let score: Rendered | null = null;
      try {
        const id = await key(xml, o);
        const d = await open();
        info = await wait(d.transaction([INFO], "readonly").objectStore(INFO).get(id) as IDBRequest<Info | undefined>);
        if (!info) return null;
        const part = async <T>(n: number) => {
          const p = await wait(d.transaction([PARTS], "readonly").objectStore(PARTS).get(`${id}/${n}`) as IDBRequest<Part | undefined>);
          const v = await unpack<T>(p!.gz);
          wanted(w.signal);
          return v;
        };
        // part 0 is what it plays, then the pages
        const first = await part<ScorePage>(1);
        w.first?.(first);
        const { midi, ...head } = await part<Omit<Head, "midi"> & { midi: string }>(0);
        const s: Rendered = { ...head, midi: bytes(midi), pages: [] };
        adopt(s);
        score = s;
        for (let i = 0; i < info.count; i++) {
          const page = i ? await part<ScorePage>(i + 1) : first;
          if (w.more) w.more(page, i, info.count, s);
          else s.pages.push(page.svg);
        }
        const was = info;
        void change((all) => void all.put({ ...was, used: Date.now() })).catch(() => {});
        return s;
      } catch (e) {
        wanted(w.signal);
        console.warn("[score] kept drawing:", e);
        const bad = info;
        if (bad) void change((a, b) => remove(bad, a, b)).catch(() => {});
        if (score) throw e; // some of it is on the screen: the view draws the adopted score again
        return null;
      }
    },
    async put(xml, o, { timemap, expansion, written, midi }, pages) {
      const id = await key(xml, o);
      const parts: ArrayBuffer[] = [];
      for (const p of [{ timemap, expansion, written, midi: b64(midi) }, ...pages]) parts.push(await pack(p));
      const mine: Info = { id, made, used: Date.now(), size: parts.reduce((n, p) => n + p.byteLength, 0), count: pages.length };
      if (mine.size > SHELF_BYTES / 2) return;
      await change((info, store) => {
        const r = info.getAll() as IDBRequest<Info[]>;
        r.onsuccess = () => {
          let size = mine.size, count = 1;
          for (const i of r.result.sort((a, b) => b.used - a.used)) {
            if (i.id === id) continue;
            if (i.made === made && size + i.size <= SHELF_BYTES && count < SHELF_COUNT) { size += i.size; count++; }
            else remove(i, info, store);
          }
          info.put(mine);
          parts.forEach((gz, n) => store.put({ id: `${id}/${n}`, gz }));
        };
      });
    },
  };
}

/** `desk` with its long library pieces (Watch.keep) taken from and put on the shelf. */
export function shelved(desk: ScoreDesk, on: Shelf | null, later: (f: () => void) => void = (f) => void setTimeout(f, 3000)): ScoreDesk {
  if (!on) return desk;
  return {
    ...desk,
    async load(xml, o, w = {}) {
      const { more, signal } = w;
      let shown = false; // the first page, by a kept drawing that turned out damaged
      const first = w.first && ((p: ScorePage) => { if (!shown) w.first!(p); shown = true; });
      if (!w.keep || !more || xml.length < SHELF_MIN) return desk.load(xml, o, w);
      const kept = await on.take(xml, o, { ...w, first }, (s) => desk.adopt(s, xml));
      if (kept) return kept;
      wanted(signal);
      const pages: ScorePage[] = [];
      const score = await desk.load(xml, o, { ...w, first, more: (p, i, n, s) => { pages.push(p); more(p, i, n, s); } });
      // not while the score is being opened
      if (score) later(() => void on.put(xml, o, score, pages).catch((e) => console.warn("[score] drawing not kept:", e)));
      return score;
    },
  };
}
