// 「Import」 of the Music tab (ui/musicimport.ts): which kind takes a file, that what was opened stays in 「Sheet music」
// (ui/musicimported.ts, state/importstore.ts) and opens again, and what is said when a file or the storage is no good.
import { byText, tapTwice, turns as tick } from "./_dom.ts";
import { closeAll, setup, top, views, W, xmlOf } from "./_scoreview.ts";
import { fakeIdb } from "./_idb.ts";
import { staffSmf } from "./fixtures/smf2.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

(globalThis as unknown as Record<string, unknown>).MutationObserver ??= (window as unknown as { MutationObserver: unknown }).MutationObserver;
const { musicScreen, _resetMusicForTests } = await import("../src/ui/screens/music.ts");
const { _resetMusicScoresForTests } = await import("../src/ui/musicscores.ts");
const { IMPORTERS, takerOf } = await import("../src/ui/musicimport.ts");
const { IMPORT_ROWS, addImportStrings } = await import("../src/ui/musicimport.strings.ts");
const { idbImportStore, importStore, _setImportStoreForTests } = await import("../src/state/importstore.ts");
const { heardToRecording } = await import("../src/import/audionotes.ts");
const { toSmf } = await import("../src/score/capture.ts");
const i18n = await import("../src/i18n.ts");
type Importer = import("../src/ui/musicimport.ts").Importer;
type Opened = import("../src/ui/fullviews.ts").ScoreOpen;

const realFetch = globalThis.fetch;
const kinds = [...IMPORTERS];
beforeEach(() => {
  i18n.setLang("en");
  localStorage.clear();
  _setImportStoreForTests(idbImportStore(fakeIdb() as never));
  globalThis.fetch = (async () => new Response(JSON.stringify({ version: 1, pieces: [] }))) as typeof fetch;
});
afterEach(async () => {
  document.querySelector<HTMLButtonElement>('[data-act="import-close"]')?.click();
  await closeAll();
  IMPORTERS.splice(0, IMPORTERS.length, ...kinds);
  _setImportStoreForTests(null);
  globalThis.fetch = realFetch;
  _resetMusicForTests();
  _resetMusicScoresForTests();
});

