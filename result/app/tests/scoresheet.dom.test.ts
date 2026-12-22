// The sheet in a browser that tells which pages are near the screen (jsdom has no IntersectionObserver: a stand-in):
// only those have their picture in the page, and a picture that comes later shows what sounds and which staff is muted.
import { test } from "node:test";
import assert from "node:assert/strict";
import "./_dom.ts";

const eyes: Eye[] = [];
class Eye {
  seen = new Set<Element>();
  cb: IntersectionObserverCallback;
  constructor(cb: IntersectionObserverCallback) { this.cb = cb; eyes.push(this); }
  observe(e: Element) { this.seen.add(e); }
  unobserve(e: Element) { this.seen.delete(e); }
  disconnect() { this.seen.clear(); }
  /** the pages that came near; `top` = where on the screen */
  near(pages: Element[], top: number) {
    this.cb(pages.map((target) => ({ target, isIntersecting: true, boundingClientRect: { top, bottom: top + 500 } })) as never, this as never);
  }
}
Object.assign(globalThis, { IntersectionObserver: Eye, getComputedStyle: window.getComputedStyle.bind(window), innerHeight: 800 });
const { sheet } = await import("../src/ui/scoreview/sheet.ts");
const { places } = await import("../src/score/places.ts");

const COUNT = 30;
const lines = (x: number, y: number) => Array.from({ length: 5 }, (_, i) => `<path d="M${x} ${y + i * 20} L${x + 400} ${y + i * 20}"/>`).join("");
/** page i: one system of two bars, a note on each of two staves */
const svg = (i: number) => `<svg width="100px" height="100px"><svg class="definition-scale" viewBox="0 0 1000 1000"><g class="page-margin" transform="translate(100, 100)"><g id="s${i}" class="system">${[0, 1]
  .map((b) => `<g id="m${i * 2 + b}" class="measure">${[0, 1].map((k) => `<g id="f${i}${b}${k}" class="staff">${lines(b * 400, k * 200)}<g id="n${i * 2 + b}-${k}" class="note"/></g>`).join("")}</g>`).join("")}</g></g></svg></svg>`;
const marks = {
  measures: Array.from({ length: COUNT * 2 }, (_, i) => ({ t: i * 1000, id: `m${i}` })),
  notes: Array.from({ length: COUNT * 2 }, (_, i) => ({ t: i * 1000, on: [`n${i}-0`, `n${i}-1`], off: i ? [`n${i - 1}-0`, `n${i - 1}-1`] : [] })),
  end: COUNT * 2000,
};
function drawn() {
  const s = sheet();
  document.body.replaceChildren(s.el);
  s.draw([], marks as never);
  for (let i = 0; i < COUNT; i++) s.add({ svg: svg(i), at: places(svg(i)) });
  const full = () => s.pages.flatMap((p, i) => (p.querySelector("svg") ? [i] : []));
  return { s, full, eye: eyes.at(-1)! };
}

test("every page has its size and its bars from the start; pictures come in only near the screen, the farthest go again", async () => {
  const { s, full, eye } = drawn();
  assert.equal(s.pages.length, COUNT);
  assert.deepEqual(full(), []);
  assert.equal(s.pages[29].style.height, "100px");
  assert.deepEqual(s.boxes.get("m59"), { page: 29, x: 50, y: 2, w: 40, h: 44, system: 29 });
  eye.near(s.pages.slice(0, 2), 0);
  assert.deepEqual(full(), [0, 1], "in sight: at once");
  eye.near([s.pages[2]], 900);
  assert.deepEqual(full(), [0, 1], "near: when nothing else is to do");
  await new Promise((r) => setTimeout(r, 80));
  assert.deepEqual(full(), [0, 1, 2]);
  for (let i = 3; i < COUNT; i++) eye.near([s.pages[i]], 0);
  assert.deepEqual(full(), Array.from({ length: 16 }, (_, i) => i + 14));
  assert.ok(eye.seen.has(s.pages[0]), "watched again");
  eye.near([s.pages[0]], 0);
  assert.ok(full().includes(0), "and back when it is scrolled to");
});

test("a picture that comes in later shows what sounds, the muted staff, the bar box and the repeated bars", () => {
  const { s, full, eye } = drawn();
  s.setBar("m50");
  s.setSound(50_000);
  s.setMuted([1]);
  s.setLoop(new Set(["m49", "m50", "m51"]));
  assert.equal(s.pages[25].querySelector<HTMLElement>(".fv-mark")!.dataset.id, "m50", "the box is there before the picture");
  assert.equal(s.el.querySelectorAll(".fv-shade").length, 2, "one shade a system");
  eye.near([s.pages[25]], 0);
  const on = () => [...s.el.querySelectorAll(".sounding")].map((n) => n.id);
  assert.deepEqual(on(), ["n50-0", "n50-1"]);
  assert.deepEqual([...s.pages[25].querySelectorAll(".muted")].map((n) => n.id), ["f2501", "f2511"]);
  s.setSound(51_000);
  assert.deepEqual(on(), ["n51-0", "n51-1"]);
  s.setSound(3_000); // back to a page without its picture
  assert.deepEqual(on(), []);
  eye.near([s.pages[1]], 0);
  assert.deepEqual(on(), ["n3-0", "n3-1"]);
  s.silence();
  assert.deepEqual(on(), []);
  assert.deepEqual(full(), [1, 25]);
});

test("shown a page at a time, the page is in at once and its neighbours soon", async () => {
  const { s, full } = drawn();
  s.show(10, 2);
  assert.deepEqual(full(), [10, 11]);
  assert.deepEqual(s.pages.flatMap((p, i) => (p.hidden ? [] : [i])), [10, 11]);
  await new Promise((r) => setTimeout(r, 300));
  assert.deepEqual(full(), [8, 9, 10, 11, 12, 13]);
});
