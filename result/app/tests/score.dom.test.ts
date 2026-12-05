// The Music tab's 「악보」 view (ui/screens/score.ts) with a stand-in engine: it is offered off the panel only, opens the
// sample, plays its notes to the piano over the session, marks the playing measure and notes, and Stop / leaving the
// view silences the piano (CC 123, CC 120, pedals 0).
import { byText, pianoPair, tick } from "./_dom.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { tinySmf } from "./fixtures/smf.ts";

const { ParamStore } = await import("../src/state/store.ts");
const { createContext } = await import("../src/ui/context.ts");
const { musicScreen, _resetMusicForTests } = await import("../src/ui/screens/music.ts");
const { _resetScoreForTests, SAMPLE_URL } = await import("../src/ui/screens/score.ts");
const { _setEngineLoaderForTests } = await import("../src/score/load.ts");
const i18n = await import("../src/i18n.ts");
type Engine = import("../src/score/load.ts").ScoreEngine;

const SVG = '<svg><g class="system"><g id="m1" class="measure"><g id="n1" class="note"/><g id="n2" class="note"/></g>'
  + '<g id="m2" class="measure"><g id="n3" class="note"/></g></g></svg>';
/** Notes at 0 / 100 / 200 ms (tinySmf at 120 bpm), measure 2 from 100 ms. */
function fakeEngine(log: string[]): Engine {
  return {
    load(xml, o) {
      log.push(`load ${xml.length > 0} ${o.width > 0} ${o.scale}`);
      return {
        pages: [SVG],
        timemap: [
          { tstamp: 0, measureOn: "m1", on: ["n1"] },
          { tstamp: 100, measureOn: "m2", on: ["n2"], off: ["n1"] },
          { tstamp: 200, on: ["n3"], off: ["n2"] },
          { tstamp: 300, off: ["n3"] },
        ],
        midi: tinySmf([60, 62, 64]),
      };
    },
    layout() {
      log.push("layout");
      return [SVG];
    },
  };
}

