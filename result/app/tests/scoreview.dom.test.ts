// The full-screen score view (ui/scoreview) with a stand-in engine: opening each kind of score, playing to the piano,
// bars that go away while it plays, the timeline with its repeat ends, the practice window, page turning by pedal,
// what is kept per score, and the page around it (inert, the shell's notices, back and Esc, the focus).
import { tick } from "./_dom.ts";
import { W, closeAll, inLoop, marked, pick, setup, top, views, xmlOf, SVG, type Engine } from "./_scoreview.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { staffSmf } from "./fixtures/smf2.ts";
import { buildSmf, note, sig, tempo } from "./fixtures/kso_cases.ts";

const { FAVORITES_KEY, RECENT_KEY } = await import("../src/score/library.ts");
const { setRecordingStore } = await import("../src/state/recordings.ts");
const { barNames } = await import("../src/ui/scoreview/strip.ts");
const i18n = await import("../src/i18n.ts");

const realFetch = globalThis.fetch;
beforeEach(() => {
  i18n.setLang("en");
  localStorage.clear();
  setRecordingStore(null);
});
afterEach(async () => {
  await closeAll();
  globalThis.fetch = realFetch;
});
const SILENCE = ["B0 40 00", "B0 42 00", "B0 43 00", "B0 7B 00", "B0 78 00"];
const input = (el: HTMLInputElement, v: string, type = "input") => { el.value = v; el.dispatchEvent(new W.Event(type, { bubbles: true })); };
const key = (el: EventTarget, k: string) => el.dispatchEvent(new W.KeyboardEvent("keydown", { key: k, bubbles: true, cancelable: true }));

test("a library piece opens full screen, plays to the piano on time, the bar and notes follow, pause silences", async () => {
  const piece = { id: "a-1", composer: "Petzold, Christian", title: "Minuet", collection: "", number: "", difficulty: 1, file: "score-library/a-1.musicxml", license: "CC0-1.0", source: "test", attribution: "Engraved by A. Person" };
  globalThis.fetch = (async (u: string) => (String(u).endsWith("index.json") ? new Response(JSON.stringify({ version: 1, pieces: [piece] })) : new Response(xmlOf("Minuet")))) as typeof fetch;
  const s = await setup();
  s.views.openScore({ kind: "library", id: "a-1" });
  assert.ok(top().classList.contains("loading"), "says it is loading");
  await tick(40);
  assert.equal(s.q(".fv-tt").textContent, "Minuet");
  assert.equal(s.q(".fv-by").textContent, "Petzold, Christian");
  assert.match(s.q(".fv-credit").textContent!, /Engraved by A\. Person/, "the credit its license asks for");
  assert.deepEqual(JSON.parse(localStorage.getItem(RECENT_KEY)!), ["a-1"]);
  assert.ok(s.q('[data-act="export"]').hidden, "a library piece is not exported");
  s.act("favorite");
  assert.equal(s.q('[data-act="favorite"]').getAttribute("aria-pressed"), "true");
  assert.deepEqual(JSON.parse(localStorage.getItem(FAVORITES_KEY)!), ["a-1"]);
  assert.equal(s.q("#fv-bar").textContent, "Bar 1");
  assert.equal(marked(), "m1");

  let k = s.sent.length;
  s.act("play");
  assert.equal(s.q('[data-act="play"]').getAttribute("aria-label"), "Pause");
  assert.ok(top().classList.contains("bare"), "the bars go away while it plays");
  await tick(1080);
  assert.deepEqual(s.notes(k).slice(0, 2).sort(), ["90 30 50", "90 48 50"]);
  assert.equal(s.q("#fv-bar").textContent, "Bar 2");
  assert.equal(marked(), "m2");
  assert.ok(s.q("#n3").classList.contains("sounding") && !s.q("#n1").classList.contains("sounding"));
  // a tap anywhere brings the bars, it does not seek
  s.tap("m1");
  assert.ok(!top().classList.contains("bare"));
  assert.equal(s.q("#fv-bar").textContent, "Bar 2");
  k = s.sent.length;
  s.act("play");
  await tick(5);
  assert.deepEqual(s.notes(k).slice(-5), SILENCE);
  const n = s.sent.length;
  await tick(200);
  assert.equal(s.sent.length, n, "nothing after the pause");
});

