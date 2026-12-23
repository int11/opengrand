// The time to the first page of a long score: the engine warmed up beforehand (desk.ts warm), the first page before the
// sound (engrave.ts), and drawings kept on the device (shelf.ts). None of them may show anything but the picture and
// the sound the engine gives in the plain way.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { tick } from "./_dom.ts";
import { fakeIdb } from "./_idb.ts";
import { staffSmf } from "./fixtures/smf2.ts";
import { closeAll, fakeEngine, type Log, setup, SVG, top, xmlOf } from "./_scoreview.ts";
import type { EngineWorker, ScoreDesk, Watch } from "../src/score/desk.ts";
import type { FromWorker, ToWorker } from "../src/score/engine.ts";
import type { Rendered, ScoreEngine, ScorePage } from "../src/score/load.ts";

const { scoreDesk } = await import("../src/score/desk.ts");
const { engrave } = await import("../src/score/engrave.ts");
const { createEngine } = await import("../src/score/engine.ts");
const { places } = await import("../src/score/places.ts");
const { readScoreFile } = await import("../src/score/mxl.ts");
const { _setEngineLoaderForTests } = await import("../src/score/load.ts");
const { shelf, shelved, SHELF_COUNT, SHELF_MIN } = await import("../src/score/shelf.ts");

const O = { width: 800, scale: 40, chunkHeight: 700, noHeader: true };
const APP = join(import.meta.dirname, "..");
const lib = (f: string) => readScoreFile(new Uint8Array(readFileSync(join(APP, "score-library", f))));
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };

// ---- the first page before the sound ----

/** the same ids every time */
const seeded = (t: TestContext) => t.mock.method(Math, "random", () => 0.25);

test("the first page comes before the sound and is page 0 of the finished picture; nothing else changes by it", async (t) => {
  seeded(t);
  const e = await createEngine();
  // the second one is played in another order than Verovio's: it is read again in between (order.ts)
  const jump = '<score-partwise version="4.0"><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">'
    + Array.from({ length: 200 }, (_, i) => `<measure number="${i + 1}">${i ? "" : "<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>"}${i === 3 ? "<direction><direction-type><words>Fine</words></direction-type></direction>" : ""}<note><pitch><step>C</step><octave>5</octave></pitch><duration>4</duration><type>whole</type></note>${i === 199 ? "<direction><direction-type><words>D.C. al Fine</words></direction-type></direction>" : ""}</measure>`).join("") + "</part></score-partwise>";
  for (const xml of [await lib("mutopia/mutopia-bwv971-3.mxl"), jump]) {
    // the sound first, then every page: how it was
    assert.ok(e.steps!.read(xml, O));
    const head = e.steps!.sound()!;
    const pages = Array.from({ length: e.steps!.count() }, (_, i) => e.steps!.page(i));
    const steps = [...engrave(e, { do: "load", xml, o: O })];
    assert.ok("first" in steps[0] && "head" in steps[1]);
    assert.equal((steps[0] as { first: ScorePage }).first.svg, pages[0]);
    assert.deepEqual((steps[1] as { head: unknown }).head, head);
    assert.deepEqual(steps.slice(2).map((s) => "page" in s && s.page.svg), pages);
    assert.ok(pages.length > 1);
  }
});

test("a file without bars shows no first page", async () => {
  const e = await createEngine();
  const none = '<score-partwise version="4.0"><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1"/></score-partwise>';
  assert.deepEqual([...engrave(e, { do: "load", xml: none, o: O })], [{ head: null }]);
});

