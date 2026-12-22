// What state/idbkept.ts does when the browser's storage is in the way: the reason of a failed write, a database another
// window holds, and two windows showing one list.
import { test } from "node:test";
import assert from "node:assert/strict";
import { idbImportStore } from "../src/state/importstore.ts";
import { idbRecordingStore } from "../src/state/recstore.ts";
import { fakeIdb } from "./_idb.ts";

const info = { title: "a", created: 1, bars: 8, key: "C major", bpm: 90, notes: 40, durationMs: 20_000 };
const rec = { info, xml: "<score/>", smf: Uint8Array.of(1) };
const soon = <T>(p: Promise<T>) => Promise.race([p, new Promise<never>((_, no) => setTimeout(() => no(new Error("still waiting")), 300))]);

test("the reason of a failed write is the request's: its error event comes before the transaction has an error", async () => {
  const error = { name: "QuotaExceededError", message: "no" };
  const db = {
    createObjectStore() {},
    transaction() {
      const x: Record<string, any> = { error: null, objectStore: () => ({ put: () => ({}) }) };
      setImmediate(() => {
        x.onerror?.({ target: { error } });
        setImmediate(() => { x.error = error; x.onabort?.(); });
      });
      return x;
    },
  };
  const idb = { open() { const r: Record<string, any> = { result: db }; setImmediate(() => r.onsuccess()); return r; } };
  await assert.rejects(soon(idbRecordingStore(idb as never).add(rec)), /no room left/);
});

test("a database another window holds: said, and the next call asks again; an opening that comes late is closed", async () => {
  const good = fakeIdb();
  let first: Record<string, any> | null = null;
  const idb = { open() {
    if (first) return good.open();
    const r: Record<string, any> = (first = { result: {} });
    setImmediate(() => r.onblocked?.());
    return r;
  } };
  const s = idbRecordingStore(idb as never);
  await assert.rejects(soon(s.list()), /Another window of the app holds the storage/);
  let closed = 0;
  first!.result = { close: () => closed++ };
  first!.onsuccess();
  assert.equal(closed, 1);
  assert.deepEqual(await soon(s.list()), []);
});

test("two windows: a change in one is heard in the other, for recordings and for imported scores", async () => {
  const importIt = (s: ReturnType<typeof idbImportStore>) => s.add({ title: "a", created: 1 } as never, {} as never);
  for (const [make, add] of [[idbRecordingStore, (s: ReturnType<typeof idbRecordingStore>) => s.add(rec)], [idbImportStore, importIt]] as const) {
    const idb = fakeIdb();
    const a = make(idb as never), b = make(idb as never);
    let na = 0, nb = 0;
    a.onChange(() => na++);
    const heard = new Promise<void>((ok) => b.onChange(() => { nb++; ok(); }));
    await add(a as never);
    await soon(heard);
    await new Promise((r) => setTimeout(r, 30));
    assert.deepEqual([na, nb], [1, 1], "once each");
    assert.equal((await b.list()).length, 1);
  }
});
