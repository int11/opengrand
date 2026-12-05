// The score view's S2 controls with a stand-in engine (two staves, three bars): tempo, transpose (the engine loads
// again in the new key), one hand, a tapped bar as the start point, A-B repeat, metronome clicks, zoom, the paged
// layout turned by the piano's middle pedal, pausing when the app goes to the background, and the per-score settings.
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
/** DOM events come from jsdom's window (_dom.ts keeps Event / CustomEvent Node's for app-level targets). */
const W = window as unknown as { Event: typeof Event; MouseEvent: typeof MouseEvent };
type Opts = import("../src/score/load.ts").LayoutOptions;

const staff = (id = "") => `<g class="staff">${id ? `<g id="${id}" class="note"/>` : ""}</g>`;
const SVG = '<svg><g class="system">'
  + `<g id="m1" class="measure">${staff("n1")}${staff("n2")}</g>`
  + `<g id="m2" class="measure">${staff("n3")}${staff()}</g>`
  + `<g id="m3" class="measure">${staff("n4")}${staff()}</g></g></svg>`;
/** 2/4 at 120 bpm: bars at 0 / 1000 / 2000 ms. Right hand: a note every 100 ms from C5; left hand: C3 at 0 and 1000. */
const RH = Array.from({ length: 30 }, (_, i) => 72 + (i % 12));
function fakeEngine(log: { load: Opts[]; layout: Opts[] }): Engine {
  const midi = (tr = 0) => staffSmf([RH.map((k) => k + tr), [48 + tr, ...Array(9).fill(0).map(() => 0)].filter((k, i) => i === 0 || k)]);
  return {
    load(_xml, o) {
      log.load.push({ ...o });
      return {
        pages: [SVG],
        timemap: [
          { tstamp: 0, qstamp: 0, measureOn: "m1", on: ["n1", "n2"], tempo: 120 },
          { tstamp: 1000, qstamp: 2, measureOn: "m2", on: ["n3"], off: ["n1", "n2"] },
          { tstamp: 2000, qstamp: 4, measureOn: "m3", on: ["n4"], off: ["n3"] },
          { tstamp: 3000, qstamp: 6, off: ["n4"] },
        ],
        midi: midi(o.transpose ?? 0),
      };
    },
    layout(o) {
      log.layout.push({ ...o });
      return o.pageHeight ? [SVG, "<svg id=\"p2\"></svg>", "<svg id=\"p3\"></svg>"] : [SVG];
    },
  };
}

const XML = '<score-partwise version="4.0"><work><work-title>Two staves</work-title></work><part><measure><attributes><time><beats>2</beats><beat-type>4</beat-type></time></attributes></measure></part></score-partwise>';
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
  const log = { load: [] as Opts[], layout: [] as Opts[] };
  _setEngineLoaderForTests(async () => fakeEngine(log));
  const el = musicScreen(store, ctx);
  document.body.append(el);
  el.querySelector<HTMLButtonElement>('.modes button[data-mode="-1"]')!.click();
  el.querySelector<HTMLButtonElement>('[data-act="score-sample"]')!.click();
  await tick(30);
  const q = <T extends Element = HTMLElement>(s: string) => el.querySelector<T>(s)! as T;
  const act = (a: string) => q<HTMLButtonElement>(`[data-act="${a}"]`).click();
  const notes = (from = 0) => p.sent.slice(from).filter((m) => /^(8|9|B)[0-9A-F] /.test(m));
  return { ...p, el, log, q, act, ctx, store, notes };
}

test("score tools: tempo slider and reset, transpose loads the score again in the new key, zoom redraws larger", async () => {
  const { q, act, log } = await setup();
  assert.ok(!q("#score-tools").hidden, "a wide screen shows the tools");
  const tempo = q<HTMLInputElement>("#score-tempo");
  tempo.value = "0.5";
  tempo.dispatchEvent(new W.Event("input"));
  assert.equal(q("#score-tempo-val").textContent, "×0.50 · ♩=60");
  act("score-tempo-reset");
  assert.equal(q("#score-tempo-val").textContent, "×1.00 · ♩=120");
  assert.equal(log.load.length, 1);
  act("score-tr-up");
  act("score-tr-up");
  assert.equal(q("#score-transpose").textContent, "+2");
  assert.deepEqual(log.load.map((o) => o.transpose), [0, 1, 2], "each step loads again with the new key");
  act("score-tr-reset");
  assert.equal(q("#score-transpose").textContent, "0");
  for (let i = 0; i < 20; i++) act("score-tr-down");
  assert.equal(q("#score-transpose").textContent, "-12", "an octave at most");
  const n = log.layout.length;
  act("score-zoom-in");
  assert.equal(q("#score-zoom").textContent, "115%");
  assert.equal(log.layout[n].scale, 46, "40 x 1.15");
});

