// The score view on a score with a repeat (stand-in engine shaped like Verovio's: bars 1-2 played twice, the second
// pass under `-rend2` ids that are not drawn): the drawn bar is marked and its notes sound on every pass, the bar
// readout names the pass, a tapped repeated bar starts at its first pass, and an A-B range over the repeat marks
// each drawn bar once.
import { pianoPair, tick } from "./_dom.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { staffSmf } from "./fixtures/smf2.ts";

const { ParamStore } = await import("../src/state/store.ts");
const { createContext } = await import("../src/ui/context.ts");
const { musicScreen, _resetMusicForTests } = await import("../src/ui/screens/music.ts");
const { _resetScoreForTests } = await import("../src/ui/screens/score.ts");
const { _setEngineLoaderForTests } = await import("../src/score/load.ts");
const i18n = await import("../src/i18n.ts");
type Engine = import("../src/score/load.ts").ScoreEngine;
const W = window as unknown as { MouseEvent: typeof MouseEvent };

const SVG = '<svg><g class="system">'
  + '<g id="m1" class="measure"><g class="staff"><g id="n1" class="note"/></g></g>'
  + '<g id="m2" class="measure"><g class="staff"><g id="n2" class="note"/></g></g>'
  + '<g id="m3" class="measure"><g class="staff"><g id="n3" class="note"/></g></g></g></svg>';
/** 1/4 at 120 bpm (500 ms bars), played m1 m2 m1 m2 m3. */
const TIMEMAP = [
  { tstamp: 0, qstamp: 0, measureOn: "m1", on: ["n1"], tempo: 120 },
  { tstamp: 500, qstamp: 1, measureOn: "m2", on: ["n2"], off: ["n1"] },
  { tstamp: 1000, qstamp: 2, measureOn: "m1-rend2", on: ["n1-rend2"], off: ["n2"] },
  { tstamp: 1500, qstamp: 3, measureOn: "m2-rend2", on: ["n2-rend2"], off: ["n1-rend2"] },
  { tstamp: 2000, qstamp: 4, measureOn: "m3", on: ["n3"], off: ["n2-rend2"] },
  { tstamp: 2500, qstamp: 5, off: ["n3"] },
];
const EXPANSION: Record<string, string[]> = {};
for (const id of ["m1", "m2", "n1", "n2"]) EXPANSION[id] = EXPANSION[`${id}-rend2`] = [id, `${id}-rend2`];

const engine = (): Engine => ({
  load: () => ({ pages: [SVG], timemap: TIMEMAP, expansion: EXPANSION, midi: staffSmf([[60, 62, 60, 62, 64]]) }),
  layout: () => [SVG],
});

const XML = '<score-partwise version="4.0"><work><work-title>Repeat</work-title></work><part><measure><attributes><time><beats>1</beats><beat-type>4</beat-type></time></attributes></measure></part></score-partwise>';
const realFetch = globalThis.fetch;
beforeEach(() => {
  i18n.setLang("en");
  localStorage.clear();
  globalThis.fetch = (async () => new Response(XML)) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  _setEngineLoaderForTests(null);
  _resetScoreForTests();
  _resetMusicForTests();
  document.body.replaceChildren();
});

async function setup() {
  const p = await pianoPair();
  const store = new ParamStore();
  store.attach(p.session);
  const ctx = createContext(store, { session: () => p.session });
  _setEngineLoaderForTests(async () => engine());
  const el = musicScreen(store, ctx);
  document.body.append(el);
  el.querySelector<HTMLButtonElement>('.modes button[data-mode="-1"]')!.click();
  el.querySelector<HTMLButtonElement>('[data-act="score-sample"]')!.click();
  await tick(30);
  const q = (s: string) => el.querySelector<HTMLElement>(s)!;
  const act = (a: string) => q(`[data-act="${a}"]`).click();
  const tap = (id: string) => el.querySelector(`#${id} .staff`)!.dispatchEvent(new W.MouseEvent("click", { bubbles: true }));
  const playing = () => [...el.querySelectorAll("g.measure.playing")].map((g) => g.id);
  const sounding = () => [...el.querySelectorAll(".sounding")].map((g) => g.id);
  return { el, q, act, tap, playing, sounding };
}

test("repeat: the second pass marks the drawn bar and note, the readout names the pass", async () => {
  const { q, act, playing, sounding } = await setup();
  assert.equal(q("#score-bar").textContent, "Bar 1");
  act("score-play");
  await tick(1200); // inside the second pass of bar 1
  assert.deepEqual(playing(), ["m1"]);
  assert.deepEqual(sounding(), ["n1"]);
  assert.equal(q("#score-bar").textContent, "Bar 1 · pass 2");
  await tick(500); // second pass of bar 2
  assert.deepEqual(playing(), ["m2"]);
  assert.deepEqual(sounding(), ["n2"]);
  assert.equal(q("#score-bar").textContent, "Bar 2 · pass 2");
  await tick(500); // past the repeat: bar 3 (the 5th bar played)
  assert.deepEqual(playing(), ["m3"]);
  assert.equal(q("#score-bar").textContent, "Bar 3");
  act("score-stop");
  i18n.setLang("ko");
  assert.equal(i18n.t("Bar {n} · pass {p}", { n: 2, p: 2 }), "2마디 · 2번째");
});

test("repeat: a tapped repeated bar starts at its first pass; A-B over the repeat marks each drawn bar once", async () => {
  const { el, q, act, tap, playing } = await setup();
  // jsdom has no layout: a box for every drawn element so the range's bands are drawn
  const proto = (window as unknown as { SVGElement: { prototype: Record<string, unknown> } }).SVGElement.prototype;
  proto.getBBox = () => ({ x: 0, y: 0, width: 10, height: 10 });
  tap("m3");
  assert.equal(q("#score-bar").textContent, "Bar 3");
  tap("m2");
  assert.equal(q("#score-bar").textContent, "Bar 2", "the first pass, not 'pass 2'");
  assert.deepEqual(playing(), ["m2"]);
  act("score-repeat");
  tap("m1");
  tap("m3");
  assert.equal(q("#score-ab").textContent, "A Bar 1 – B Bar 3");
  assert.deepEqual([...el.querySelectorAll("g.in-loop")].map((g) => g.id), ["m1", "m2", "m3"]);
  assert.equal(el.querySelectorAll(".score-loop").length, 3, "a band per drawn bar (bars 1-2 are in the range twice)");
  assert.equal(el.querySelectorAll(".score-ab-label").length, 2, "one A, one B");
  delete proto.getBBox;
  // A on bar 2, B on bar 1: B is before A in playing order on the first pass -> a new range starts at bar 1
  tap("m2");
  tap("m1");
  assert.equal(q("#score-ab").textContent!.startsWith("A Bar 1"), true);
});
