// 「Import」 of the Music tab (ui/musicimport.ts): which kind takes a file, that what was opened stays in 「Sheet music」
// (ui/musicimported.ts, state/importstore.ts) and opens again, and what is said when a file or the storage is no good.
import { byText, dom, tapTwice, turns as tick } from "./_dom.ts";
import { closeAll, fakeEngine, setup, top, views, W, xmlOf } from "./_scoreview.ts";
import { fakeIdb } from "./_idb.ts";
import { staffSmf } from "./fixtures/smf2.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

(globalThis as unknown as Record<string, unknown>).MutationObserver ??= (window as unknown as { MutationObserver: unknown }).MutationObserver;
Object.assign(globalThis, { DOMParser: dom.window.DOMParser, XMLSerializer: dom.window.XMLSerializer });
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

const until = async (f: () => boolean) => { for (let i = 0; i < 200 && !f(); i++) await tick(5); assert.ok(f(), String(f)); };
const file = (name: string, data: string | Uint8Array, type = "") => new File([data as BlobPart], name, { type });
async function music(o: Parameters<typeof setup>[0] = {}) {
  const s = await setup(o);
  const opened: Opened[] = [];
  const real = s.ctx.views!;
  s.ctx.views = { openRecord: real.openRecord, openTaps: real.openTaps, openScore: (o) => (opened.push(o), real.openScore(o)) };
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
    id: "scroll", title: () => "Piano roll", hint: "ROLL", ext: /^(roll|punch)$/, mime: /^application\/x-roll/, got: [] as string[], gone: 0,
    mount(done: Parameters<Importer["mount"]>[0]) {
      const el = document.createElement("div");
      el.id = "conv";
      el.onclick = () => done({ kind: "file", name: "Etude.musicxml", data: new TextEncoder().encode(xmlOf("Read title")) }, "Roll");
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
  for (const n of ["a.txt", "constructor", "x.constructor", "a.roll"]) assert.equal(id(n), null, n);
  for (const n of ["a.pdf", "a.PNG", "a.jpeg"]) assert.equal(id(n), "sheet", n);
  assert.equal(id("photo", "image/heic"), "sheet");
  IMPORTERS.push(converter());
  assert.equal(id("a.roll"), "scroll", "one more entry is one more kind");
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
  assert.ok(await m.drop(m.el, file("etude.roll", "%PDF")), "the browser does not open the file itself");
  assert.deepEqual(conv.got, ["etude.roll"]);
  await m.drop(m.q("#conv"), file("page2.punch", "x"));
  assert.deepEqual(conv.got, ["etude.roll", "page2.punch"], "the same screen takes it");
  m.press('[data-act="import-back"]');
  assert.equal(conv.gone, 1, "left: its work is stopped");
  assert.deepEqual([...document.querySelectorAll<HTMLElement>("#import-sheet .mu-import-kind")].map((b) => b.dataset.kind), ["score", "audio", "sheet", "scroll"]);
  m.press('[data-kind="audio"]');
  assert.ok(m.q("#import-sheet .audioimp"));
  m.press('[data-act="import-back"]');
  m.press('[data-kind="scroll"]');
  m.q("#conv").click();
  await tick(40);
  assert.equal(conv.gone, 2);
  await m.back();
  assert.deepEqual(m.names(), ["Etude"]);
  assert.equal(m.q("#imports-list .mu-kind").textContent, "Roll");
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
  assert.deepEqual([...document.querySelectorAll("#import-sheet .mu-import-kind b")].map((b) => b.textContent), ["악보 파일", "피아노 음원", "PDF · 사진 악보"]);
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
    el.onclick = () => done({ kind: "file", name: "Etude.musicxml", data: new TextEncoder().encode(xmlOf("E")), bar: 2 }, "Roll");
    return { el, add() {}, dispose() {} };
  } });
  const m = await music();
  m.press('[data-act="import"]');
  m.press('[data-kind="scroll"]');
  m.q("#conv").click();
  await tick(40);
  assert.equal(m.q("#fv-bar").textContent, "Bar 3");
  const [i] = await importStore().list();
  assert.ok(!("bar" in (await importStore().get(i.id))!.data.open));
});

test("the players of the Music tab are ended through ctx.hush, also when another tab is shown", async () => {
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
  assert.equal(s.ctx.hush!(), null, "still answered");
  assert.ok(!document.body.classList.contains("mu-wide"));
});