test("closing while it plays silences the piano; a bar to start at; an unknown piece and a bad file are said", async () => {
  const s = await setup();
  await s.open();
  s.act("play");
  await tick(50);
  const k = s.sent.length;
  s.act("back");
  await tick(20);
  assert.equal(views(), 0);
  assert.ok(s.notes(k).includes("B0 7B 00") && s.notes(k).includes("B0 78 00"));
  await tick(250);
  assert.ok(!s.sent.slice(k).some((m) => m.startsWith("90 ")), "no note after closing");
  globalThis.fetch = (async () => new Response(JSON.stringify({ version: 1, pieces: [] }))) as typeof fetch;
  s.views.openScore({ kind: "library", id: "nope" });
  await tick(20);
  assert.equal(s.q(".fv-note").textContent, "This piece is not in the library.");
  s.views.openScore({ kind: "file", name: "x.mid", data: Uint8Array.of(1, 2, 3) });
  await tick(20);
  assert.equal(views(), 1, "one score at a time");
  assert.equal(s.q(".fv-note").textContent, "This MIDI file could not be read.");
  s.views.openScore({ kind: "recording", id: "r1" });
  await tick(20);
  assert.equal(s.q(".fv-note").textContent, "This recording is no longer here.");
});

test("a .mid file is written down; a recording of the app opens; both can be exported", async () => {
  const s = await setup();
  const ev: [number, ...number[]][] = [tempo(0, 90), sig(0, 3, 4), ...note(0, 0, 86, 72), ...note(0, 96, 86, 74), ...note(1, 0, 270, 48)];
  s.views.openScore({ kind: "file", name: "waltz.mid", data: buildSmf(0, 96, [ev]) });
  await tick(40);
  assert.equal(s.q(".fv-tt").textContent, "waltz");
  assert.match(s.log.xml.at(-1)!, /<beats>3<\/beats><beat-type>4<\/beat-type>/);
  assert.ok(!s.q('[data-act="export"]').hidden);
  s.act("export");
  assert.ok(s.q('[data-act="export-xml"]') && s.q('[data-act="export-mid"]'));
  // Esc closes the menu first, then the view
  key(document, "Escape");
  await tick(15);
  assert.ok(s.q(".fv-menu").hidden);
  assert.equal(views(), 1);
  const info = { id: "r1", title: "Evening", created: 0, bars: 3, key: "C major", bpm: 120, notes: 4, durationMs: 3000 };
  setRecordingStore({ list: async () => [info], get: async (id) => (id === "r1" ? { info, xml: xmlOf("Evening"), smf: Uint8Array.of(1) } : null), add: async () => info, rename: async () => {}, remove: async () => {}, onChange: () => () => {} });
  s.views.openScore({ kind: "recording", id: "r1" });
  await tick(30);
  assert.equal(s.q(".fv-tt").textContent, "Evening");
  assert.ok(!s.q('[data-act="export"]').hidden);
});

test("the page behind goes inert except the shell's notices; Esc and back close; the focus comes back", async () => {
  const s = await setup();
  const opener = document.getElementById("opener")!;
  opener.focus();
  await s.open();
  assert.ok(top().contains(document.activeElement), "the focus is in the view");
  const inert = (e: Element) => !!e.closest("[inert]");
  assert.ok(inert(document.querySelector("main")!));
  assert.ok(!document.body.hasAttribute("inert"));
  const wake = document.getElementById("wake")!;
  assert.ok(!inert(wake) && !wake.closest('[aria-hidden="true"]'), "a notice's button works over the score");
  wake.focus();
  assert.equal(document.activeElement, wake, "it can hold the focus");
  key(wake, "Escape");
  await tick(20);
  assert.equal(views(), 0, "Esc closes from there too");
  assert.equal(document.querySelectorAll("[inert]").length, 0);
  assert.equal(document.activeElement, opener);
  await s.open();
  history.back();
  await tick(40);
  assert.equal(views(), 0, "the device's back button");
  // stacking: over the tabs, under the notices (styles.css, 250)
  assert.match(readFileSync(new URL("../styles/score.css", import.meta.url), "utf8"), /z-index: 200/);
});