/** a view on an engine that stops after its first page until `go` */
async function halfway() {
  let go = () => {};
  const paused = new Promise<void>((r) => { go = r; });
  const page = (n: number) => SVG.replaceAll('id="', `id="p${n}`).replace("<svg>", '<svg width="800px" height="700px">');
  const at = (n: number) => ({ width: 800, height: 700, systems: [{ top: 0, bottom: 100, bars: ["m1", "m2", "m3"].map((m, i) => ({ id: `p${n}${m}`, x: i * 100, y: 0, w: 100, h: 90 })) }] });
  const head = { timemap: [0, 1].flatMap((n) => ["m1", "m2", "m3"].map((m, i) => ({ tstamp: (n * 3 + i) * 1000, qstamp: (n * 3 + i) * 2, measureOn: `p${n}${m}`, tempo: 120 }))), midi: staffSmf([[72, 74], [48]]) };
  const v = await setup();
  const w: EngineWorker = {
    onmessage: null, onerror: null, terminate() {},
    postMessage(m: ToWorker) {
      if (!("job" in m)) return;
      const say = (s: FromWorker) => w.onmessage?.({ data: s } as MessageEvent<FromWorker>);
      say({ n: m.n, step: { first: { svg: page(0), at: at(0) } } });
      void paused.then(() => {
        say({ n: m.n, step: { head } });
        for (const i of [0, 1]) say({ n: m.n, step: { page: { svg: page(i), at: at(i) }, i, count: 2 } });
        say({ n: m.n, over: true });
      });
    },
  };
  _setEngineLoaderForTests(async () => assert.fail("not in the page"), () => (queueMicrotask(() => w.onmessage?.({ data: { ready: true } } as MessageEvent<FromWorker>)), w));
  return { ...v, go };
}

test("score view: the first page can be read while the rest is worked out, and stays where it was scrolled to", async (t) => {
  const v = await halfway();
  // a paper with a size, told to the view (as when it opens) after the score is there
  const SIZE = { clientWidth: 800, clientHeight: 500, scrollHeight: 4000, offsetTop: 300 }; // its first bar is below the window
  const sized: (() => void)[] = [], proto = document.defaultView!.HTMLElement.prototype, had = globalThis.ResizeObserver;
  globalThis.ResizeObserver = class { constructor(f: () => void) { sized.push(f); } observe() {} unobserve() {} disconnect() {} } as unknown as typeof ResizeObserver;
  for (const [k, n] of Object.entries(SIZE)) Object.defineProperty(proto, k, { configurable: true, get: () => n });
  Object.defineProperty(document, "hidden", { configurable: true, get: () => false }); // it scrolls smoothly
  t.after(() => { Reflect.deleteProperty(document, "hidden"); globalThis.ResizeObserver = had; for (const k of Object.keys(SIZE)) Reflect.deleteProperty(proto, k); });
  await v.open(xmlOf("Long piece"));
  const play = () => v.q<HTMLButtonElement>('[data-act="play"]');
  assert.equal(top().querySelectorAll(".fv-page svg").length, 1);
  assert.equal(top().classList.contains("loading"), false);
  assert.equal(play().disabled, true, "nothing to play yet");
  const paper = top().querySelector<HTMLElement>(".fv-paper")!;
  const picture = top().querySelector(".fv-page svg")!.outerHTML;
  v.tap("p0m2"); // a tap on a bar does nothing yet, and breaks nothing
  paper.scrollTop = 120;
  v.go();
  await tick(600); // longer than a scroll takes
  assert.equal(top().querySelectorAll(".fv-page").length, 2);
  assert.equal(top().querySelector(".fv-page svg")!.outerHTML.replace(/ (class="[^"]*"|style="[^"]*")/g, ""), picture.replace(/ (class="[^"]*"|style="[^"]*")/g, ""));
  assert.equal(paper.scrollTop, 120);
  assert.equal(play().disabled, false);
  assert.ok(sized.length);
  sized.forEach((f) => f());
  await tick(600);
  assert.equal(paper.scrollTop, 120);
  await closeAll();
});

test("score view: closed after the first page, the rest changes nothing", async () => {
  const v = await halfway();
  await v.open(xmlOf("Long piece"));
  await closeAll();
  v.go();
  await tick(30);
  assert.equal(document.querySelectorAll(".fv").length, 0);
});

// ---- warming up ----

class Hand implements EngineWorker {
  onmessage: EngineWorker["onmessage"] = null;
  onerror: EngineWorker["onerror"] = null;
  told: ToWorker[] = [];
  ended = false;
  postMessage(m: ToWorker) { this.told.push(m); }
  terminate() { this.ended = true; }
  say(m: FromWorker) { this.onmessage?.({ data: m } as MessageEvent<FromWorker>); }
  get does() { return this.told.map((m) => ("job" in m ? m.job.do : "stop")); }
}

