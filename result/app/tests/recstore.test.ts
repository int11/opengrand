// The app recordings' store (state/recstore.ts) on a small in-memory IndexedDB: only the calls the store makes, with
// the real order of things (requests answer later, the transaction completes after its last request).
import { test } from "node:test";
import assert from "node:assert/strict";
import { idbRecordingStore, initRecordingStore } from "../src/state/recstore.ts";
import { recordings, setRecordingStore } from "../src/state/recordings.ts";

/** `fail` names an error every write transaction ends with. */
function fakeIdb(opt: { fail?: string } = {}) {
  const stores = new Map<string, Map<string, unknown>>();
  const later = (f: () => void) => setImmediate(f);
  const db = {
    createObjectStore: (n: string) => void stores.set(n, new Map()),
    transaction(names: string[], mode: string) {
      let open = 0;
      const x: Record<string, any> = {
        error: null,
        objectStore(n: string) {
          assert.ok(names.includes(n));
          const m = stores.get(n)!;
          const req = (f: () => unknown) => {
            open++;
            const r: Record<string, any> = {};
            later(() => {
              r.result = f();
              r.onsuccess?.();
              open--;
              done();
            });
            return r;
          };
          return {
            getAll: () => req(() => [...m.values()].map((v) => structuredClone(v))),
            get: (id: string) => req(() => structuredClone(m.get(id))),
            put: (v: { id: string }) => req(() => (assert.equal(mode, "readwrite"), opt.fail || m.set(v.id, structuredClone(v)))),
            delete: (id: string) => req(() => void m.delete(id)),
          };
        },
      };
      const done = () => later(() => {
        if (open) return;
        if (opt.fail && mode === "readwrite") {
          x.error = { name: opt.fail, message: "no" };
          return x.onabort?.();
        }
        x.oncomplete?.();
      });
      return x;
    },
  };
  return {
    opens: 0,
    open() {
      this.opens++;
      const r: Record<string, any> = { result: db };
      later(() => {
        if (!stores.size) r.onupgradeneeded?.();
        r.onsuccess?.();
      });
      return r;
    },
  };
}
const info = (title: string, created: number) => ({ title, created, bars: 8, key: "C major", bpm: 90, notes: 40, durationMs: 20_000 });
const rec = (title: string, created: number) => ({ info: info(title, created), xml: `<score>${title}</score>`, smf: Uint8Array.of(1, 2, 3) });

test("recordings: add, list newest first, get, rename, remove; listeners hear every change", async () => {
  const idb = fakeIdb();
  const s = idbRecordingStore(idb as never);
  let n = 0;
  const off = s.onChange(() => n++);
  const a = await s.add(rec("first", 1000));
  const b = await s.add(rec("second", 2000));
  assert.notEqual(a.id, b.id);
  assert.deepEqual((await s.list()).map((i) => i.title), ["second", "first"]);
  const got = (await s.get(a.id))!;
  assert.equal(got.xml, "<score>first</score>");
  assert.deepEqual([...got.smf], [1, 2, 3]);
  await s.rename(a.id, "renamed");
  assert.equal((await s.get(a.id))!.info.title, "renamed");
  await s.remove(b.id);
  assert.deepEqual((await s.list()).map((i) => i.title), ["renamed"]);
  assert.equal(await s.get(b.id), null);
  await assert.rejects(s.rename(b.id, "x"), /no longer there/);
  assert.equal(n, 5);
  off();
  await s.remove(a.id);
  assert.equal(n, 5);
  assert.equal(idb.opens, 1, "one connection");
});

test("recordings: the reason of a failure is said", async () => {
  await assert.rejects(idbRecordingStore(null).list(), /no IndexedDB/);
  await assert.rejects(idbRecordingStore({ open() { throw new Error("denied"); } } as never).list(), /does not let the app store recordings: denied/);
  const full = idbRecordingStore(fakeIdb({ fail: "QuotaExceededError" }) as never);
  let n = 0;
  full.onChange(() => n++);
  await assert.rejects(full.add(rec("big", 1)), /no room left/);
  assert.equal(n, 0, "nothing was added");
  assert.deepEqual(await full.list(), []);
});

test("initRecordingStore sets a store even where there is no IndexedDB (its calls say so)", async () => {
  setRecordingStore(null);
  initRecordingStore();
  await assert.rejects(recordings()!.list(), /no IndexedDB/);
  setRecordingStore(null);
});