test("stopped: a tapped bar is the start, not with the offs of the bar before; beside the music = the bars; keys", async () => {
  const s = await setup();
  await s.open();
  s.tap("m2");
  assert.equal(s.q("#fv-bar").textContent, "Bar 2");
  const k = s.sent.length;
  s.act("play");
  await tick(30);
  assert.equal(s.notes(k)[0], "90 52 50", "its first note");
  s.act("play");
  const empty = s.q(".fv-paper");
  empty.dispatchEvent(new W.MouseEvent("click", { bubbles: true }));
  assert.ok(top().classList.contains("bare"));
  empty.dispatchEvent(new W.MouseEvent("click", { bubbles: true }));
  assert.ok(!top().classList.contains("bare"));
  s.act("next");
  assert.equal(s.q("#fv-bar").textContent, "Bar 3");
  key(top(), "ArrowLeft");
  assert.equal(s.q("#fv-bar").textContent, "Bar 2");
  key(top(), "Home");
  assert.equal(s.q("#fv-bar").textContent, "Bar 1");
  key(top(), " ");
  assert.ok(top().classList.contains("playing"));
  key(top(), " ");
  assert.ok(!top().classList.contains("playing"));
});

test("repeat: on from the current bar, the ends move by slider, the range is marked, playing loops inside it silently", async () => {
  const s = await setup();
  await s.open();
  const ends = () => [...top().querySelectorAll<HTMLInputElement>(".fv-strip input")];
  assert.deepEqual(ends().map((i) => i.getAttribute("aria-label")), ["Position", "Repeat from", "Repeat to"]);
  assert.ok(ends()[1].disabled);
  s.act("loop");
  assert.equal(s.q('[data-act="loop"]').getAttribute("aria-pressed"), "false", "the bars are asked for first");
  s.act("pick-quick");
  assert.equal(s.q('[data-act="loop"]').getAttribute("aria-pressed"), "true");
  assert.ok(!ends()[1].disabled);
  input(ends()[2], "0");
  assert.match(s.q(".fv-tn").textContent!, /Bar 1 to Bar 1/);
  assert.deepEqual(inLoop(), [0]);
  const k = s.sent.length;
  s.act("play");
  await tick(1150);
  assert.equal(s.q("#fv-bar").textContent, "Bar 1", "back at the start of the range");
  assert.ok(s.notes(k).includes("B0 7B 00"), "silenced at the wrap");
  assert.ok(!s.notes(k).includes("90 52 50"), "no note of bar 2");
  s.act("play");
  // the ends do not cross
  input(ends()[2], "2");
  input(ends()[1], "2");
  input(ends()[2], "0");
  assert.deepEqual(inLoop(), [2]);
  assert.equal(s.q("#fv-bar").textContent, "Bar 3", "the position goes into the range");
  s.act("loop");
  assert.deepEqual(inLoop(), [0, 1, 2]);
  assert.ok(ends()[1].disabled);
});

test("repeat: the bars are tapped on the paper, in either order; a tap does not seek meanwhile; Escape and Cancel take it back", async () => {
  const s = await setup();
  await s.open();
  const bar = () => s.q("#fv-bar").textContent;
  s.act("loop");
  assert.ok(!s.q(".fv-pick").hidden);
  assert.match(s.q(".fv-picktext").textContent!, /first bar/);
  s.tap("m3");
  assert.match(s.q(".fv-picktext").textContent!, /Bar 3/);
  assert.equal(bar(), "Bar 1", "no seek");
  s.tap("m2");
  assert.ok(s.q(".fv-pick").hidden);
  assert.deepEqual(inLoop(), [1, 2]);
  s.act("loop"); // off
  assert.equal(s.q('[data-act="loop"]').getAttribute("aria-pressed"), "false");
  s.act("loop");
  s.tap("m2");
  key(document, "Escape");
  await tick(15);
  assert.ok(s.q(".fv-pick").hidden);
  assert.ok(top(), "the score stays open");
  assert.equal(s.q('[data-act="loop"]').getAttribute("aria-pressed"), "false");
  s.act("loop");
  s.act("pick-cancel");
  assert.ok(s.q(".fv-pick").hidden);
  s.tap("m2");
  assert.equal(bar(), "Bar 2", "a tap seeks again");
});

