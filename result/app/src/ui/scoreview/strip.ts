// The bar timeline: one cell per bar in the order they are played (a repeated passage has its cells again, in another
// colour). A finger or the mouse on it moves the place; with a repeat on, its two ends are dragged. The same three
// values are native range inputs laid invisibly over the cells, so arrow keys and screen readers work them.
import { t } from "../../i18n.ts";
import type { BarRepeat } from "../../score/repeat.ts";
import type { Marks } from "../../score/timeline.ts";
import { h } from "../dom.ts";
import { setText } from "./parts.ts";

/** px each side of a repeat end that take a drag */
const GRAB = 22;

export interface StripOptions {
  /** go to bar i of the playing order; `done` false while the finger still moves */
  seek(i: number, done: boolean): void;
  /** the repeat's ends moved: its first and last drawn bar; `place` = the cell under the finger (playing order) */
  loop(from: number, to: number, done: boolean, place?: number): void;
}

export interface Strip {
  el: HTMLElement;
  /** `names`: the number printed over each drawn bar (barNames) */
  setBars(m: Marks["measures"], names?: readonly string[]): void;
  setPos(i: number): void;
  /** the repeat (score/repeat.ts) of the drawn bars x .. y */
  setLoop(l: BarRepeat | null, x?: number, y?: number): void;
  setTimes(now: string, total: string): void;
}

/** The numbers the score prints, one per drawn bar: an upbeat is 0, the second half of a split bar keeps the number
 *  of its first. Empty (then bars are counted from 1) when they do not match the bars drawn. */
