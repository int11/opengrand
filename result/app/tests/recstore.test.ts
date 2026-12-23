// The app recordings' store (state/recstore.ts) on the small in-memory IndexedDB of _idb.ts.
import { test } from "node:test";
import assert from "node:assert/strict";
import { idbRecordingStore, initRecordingStore } from "../src/state/recstore.ts";
import { recordings, setRecordingStore } from "../src/state/recordings.ts";
import { fakeIdb } from "./_idb.ts";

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

test("recordings: other contents under the same id; not for one that is gone", async () => {
  const s = idbRecordingStore(fakeIdb() as never);
  const a = await s.add({ ...rec("raw", 1000), xml: "" });
  await s.add(rec("other", 2000));
  let n = 0;
  s.onChange(() => n++);
  await s.update!(a.id, rec("score", 1000));
  assert.equal(n, 1);
  assert.deepEqual((await s.list()).map((i) => i.title), ["other", "score"]);
  assert.equal((await s.get(a.id))!.xml, "<score>score</score>");
  await s.remove(a.id);
  await assert.rejects(s.update!(a.id, rec("back", 1000)), /no longer there/);
  assert.equal((await s.list()).length, 1, "and does not come back");
});

test("recordings: a corrected score beside the written one, and back; an entry from before has none", async () => {
  const s = idbRecordingStore(fakeIdb() as never);
  const a = await s.add(rec("take", 1000));
  assert.ok(!("corrected" in (await s.get(a.id))!));
  let n = 0;
  s.onChange(() => n++);
  await s.correct!(a.id, { xml: "<score>better</score>", of: "<score>take</score>" });
  const got = (await s.get(a.id))!;
  assert.deepEqual(got.corrected, { xml: "<score>better</score>", of: "<score>take</score>" });
  assert.equal(got.xml, "<score>take</score>", "the original stays");
  assert.deepEqual([...got.smf], [1, 2, 3]);
  await s.rename(a.id, "named");
  assert.ok((await s.get(a.id))!.corrected, "another name does not end it");
  await s.correct!(a.id, null);
  assert.equal((await s.get(a.id))!.corrected, undefined);
  await s.correct!(a.id, { xml: "x", of: "y" });
  await s.update!(a.id, rec("again", 1000));
  assert.equal((await s.get(a.id))!.corrected, undefined, "written again: corrections of the score before are over");
  assert.equal(n, 2, "the list hears of the name and the update only");
  await s.remove(a.id);
  await assert.rejects(s.correct!(a.id, { xml: "x", of: "y" }), /no longer there/);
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