test("bars to check: stepped through on the score, with the reason; put away", async () => {
  const s = await setup();
  const data = new TextEncoder().encode(xmlOf("Read from a PDF"));
  s.views.openScore({ kind: "file", name: "x.musicxml", data, check: [{ bar: 1, number: 2, why: "long" }, { bar: 2, number: 3, why: "short" }] });
  await tick(30);
  assert.ok(!s.q(".fv-check").hidden);
  assert.match(s.q(".fv-checktext").textContent!, /2 bars to check/);
  s.act("check-next");
  assert.match(s.q(".fv-checktext").textContent!, /1\/2 · Bar 2/);
  assert.equal(s.q("#fv-bar").textContent, "Bar 2");
  s.act("check-prev");
  assert.match(s.q(".fv-checktext").textContent!, /2\/2 · Bar 3/);
  assert.equal(s.q("#fv-bar").textContent, "Bar 3");
  s.act("check-hide");
  assert.ok(s.q(".fv-check").hidden);
  await s.open();
  assert.ok(s.q(".fv-check").hidden, "a score without them has none");
});

test("dragging: the strip seeks, an end of the repeat follows the pointer", async () => {
  const s = await setup();
  await s.open();
  const strip = s.q(".fv-strip");
  strip.getBoundingClientRect = () => ({ left: 0, top: 0, width: 300, height: 30, right: 300, bottom: 30, x: 0, y: 0, toJSON() {} });
  const at = (type: string, x: number) => strip.dispatchEvent(new W.MouseEvent(type, { bubbles: true, clientX: x, clientY: 10 }));
  at("pointerdown", 150);
  at("pointerup", 150);
  assert.equal(s.q("#fv-bar").textContent, "Bar 2");
  s.act("loop"); // bars 2-3
  s.act("pick-quick");
  assert.deepEqual(inLoop(), [1, 2]);
  at("pointerdown", 298);
  at("pointermove", 240);
  at("pointermove", 205);
  at("pointerup", 205);
  assert.deepEqual(inLoop(), [1]);
  at("pointerdown", 102);
  at("pointermove", 4);
  at("pointerup", 4);
  assert.deepEqual(inLoop(), [0, 1]);
});

test("practice: tempo and its reset, transpose loads again (an octave at most) and plays the moved keys, zoom", async () => {
  const s = await setup();
  await s.open();
  s.act("practice");
  assert.ok(top().classList.contains("prac-open"));
  key(document, "Escape");
  await tick(15);
  assert.ok(!top().classList.contains("prac-open"), "Esc closes the window before the view");
  s.act("practice");
  input(s.q<HTMLInputElement>('[data-act="tempo-slide"]'), "50");
  assert.match(s.q('[data-act="tempo"]').textContent!, /60/);
  s.act("tempo-reset");
  assert.match(s.q('[data-act="tempo"]').textContent!, /120/);
  assert.equal(s.log.load.length, 1);
  s.act("transpose-up");
  s.act("transpose-up");
  await tick(20);
  assert.deepEqual(s.log.load.map((o) => o.transpose), [0, 2], "only what was asked last is drawn");
  s.act("transpose-down");
  await tick(20);
  const n = s.log.layout.length, was = s.log.load.at(-1)!.scale;
  s.act("zoom-up");
  await tick(20);
  assert.ok(s.log.layout[n].scale > was, "engraved larger");
  const k = s.sent.length;
  s.act("play");
  assert.ok(!top().classList.contains("prac-open"), "the window closes when it plays");
  await tick(40);
  assert.ok(s.notes(k).includes("90 49 50") && s.notes(k).includes("90 31 50"), "a semitone up in both hands");
  s.act("play");
  for (let i = 0; i < 20; i++) s.act("transpose-down");
  await tick(20);
  assert.equal(s.log.load.at(-1)!.transpose, -12);
});

test("hands: one hand plays, the other staff is faint; a change while playing silences first", async () => {
  const s = await setup();
  await s.open();
  s.act("practice");
  pick(top(), "fv-hands", "right");
  const staves = top().querySelectorAll("#m1 > g.staff");
  assert.ok(!staves[0].classList.contains("muted") && staves[1].classList.contains("muted"));
  let k = s.sent.length;
  s.act("play");
  await tick(40);
  assert.ok(s.notes(k).includes("90 48 50"));
  assert.ok(!s.notes(k).some((m) => m.startsWith("90 30")));
  k = s.sent.length;
  s.act("hands"); // right -> left
  await tick(5);
  assert.ok(s.notes(k).includes("B0 7B 00"));
  assert.ok(staves[0].classList.contains("muted") && !staves[1].classList.contains("muted"));
  s.act("play");
});

