// The way to the engraver (src/score/desk.ts): one job after another, taken back at once, a broken or silent engine
// replaced, the page's own thread where no worker starts; and the bars' places read from Verovio's SVG.
import { test, type TestContext } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { EngineWorker } from "../src/score/desk.ts";
import type { FromWorker, ToWorker } from "../src/score/engine.ts";
import type { ScoreEngine } from "../src/score/load.ts";

const { scoreDesk, STEP_MS } = await import("../src/score/desk.ts");
const { places } = await import("../src/score/places.ts");
const { createEngine } = await import("../src/score/engine.ts");

const O = { width: 800, scale: 40 };
const settle = async () => { for (let i = 0; i < 20; i++) await Promise.resolve(); };
const gone = { name: "AbortError" };

/** A worker played by hand: what it was told, and what it says. */
class Hand implements EngineWorker {
  onmessage: EngineWorker["onmessage"] = null;
  onerror: EngineWorker["onerror"] = null;
  told: ToWorker[] = [];
  ended = false;
  postMessage(m: ToWorker) { this.told.push(m); }
  terminate() { this.ended = true; }
  say(m: FromWorker) { this.onmessage?.({ data: m } as MessageEvent<FromWorker>); }
  get jobs() { return this.told.flatMap((m) => ("job" in m ? [m] : [])); }
  get n() { return this.jobs.at(-1)!.n; }
  head() { this.say({ n: this.n, step: { head: { timemap: [], midi: new Uint8Array() } } }); }
  page(i = 0, count = 1) { this.say({ n: this.n, step: { page: { svg: `p${i}`, at: { width: 0, height: 0, systems: [] } }, i, count } }); }
  over() { this.say({ n: this.n, over: true }); }
}
/** a desk whose workers are played by hand; `load` must not be called */
async function byHand(ready = true) {
  const all: Hand[] = [];
  const desk = scoreDesk(async () => assert.fail("no second engine in the page"), () => {
    const w = new Hand();
    all.push(w);
    if (ready) queueMicrotask(() => w.say({ ready: true }));
    return w;
  });
  if (ready) await desk.ready();
  return { desk, all };
}

test("jobs wait for one another; one taken back while it waits never starts", async () => {
  const { desk, all: [w] } = await byHand();
  const c = new AbortController();
  const a = desk.load("a", O), b = desk.load("b", O, { signal: c.signal }), d = desk.load("d", O);
  await settle();
  assert.equal(w.jobs.length, 1);
  c.abort();
  await assert.rejects(b, gone);
  w.head(); w.page(0, 2); w.page(1, 2); w.over();
  assert.deepEqual((await a)!.pages, ["p0", "p1"]);
  await settle();
  assert.deepEqual(w.jobs.map((j) => j.job.do === "load" && j.job.xml), ["a", "d"]);
  w.say({ n: w.n, step: { head: null } }); w.over();
  assert.equal(await d, null, "not a score");
  await assert.rejects(desk.load("e", O, { signal: AbortSignal.abort() }), gone);
});

test("a running job taken back ends at once, says nothing more, and the engine stops between two pages", async () => {
  const { desk, all } = await byHand();
  const [w] = all, c = new AbortController(), seen: number[] = [];
  const a = desk.load("a", O, { signal: c.signal, more: (_p, i) => seen.push(i) });
  await settle();
  w.head(); w.page(0, 9);
  c.abort();
  await assert.rejects(a, gone);
  assert.deepEqual(w.told.at(-1), { stop: w.n });
  w.page(1, 9);
  assert.deepEqual(seen, [0]);
  // the next score waits for the stop, in the same engine
  const b = desk.load("b", O);
  w.over();
  await settle();
  assert.equal(w.jobs.length, 2);
  w.head(); w.over();
  await b;
  assert.equal(all.length, 1);
});

test("a worker still reading a score nobody wants gives way to the next score", async () => {
  const { desk, all } = await byHand();
  const c = new AbortController();
  const a = desk.load("long", O, { signal: c.signal });
  await settle();
  c.abort();
  await assert.rejects(a, gone);
  const b = desk.load("b", O);
  await new Promise((r) => setTimeout(r, 600));
  assert.ok(all[0].ended);
  assert.equal(all.length, 2);
  await settle();
  assert.deepEqual(all[1].jobs.map((j) => j.job.do === "load" && j.job.xml), ["b"]);
  all[1].head(); all[1].page(); all[1].over();
  assert.ok(await b);
});