test("score tools: transpose plays the moved keys; right hand only leaves the left staff out and draws it faint", async () => {
  const { q, act, el, sent, notes } = await setup();
  act("score-tr-up");
  let k = sent.length;
  act("score-play");
  await tick(40);
  assert.ok(notes(k).includes("90 49 50"), "C#5 instead of C5");
  assert.ok(notes(k).includes("90 31 50"), "C#3 in the left hand");
  act("score-stop");
  act("score-tr-reset");
  assert.deepEqual([...el.querySelectorAll<HTMLElement>("#score-hands button")].map((b) => b.dataset.hand), ["both", "right", "left"]);
  el.querySelector<HTMLButtonElement>('#score-hands [data-hand="right"]')!.click();
  assert.equal(el.querySelector('#score-hands [data-hand="right"]')!.getAttribute("aria-pressed"), "true");
  const staves = el.querySelectorAll("#m1 > g.staff");
  assert.ok(!staves[0].classList.contains("muted") && staves[1].classList.contains("muted"), "left staff faint");
  k = sent.length;
  act("score-play");
  await tick(40);
  assert.ok(notes(k).includes("90 48 50"), "the right hand plays");
  assert.ok(!notes(k).some((m) => m.startsWith("90 30")), "the left hand does not");
  // left only while playing: the piano is silenced and goes on with the other staff
  k = sent.length;
  el.querySelector<HTMLButtonElement>('#score-hands [data-hand="left"]')!.click();
  await tick(5);
  assert.ok(notes(k).includes("B0 7B 00"));
  act("score-stop");
  void q;
});

test("tap a bar = start there; repeat: first tap A, a later bar B, the range marked; play loops inside it", async () => {
  const { q, act, el, sent, notes } = await setup();
  const tap = (id: string) => el.querySelector(`#${id} .staff`)!.dispatchEvent(new W.MouseEvent("click", { bubbles: true }));
  tap("m2");
  assert.equal(q("#score-bar").textContent, "Bar 2");
  let k = sent.length;
  act("score-play");
  await tick(30);
  assert.equal(notes(k)[0], "90 52 50", "starts at bar 2 (its first note, the 11th) - not with the offs of bar 1's last");
  act("score-stop");
  act("score-repeat");
  assert.equal(q('[data-act="score-repeat"]').getAttribute("aria-pressed"), "true");
  assert.match(q("#score-ab").textContent!, /Tap the first bar/);
  tap("m2");
  assert.match(q("#score-ab").textContent!, /A Bar 2 · tap the last bar/);
  tap("m3");
  assert.equal(q("#score-ab").textContent, "A Bar 2 – B Bar 3");
  assert.deepEqual([...el.querySelectorAll("g.in-loop")].map((g) => g.id), ["m2", "m3"]);
  // a tap before A starts a new range
  tap("m1");
  assert.equal(q("#score-ab").textContent!.startsWith("A Bar 1"), true);
  tap("m1");
  assert.equal(q("#score-ab").textContent, "A Bar 1 – B Bar 1");
  k = sent.length;
  act("score-play");
  await tick(1150);
  // one bar (1000 ms) looped: back at bar 1, nothing of bar 2 sent
  assert.equal(q("#score-bar").textContent, "Bar 1");
  assert.ok(notes(k).includes("B0 7B 00"), "silenced at the wrap");
  assert.ok(!notes(k).includes("90 52 50"), "no note of bar 2");
  act("score-stop");
  act("score-ab-clear");
  assert.equal(el.querySelectorAll("g.in-loop").length, 0);
  assert.match(q("#score-ab").textContent!, /Tap the first bar/);
});

test("metronome: clicks on channel 10 with the score (accent on the bar), count-in plays a bar first", async () => {
  const { q, act, sent, notes } = await setup();
  act("score-metronome");
  assert.equal(q('[data-act="score-metronome"]').getAttribute("aria-pressed"), "true");
  let k = sent.length;
  act("score-play");
  await tick(560);
  const n = notes(k);
  assert.ok(n.includes("99 22 64"), "the bar's first beat");
  assert.ok(n.includes("99 21 64"), "the second beat at 500 ms");
  act("score-stop");
  act("score-metronome");
  act("score-countin");
  k = sent.length;
  act("score-play");
  await tick(300);
  assert.deepEqual(notes(k).filter((m) => m.startsWith("9")), ["99 4B 64"], "one bar of count-in clicks (claves, not the metronome sound) before the score (2 beats of 500 ms)");
  act("score-stop");
});