test("metronome and count-in: the clicks on channel 10", async () => {
  const s = await setup();
  await s.open();
  s.act("practice");
  const box = (a: string, on: boolean) => { const i = s.q<HTMLInputElement>(`[data-act="${a}"]`); if (i.type === "checkbox") { i.checked = on; i.dispatchEvent(new W.Event("change", { bubbles: true })); } else i.click(); };
  box("metronome", true);
  let k = s.sent.length;
  s.act("play");
  await tick(560);
  assert.ok(s.notes(k).includes("99 22 64") && s.notes(k).includes("99 21 64"), "accent, then the second beat");
  s.act("play");
  s.act("first");
  box("metronome", false);
  box("countin", true);
  k = s.sent.length;
  s.act("play");
  await tick(300);
  assert.deepEqual(s.notes(k).filter((m) => m.startsWith("9")), ["99 4B 64"], "a bar of claves before the score");
  s.act("play");
});

test("pages: the middle pedal turns (once = next, twice = back), not while playing; soft / sostenuto; off", async () => {
  const s = await setup();
  await s.open();
  s.act("practice");
  pick(top(), "fv-layout", "pages");
  s.act("practice");
  const pages = () => [...top().querySelectorAll<HTMLElement>(".fv-pages svg")].map((p) => p.closest<HTMLElement>("[hidden], [style*='display: none']") === null).indexOf(true);
  assert.equal(pages(), 0);
  const pedal = (cc = 66) => { for (const v of [0, 64, 127, 64, 31, 0]) s.ctx.midi.dispatchEvent(new CustomEvent("midi", { detail: Uint8Array.of(0xb0, cc, v) })); };
  const k = s.sent.length;
  pedal();
  await tick(560);
  assert.equal(pages(), 1);
  pedal();
  await tick(100);
  pedal();
  await tick(560);
  assert.equal(pages(), 0);
  assert.equal(s.sent.length, k, "nothing is echoed to the piano");
  s.act("page-next");
  assert.equal(pages(), 1);
  s.act("page-prev");
  const sel = s.q<HTMLSelectElement>('[data-act="pageturn"]');
  const mode = (v: string) => { sel.value = v; sel.dispatchEvent(new W.Event("change", { bubbles: true })); };
  mode("soft");
  pedal(66);
  assert.equal(pages(), 1);
  pedal(67);
  assert.equal(pages(), 0);
  s.act("play");
  pedal(66);
  await tick(10);
  assert.equal(pages(), 0, "ignored while playing");
  s.act("play");
  mode("off");
  pedal(66);
  assert.equal(pages(), 0);
  assert.equal(JSON.parse(localStorage.getItem("ca79ng.scoreView")!).pageTurn, "off");
});

test("the app going to the background pauses and silences the piano", async () => {
  const s = await setup();
  await s.open();
  s.act("play");
  await tick(50);
  const k = s.sent.length;
  const hidden = (v: boolean) => { for (const [p, x] of [["visibilityState", v ? "hidden" : "visible"], ["hidden", v]] as const) Object.defineProperty(document, p, { value: x, configurable: true }); };
  hidden(true);
  document.dispatchEvent(new W.Event("visibilitychange"));
  await tick(5);
  assert.deepEqual(s.notes(k).slice(-5), SILENCE);
  assert.equal(s.q('[data-act="play"]').getAttribute("aria-label"), "Play");
  const n = s.sent.length;
  await tick(200);
  assert.equal(s.sent.length, n);
  hidden(false);
});

test("tempo, key, hand and repeat come back with the same score; Korean", async () => {
  const s = await setup();
  await s.open();
  s.act("practice");
  input(s.q<HTMLInputElement>('[data-act="tempo-slide"]'), "75");
  s.act("transpose-down");
  pick(top(), "fv-hands", "left");
  s.tap("m2");
  s.act("practice-close");
  s.tap("m2");
  s.act("loop");
  s.act("pick-quick");
  s.act("back");
  await tick(20);
  i18n.setLang("ko");
  await s.open();
  assert.match(s.q('[data-act="tempo"]').textContent!, /90/);
  assert.equal(s.log.load.at(-1)!.transpose, -1);
  assert.equal(s.q('[data-act="hands"]').textContent, "왼손");
  assert.equal(s.q('[data-act="loop"]').getAttribute("aria-pressed"), "true");
  assert.deepEqual(inLoop(), [1, 2]);
  assert.equal(s.q("#fv-bar").textContent, "1마디");
  // another score has its own
  await s.open(xmlOf("Another"));
  assert.equal(s.log.load.at(-1)!.transpose, 0);
});