test("an engine that crashes between two jobs is not asked again: the next score gets a new one at once", async () => {
  const { desk, all } = await byHand();
  const a = desk.load("a", O);
  await settle();
  all[0].head(); all[0].page(); all[0].over();
  const first = (await a)!;
  all[0].onerror!({ message: "out of memory" } as ErrorEvent);
  assert.ok(all[0].ended);
  const again = desk.layout(first, { ...O, width: 500 });
  await settle();
  assert.equal(all.length, 2);
  assert.equal(all[0].jobs.length, 1);
  assert.deepEqual(all[1].jobs.map((j) => j.job.do === "load" && j.job.xml), ["a"], "read again");
  all[1].head(); all[1].page(); all[1].over();
  assert.ok(await again);
});

const breaks: [string, (w: Hand, t: TestContext) => void, RegExp][] = [
  ["throws", (w) => w.say({ n: w.n, error: "RuntimeError: unreachable" }), /unreachable/],
  ["crashes", (w) => w.onerror!({ message: "out of memory" } as ErrorEvent), /out of memory/],
  ["says nothing", (_w, t) => t.mock.timers.tick(STEP_MS + 1), /does not answer/],
];
for (const [how, fail, says] of breaks) {
  test(`an engine that ${how} is replaced, and its score read again when it is asked for`, async (t) => {
    const { desk, all } = await byHand();
    if (how === "says nothing") t.mock.timers.enable({ apis: ["setTimeout"] });
    const a = desk.load("a", O);
    await settle();
    all[0].head(); all[0].page(); all[0].over();
    const first = (await a)!;
    const same = desk.layout(first, { ...O, width: 500 });
    await settle();
    assert.equal(all[0].jobs[1].job.do, "layout");
    all[0].page(); all[0].over();
    assert.equal(await same, first, "the score itself: its ids stay");

    const bad = desk.layout(first, { ...O, width: 300 });
    await settle();
    fail(all[0], t);
    await assert.rejects(bad, says);
    assert.ok(all[0].ended);

    const again = desk.layout(first, O);
    await settle();
    assert.equal(all.length, 2, "one new engine");
    assert.deepEqual(all[1].jobs[0].job, { do: "load", xml: "a", o: O });
    all[1].head(); all[1].page(); all[1].over();
    assert.notEqual(await again, first, "read again: other ids");
  });
}

test("another transposition, or a score drawn in between, is read again", async () => {
  const { desk, all: [w] } = await byHand();
  const done = async <T>(p: Promise<T>) => { await settle(); if (w.jobs.at(-1)!.job.do === "load") w.head(); w.page(); w.over(); return p; };
  const a = (await done(desk.load("a", O)))!;
  const up = await done(desk.layout(a, { ...O, transpose: 2 }));
  assert.notEqual(up, a);
  assert.equal(await done(desk.layout(up, { ...O, width: 400, transpose: 2 })), up);
  await done(desk.load("b", O));
  assert.notEqual(await done(desk.layout(up, { ...O, transpose: 2 })), up);
  assert.deepEqual(w.jobs.map((j) => (j.job.do === "load" ? j.job.xml : "-")), ["a", "a", "-", "b", "a"]);
});

test("no worker starts: one engine in the page, with a pause between pages in which a job can be taken back", async (t) => {
  t.mock.method(console, "warn", () => {});
  let made = 0;
  const drawn: number[] = [];
  const engine: ScoreEngine = {
    load: () => null, layout: () => [],
    steps: { read: () => true, sound: () => ({ timemap: [], midi: new Uint8Array() }), layout() {}, count: () => 5, page: (i) => (drawn.push(i), `p${i}`) },
  };
  const desk = scoreDesk(async () => (made++, engine), () => { throw new Error("blocked"); });
  assert.equal((await desk.load("a", O))!.pages.length, 5);
  drawn.length = 0;
  const c = new AbortController();
  await assert.rejects(desk.load("a", O, { signal: c.signal, more: (_p, i) => { if (i === 1) setTimeout(() => c.abort()); } }), gone);
  await new Promise((r) => setTimeout(r, 30));
  assert.ok(drawn.length <= 3, `stopped after ${drawn}`);
  assert.equal(made, 1);
});

test("a failed load of the engine is tried again", async () => {
  let n = 0;
  const desk = scoreDesk(async () => { if (!n++) throw new Error("offline"); return { load: () => ({ timemap: [], midi: new Uint8Array(), pages: ["p"] }), layout: () => [] }; }, null);
  await assert.rejects(desk.load("a", O), /offline/);
  assert.deepEqual((await desk.load("a", O))!.pages, ["p"]);
});

