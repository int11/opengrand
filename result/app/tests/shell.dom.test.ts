// The shell around the tabs: old tab names, the current tab for screen readers, and what happens under a full view
// (ui/fullviews.ts): the tabs behind it cannot be used, the notices stay reachable on top of it.
import { dom, tick } from "./_dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_SETTINGS, loadSettings, tabOf } from "../src/state/settings.ts";

const doc = dom.window.document;
(globalThis as unknown as { location: Location }).location = dom.window.location;
(globalThis as unknown as { addEventListener: unknown }).addEventListener = dom.window.addEventListener.bind(dom.window);
localStorage.setItem("ca79ng.settings", JSON.stringify({ lang: "ko", startTab: "files" }));
await import("../src/main.ts");
await tick(20);
const ctx = (globalThis as unknown as { __ca79: { ctx: { showTab(id: string): void; views?: unknown } } }).__ca79.ctx;
const current = () => [...doc.querySelectorAll<HTMLElement>("#tabbar [aria-current=page]")].map((b) => b.dataset.tab);

test("the Recorder tab is part of Music: stored start tab, links and showTab with the old names land there", () => {
  assert.deepEqual(current(), ["music"], "a stored start tab of the old Recorder tab");
  for (const id of ["files", "recorder"]) assert.equal(tabOf(id), "music");
  assert.equal(tabOf("piano"), "sound");
  assert.equal(tabOf("constructor"), null);
  ctx.showTab("info");
  assert.deepEqual(current(), ["info"]);
  assert.equal(doc.querySelector("main h1")!.textContent, "정보");
  ctx.showTab("recorder");
  assert.deepEqual(current(), ["music"]);
  ctx.showTab("no such tab");
  assert.deepEqual(current(), ["music"], "an unknown name changes nothing");
  const store = { getItem: () => JSON.stringify({ startTab: "nope" }) } as unknown as Storage;
  assert.equal(loadSettings(store).startTab, DEFAULT_SETTINGS.startTab);
});

test("a full view makes the tabs inert and leaves the notices usable; closing it gives everything back", async () => {
  assert.ok(ctx.views, "main.ts sets ctx.views");
  const behind = ["header", "nav", "main"].map((s) => doc.querySelector<HTMLElement>(s)!);
  const from = doc.querySelector<HTMLElement>("#tab-music")!;
  from.focus();
  const view = doc.createElement("div");
  view.className = "fullview";
  doc.body.append(view);
  await tick(5);
  assert.ok(doc.body.classList.contains("fullview-open"));
  for (const el of behind) assert.ok(el.hasAttribute("inert"), el.tagName);
  const notices = doc.querySelector<HTMLElement>("#notices")!;
  assert.ok(!notices.closest("[inert]"));
  for (const id of ["displaced", "standby-note", "power-note"]) assert.ok(notices.querySelector(`#${id}`), id);
  view.hidden = true;
  await tick(5);
  for (const el of behind) assert.ok(!el.hasAttribute("inert"), `${el.tagName} while the view is hidden`);
  view.hidden = false;
  await tick(5);
  assert.ok(doc.body.classList.contains("fullview-open"));
  from.blur();
  view.remove();
  await tick(5);
  assert.ok(!doc.body.classList.contains("fullview-open"));
  // the score view's own element: class fv, beside <body>
  const fv = doc.createElement("div");
  fv.className = "fv";
  doc.documentElement.append(fv);
  await tick(5);
  assert.ok(doc.body.classList.contains("fullview-open"));
  fv.remove();
  await tick(5);
  assert.ok(!doc.body.classList.contains("fullview-open"));
});

test("no piano: its controls are off with a line that connects, looking around works; a piano turns them on again", async () => {
  const { connectGate } = await import("../src/ui/connectgate.ts");
  ctx.showTab("sound");
  const main = doc.querySelector("main")!;
  const gate = main.querySelector<HTMLElement>(".connect-gate")!;
  assert.ok(!gate.hidden);
  assert.match(gate.textContent!, /피아노에 연결하면/);
  const sound = () => [...main.querySelectorAll<HTMLButtonElement>(".item[data-sound]")];
  assert.ok(sound().length > 3 && sound().every((b) => b.disabled));
  assert.doesNotMatch(main.textContent!, /읽는 중/, "nothing is being read");
  assert.match(main.textContent!, /피아노에 연결되어 있지 않습니다/);
  const cat = [...main.querySelectorAll<HTMLButtonElement>(".chips .chip")][1];
  assert.ok(!cat.disabled);
  const first = sound()[0].textContent;
  cat.click();
  await tick(5);
  assert.notEqual(sound()[0].textContent, first, "another category can be looked at");
  assert.ok(sound().every((b) => b.disabled), "a list filled later is off too");
  ctx.showTab("metronome");
  assert.ok([...main.querySelectorAll<HTMLButtonElement>("button:not([data-act=gate-connect]),select,input")].every((b) => b.disabled));
  ctx.showTab("settings");
  assert.ok(!main.querySelector<HTMLSelectElement>("#app-settings select")!.disabled, "the app's own settings stay");
  assert.ok(main.querySelector<HTMLInputElement>("#tuning-transpose input")!.disabled);
  ctx.showTab("music");
  assert.ok(gate.hidden, "Music says it itself");

  const state = (phase: string, over = {}) => ({ phase, link: "CA79", model: "", version: "", error: "", ...over }) as never;
  const g = connectGate(() => {});
  const el = doc.createElement("div");
  el.innerHTML = "<button id=a></button><button id=b disabled></button>";
  g.screen("metronome", el);
  const [a, b] = [...el.querySelectorAll("button")];
  g.set(state("ready"));
  assert.deepEqual([a.disabled, b.disabled, g.el.hidden], [false, true, true], "at once, and only what the gate turned off");
  g.set(state("retaking", { rejoin: true }));
  assert.ok(!a.disabled, "a re-sync of a live piano leaves the control alone");
  g.set(state("lost"));
  assert.deepEqual([a.disabled, g.el.hidden], [true, true], "the lost notice has the button");
});

test("the panel bundle carries neither the full views nor their host", async () => {
  const { buildApp } = await import("../scripts/bundlecore.ts");
  const js = (await buildApp("0.0.0")).filter((f) => f.path.endsWith(".js")).map((f) => f.data.toString()).join("\n");
  assert.ok(js.length > 100_000, "the app bundle is there");
  assert.ok(!js.includes("fullview-open"));
  assert.ok(!js.includes("gate-connect"));
});