test("not connected: said, and the score still runs", async () => {
  const s = await setup({ offline: true });
  await s.open();
  s.act("play");
  assert.match(document.querySelector(".fv-toast")!.textContent!, /Not connected/);
  assert.ok(top().classList.contains("playing"));
  s.act("play");
});

test("a repeat in the score: a cell per bar played, the second pass marked and named, its drawn bar followed", async () => {
  const ids = ["m1", "m2", "m1-rend2", "m2-rend2", "m3"];
  const expansion: Record<string, string[]> = {};
  for (const id of ["m1", "m2", "n1", "n3"]) expansion[id] = expansion[`${id}-rend2`] = [id, `${id}-rend2`];
  const n = ["n1", "n3", "n1-rend2", "n3-rend2", "n4"];
  const engine: Engine = {
    load: () => ({
      pages: [SVG], expansion, midi: staffSmf([[60, 62, 60, 62, 64]]),
      timemap: [...ids.map((id, i) => ({ tstamp: i * 500, qstamp: i, measureOn: id, on: [n[i]], off: i ? [n[i - 1]] : [], ...(i ? {} : { tempo: 120 }) })), { tstamp: 2500, qstamp: 5, off: ["n4"] }],
    }),
    layout: () => [SVG],
  };
  const s = await setup({ engine });
  await s.open();
  assert.deepEqual([...top().querySelectorAll(".fv-cells > *")].map((c) => c.classList.contains("again")), [false, false, true, true, false]);
  assert.match(s.q(".fv-tn").textContent!, /second time/);
  s.act("play");
  await tick(1200);
  assert.equal(marked(), "m1");
  assert.deepEqual([...top().querySelectorAll(".sounding")].map((g) => g.id), ["n1"]);
  assert.equal(s.q("#fv-bar").textContent, "Bar 1 · pass 2");
  s.act("play");
  s.tap("m3");
  assert.equal(s.q("#fv-bar").textContent, "Bar 3");
  s.act("first");
  s.tap("m2");
  assert.equal(s.q("#fv-bar").textContent, "Bar 2", "the first pass");
  // a range over both passes; its drawn bars are shaded
  s.act("first");
  s.act("loop");
  s.act("pick-quick");
  assert.deepEqual(inLoop(), [2, 3, 4], "the bars as written, once each: the pass that goes on to bar 3");
  assert.match(s.q(".fv-tn").textContent!, /Repeating Bar 1 to Bar 3\./, "no pass in it");
  assert.equal(top().querySelectorAll(".fv-shade").length, 1, "one stretch on the one line");
  assert.equal(s.q("#fv-bar").textContent, "Bar 1 · pass 2", "the place goes to where the repeat plays");
  s.tap("m2");
  assert.equal(s.q("#fv-bar").textContent, "Bar 2 · pass 2", "a tap stays inside the repeat");
  // the end dragged on the timeline to a cell of the first pass means the same bar
  const ends = [...top().querySelectorAll<HTMLInputElement>(".fv-strip input")];
  input(ends[2], "1");
  assert.match(s.q(".fv-tn").textContent!, /Repeating Bar 1 to Bar 2\./);
  assert.equal(inLoop().length, 2);
});

test("a repeat kept by the version before this one (places in the playing order) comes back as its bars", async () => {
  const { scoreHash } = await import("../src/ui/scoreview/prefs.ts");
  const s = await setup();
  localStorage.setItem("ca79ng.scorePrefs", JSON.stringify({ [scoreHash(xmlOf())]: { rate: 1, transpose: 0, mute: [], a: 1, b: 2 } }));
  await s.open();
  assert.deepEqual(inLoop(), [1, 2]);
  assert.match(s.q(".fv-tn").textContent!, /Bar 2 to Bar 3/);
});

