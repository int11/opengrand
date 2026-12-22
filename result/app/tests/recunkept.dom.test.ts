// A recording that cannot be kept: the app never says it is saved, says why at once, keeps what it can and asks before
// the page closes. And a recording the user deleted stays deleted. (What is kept when all goes well: scorekeep.dom.test.ts.)
import { tick } from "./_dom.ts";
import { W, closeAll, setup, top } from "./_scoreview.ts";
import { fakeIdb } from "./_idb.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { _resetRecordForTests } = await import("../src/ui/scoreview/record.ts");
const { recordings, setRecordingStore } = await import("../src/state/recordings.ts");
const { idbRecordingStore } = await import("../src/state/recstore.ts");
const { readSmf } = await import("../src/protocol/kso.ts");
const { recsPane } = await import("../src/ui/musicrecs.ts");
const { recover } = await import("../src/ui/scoreview/keep.ts");
const i18n = await import("../src/i18n.ts");
type Setup = Awaited<ReturnType<typeof setup>>;

/** What the storage does now: `full` = it refuses (all, or only what has a score), `gate` = a change waits for it. */
let disk: { full: false | "all" | "scores"; gate: Promise<void> | null };
beforeEach(() => {
  i18n.setLang("en");
  localStorage.clear();
  localStorage.setItem("ca79ng.scoreRec", JSON.stringify({ metronome: false, countIn: false, bpm: 100, beats: 4, beatType: 4 }));
  disk = { full: false, gate: null };
  const real = idbRecordingStore(fakeIdb() as never);
  const room = async (r: { xml: string }) => {
    await disk.gate;
    if (disk.full === "all" || (disk.full === "scores" && r.xml)) throw new Error("This device has no room left for the recording.");
  };
  setRecordingStore({
    ...real,
    add: async (r) => (await room(r), real.add(r)),
    update: async (id, r) => (await room(r), real.update!(id, r)),
  });
  _resetRecordForTests();
});
afterEach(async () => {
  disk = { full: false, gate: null };
  delete (document as unknown as { hidden?: boolean }).hidden;
  await closeAll();
  setRecordingStore(null);
});

const list = () => recordings()!.list();
const keysOf = (smf: Uint8Array) => readSmf(smf).events.filter((e) => (e.status & 0xf0) === 0x90 && e.d2 > 0).map((e) => e.d1);
const kept = async () => Promise.all((await list()).map(async (i) => keysOf((await recordings()!.get(i.id))!.smf)));
const toastText = () => document.querySelector(".fv-toast")?.textContent ?? "";
const saveBtn = () => top().querySelector<HTMLButtonElement>('[data-act="rec-save"]')!;
/** Would the browser ask before it closes the page? */
const asks = () => !window.dispatchEvent(new W.Event("beforeunload", { cancelable: true }));
async function play(s: Setup, ...keys: number[]) {
  for (const k of keys) {
    s.piano.send(Uint8Array.of(0x90, k, 90));
    await tick(30);
    s.piano.send(Uint8Array.of(0x80, k, 0));
    await tick(5);
  }
}
/** What is played so far is kept now, without waiting for the next few seconds. */
async function autosave() {
  Object.defineProperty(document, "hidden", { value: true, configurable: true });
  document.dispatchEvent(new W.Event("visibilitychange"));
  await tick(20);
}
async function begin(s: Setup, ...keys: number[]) {
  s.views.openRecord();
  s.act("rec-shutter");
  await play(s, ...keys);
}

test("the storage fills up in the middle: the end is not called saved, and is kept once there is room", async () => {
  const s = await setup();
  await begin(s, 60);
  await autosave();
  disk.full = "all";
  await play(s, 62, 64);
  s.act("rec-shutter");
  await tick(60);
  assert.deepEqual(await kept(), [[60]]);
  assert.match(top().textContent!, /Not saved\. This device has no room left for the recording\./, "the result says so and why");
  s.act("rec-save");
  await tick(40);
  assert.deepEqual([saveBtn().textContent, saveBtn().disabled], ["Save", false], "not 「Saved」");
  assert.equal(toastText(), "The recording could not be saved.");
  assert.ok(asks(), "closing the page asks");
  disk.full = false;
  s.act("rec-save");
  await tick(40);
  assert.deepEqual(await kept(), [[60, 62, 64]]);
  assert.deepEqual([saveBtn().textContent, saveBtn().disabled], ["Saved", true]);
  assert.doesNotMatch(top().textContent!, /Not saved/);
  assert.ok(!asks());
});