/** A converter whose work the test tells about. */
function worker() {
  type Say = Parameters<Importer["mount"]>[1];
  const c = { say: undefined as unknown as Say, gone: 0, by: { ...converter(), single: true, mount(done, work) {
    c.say = work;
    const el = document.createElement("div");
    el.id = "conv";
    el.onclick = () => done(etude(), "Roll");
    return { el, add: (f) => work({ state: "run", title: f[0]!.name, text: "Reading", frac: 0.25 }), dispose: () => void c.gone++ };
  } } as Importer };
  IMPORTERS.push(c.by);
  return c;
}
const etude = () => ({ kind: "file" as const, name: "Etude.musicxml", data: new TextEncoder().encode(xmlOf("Read title")), check: [{ bar: 1, number: 2, why: "long" as const }] });

test("a conversion goes on when the sheet is closed: a line in the list, then the score is kept and offered", async () => {
  const c = worker();
  const m = await music();
  await m.drop(m.el, file("etude.roll", "x"));
  m.press('[data-act="import-close"]');
  assert.equal(m.q("#import-sheet"), null);
  assert.equal(c.gone, 0, "not stopped");
  assert.ok(!m.q(".mu-imported").hidden);
  assert.match(m.q(".mu-job").textContent!, /etude\.roll.*Converting… Reading/);
  assert.equal(m.q<HTMLProgressElement>(".mu-job progress").value, 0.25);
  const button = m.q('[data-act="job-stop"]');
  c.say({ state: "run", title: "etude.roll", text: "Page 2", frac: 0.5 });
  assert.match(m.q(".mu-job").textContent!, /Page 2/);
  assert.equal(m.q('[data-act="job-stop"]'), button, "written into the same line");
  // its own screen comes back
  m.press('[data-act="job-show"]');
  assert.ok(m.q("#import-sheet #conv"));
  m.press('[data-act="import-close"]');
  c.say({ state: "done", title: "Etude", result: { open: etude(), from: "Roll" } });
  await tick(40);
  assert.equal(m.q(".mu-job"), null);
  assert.equal(c.gone, 1);
  assert.deepEqual(m.names(), ["Etude"]);
  assert.match(m.q(".fv-toast").textContent!, /「Etude」 is now in Sheet music/);
  m.press('[data-act="toast-act"]');
  await tick(40);
  assert.equal(top().querySelector(".fv-tt")!.textContent, "Etude");
  assert.ok(!m.q(".fv-check").hidden, "the bars to check come with it");
  // and from the list later on
  await m.back();
  m.press('[data-act="import-open"]');
  await tick(40);
  assert.ok(!m.q(".fv-check").hidden);
});

test("a conversion that fails out of sight says why in the list; Cancel in the list ends it", async () => {
  const c = worker();
  const m = await music();
  await m.drop(m.el, file("etude.roll", "x"));
  m.press('[data-act="import-close"]');
  c.say({ state: "failed", title: "etude.roll", text: "No notes." });
  await tick();
  assert.match(m.q(".mu-job .bad").textContent!, /No notes\./);
  assert.ok(m.q(".mu-job progress").hidden);
  assert.equal(m.q('[data-act="job-stop"]').textContent, "Close");
  m.press('[data-act="job-stop"]');
  assert.equal(m.q(".mu-job"), null);
  assert.equal(c.gone, 1);
  await m.drop(m.el, file("etude.roll", "x"));
  m.press('[data-act="import-close"]');
  m.press('[data-act="job-stop"]');
  assert.equal(c.gone, 2);
  assert.ok(m.q(".mu-imported").hidden);
});

test("the finished score is kept before Open is pressed, once", async () => {
  const c = worker();
  const m = await music();
  await m.drop(m.el, file("etude.roll", "x"));
  c.say({ state: "done", title: "Etude", result: { open: etude(), from: "Roll" } });
  await tick(20);
  assert.equal(m.q("#import-status").textContent, "The score is now in Sheet music.");
  m.q("#conv").click();
  await tick(40);
  assert.equal(views(), 1);
  await m.back();
  assert.deepEqual(m.names(), ["Etude"]);
});