test("pages: the middle pedal turns (once = next after 500 ms, twice = back), not while playing; nothing is echoed", async () => {
  const { q, act, el, ctx, sent } = await setup();
  act("score-layout");
  assert.equal(q('[data-act="score-layout"]').textContent, "Layout: pages");
  const pages = () => [...el.querySelectorAll<HTMLElement>("#score-pages > svg")].map((p) => p.style.display !== "none");
  assert.deepEqual(pages(), [true, false, false]);
  assert.equal(q("#score-page").textContent, "1 / 3");
  const pedal = (cc = 66) => { for (const v of [0, 64, 127, 64, 31, 0]) ctx.midi.dispatchEvent(new CustomEvent("midi", { detail: Uint8Array.of(0xb0, cc, v) })); };
  const k = sent.length;
  pedal();
  await tick(560);
  assert.deepEqual(pages(), [false, true, false], "next page");
  pedal();
  await tick(100);
  pedal();
  await tick(560);
  assert.deepEqual(pages(), [true, false, false], "two presses = back");
  assert.equal(sent.length, k, "the pedals are not sent back to the piano");
  act("score-page-next");
  assert.deepEqual(pages(), [false, true, false]);
  act("score-page-prev");
  // soft + sostenuto mode
  const sel = q<HTMLSelectElement>("#score-pageturn");
  sel.value = "soft";
  sel.dispatchEvent(new W.Event("change"));
  pedal(66);
  assert.deepEqual(pages(), [false, true, false], "sostenuto = next at once");
  pedal(67);
  assert.deepEqual(pages(), [true, false, false], "soft = back");
  act("score-play");
  pedal(66);
  await tick(10);
  assert.equal(q("#score-page").textContent, "1 / 3", "ignored while playing");
  act("score-stop");
  sel.value = "off";
  sel.dispatchEvent(new W.Event("change"));
  pedal(66);
  assert.equal(q("#score-page").textContent, "1 / 3", "off");
  assert.equal(JSON.parse(localStorage.getItem("ca79ng.scoreView")!).pageTurn, "off");
});

test("the app going to the background pauses and silences the piano", async () => {
  const { act, sent, notes, q } = await setup();
  act("score-play");
  await tick(50);
  const k = sent.length;
  Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
  document.dispatchEvent(new W.Event("visibilitychange"));
  await tick(5);
  const n = notes(k);
  assert.deepEqual(n.slice(-5), ["B0 40 00", "B0 42 00", "B0 43 00", "B0 7B 00", "B0 78 00"]);
  assert.equal(q('[data-act="score-play"]').getAttribute("aria-label"), "Play", "paused");
  const after = sent.length;
  await tick(200);
  assert.equal(sent.length, after, "nothing more");
  Object.defineProperty(document, "visibilityState", { value: "visible", configurable: true });
});

test("per-score settings come back when the same score opens again; phones fold the tools; Korean labels", async () => {
  const a = await setup();
  const tempo = a.q<HTMLInputElement>("#score-tempo");
  tempo.value = "0.75";
  tempo.dispatchEvent(new W.Event("input"));
  a.act("score-tr-down");
  a.el.querySelector<HTMLButtonElement>('#score-hands [data-hand="left"]')!.click();
  a.act("score-repeat");
  a.el.querySelector("#m2 .staff")!.dispatchEvent(new W.MouseEvent("click", { bubbles: true }));
  a.el.remove();
  _resetScoreForTests();
  i18n.setLang("ko");
  const b = await setup();
  assert.equal(b.q("#score-tempo-val").textContent, "×0.75 · ♩=90");
  assert.equal(b.q("#score-transpose").textContent, "-1");
  assert.equal(b.log.load[0].transpose, -1, "loaded in the kept key");
  assert.equal(b.q('#score-hands [data-hand="left"]').getAttribute("aria-pressed"), "true");
  assert.equal(b.q('#score-hands [data-hand="left"]').textContent, "왼손");
  assert.equal(b.q('[data-act="score-repeat"]').getAttribute("aria-pressed"), "true");
  assert.match(b.q("#score-ab").textContent!, /^A 2마디/);
  assert.equal(b.q('[data-act="score-metronome"]').textContent, "메트로놈");
  // a phone: the tools start folded behind one button
  b.el.remove();
  const w = window.innerWidth;
  Object.defineProperty(window, "innerWidth", { value: 390, configurable: true });
  const c = await setup();
  assert.ok(c.q("#score-tools").hidden);
  c.act("score-tools");
  assert.ok(!c.q("#score-tools").hidden);
  Object.defineProperty(window, "innerWidth", { value: w, configurable: true });
});