test("the places of every bar are read from Verovio's own picture, on every page", async () => {
  const eng = await createEngine();
  const xml = readFileSync(join(import.meta.dirname, "..", "score-samples", "minuet_g.musicxml"), "utf8");
  const r = eng.load(xml, { width: 500, scale: 50, chunkHeight: 300, noHeader: true })!;
  const ids = r.timemap.flatMap((e) => (e.measureOn ? [e.measureOn] : []));
  const at = r.pages.map(places);
  assert.ok(at.length > 1, `${at.length} pages`);
  assert.deepEqual(at.flatMap((p) => p.systems.flatMap((s) => s.bars.map((b) => b.id))), ids);
  for (const p of at) {
    assert.ok(p.width > 400 && p.height > 100);
    for (const s of p.systems) {
      for (const [i, b] of s.bars.entries()) {
        assert.ok(b.w > 20 && b.h > 60 && b.x >= 0 && b.x + b.w <= p.width + 1 && b.y >= -8 && b.y + b.h <= p.height + 8, JSON.stringify(b));
        if (i) assert.ok(Math.abs(b.x - (s.bars[i - 1].x + s.bars[i - 1].w)) < 2, "bars stand side by side");
      }
    }
  }
  assert.deepEqual(places("no picture"), { width: 0, height: 0, systems: [] });
});

test("the picture of an imported score (one line) drawn while another is open leaves nothing of itself in that score", async () => {
  const desk = scoreDesk(createEngine, null);
  const xml = readFileSync(join(import.meta.dirname, "../score-samples/minuet_g.musicxml"), "utf8");
  const o = { width: 700, scale: 40, chunkHeight: 500, noHeader: true, bpm: 90 };
  const shape = (pages: string[]) => pages.map((p) => { const { width, height, systems } = places(p); return [width, height, systems.map((s) => s.bars.map(({ id: _, ...b }) => b))]; });
  const open = (await desk.load(xml, o))!;
  const before = shape(open.pages);
  const [strip, again] = await Promise.all([desk.load(xml, { width: 0, scale: 40, strip: true }), desk.layout(open, o)]);
  assert.deepEqual([strip!.pages.length, places(strip!.pages[0]).systems.length], [1, 1], "one line");
  assert.deepEqual(shape(again.pages), before);
  assert.deepEqual(again.midi, open.midi);
});

test("a worker that crashes on a score with jumps: a new one reads it without the marks, once; any other crash is told", async (t) => {
  t.mock.method(console, "warn", () => {});
  const { desk, all } = await byHand();
  const jumps = (n: string) => `<part id="P1"><measure number="1">${n}<sound dacapo="yes"/></measure></part>`;
  const bare = (w: Hand) => w.jobs.map((j) => j.job.do === "load" && !!j.job.bare);
  const next = async (i: number) => { await settle(); all[i].say({ ready: true }); await settle(); return all[i]; };
  let firsts = 0;
  const a = desk.load(jumps("a"), O, { first: () => { firsts++; } });
  await settle();
  const page = { svg: "p", at: { width: 0, height: 0, systems: [] } };
  all[0].say({ n: all[0].n, step: { first: page } });
  all[0].say({ n: all[0].n, error: "memory access out of bounds" });
  const w = await next(1);
  assert.deepEqual([all[0].ended, bare(all[0]), bare(w)], [true, [false], [true]]);
  w.say({ n: w.n, step: { first: page } });
  w.head(); w.page(); w.over();
  assert.deepEqual((await a)!.pages, ["p0"]);
  assert.equal(firsts, 1, "the first page is not shown twice");
  // the same marks, other notes: not tried with them
  const b = desk.load(jumps("b"), O);
  await settle();
  assert.deepEqual(bare(w), [true, true]);
  w.say({ n: w.n, error: "unreachable" });
  await assert.rejects(b, /unreachable/, "without them as well: told");
  const c = desk.load('<part id="P1"><measure number="1"/></part>', O);
  const v = await next(2);
  v.say({ n: v.n, error: "unreachable" });
  await assert.rejects(c, /unreachable/, "no marks to leave out");
  await settle();
  assert.equal(all.length, 3);
});

test("a score asked for the moment the last one is done: the same engine reads it", async (t) => {
  const { desk, all } = await byHand();
  t.mock.method(performance, "now", () => 1e6); // the app has been open for a while
  const a = desk.load("a", O);
  await settle();
  all[0].head(); all[0].page(); all[0].over();
  const b = a.then(() => desk.load("b", O));
  await settle();
  assert.deepEqual([all.length, all[0].ended, all[0].jobs.length], [1, false, 2]);
  all[0].head(); all[0].over();
  await b;
});