test("several recordings at once: one after the other, and what was said about the others stays", async () => {
  const c = worker();
  const m = await music();
  const said = () => m.q("#import-status").textContent!.split("\n");
  const done = async (name: string) => {
    c.say({ state: "done", title: name, result: { open: { ...etude(), name: `${name}.musicxml`, data: new TextEncoder().encode(xmlOf(name)) }, from: "Roll" } });
    await tick(40);
  };
  await m.drop(m.el, file("a.roll", "x"), file("b.roll", "x"), file("c.roll", "x"), file("d.txt", "x"));
  assert.deepEqual(said(), ["This kind of file cannot be imported: d.txt", "One after the other. Waiting: b.roll, c.roll"]);
  assert.match(m.q(".mu-job").textContent!, /a\.roll.*Waiting: b\.roll, c\.roll/);
  await done("A");
  assert.deepEqual(said(), ["This kind of file cannot be imported: d.txt", "One after the other. Waiting: b.roll, c.roll", "「A」 is now in Sheet music."],
    "the result does not wipe out what was not taken");
  assert.match(m.q(".mu-job").textContent!, /b\.roll/, "the next one began by itself");
  // the second fails while the sheet is closed; the third still gets its turn, and the reason is not lost
  m.press('[data-act="import-close"]');
  c.say({ state: "failed", title: "b.roll", text: "No notes." });
  await tick(20);
  assert.match(m.q(".mu-job").textContent!, /c\.roll/);
  await done("C");
  assert.deepEqual(m.names(), ["C", "A"]);
  assert.match(m.q(".mu-job .bad").textContent!, /b\.roll: No notes\./);
  m.press('[data-act="job-stop"]');
  assert.equal(m.q(".mu-job"), null);
});

test("the last file's turn has come: nothing is said to wait any more", async () => {
  const c = worker();
  const m = await music();
  const open = (n: string) => ({ ...etude(), name: `${n}.musicxml`, data: new TextEncoder().encode(xmlOf(n)) });
  await m.drop(m.el, file("a.roll", "x"), file("b.roll", "x"));
  for (const n of ["A", "B"]) {
    c.say({ state: "done", title: n, result: { open: open(n), from: "Roll" } });
    await tick(40);
  }
  assert.deepEqual(m.q("#import-status").textContent!.split("\n"), ["「A」 is now in Sheet music.", "「B」 is now in Sheet music."]);
});

test("Cancel ends the files that wait as well, and says which", async () => {
  const c = worker();
  const m = await music();
  await m.drop(m.el, file("a.roll", "x"), file("b.roll", "x"));
  c.say({ state: "idle" });
  await tick(20);
  assert.match(m.q("#import-status").textContent!, /Not converted: b\.roll/);
  assert.equal(m.q(".mu-job"), null);
});

test("files of several kinds at once: each goes its way, what is not taken is named", async () => {
  const c = worker();
  const m = await music();
  await m.drop(m.el, file("a.musicxml", xmlOf("A")), file("b.roll", "x"), file("c.roll", "x"), file("d.txt", "x"));
  assert.deepEqual(m.q("#import-status").textContent!.split("\n"),
    ["The score is now in Sheet music.", "This kind of file cannot be imported: d.txt", "One after the other. Waiting: c.roll"]);
  assert.deepEqual(m.names(), ["A"]);
  assert.equal(m.opened.length, 0, "not opened over the conversion");
  assert.match(m.q(".mu-job").textContent!, /b\.roll/);
  m.press('[data-act="import-back"]');
  assert.equal(m.q("#import-status").textContent, "", "another screen: the old words go");
  assert.equal((document.activeElement as HTMLElement).dataset.kind, "scroll");
  assert.match(m.q('[data-kind="scroll"]').textContent!, /Converting…/);
  assert.equal(c.gone, 0);
  m.press('[data-kind="scroll"]');
  assert.ok(m.q("#conv"));
  assert.equal(document.activeElement?.id, "import-title");
  m.press('[data-act="import-close"]');
  m.press('[data-act="job-stop"]');
});