test("warming up: once, stopped by the first score asked for, in the same engine", async () => {
  const all: Hand[] = [];
  const desk = scoreDesk(async () => assert.fail("not in the page"), () => (all.push(new Hand()), all.at(-1)!));
  desk.warm();
  desk.warm();
  await settle();
  const [w] = all;
  w.say({ ready: true });
  await settle();
  assert.deepEqual([all.length, w.does], [1, ["warm"]]);
  w.say({ n: 1, step: { warm: 0 } });
  const a = desk.load("a", O);
  await new Promise((r) => setTimeout(r, 500)); // longer than a score nobody wants may keep the engine
  assert.equal(w.ended, false, "it is not replaced: it is nearly done, and warm");
  assert.deepEqual(w.does, ["warm", "stop"]);
  w.say({ n: 1, over: true });
  await settle();
  assert.deepEqual(w.does, ["warm", "stop", "load"]);
  w.say({ n: 2, step: { head: { timemap: [], midi: new Uint8Array() } } });
  w.say({ n: 2, over: true });
  assert.ok(await a);
  desk.warm();
  await settle();
  assert.equal(w.told.length, 3, "an engine that is there needs none");
});

test("warming up: asked for a score before the engine is there, it does not begin; an engine that breaks is replaced", async () => {
  const all: Hand[] = [];
  const make = () => scoreDesk(async () => assert.fail("not in the page"), () => (all.push(new Hand()), all.at(-1)!));
  const desk = make();
  desk.warm();
  const a = desk.load("a", O);
  all[0].say({ ready: true });
  await settle();
  assert.deepEqual(all[0].does, ["load"]);
  all[0].say({ n: 1, step: { head: null } });
  all[0].say({ n: 1, over: true });
  assert.equal(await a, null);

  all.length = 0;
  const other = make();
  other.warm();
  all[0].say({ ready: true });
  await settle();
  all[0].say({ n: 1, error: "unreachable" });
  await settle();
  const b = other.load("b", O);
  assert.equal(all.length, 2);
  all[1].onerror!({ message: "ends this test" } as ErrorEvent);
  await assert.rejects(b);
  // without a worker it would hold the page: nothing is loaded
  scoreDesk(async () => assert.fail("no engine in the page for this"), null).warm();
  await settle();
});

test("warming up: the engine reads and draws the warm-up score, and the next score is as ever", async (t) => {
  seeded(t);
  const e = await createEngine();
  const xml = await lib("beyer/beyer-op101-001-theme.mxl");
  const before = [...engrave(e, { do: "load", xml, o: O })];
  let read = 0;
  const seen: ScoreEngine = { ...e, steps: { ...e.steps!, read: (x, o) => { const ok = e.steps!.read(x, o); read += +ok; return ok; } } };
  assert.equal([...engrave(seen, { do: "warm" })].length, 4);
  assert.equal(read, 4);
  assert.deepEqual([...engrave(e, { do: "load", xml, o: O })], before);
});

// ---- drawings kept ----

const long = (s: string) => s + " ".repeat(SHELF_MIN);
const page = (i: number, of: string): ScorePage => ({ svg: `<svg>${of} ${i}</svg>`, at: { width: 1, height: 2, systems: [] } });
/** an engine that counts, behind a shelf */
function shelfDesk(idb: ReturnType<typeof fakeIdb>, made = "1.0 engine-A", pages = 3) {
  const log: string[] = [];
  const desk: ScoreDesk = {
    async load(xml, o, w = {}) {
      log.push(`load ${o.width}`);
      const s: Rendered = { timemap: [{ tstamp: 0, qstamp: 0, measureOn: "m1" }], expansion: { m1: ["m1", "m1-rend2"] }, written: { order: [0, 0], bars: 1 }, midi: new Uint8Array([0, 200, 255]), pages: [] };
      w.first?.(page(0, xml.trim()));
      for (let i = 0; i < pages; i++) w.more?.(page(i, xml.trim()), i, pages, s);
      return s;
    },
    layout: async (of) => of, ready: async () => {}, warm() {}, adopt: (_s, xml) => void log.push(`adopt ${xml.trim()}`),
  };
  const jobs: (() => void)[] = [];
  const d = shelved(desk, shelf(idb as unknown as IDBFactory, made), (f) => void jobs.push(f));
  const open = async (xml: string, o: object = {}, w: Watch = {}) => {
    const got: unknown[] = [];
    const s = await d.load(long(xml), { ...O, ...o }, { keep: true, first: (p) => got.push(["first", p]), more: (p, i, n, s) => got.push([p, i, n, { ...s }]), ...w });
    for (const f of jobs.splice(0)) f();
    await tick(60); // it is written, or its date is
    return { s, got };
  };
  return { open, log, d };
}