export function barNames(xml: string, bars: number): string[] {
  const part = /<part\s[^>]*>([\s\S]*?)<\/part>/.exec(xml)?.[1] ?? "";
  let last = "";
  const l = [...part.matchAll(/<measure\b[^>]*?\bnumber=(["'])(.*?)\1/g)].map((m) => /^\d+$/.test(m[2]) ? (last = m[2]) : last);
  return l.length === bars && l.every(Boolean) ? l : [];
}

export function barLabel(m: { bar: number; pass: number } | undefined, names: readonly string[] = []): string {
  if (!m) return "";
  const n = names[m.bar] ?? m.bar + 1;
  if (n === "0" && m.pass === 1) return t("Upbeat");
  return m.pass > 1 ? t("Bar {n} · pass {p}", { n, p: m.pass }) : t("Bar {n}", { n });
}

/** Several drawn bars: "Bars 4, 10–12". */
export function barsLabel(l: readonly number[], names: readonly string[] = []): string {
  const bars = [...new Set(l)].sort((a, b) => a - b), name = (bar: number) => names[bar] ?? String(bar + 1);
  if (new Set(bars.map(name)).size < 2) return bars.length ? barLabel({ bar: bars[0], pass: 1 }, names) : "";
  const runs: [number, number][] = [];
  for (const b of bars) {
    const r = runs[runs.length - 1];
    if (r && b === r[1] + 1) r[1] = b;
    else runs.push([b, b]);
  }
  return t("Bars {list}", { list: runs.map(([a, b]) => (name(a) === name(b) ? name(a) : `${name(a)}–${name(b)}`)).join(", ") });
}

export function barStrip(o: StripOptions): Strip {
  let bars: Marks["measures"] = [];
  let names: readonly string[] = [];
  let cells: HTMLElement[] = [];
  let pos = -1;
  let loop: BarRepeat | null = null;
  let ends = { a: 0, b: 0 }; // the drawn bars asked for
  let repeats = false;

  const range = (cls: string, label: string, input: (v: number) => void) => {
    const i = h("input", { type: "range", class: `fv-range ${cls}`, min: "0", max: "0", step: "1", value: "0", "aria-label": label,
      oninput: () => input(Number(i.value)) }) as HTMLInputElement;
    return i;
  };
  const seekIn = range("seek", t("Position"), (v) => o.seek(v, true));
  const aIn = range("a", t("Repeat from"), (v) => moveEnd("a", v, true));
  const bIn = range("b", t("Repeat to"), (v) => moveEnd("b", v, true));
  const box = h("div", { class: "fv-cells", "aria-hidden": "true" });
  const ha = h("i", { class: "fv-end a", "aria-hidden": "true" });
  const hb = h("i", { class: "fv-end b", "aria-hidden": "true" });
  const track = h("div", { class: "fv-strip", "data-act": "strip" }, seekIn, aIn, bIn, box, ha, hb);
  const t0 = h("span", { class: "fv-t0" }, "0:00");
  const note = h("span", { class: "fv-tn" });
  const t1 = h("span", { class: "fv-t1" }, "0:00");
  const el = h("div", { class: "fv-time" }, track, h("div", { class: "fv-tl" }, t0, note, t1));

  const clamp = (v: number) => Math.max(0, Math.min(bars.length - 1, v));
  /** `v`: a drawn bar */
  function moveEnd(which: "a" | "b", v: number, done: boolean, place?: number) {
    if (!loop) return;
    let { a, b } = ends;
    if (which === "a") a = Math.min(v, b);
    else b = Math.max(v, a);
    if (a !== ends.a || b !== ends.b || done) o.loop(a, b, done, place);
  }
  const first = () => loop!.places[0], final = () => loop!.places[loop!.places.length - 1];

  // ---- pointer ----
  let drag: "seek" | "a" | "b" | null = null;
  let last = -1;
  const indexAt = (x: number) => {
    const r = track.getBoundingClientRect();
    const at = ((x - r.left) / (r.width || 1)) * bars.length;
    // an end of the repeat is the line between two cells
    return clamp(drag === "a" ? Math.round(at) : drag === "b" ? Math.round(at) - 1 : Math.floor(at));
  };
  const target = (x: number): "seek" | "a" | "b" => {
    if (!loop) return "seek";
    const r = track.getBoundingClientRect();
    const xa = r.left + (first() / bars.length) * r.width, xb = r.left + ((final() + 1) / bars.length) * r.width;
    const da = Math.abs(x - xa), db = Math.abs(x - xb);
    if (Math.min(da, db) > GRAB) return "seek";
    return da < db || (da === db && x < xa) ? "a" : "b";
  };
  const apply = (x: number, done: boolean) => {
    const i = indexAt(x);
    if (i === last && !done) return;
    last = i;
    if (drag === "seek") o.seek(i, done);
    else if (drag) moveEnd(drag, bars[i].bar, done, i);
  };
  track.addEventListener("pointerdown", (e: PointerEvent) => {
    if (!bars.length || (e.button ?? 0) > 0) return;
    drag = target(e.clientX);
    last = -1;
    try { track.setPointerCapture(e.pointerId); } catch { /* the pointer is already gone */ }
    track.classList.add("drag");
    if (drag === "seek") apply(e.clientX, false);
  });
  track.addEventListener("pointermove", (e: PointerEvent) => { if (drag) apply(e.clientX, false); });
  const end = (e: PointerEvent) => {
    if (!drag) return;
    if (e.type === "pointerup") apply(e.clientX, true);
    else if (last >= 0) { // cancelled: it stays where it last was
      if (drag === "seek") o.seek(last, true);
      else moveEnd(drag, bars[last].bar, true, last);
    }
    drag = null;
    track.classList.remove("drag");
  };
  track.addEventListener("pointerup", end);
  track.addEventListener("pointercancel", end);

  function drawNote() {
    const of = (bar: number) => barLabel({ bar, pass: 1 }, names);
    setText(note, loop ? t(loop.skipped.length ? "Repeating {a} to {b} without the earlier ending. Drag the ends to change." : "Repeating {a} to {b}. Drag the ends to change.", { a: of(loop.from), b: of(loop.to) })
      : repeats ? t("Darker cells are the second time through.") : "");
  }

  return {
    el,
    setBars(m, printed = []) {
      bars = m;
      names = printed;
      repeats = m.some((x) => x.pass > 1);
      cells = m.map((x) => h("i", { class: x.pass > 1 ? "again" : undefined }));
      box.replaceChildren(...cells);
      box.classList.toggle("dense", m.length > 90);
      box.classList.toggle("tight", m.length > 260);
      pos = -1;
      loop = null;
      track.classList.remove("looping");
      seekIn.max = String(Math.max(0, m.length - 1));
      aIn.max = bIn.max = String(m.reduce((n, x) => Math.max(n, x.bar), 0));
      aIn.disabled = bIn.disabled = true;
      seekIn.disabled = !m.length;
      drawNote();
    },
    setPos(i) {
      if (i === pos) return;
      const from = pos;
      pos = i;
      cells[from]?.classList.remove("on");
      for (let k = Math.max(0, Math.min(from, i)); k <= Math.max(from, i) && k < cells.length; k++) cells[k].classList.toggle("done", k < i);
      cells[i]?.classList.add("on");
      seekIn.value = String(Math.max(0, i));
      seekIn.setAttribute("aria-valuetext", barLabel(bars[i], names));
    },
    setLoop(l, x = l?.from ?? 0, y = l?.to ?? 0) {
      ends = { a: Math.min(x, y), b: Math.max(x, y) };
      loop = l && bars.length ? l : null;
      track.classList.toggle("looping", !!loop);
      aIn.disabled = bIn.disabled = !loop;
      cells.forEach((c, i) => c.classList.toggle("out", !!loop && !loop.places.includes(i)));
      if (loop) {
        ha.style.left = `${(first() / bars.length) * 100}%`;
        hb.style.left = `${((final() + 1) / bars.length) * 100}%`;
        aIn.value = String(ends.a);
        bIn.value = String(ends.b);
        aIn.setAttribute("aria-valuetext", barLabel({ bar: loop.from, pass: 1 }, names));
        bIn.setAttribute("aria-valuetext", barLabel({ bar: loop.to, pass: 1 }, names));
      }
      drawNote();
    },
    setTimes(now, total) {
      setText(t0, now);
      setText(t1, total);
    },
  };
}