const file = (name: string, data: string | Uint8Array, type = "") => new File([data as BlobPart], name, { type });
async function music() {
  const s = await setup();
  const opened: Opened[] = [];
  const real = s.ctx.views!;
  s.ctx.views = { openRecord: real.openRecord, openScore: (o) => (opened.push(o), real.openScore(o)) };
  const el = musicScreen(s.ctx.store, s.ctx);
  document.querySelector("main")!.append(el);
  await tick(20);
  const q = <T extends Element = HTMLElement>(sel: string) => document.querySelector<T>(sel)! as T;
  const press = (sel: string) => q<HTMLButtonElement>(sel).click();
  const pick = async (...files: File[]) => {
    if (!q("#import-sheet")) press('[data-act="import"]');
    Object.defineProperty(q("#score-file"), "files", { value: files, configurable: true });
    q("#score-file").dispatchEvent(new W.Event("change"));
    await tick(40);
  };
  const drop = async (on: Element, ...files: File[]) => {
    const e = new W.Event("drop", { bubbles: true, cancelable: true });
    Object.defineProperty(e, "dataTransfer", { value: { files, types: ["Files"] } });
    on.dispatchEvent(e);
    await tick(40);
    return e.defaultPrevented;
  };
  const names = () => [...document.querySelectorAll("#imports-list .mu-name")].map((x) => x.textContent);
  const back = async () => {
    document.dispatchEvent(new W.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await tick(20);
  };
  return { ...s, back, el, opened, q, press, pick, drop, names };
}
/** A converter that hands back whatever it is given. */
function converter(): Importer & { got: string[]; gone: number } {
  const c = {
    id: "sheet", title: () => "PDF or photo of sheet music", hint: "PDF", ext: /^(pdf|png)$/, mime: /^application\/pdf/, got: [] as string[], gone: 0,
    mount(done: Parameters<Importer["mount"]>[0]) {
      const el = document.createElement("div");
      el.id = "conv";
      el.onclick = () => done({ kind: "file", name: "Etude.musicxml", data: new TextEncoder().encode(xmlOf("Read title")) }, "PDF");
      return { el, add: (f: File[]) => void c.got.push(...f.map((x) => x.name)), dispose: () => void c.gone++ };
    },
  };
  return c;
}

test("the extension says who takes a file, the MIME type only without a known one", () => {
  const id = (name: string, type = "") => { const t = takerOf({ name, type }); return t && t !== "score" ? t.id : t; };
  for (const n of ["a.musicxml", "a.XML", "b.c.mxl", "a.mid", "a.MIDI", "a.kso"]) assert.equal(id(n), "score", n);
  for (const n of ["a.mp3", "a.M4A", "a.wav", "a.flac", "a.opus"]) assert.equal(id(n), "audio", n);
  assert.equal(id("recording", "audio/mp4"), "audio");
  assert.equal(id("song", "audio/midi"), null, "MIDI is no sound");
  for (const n of ["a.txt", "constructor", "x.constructor", "a.pdf"]) assert.equal(id(n), null, n);
  IMPORTERS.push(converter());
  assert.equal(id("a.pdf"), "sheet", "one more entry is one more kind");
});

test("a score file opens, stays in Sheet music, and opens again; the same file is not kept twice", async () => {
  const m = await music();
  assert.ok(m.q(".mu-imported").hidden, "nothing imported: nothing there");
  const data = xmlOf("Minuet");
  await m.pick(file("scan-3.musicxml", data));
  assert.equal(m.q("#import-sheet"), null, "the sheet is gone");
  assert.equal(top().querySelector(".fv-tt")!.textContent, "Minuet");
  await m.back();
  assert.deepEqual(m.names(), ["Minuet"]);
  assert.equal(m.q("#imports-list .mu-kind").textContent, "MusicXML");
  await m.pick(file("copy.musicxml", data));
  await m.back();
  assert.deepEqual(m.names(), ["Minuet"]);
  // after a restart of the app: only the store is left
  m.el.remove();
  _resetMusicForTests();
  const again = await music();
  assert.deepEqual(again.names(), ["Minuet"]);
  again.press('[data-act="import-open"]');
  await tick(40);
  assert.ok(views());
  assert.equal(new TextDecoder().decode((again.opened[0] as { data: Uint8Array }).data), data);
});

test("rename and delete; the search finds an imported score", async () => {
  const m = await music();
  await m.pick(file("waltz.mid", staffSmf([[72, 74, 76], [48]])));
  await m.back();
  assert.equal(m.q("#imports-list .mu-kind").textContent, "MIDI");
  m.press('[data-act="import-more"]');
  m.press('#imports-list [data-act="rename"]');
  m.q<HTMLInputElement>("#imports-list .mu-naming input").value = "Valse Été";
  m.q("#imports-list .mu-naming").dispatchEvent(new W.Event("submit", { bubbles: true, cancelable: true }));
  await tick(20);
  assert.deepEqual(m.names(), ["Valse Été"]);
  const find = async (s: string) => {
    m.q<HTMLInputElement>("#music-q").value = s;
    m.q("#music-q").dispatchEvent(new W.Event("input"));
    await tick(100);
  };
  await find("ete");
  assert.deepEqual(m.names(), ["Valse Été"]);
  assert.ok(!m.q('[data-group="scores"]').hidden);
  await find("zzz");
  assert.ok(m.q('[data-group="scores"]').hidden);
  await find("");
  m.press('[data-act="import-open"]');
  await tick(40);
  assert.equal(top().querySelector(".fv-tt")!.textContent, "Valse Été", "opened under its new name");
  await m.back();
  tapTwice(m.q<HTMLButtonElement>('#imports-list [data-act="delete"]'));
  await tick(20);
  assert.deepEqual(m.names(), []);
  assert.ok(m.q(".mu-imported").hidden);
});

test("a transcribed recording keeps the notes heard, so it can still be exported when opened again", async () => {
  const m = await music();
  const rec = heardToRecording({ notes: [60, 64, 67].map((pitch, i) => ({ on: i * 0.5, off: i * 0.5 + 0.4, pitch, vel: 70 })), pedals: [] }, 2);
  await importStore().add({ title: "Nocturne", created: 1, from: "audio" }, { open: { kind: "source", source: { rec, opts: {}, title: "Nocturne", smf: toSmf(rec) } } });
  await tick(20);
  assert.equal(m.q("#imports-list .mu-kind").textContent, "Piano audio");
  m.press('[data-act="import-open"]');
  await tick(40);
  const o = m.opened[0] as Extract<Opened, { kind: "source" }>;
  assert.deepEqual(o.source.rec, rec);
  assert.ok(o.source.smf instanceof Uint8Array);
  assert.equal(top().querySelector(".fv-tt")!.textContent, "Nocturne");
});

test("a bad file, an unknown kind, several files", async () => {
  const m = await music();
  await m.pick(file("broken.musicxml", "nothing"));
  assert.equal(m.q("#import-status").textContent, "broken.musicxml: This file is not a MusicXML score.");
  assert.equal(m.opened.length, 0);
  await m.pick(file("notes.txt", "x"));
  assert.equal(m.q("#import-status").textContent, "This kind of file cannot be imported: notes.txt");
  await m.pick(file("a.musicxml", xmlOf("A")), file("b.musicxml", xmlOf("B")), file("c.mid", "no"));
  assert.match(m.q("#import-status").textContent!, /^2 scores are now in Sheet music\.\nc\.mid: /);
  assert.equal(m.opened.length, 0, "several are not opened on top of each other");
  assert.deepEqual(m.names().sort(), ["A", "B"]);
});

test("the storage fails: the sheet says why and the score can still be opened", async () => {
  _setImportStoreForTests(idbImportStore(fakeIdb({ fail: "QuotaExceededError" }) as never));
  const m = await music();
  await m.pick(file("a.musicxml", xmlOf("A")));
  assert.equal(m.opened.length, 0);
  assert.match(m.q("#import-status").textContent!, /cannot be kept here\. This device has no room left for the score\./);
  m.press('[data-act="import-open-anyway"]');
  await tick(40);
  assert.equal(m.q("#import-sheet"), null);
  assert.equal(top().querySelector(".fv-tt")!.textContent, "A");
});

test("files dropped on the screen or the sheet go to the kind that takes them; its result is kept", async () => {
  const conv = converter();
  IMPORTERS.push(conv);
  const m = await music();
  assert.ok(await m.drop(m.el, file("etude.pdf", "%PDF")), "the browser does not open the file itself");
  assert.deepEqual(conv.got, ["etude.pdf"]);
  await m.drop(m.q("#conv"), file("page2.png", "x"));
  assert.deepEqual(conv.got, ["etude.pdf", "page2.png"], "the same screen takes it");
  m.press('[data-act="import-back"]');
  assert.equal(conv.gone, 1, "left: its work is stopped");
  assert.deepEqual([...document.querySelectorAll<HTMLElement>("#import-sheet .mu-import-kind")].map((b) => b.dataset.kind), ["score", "audio", "sheet"]);
  m.press('[data-kind="audio"]');
  assert.ok(m.q("#import-sheet .audioimp"));
  m.press('[data-act="import-back"]');
  m.press('[data-kind="sheet"]');
  m.q("#conv").click();
  await tick(40);
  assert.equal(conv.gone, 2);
  await m.back();
  assert.deepEqual(m.names(), ["Etude"]);
  assert.equal(m.q("#imports-list .mu-kind").textContent, "PDF");
});

test("Everything shows the newest three, the class all", async () => {
  const m = await music();
  await m.pick(...["A", "B", "C", "D"].map((x) => file(`${x}.musicxml`, xmlOf(x))));
  m.press('[data-act="import-close"]');
  assert.deepEqual(m.names(), ["D", "C", "B"]);
  m.press('[data-act="imports-all"]');
  assert.deepEqual(m.names(), ["D", "C", "B", "A"]);
});

test("no score view: no import; Japanese and Korean are complete", async () => {
  const s = await setup();
  delete s.ctx.views;
  assert.equal(musicScreen(s.ctx.store, s.ctx).querySelector('[data-act="import"], .mu-imported'), null);
  addImportStrings();
  for (const lang of ["ja", "ko"] as const) {
    i18n.setLang(lang);
    for (const [en] of IMPORT_ROWS) assert.notEqual(i18n.t(en), en, `${lang}: ${en}`);
  }
  i18n.setLang("ko");
  const m = await music();
  m.press('[data-act="import"]');
  assert.deepEqual([...document.querySelectorAll("#import-sheet .mu-import-kind b")].map((b) => b.textContent), ["악보 파일", "피아노 음원"]);
  assert.ok(byText(m.q("#import-sheet"), "button", "닫기"));
});

test("the card goes on with an imported score where it was left, under its name in the list; gone when it is deleted", async () => {
  const m = await music();
  await m.pick(file("waltz.musicxml", xmlOf("Inside", ["1", "2", "3"])));
  m.act("next");
  await m.back();
  assert.ok(!m.q(".mu-last").hidden);
  assert.equal(m.q(".mu-cap-name").textContent, "Inside");
  assert.equal(m.q(".mu-cap-sub").textContent, "MusicXML · from bar 2");
  await importStore().rename((await importStore().list())[0].id, "Mine");
  await tick(20);
  assert.equal(m.q(".mu-cap-name").textContent, "Mine");
  m.press('[data-act="score-last"]');
  await tick(40);
  assert.equal(top().querySelector(".fv-tt")!.textContent, "Mine");
  assert.equal(m.q("#fv-bar").textContent, "Bar 2");
  await m.back();
  m.press('[data-act="import-open"]');
  await tick(40);
  assert.equal(m.q("#fv-bar").textContent, "Bar 1", "a row opens it at its start");
  await m.back();
  await importStore().remove((await importStore().list())[0].id);
  await tick(20);
  assert.ok(m.q(".mu-last").hidden);
});

test("a converter's bar is where it opens this time, and is not kept", async () => {
  IMPORTERS.push({ ...converter(), mount(done) {
    const el = document.createElement("div");
    el.id = "conv";
    el.onclick = () => done({ kind: "file", name: "Etude.musicxml", data: new TextEncoder().encode(xmlOf("E")), bar: 2 }, "PDF");
    return { el, add() {}, dispose() {} };
  } });
  const m = await music();
  m.press('[data-act="import"]');
  m.press('[data-kind="sheet"]');
  m.q("#conv").click();
  await tick(40);
  assert.equal(m.q("#fv-bar").textContent, "Bar 3");
  const [i] = await importStore().list();
  assert.ok(!("bar" in (await importStore().get(i.id))!.data.open));
});

test("the players of this tab are ended through ctx.hush while the tab is there", async () => {
  const { createScope, inScope } = await import("../src/ui/scope.ts");
  const s = await setup();
  const a = createScope(), b = createScope();
  inScope(a, () => musicScreen(s.ctx.store, s.ctx));
  assert.equal(s.ctx.hush!(), null, "nothing plays");
  assert.ok(document.body.classList.contains("mu-wide"));
  // the next screen is built before this one is disposed
  inScope(b, () => musicScreen(s.ctx.store, s.ctx));
  a.dispose();
  assert.ok(s.ctx.hush && document.body.classList.contains("mu-wide"));
  b.dispose();
  assert.ok(!s.ctx.hush && !document.body.classList.contains("mu-wide"));
});
