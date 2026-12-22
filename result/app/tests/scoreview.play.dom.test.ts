// The score view while it plays: the bars and the place after a jump, a transposition or a broken engine; the note the
// tempo is counted in; what a message offers while something is being recorded.
import { closeAll, fakeEngine, setup, top, xmlOf, W, type Log } from "./_scoreview.ts";
import { tick } from "./_dom.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

const { loadPrefs } = await import("../src/ui/scoreview/prefs.ts");
const { loadLast } = await import("../src/state/lastscore.ts");
const { _setEngineLoaderForTests } = await import("../src/score/load.ts");
const { keptRows } = await import("../src/ui/keptrow.ts");
const i18n = await import("../src/i18n.ts");
beforeEach(() => { localStorage.clear(); i18n.setLang("en"); });
afterEach(closeAll);
Object.defineProperty(document, "hidden", { value: false, configurable: true });

const label = () => top().querySelector('[data-act="play"]')!.getAttribute("aria-label");
const bare = () => top().classList.contains("bare");
const newLog = (): Log => ({ load: [], layout: [], xml: [] });

test("while it plays, the next-bar button does not take the bars away; they go in their own time", async () => {
  const s = await setup();
  await s.open();
  s.act("play");
  assert.ok(bare());
  s.q(".fv-paper").dispatchEvent(new W.MouseEvent("click", { bubbles: true }));
  assert.ok(!bare());
  s.act("next");
  await tick(20);
  assert.ok(!bare() && label() === "Pause", "after a jump");
  s.act("hands");
  assert.ok(!bare(), "after another hand");
  s.act("play");
  s.act("play");
  assert.ok(bare(), "started again: gone at once");
  s.act("play");
});

test("transposed: the bar it is left at stays kept, stopped or playing", async () => {
  const s = await setup();
  const open = async () => {
    s.views.openScore({ kind: "file", name: "x.musicxml", data: new TextEncoder().encode(xmlOf()), kept: "i1" });
    await tick(30);
  };
  await open();
  const bar = () => loadPrefs(loadLast()!.hash).bar;
  s.act("play");
  s.act("next");
  await tick(20);
  s.act("play");
  assert.equal(bar(), 1);
  s.act("transpose-up");
  assert.equal(bar(), 1, "loading the score again is not playing it to its end");
  assert.equal(s.q("#fv-bar").textContent, "Bar 2");
  s.act("play");
  s.act("transpose-up");
  assert.ok(label() === "Pause" && bar() === 1);
  await tick(20);
  s.act("play");
});

test("the engine breaks down on a new layout while it plays: the new one's notes, the same place, and it plays on", async () => {
  const log = newLog();
  const bad = { ...fakeEngine(log), layout: () => { throw new Error("broken"); } };
  const s = await setup({ engine: bad });
  await s.open();
  s.act("next");
  s.act("play");
  const good = newLog();
  _setEngineLoaderForTests(async () => fakeEngine(good));
  const quiet = console.error;
  console.error = () => {};
  try {
    s.act("zoom-up");
    await tick(60);
  } finally { console.error = quiet; }
  assert.equal(good.load.length, 1);
  assert.equal(s.q("#fv-bar").textContent, "Bar 2");
  assert.equal(label(), "Pause");
  const k = s.sent.length;
  await tick(250);
  assert.ok(s.notes(k).some((m) => m.startsWith("90")), "it sounds");
  s.act("play");
});

test("the tempo is counted in the beat: a dotted quarter in 6/8, a half in 2/2; an estimate says so", async () => {
  const s = await setup();
  const inTime = (b: number, t: number, more = "") => xmlOf().replace("<beats>2</beats><beat-type>4</beat-type></time></attributes>", `<beats>${b}</beats><beat-type>${t}</beat-type></time></attributes>${more}`);
  // the stand-in engine plays 120 quarters a minute
  for (const [xml, number, name] of [
    [inTime(2, 4), "120", "Quarter note"], [inTime(6, 8), "80", "Dotted quarter note"], [inTime(2, 2), "60", "Half note"],
  ] as const) {
    await s.open(xml);
    const b = s.q('[data-act="tempo"]');
    assert.match(b.textContent!, new RegExp(`\\b${number}\\b`));
    assert.ok(b.getAttribute("aria-label")!.includes(name), b.getAttribute("aria-label")!);
  }
  s.act("practice");
  assert.ok(!s.q(".fv-basis").hidden);
  assert.match(s.q(".fv-basis").textContent!, /no tempo mark: it plays at the usual/);
  await s.open(inTime(2, 4, '<sound tempo="120"/>'));
  s.act("practice");
  assert.ok(s.q(".fv-basis").hidden);
});

test("a message's button during a recording does not end it", async () => {
  localStorage.setItem("ca79ng.scoreRec", JSON.stringify({ metronome: false, countIn: false, bpm: 100, beats: 4, beatType: 4 }));
  const s = await setup();
  s.views.openRecord();
  s.act("rec-shutter");
  assert.equal(top().dataset.state, "rec");
  s.views.openScore({ kind: "file", name: "x.musicxml", data: new TextEncoder().encode(xmlOf()) });
  await tick(30);
  assert.equal(top().dataset.state, "rec", "still there, still recording");
  assert.match(document.querySelector(".fv-toast")!.textContent!, /Stop the recording first/);
});

test("a name being typed stays when the list is drawn again", async () => {
  const list = document.createElement("div");
  document.body.append(list);
  const make = keptRows(list, "data-x");
  const named: string[] = [];
  const draw = () => list.replaceChildren(...["a", "b"].map((id) => make({ id, title: id.toUpperCase(), sub: "", picture: document.createElement("i"), acts: ["o", "m"], open() {}, rename: (to) => named.push(id + to), ask: "", remove() {} })));
  const q = <T extends HTMLElement>(sel: string) => list.querySelector<T>(sel)!;
  draw();
  q('[data-x="b"] [data-act="m"]').click();
  q('[data-x="b"] [data-act="rename"]').click();
  const input = () => q<HTMLInputElement>('[data-x="b"] input');
  input().value = "Noct";
  input().setSelectionRange(2, 2);
  draw();
  await tick(0);
  assert.equal(input().value, "Noct");
  assert.ok(document.activeElement === input() && input().selectionStart === 2 && !input().closest("form")!.hidden);
  assert.ok(q('[data-x="a"] form').hidden);
  input().closest("form")!.dispatchEvent(new W.Event("submit", { bubbles: true, cancelable: true }));
  assert.deepEqual(named, ["bNoct"]);
  draw();
  assert.ok(input().closest("form")!.hidden && input().value === "B");
});