const realFetch = globalThis.fetch;
let fetched: string[] = [];
beforeEach(() => {
  i18n.setLang("en");
  fetched = [];
  globalThis.fetch = (async (u: string) => {
    fetched.push(String(u));
    return new Response('<score-partwise version="4.0"><work><work-title>Minuet in G major</work-title></work></score-partwise>');
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  _setEngineLoaderForTests(null);
  _resetScoreForTests();
  _resetMusicForTests();
  document.body.replaceChildren();
});

async function setup(panel = false) {
  const p = await pianoPair();
  const store = new ParamStore();
  store.attach(p.session);
  const ctx = createContext(store, { session: () => p.session, panel });
  const log: string[] = [];
  _setEngineLoaderForTests(async () => fakeEngine(log));
  const el = musicScreen(store, ctx);
  document.body.append(el);
  return { ...p, el, log };
}

const notes = (sent: string[]) => sent.filter((m) => /^(8|9|B)[0-9A-F] /.test(m));

test("sheet music: a fourth mode off the panel; the sample opens, plays to the piano, the measure follows, Stop silences", async () => {
  const { el, sent, log } = await setup();
  assert.deepEqual([...el.querySelectorAll(".modes button")].map((b) => b.textContent), ["Lesson", "Concert Magic", "Piano Music", "Sheet music"]);
  byText(el, ".modes button", "Sheet music").click();
  const sec = el.querySelector<HTMLElement>("#score")!;
  assert.ok(!sec.hidden);
  assert.ok(el.querySelector<HTMLElement>("#music-player")!.hidden, "the built-in pieces' bar is not shown");
  // no score yet: a short note, not an empty white box; no transport, no tools
  assert.match(el.querySelector("#score-empty")!.textContent!, /Open a MusicXML file/);
  assert.ok(!el.querySelector<HTMLElement>("#score-empty")!.hidden);
  assert.ok(el.querySelector<HTMLElement>("#score-view")!.hidden, "no empty paper box");
  assert.ok(el.querySelector<HTMLElement>("#score-tools")!.hidden);
  assert.ok(el.querySelector<HTMLButtonElement>('[data-act="score-play"]')!.disabled, "nothing to play yet");
  assert.equal(log.length, 0, "the engine is not loaded before a score is opened");

  byText(el, "button", "Sample: Minuet in G").click();
  await tick(30);
  assert.deepEqual(fetched, [SAMPLE_URL]);
  assert.equal(log[0], "load true true 40", "drawn for the view's width (800 px in jsdom)");
  assert.equal(el.querySelector("#score-title")!.textContent, "Minuet in G major");
  assert.ok(el.querySelector("#score-pages svg"));
  assert.ok(el.querySelector<HTMLElement>("#score-empty")!.hidden);
  assert.ok(!el.querySelector<HTMLElement>("#score-view")!.hidden);
  assert.ok(el.querySelector("#m1")!.classList.contains("playing"), "bar 1 marked at the start");
  assert.equal(el.querySelector("#score-bar")!.textContent, "Bar 1");

  const before = sent.length;
  el.querySelector<HTMLButtonElement>('[data-act="score-play"]')!.click();
  assert.equal(el.querySelector('[data-act="score-play"]')!.getAttribute("aria-label"), "Pause");
  await tick(150);
  assert.deepEqual(notes(sent.slice(before)).slice(0, 3), ["90 3C 50", "80 3C 00", "90 3E 50"], "channel 1 notes, on time");
  assert.ok(el.querySelector("#m2")!.classList.contains("playing"));
  assert.ok(!el.querySelector("#m1")!.classList.contains("playing"));
  assert.ok(el.querySelector("#n2")!.classList.contains("sounding"));
  assert.ok(!el.querySelector("#n1")!.classList.contains("sounding"));
  assert.equal(el.querySelector("#score-bar")!.textContent, "Bar 2");

  const k = sent.length;
  el.querySelector<HTMLButtonElement>('[data-act="score-stop"]')!.click();
  await tick(5); // the loopback link delivers on the next turn
  assert.deepEqual(notes(sent.slice(k)), ["80 3E 00", "B0 40 00", "B0 42 00", "B0 43 00", "B0 7B 00", "B0 78 00"]);
  assert.ok(el.querySelector("#m1")!.classList.contains("playing"), "back to bar 1");
  assert.equal(el.querySelectorAll(".sounding").length, 0);
  await tick(300);
  assert.equal(sent.length, k + 6, "nothing after the stop");
});

test("sheet music: leaving the view while playing silences the piano; the open score is kept for the next screen", async () => {
  const { el, sent } = await setup();
  byText(el, ".modes button", "Sheet music").click();
  byText(el, "button", "Sample: Minuet in G").click();
  await tick(30);
  el.querySelector<HTMLButtonElement>('[data-act="score-play"]')!.click();
  await tick(50);
  const k = sent.length;
  byText(el, ".modes button", "Lesson").click();
  await tick(5);
  assert.ok(notes(sent.slice(k)).includes("B0 7B 00") && notes(sent.slice(k)).includes("B0 78 00"));
  await tick(300);
  assert.ok(!sent.slice(k).some((m) => m.startsWith("90 ")), "no note after leaving");
  // a new screen (tab switch) shows the same score without opening it again
  el.remove();
  const store = new ParamStore();
  const el2 = musicScreen(store, createContext(store, { session: () => null }));
  document.body.append(el2);
  byText(el2, ".modes button", "Sheet music").click();
  await tick(30);
  assert.equal(el2.querySelector("#score-title")!.textContent, "Minuet in G major");
  assert.match(el2.querySelector("#score-status")!.textContent!, /Not connected/);
  assert.equal(fetched.length, 1);
});

test("sheet music: not offered on the panel or in a build without the engine; Korean labels", async () => {
  const { el } = await setup(true);
  assert.ok(!el.querySelector('.modes button[data-mode="-1"]'), "not on the panel");
  assert.equal(el.querySelector("#score"), null);
  el.remove();
  _setEngineLoaderForTests(null);
  const store = new ParamStore();
  const el2 = musicScreen(store, createContext(store));
  assert.ok(!el2.querySelector('.modes button[data-mode="-1"]'), "no engine in this build");
  _setEngineLoaderForTests(async () => fakeEngine([]));
  i18n.setLang("ko");
  const el3 = musicScreen(store, createContext(store));
  assert.equal(el3.querySelector('.modes button[data-mode="-1"]')!.textContent, "악보");
  assert.equal(el3.querySelector("#score h3")!.textContent, "악보");
  assert.equal(el3.querySelector('[data-act="score-sample"]')!.textContent, "예제: 미뉴에트 G장조");
});