test("back closes the sheet and stays in the app; a conversion at work goes on", async () => {
  const m = await music();
  m.press('[data-act="import"]');
  assert.equal(history.state?.ogLayer, 1, "the sheet is an entry of the history");
  history.back();
  await tick(60);
  assert.equal(m.q("#import-sheet"), null);
  // a conversion at work goes on
  const c = worker();
  await m.drop(m.el, file("etude.roll", "x"));
  history.back();
  await tick(60);
  assert.equal(m.q("#import-sheet"), null);
  assert.equal(c.gone, 0);
  assert.match(m.q(".mu-job").textContent!, /etude\.roll/);
  m.press('[data-act="job-stop"]');
  assert.equal(c.gone, 1);
  // a score opened from the sheet: back closes that and leaves nothing behind
  await m.pick(file("a.musicxml", xmlOf("A")));
  await tick(60);
  history.back();
  await tick(60);
  assert.equal(views(), 0);
  assert.equal(history.state?.ogLayer ?? 0, 0);
});

test("a file that cannot be read is named: score, PDF, photo, sound", async () => {
  const m = await music();
  const lost = (name: string) => Object.assign(file(name, "x"), { arrayBuffer: async () => { throw new DOMException("gone", "NotFoundError"); } });
  await m.pick(lost("a.musicxml"));
  assert.equal(m.q("#import-status").textContent, "a.musicxml: This file could not be opened.");
  await m.drop(m.q("#import-sheet"), lost("a.pdf"));
  assert.equal(m.q("#import-status").textContent, "a.pdf: This file could not be opened.");
});

// ---- PDF and photos (import/omrpanel.ts) ----

const G = globalThis as unknown as { ca79Desktop?: object };
test("a PDF where no reader can run: the sheet says why", async () => {
  const m = await music();
  await m.drop(m.el, file("etude.pdf", "%PDF-1.5"));
  assert.match(m.q("#import-sheet #omr").textContent!, /This works in the desktop app only\./);
  assert.equal(m.q("#omr-file"), null);
});

test("photos dropped together are read by their page numbers; a bar to check opens there and the score is kept", async (t) => {
  t.after(() => { delete G.ca79Desktop; });
  const note = (d: number) => `<note><pitch><step>C</step><octave>4</octave></pitch><duration>${d}</duration></note>`;
  const page = new TextEncoder().encode(`<score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${[4, 3, 4].map((d, i) => `<measure number="${i + 1}">${i ? "" : "<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>"}${note(d)}</measure>`).join("")}</part></score-partwise>`);
  const sent: number[][] = [];
  G.ca79Desktop = { shell: "electron", platform: "win32", converters: {
    list: async () => [{ id: "homr", kind: "sheet", accept: ["pdf"], found: true }],
    run: async (_job: string, _id: string, files: { data: Uint8Array }[]) => {
      sent.push(files.map((f) => f.data[8]!));
      return { ok: true, outputs: [{ name: "1", data: page }], exitCode: 0 };
    },
    cancel() {}, onProgress: () => () => {},
  } };
  const png = (n: number) => Uint8Array.of(0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10, n);
  const m = await music();
  await m.drop(m.el, file("Waltz 10.png", png(10)), file("Waltz 2.png", png(2)), file("Waltz 1.png", png(1)));
  assert.deepEqual([...document.querySelectorAll(".omr-name")].map((x) => x.textContent), ["Waltz 1.png", "Waltz 2.png", "Waltz 10.png"]);
  await m.drop(m.q(".omr-drop"), file("Waltz 11.png", png(11)));
  assert.equal(document.querySelectorAll(".omr-name").length, 4, "taken once, after the others");
  m.press('[data-act="omr-read"]');
  await tick(40);
  assert.deepEqual(sent, [[1, 2, 10, 11]]);
  m.press('.omr-bars [data-bar="1"]');
  await tick(40);
  assert.equal(m.q("#import-sheet"), null);
  assert.equal(m.q("#fv-bar").textContent, "Bar 2");
  await m.back();
  assert.equal(m.names().length, 1);
  assert.equal(m.q("#imports-list .mu-kind").textContent, "PDF");
  m.press('[data-act="import-open"]');
  await tick(40);
  assert.match(m.q(".fv-checktext").textContent!, /1 bars to check/);
});