test("... also for a library piece whose file was corrected since: found by the old text's hash, kept under the piece", async () => {
  const s = await setup();
  const piece = { id: "mutopia-burgmuller-op100-01", composer: "B", title: "L", collection: "", number: "", difficulty: 1, file: "score-library/a.musicxml", license: "CC0-1.0", source: "test", attribution: "" };
  globalThis.fetch = (async (u: string) => (String(u).includes("index.json") ? new Response(JSON.stringify({ version: 1, pieces: [piece] })) : new Response(xmlOf("L")))) as typeof fetch;
  localStorage.setItem("ca79ng.scorePrefs", JSON.stringify({ d6b8fd3b: { rate: 0.5, transpose: 0, mute: [], a: 1, b: 2 } }));
  s.views.openScore({ kind: "library", id: piece.id });
  await tick(30);
  assert.deepEqual(inLoop(), [1, 2]);
  s.act("loop"); // (any change is kept under the new key)
  assert.deepEqual(Object.keys(JSON.parse(localStorage.getItem("ca79ng.scorePrefs")!)), [`library:${piece.id}`]);
});

test("while the bars are chosen the note about the cells is away and a phone keeps its paper", async () => {
  const s = await setup();
  await s.open();
  s.act("loop");
  assert.ok(top().classList.contains("picking"));
  s.act("pick-cancel");
  assert.ok(!top().classList.contains("picking"));
  const css = readFileSync("styles/score.css", "utf8");
  assert.match(css, /\.picking \.fv-tn \{ visibility: hidden/);
  assert.match(css.slice(css.indexOf("@media (max-width: 760px)")), /\.picking \.fv-ctl[^}]*display: none/);
});

test("bar numbers are the printed ones: an upbeat is 0, a bar without its own number keeps the one before", async () => {
  assert.deepEqual(barNames(xmlOf("x", ["0", "1", "X1", "2"]), 4), ["0", "1", "1", "2"]);
  assert.deepEqual(barNames(xmlOf("x", ["1", "2"]), 3), [], "not the bars drawn: counted from 1");
  const s = await setup();
  await s.open(xmlOf("Upbeat", ["0", "1", "2"]));
  assert.equal(s.q("#fv-bar").textContent, "Upbeat");
  s.act("next");
  assert.equal(s.q("#fv-bar").textContent, "Bar 1");
});

test("what the piano plays ends first; a second tap meanwhile takes the play back; the bar it is left at is kept", async () => {
  const { loadPrefs } = await import("../src/ui/scoreview/prefs.ts");
  const { loadLast } = await import("../src/state/lastscore.ts");
  const s = await setup();
  const data = new TextEncoder().encode(xmlOf("Two staves", ["1", "2", "12"]));
  const open = async (bar?: number) => {
    s.views.openScore({ kind: "file", name: "x.musicxml", data, title: "My name", kept: "i1", bar });
    await tick(30);
  };
  await open();
  assert.equal(s.q(".fv-tt").textContent, "My name", "the list's name, not the file's");
  const last = loadLast()!;
  assert.deepEqual([last.kind, last.id], ["import", "i1"]);
  let ended: () => void = () => {};
  let asked = 0;
  s.ctx.hush = () => (asked++, new Promise<void>((ok) => { ended = ok; }));
  const playing = () => s.q('[data-act="play"]').getAttribute("aria-label") === "Pause";
  s.act("play");
  await tick(20);
  assert.ok(!playing() && asked === 1, "waits for the piano to end");
  s.act("play");
  ended();
  await tick(5);
  assert.ok(!playing(), "taken back");
  s.act("play");
  ended();
  await tick(5);
  assert.ok(playing());
  s.act("play");
  s.ctx.hush = () => null;
  assert.equal(loadPrefs(last.hash).bar, undefined, "left in the first bar: nothing to go on from");
  await closeAll();
  document.body.innerHTML = "<main></main>";
  const { fakeEngine } = await import("./_scoreview.ts");
  const { _setEngineLoaderForTests } = await import("../src/score/load.ts");
  _setEngineLoaderForTests(async () => fakeEngine(s.log));
  await open();
  s.act("next");
  s.act("next");
  assert.equal(s.q("#fv-bar").textContent, "Bar 12");
  await closeAll();
  assert.deepEqual([loadPrefs(last.hash).bar, loadPrefs(last.hash).barName], [2, "12"]);
  _setEngineLoaderForTests(async () => fakeEngine(s.log));
  await open(2);
  assert.equal(s.q("#fv-bar").textContent, "Bar 12");
  assert.equal(loadLast()!.hash, last.hash);
  s.act("play");
  await tick(1100);
  assert.ok(!playing());
  assert.equal(loadPrefs(last.hash).bar, undefined, "played to its end: from the start next time");
});