test("a long library piece opened again comes from the shelf: the same pages, times and sound in the same order, no engine", async () => {
  const idb = fakeIdb();
  const a = shelfDesk(idb);
  const one = await a.open("piece");
  const b = shelfDesk(idb); // the app started again
  const two = await b.open("piece");
  assert.deepEqual(two, one);
  assert.deepEqual(b.log, ["adopt piece"]);
});

test("not from the shelf: another layout, transposition, text, app or engine", async () => {
  const idb = fakeIdb();
  await shelfDesk(idb).open("piece");
  const d = shelfDesk(idb);
  await d.open("piece", { width: 500 });
  await d.open("piece", { transpose: 1 });
  await d.open("piece corrected");
  assert.equal(d.log.length, 3);
  assert.ok(d.log.every((x) => x.startsWith("load")));
  for (const made of ["1.1 engine-A", "1.0 engine-B"]) {
    const n = shelfDesk(idb, made);
    await n.open("piece");
    assert.deepEqual(n.log, ["load 800"], made);
  }
  // each version removed what the one before had put there
  const back = shelfDesk(idb);
  await back.open("piece");
  assert.deepEqual(back.log, ["load 800"]);
});

test("not kept: the user's own scores, short ones, and one that was not drawn to its end", async () => {
  const idb = fakeIdb();
  const d = shelfDesk(idb);
  await d.open("mine", {}, { keep: false });
  await d.d.load("short", O, { keep: true, more() {} });
  await assert.rejects(d.open("left", {}, { signal: AbortSignal.abort() }), { name: "AbortError" });
  await tick(60);
  assert.equal([...idb.stores?.values() ?? []].reduce((n, s) => n + s.size, 0), 0);
});

test("the shelf holds so many drawings; the one not opened for the longest time goes", async (t) => {
  const idb = fakeIdb();
  let now = 1000;
  t.mock.method(Date, "now", () => now++);
  const d = shelfDesk(idb);
  for (let i = 0; i < SHELF_COUNT; i++) await d.open(`p${i}`);
  await d.open("p0"); // read again: p1 is the oldest now
  await d.open("new");
  d.log.length = 0;
  await d.open("p0");
  await d.open("new");
  await d.open("p2");
  assert.ok(d.log.every((x) => x.startsWith("adopt")), String(d.log));
  await d.open("p1");
  assert.equal(d.log.at(-1), "load 800");
});

test("a damaged drawing, a full disk or no storage: the engine draws, and nothing is said", async (t) => {
  t.mock.method(console, "warn", () => {});
  const idb = fakeIdb();
  await shelfDesk(idb).open("piece");
  const parts = idb.stores.get("parts")!;
  const second = [...parts.keys()].find((k) => k.endsWith("/0"))!;
  parts.set(second, { id: second, gz: new Uint8Array([1, 2, 3]).buffer });
  const d = shelfDesk(idb);
  const r = await d.open("piece");
  assert.deepEqual(d.log, ["load 800"]);
  assert.ok(r.s);
  assert.equal(r.got.filter((x) => (x as unknown[])[0] === "first").length, 1, "its first page was there before the damage was found: not twice");
  // it was replaced by a good one
  await d.open("piece");
  assert.equal(d.log.at(-1), "adopt piece");

  const full = shelfDesk(fakeIdb({ fail: "QuotaExceededError" }));
  assert.ok((await full.open("piece")).s);
  assert.ok((await full.open("piece")).s);
  assert.deepEqual(full.log, ["load 800", "load 800"]);
  assert.equal(shelf(null, "x"), null);
});

test("a kept drawing is read page by page and can be left on the way", async (t) => {
  // the app runs from Chrome 89 on, which has no throwIfAborted
  const had = AbortSignal.prototype.throwIfAborted;
  t.after(() => { AbortSignal.prototype.throwIfAborted = had; });
  delete (AbortSignal.prototype as { throwIfAborted?: unknown }).throwIfAborted;
  const idb = fakeIdb();
  await shelfDesk(idb).open("piece");
  const d = shelfDesk(idb), c = new AbortController();
  let n = 0;
  await assert.rejects(d.open("piece", {}, { signal: c.signal, more: () => { n++; c.abort(); } }), { name: "AbortError" });
  assert.equal(n, 1);
  assert.deepEqual(d.log, ["adopt piece"]);
});