test("a page that cannot be read when it is picked is named, the others are taken", async (t) => {
  t.after(() => { delete G.ca79Desktop; });
  G.ca79Desktop = { shell: "electron", platform: "win32", converters: { list: async () => [{ id: "homr", kind: "sheet", accept: ["pdf"], found: true }], run: async () => ({}), cancel() {}, onProgress: () => () => {} } };
  const m = await music();
  m.press('[data-act="import"]');
  m.press('[data-kind="sheet"]');
  await tick(20);
  const lost = Object.assign(file("2.pdf", "x"), { arrayBuffer: async () => { throw new DOMException("gone", "NotFoundError"); } });
  Object.defineProperty(m.q("#omr-file"), "files", { value: [lost, file("1.pdf", "%PDF-1.5")] });
  m.q("#omr-file").dispatchEvent(new W.Event("change"));
  await tick(20);
  assert.deepEqual([...document.querySelectorAll(".omr-name")].map((x) => x.textContent), ["1.pdf"]);
  assert.equal(m.q("#omr .omr-status").textContent, "2.pdf: This file could not be opened.");
});

test("in a browser with real dialogs, whose close event comes later, the imported score stays open", async (t) => {
  const D = Object.getPrototypeOf(document.createElement("dialog")) as HTMLDialogElement;
  D.showModal = function () { this.setAttribute("open", ""); };
  D.close = function () { this.removeAttribute("open"); setTimeout(() => this.dispatchEvent(new W.Event("close")), 0); };
  t.after(() => { delete (D as Partial<HTMLDialogElement>).showModal; delete (D as Partial<HTMLDialogElement>).close; });
  const m = await music();
  await m.drop(m.el, file("minuet.musicxml", xmlOf("Minuet")));
  await tick(60);
  assert.equal(m.q("#import-sheet"), null);
  assert.ok(document.querySelector("html > .fv"), "the score view is still there");
  await m.back();
});

test("the first bars are drawn once, when no score is open, and stay with the score", async (t) => {
  const { _setEngineLoaderForTests } = await import("../src/score/load.ts");
  const { drawPictures } = await import("../src/ui/importpictures.ts");
  const PIC = '<svg><svg class="definition-scale" viewBox="0 0 30000 3000"><g class="page-margin"><g class="staff"><path d="M900 0 L29000 0" stroke-width="13" /></g></g></svg></svg>';
  const s = await music();
  const log = { load: [], layout: [], xml: [] } as import("./_scoreview.ts").Log;
  const eng = fakeEngine(log);
  const strips: boolean[] = []; // was a view open then?
  _setEngineLoaderForTests(async () => ({ ...eng, load: (xml, o) => {
    if (o.strip) strips.push(views() > 0);
    const r = eng.load(xml, o)!;
    return o.strip ? { ...r, pages: [PIC] } : r;
  } }));
  t.after(() => _setEngineLoaderForTests(null));
  await s.pick(file("mine.musicxml", xmlOf("Mine")));
  await until(() => log.xml.length > 0);
  await tick(40);
  assert.deepEqual(strips, [], "the engraver belongs to the open score");
  assert.equal((await importStore().list())[0]!.picture, undefined);
  document.dispatchEvent(new W.KeyboardEvent("keydown", { key: "Escape", bubbles: true }));
  await until(() => !!document.querySelector("#imports-list img"));
  assert.deepEqual(strips, [false]);
  const img = s.q<HTMLImageElement>("#imports-list img");
  assert.match(decodeURIComponent(img.getAttribute("src")!), /^data:image\/svg\+xml,<svg xmlns[^>]*viewBox="540 /);
  assert.match(s.q("#imports-list .mu-sub").textContent!, /^MusicXML · /, "the kind is still told");
  assert.equal(s.q("#imports-list .mu-row").dataset.bare, undefined);
  assert.ok(s.q(".mu-last .mu-inc img"), "the card of the last score shows it too");
  await drawPictures(await importStore().list());
  assert.equal(strips.length, 1, "once");
});

test("a score kept before there were pictures gets one; one that cannot be drawn keeps the word for its kind", async () => {
  let n = 0;
  await importStore().add({ title: "Old", created: 1, from: "MusicXML" }, { open: { kind: "file", name: "old.musicxml", data: new TextEncoder().encode(xmlOf("Old")) } });
  const s = await music({ engine: { load: () => (n++, null), layout: () => [] } });
  await until(() => n > 0);
  await tick(40);
  assert.equal((await importStore().list())[0]!.picture, "");
  assert.equal(s.q("#imports-list .mu-kind").textContent, "MusicXML");
  assert.equal(n, 1, "not tried again");
});
