// A wide window's extra controls (ui/pickchips.ts, the metronome's tempo names): they set the same value as the list a
// narrow window shows, they follow the piano, and the chosen one is marked.
import { pianoPair, tick } from "./_dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const { ParamStore } = await import("../src/state/store.ts");
const { createContext } = await import("../src/ui/context.ts");
const { chordScreen } = await import("../src/ui/chords.ts");
const { metronomeScreen, TEMPO_TERMS } = await import("../src/ui/screens/metronome.ts");
const i18n = await import("../src/i18n.ts");
i18n.setLang("en");

const chip = (el: Element, group: string, text: string) =>
  [...el.querySelectorAll<HTMLButtonElement>(`.pick-chips[aria-label="${group}"] > button`)].find((b) => b.textContent === text)!;
const on = (el: Element, group: string) => [...el.querySelectorAll(`.pick-chips[aria-label="${group}"] > [aria-pressed="true"]`)].map((b) => b.textContent);

test("chords, wide: root, type and inversion chips make the chord; an inversion the new type does not have goes back to the root position", () => {
  const el = chordScreen(createContext(new ParamStore(), {} as never));
  document.body.append(el);
  assert.deepEqual([on(el, "Root"), on(el, "Chord type").length], [["C"], 1]);
  chip(el, "Root", "Eb").click();
  chip(el, "Chord type", "m7").click();
  const inv = () => [...el.querySelectorAll<HTMLButtonElement>('.pick-chips[aria-label="Inversion"] > button')];
  assert.equal(inv().length, 4);
  inv()[3].click();
  assert.equal(el.querySelector(".chord-name")!.textContent, "Ebm7");
  assert.deepEqual([on(el, "Root"), on(el, "Chord type")], [["Eb"], ["m7"]]);
  assert.equal(inv()[3].getAttribute("aria-pressed"), "true");
  chip(el, "Chord type", "m").click();
  assert.equal(inv().length, 3);
  assert.equal(inv()[0].getAttribute("aria-pressed"), "true");
  assert.deepEqual([...el.querySelectorAll("select")].map((s) => s.selectedIndex)[0], 3, "the narrow window's list has the same value");
  el.remove();
});

test("metronome, wide: a time signature chip and a tempo name set the piano, and both follow it", async () => {
  const p = await pianoPair();
  await p.session.connect(200).catch(() => undefined);
  const store = new ParamStore();
  store.attach(p.session);
  const set: string[] = [];
  const real = store.set.bind(store);
  store.set = ((...a: Parameters<typeof real>) => { set.push(`${(a[0] as { name?: string }).name}:${a[2]}`); return real(...a); }) as typeof store.set;
  const el = metronomeScreen(store, new EventTarget());
  document.body.append(el);
  await tick();
  const terms = [...el.querySelectorAll<HTMLButtonElement>(".terms > .term")];
  assert.equal(terms.length, TEMPO_TERMS.length);
  assert.match(terms[0].textContent!, /^Grave10–45$/);
  assert.deepEqual(on(el, "Time signature"), [], "nothing chosen until the piano has said");
  store.fromWire({ fn: 0x10, v1: 0x56, v2: 0x01, part: 0x7f, data: [0x00, 0x32] });
  const lit = () => terms.filter((b) => b.getAttribute("aria-pressed") === "true").map((b) => b.querySelector("span")!.textContent);
  assert.deepEqual(lit(), ["Largo"], "50 BPM from the piano");
  terms.find((b) => b.textContent!.startsWith("Allegro"))!.click();
  chip(el, "Time signature", "6/8").click();
  await tick(400);
  assert.equal(el.querySelector(".tempo")!.textContent, String(TEMPO_TERMS.find((x) => x.name === "Allegro")!.min));
  assert.deepEqual(on(el, "Time signature"), ["6/8"]);
  assert.ok(set.some((s) => /tempo/i.test(s)) && set.some((s) => /beat/i.test(s)), set.join(" "));
  el.remove();
});

test("each choice is shown once: the lists hide where the chips show, and the chosen chip is filled", () => {
  const css = readFileSync(new URL("../styles.css", import.meta.url), "utf8");
  assert.match(css, /@media \(max-width: 899px\) \{ \.wide-only \{ display: none !important; \} \}/);
  assert.match(css, /@media \(min-width: 900px\) \{\s*\.narrow-only \{ display: none !important; \}/);
  assert.match(css, /\.pick-chips > \.chip\.on \{ background: var\(--teal\)/);
});