test("… and closed without room: it waits in the app, is tried again when the view opens, and discarding still asks", async () => {
  const s = await setup();
  await begin(s, 60);
  await autosave();
  disk.full = "all";
  await play(s, 62);
  s.act("rec-shutter");
  await tick(60);
  s.act("rec-close");
  await tick(40);
  assert.match(toastText(), /kept until the app closes/);
  assert.ok(asks(), "with the view closed too");
  s.views.openRecord();
  await tick(40);
  assert.deepEqual([top().dataset.state, saveBtn().textContent], ["result", "Save"]);
  s.act("rec-discard");
  await tick(20);
  assert.equal(top().dataset.state, "result", "one tap does not throw it away");
  s.act("rec-close");
  await tick(40);
  disk.full = false;
  s.views.openRecord();
  await tick(40);
  assert.deepEqual(await kept(), [[60, 62]]);
  assert.equal(saveBtn().textContent, "Saved");
  assert.ok(!asks());
});

test("nothing can be stored from the start: said while it is played, and gone once it can", async () => {
  const s = await setup();
  disk.full = "all";
  await begin(s, 60);
  await autosave();
  assert.match(toastText(), /What you are playing is not being saved\. This device has no room left/);
  await tick(80);
  assert.match(top().querySelector(".fv-tt")!.textContent!, /Not saved yet/);
  disk.full = false;
  await autosave(); // tried again though nothing more was played
  await tick(80);
  assert.doesNotMatch(top().querySelector(".fv-tt")!.textContent!, /Not saved yet/);
  assert.deepEqual(await kept(), [[60]]);
});

test("the finished recording does not fit: what is there of it is in the list, not hidden as still being played", async () => {
  const s = await setup();
  const pane = recsPane(s.ctx, { changed() {} });
  await begin(s, 60);
  disk.full = "scores";
  s.act("rec-shutter");
  await tick(80);
  const [i] = await list();
  assert.ok(i!.raw && !i!.raw.live);
  assert.equal(pane.el.querySelectorAll(".mu-row").length, 1);
});

test("deleted from the list while it is being saved: it does not come back, unless the user saves it", async () => {
  const s = await setup();
  await begin(s, 60);
  await autosave();
  let go = () => {};
  s.act("rec-shutter");
  disk.gate = new Promise((r) => { go = r; });
  await tick(60);
  const [i] = await list();
  await recordings()!.remove(i!.id);
  disk.gate = null;
  go();
  await tick(60);
  assert.equal((await list()).length, 0);
  assert.equal(saveBtn().disabled, false);
  s.act("rec-save");
  await tick(40);
  assert.deepEqual(await kept(), [[60]]);
});

test("deleted while it is still being played (another window): the playing is kept all the same", async () => {
  const s = await setup();
  await begin(s, 60);
  await autosave();
  await recordings()!.remove((await list())[0]!.id);
  await play(s, 62);
  s.act("rec-shutter");
  await tick(80);
  assert.deepEqual(await kept(), [[60, 62]]);
});

test("saved, then a new name that does not fit: 「Record again」 leaves the saved one", async () => {
  const s = await setup();
  await begin(s, 60);
  s.act("rec-shutter");
  await tick(60);
  s.act("rec-save");
  await tick(40);
  disk.full = "all";
  const name = top().querySelector<HTMLInputElement>('[data-act="rec-name"]')!;
  name.value = "Evening";
  name.dispatchEvent(new W.Event("change", { bubbles: true }));
  await tick(40);
  assert.equal(saveBtn().textContent, "Save");
  s.act("rec-again");
  s.act("rec-again");
  await tick(40);
  assert.equal(top().dataset.state, "setup");
  assert.deepEqual(await kept(), [[60]]);
});

test("without Web Locks (a page not over https): a recording another window is making is not taken from it", async (t) => {
  Object.defineProperty(globalThis.navigator, "locks", { value: undefined, configurable: true });
  t.after(() => { delete (globalThis.navigator as { locks?: unknown }).locks; });
  const s = await setup();
  await begin(s, 60);
  await autosave();
  const [i] = await list();
  const r = (await recordings()!.get(i!.id))!;
  s.act("rec-shutter");
  await tick(60);
  for (const x of await list()) await recordings()!.remove(x.id);
  for (const live of ["other-window", "an-earlier-run"]) await recordings()!.add({ ...r, info: { ...r.info, title: live, raw: { ...r.info.raw!, live } } });
  const other = new BroadcastChannel("ca79ng.rec");
  other.onmessage = (e) => { if ((e as MessageEvent).data?.ask === "other-window") other.postMessage({ here: "other-window" }); };
  const found: string[] = [];
  await recover((x) => found.push(x.title));
  await tick(700);
  other.close();
  assert.deepEqual(found, ["an-earlier-run"]);
  assert.deepEqual((await list()).filter((x) => x.raw?.live).map((x) => x.title), ["other-window"]);
});

test("the desktop shell asks too: Electron alone would keep the window open without a word", () => {
  const main = readFileSync(new URL("../../desktop/src/main.cjs", import.meta.url), "utf8");
  assert.match(main, /"will-prevent-unload", \(e\) => \{[\s\S]*?showMessageBoxSync[\s\S]*?preventDefault\(\)/);
});