test("a real piece from the shelf: its pages are the engine's, and another layout of it is the score's own", async () => {
  const idb = fakeIdb();
  const xml = await lib("mutopia/mutopia-bwv971-3.mxl");
  assert.ok(xml.length >= SHELF_MIN);
  const jobs: (() => void)[] = [];
  const desk = () => shelved(scoreDesk(createEngine, null), shelf(idb as unknown as IDBFactory, "v"), (f) => void jobs.push(f));
  const load = async (d: ScoreDesk) => { const pages: string[] = []; const s = (await d.load(xml, O, { keep: true, more: (p) => pages.push(p.svg) }))!; return { s, pages }; };
  const a = await load(desk());
  jobs.pop()!();
  for (let i = 0; i < 100 && !idb.stores.get("info")?.size; i++) await tick(20);
  const d = desk(), b = await load(d);
  assert.deepEqual(b.pages, a.pages);
  assert.deepEqual(JSON.parse(JSON.stringify(b.s.timemap)), JSON.parse(JSON.stringify(a.s.timemap)));
  assert.deepEqual([b.s.midi, b.s.expansion], [a.s.midi, a.s.expansion]);
  const wide = await d.layout(b.s, { ...O, width: 1100 });
  assert.notEqual(wide, b.s, "read again: new ids");
  const bars = (p: string[]) => p.flatMap((x) => places(x).systems.flatMap((s) => s.bars)).length;
  assert.equal(bars(wide.pages), bars(a.pages));
});

test("score view: a kept drawing damaged before the bar to open at is drawn anew, and nothing is said", async (t) => {
  t.mock.method(console, "warn", () => {});
  const told = t.mock.method(console, "error", () => {});
  const idb = fakeIdb(), log: Log = { load: [], layout: [], xml: [] };
  const v = await setup();
  const real = globalThis.fetch;
  t.after(async () => { await closeAll(); globalThis.fetch = real; });
  const xml = long(xmlOf());
  const piece = { id: "a-1", composer: "Petzold, Christian", title: "Minuet", collection: "", number: "", difficulty: 1, file: "score-library/a-1.musicxml", license: "CC0-1.0", source: "test", attribution: "" };
  globalThis.fetch = (async (u: string) => new Response(String(u).endsWith("index.json") ? JSON.stringify({ version: 1, pieces: [piece] }) : xml)) as typeof fetch;
  const one = fakeEngine(log); // a page for each bar
  const pages = ["m1", "m2", "m3"].map((m) => `<svg><g class="system"><g id="${m}" class="measure"><g class="staff"></g></g></g></svg>`);
  const again = async (bar?: number) => { // the app started again
    _setEngineLoaderForTests(async () => ({ ...one, load: (x, o) => ({ ...one.load(x, o)!, pages }) }), null, shelf(idb as unknown as IDBFactory, "v"));
    v.views.openScore({ kind: "library", id: "a-1", bar });
    await tick(200);
  };
  await again();
  for (let i = 0; i < 300 && !idb.stores.get("info")?.size; i++) await tick(20); // kept a while after it opened
  assert.equal(log.load.length, 1);
  await closeAll();
  await again(2);
  assert.equal(log.load.length, 1, "it comes from the shelf");
  await closeAll();
  const parts = idb.stores.get("parts")! as Map<string, { id: string; gz: ArrayBuffer }>;
  const last = [...parts.keys()].find((k) => k.endsWith("/3"))!;
  parts.set(last, { id: last, gz: new Uint8Array([1, 2, 3]).buffer });
  await again(2);
  assert.equal(log.load.length, 2, "drawn by the engine");
  assert.equal(top().querySelectorAll(".fv-page svg").length, 3);
  assert.equal(v.q<HTMLButtonElement>('[data-act="play"]').disabled, false);
  assert.doesNotMatch(top().textContent!, /could not be read/);
  assert.equal(told.mock.callCount(), 0);
});
