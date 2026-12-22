// The engraved score on the page: Verovio's SVG pages, where each bar and system is on them (measured once per
// layout), the box over the playing bar, the shade over the repeated bars, and the sounding notes. Nothing here is
// searched or measured while the score plays: a bar change moves one box, a note change sets a class.
import type { LayoutOptions } from "../../score/load.ts";
import { cleanSvg } from "../../score/svgclean.ts";
import { lastAt, type Marks } from "../../score/timeline.ts";
import { h } from "../dom.ts";

export interface Box { page: number; x: number; y: number; w: number; h: number; system: number }
export interface System { page: number; top: number; bottom: number }

export interface Sheet {
  el: HTMLElement;
  pages: HTMLElement[];
  boxes: Map<string, Box>;
  systems: System[];
  /** new pictures (a load or another layout) */
  draw(svgs: string[], marks: Marks): void;
  clear(): void;
  /** the pages shown (null = all, one long sheet) */
  show(first: number | null, count: number): void;
  setBar(id: string | null): void;
  setSound(ms: number): void;
  silence(): void;
  setMuted(staves: readonly number[]): void;
  setLoop(ids: ReadonlySet<string> | null): void;
  /** a frame around these drawn bars: to be looked at */
  setCheck(ids: ReadonlySet<string> | null): void;
  /** the drawn bar at a point of the screen */
  barAt(x: number, y: number, target: EventTarget | null): string | null;
}

/** Verovio's scale for a view `w` CSS px wide: staves near the size of printed music (6-7 mm on the tablet's
 *  glass), a little smaller on a phone so that a system still holds two or three bars. */
export function paperScale(w: number): number {
  return w < 600 ? 46 : Math.max(50, Math.min(56, Math.round(w / 28)));
}

/** Two pages side by side fit: a wide view, wider than high. */
export function fitsSpread(w: number, hgt: number): boolean {
  return w >= 900 && w > hgt;
}

export function layoutFor(o: { width: number; height: number; layout: "scroll" | "pages" | "spread"; zoom: number; transpose: number }): LayoutOptions & { spread: number } {
  const spread = o.layout === "spread" && fitsSpread(o.width, o.height) ? 2 : 1;
  const side = o.width < 600 ? 8 : 40;
  const width = Math.min(spread > 1 ? Infinity : 1600, Math.floor((o.width - side * 2 - (spread - 1) * 32) / spread));
  const w = Math.max(280, width);
  const base: LayoutOptions = { width: w, scale: Math.round(paperScale(w) * o.zoom), transpose: o.transpose, noHeader: true };
  if (o.layout === "scroll") return { ...base, chunkHeight: Math.max(700, Math.round(o.height)), spread };
  return { ...base, pageHeight: Math.max(240, o.height - 24), spread };
}

export function sheet(): Sheet {
  const el = h("div", { class: "fv-pages" });
  const mark = h("div", { class: "fv-mark", "aria-hidden": "true" });
  let marks: Marks | null = null;
  let notes = new Map<string, Element>();
  let measures = new Map<string, Element>();
  let shades: HTMLElement[] = [];
  const sounding = new Set<Element>();
  let idx = 0;
  let at = -Infinity;
  let bar: string | null = null;
  let muted: readonly number[] = [];
  let looped: ReadonlySet<string> | null = null;

  let checked: ReadonlySet<string> | null = null;
  let frames: HTMLElement[] = [];

  const s: Sheet = {
    el,
    pages: [],
    boxes: new Map(),
    systems: [],
    clear() {
      s.pages = [];
      s.boxes = new Map();
      s.systems = [];
      notes = new Map();
      measures = new Map();
      shades = [];
      frames = [];
      sounding.clear();
      marks = null;
      bar = null;
      el.replaceChildren();
    },
    draw(svgs, m) {
      const keep = bar;
      s.clear();
      marks = m;
      idx = 0;
      at = -Infinity;
      s.pages = svgs.map((svg) => {
        const p = h("div", { class: "fv-page" });
        const root = cleanSvg(svg);
        root.setAttribute("aria-hidden", "true");
        root.setAttribute("focusable", "false");
        p.append(root);
        return p;
      });
      el.replaceChildren(...s.pages);
      for (const p of s.pages) {
        for (const n of p.querySelectorAll("g.note")) notes.set(n.id, n);
        for (const g of p.querySelectorAll("g.measure")) measures.set(g.id, g);
      }
      measure();
      // from here on the browser skips drawing what is not in sight (score.css .fv-page.still)
      for (const p of s.pages) {
        const hgt = p.querySelector("svg")?.getBoundingClientRect().height;
        if (hgt) p.style.height = `${hgt}px`;
        p.classList.add("still");
      }
      s.setMuted(muted);
      s.setLoop(looped);
      s.setCheck(checked);
      if (keep) s.setBar(keep);
    },
    show(first, count) {
      s.pages.forEach((p, i) => { p.hidden = first !== null && (i < first || i >= first + count); });
    },
    setBar(id) {
      if (id === bar) return;
      bar = id;
      const b = id ? s.boxes.get(id) : undefined;
      if (!id || !b) {
        mark.remove();
        return;
      }
      mark.dataset.id = id;
      mark.style.width = `${b.w}px`;
      mark.style.height = `${b.h}px`;
      mark.style.transform = `translate(${b.x}px, ${b.y}px)`;
      const page = s.pages[b.page];
      if (mark.parentElement !== page) page.append(mark);
    },
    setSound(ms) {
      if (!marks) return;
      const list = marks.notes;
      if (ms < at) {
        // back (a jump, a loop): what sounds here is among the entries just before
        s.silence();
        idx = Math.max(0, lastAt(list, ms) - 64);
      } else {
        const to = lastAt(list, ms) + 1;
        if (to - idx > 400) idx = Math.max(0, to - 64); // far ahead: only the last entries matter
      }
      at = ms;
      while (idx < list.length && list[idx].t <= ms) {
        const e = list[idx++];
        for (const id of e.off) {
          const n = notes.get(id);
          if (n && sounding.delete(n)) n.classList.remove("sounding");
        }
        for (const id of e.on) {
          const n = notes.get(id);
          if (n && !sounding.has(n)) { sounding.add(n); n.classList.add("sounding"); }
        }
      }
    },
    silence() {
      for (const n of sounding) n.classList.remove("sounding");
      sounding.clear();
      at = -Infinity;
      idx = 0;
    },
    setMuted(list) {
      const was = muted;
      muted = [...list];
      if (!list.length && !was.length) return;
      for (const m of measures.values()) {
        let k = 0;
        for (const c of m.children) if (c.classList.contains("staff")) c.classList.toggle("muted", muted.includes(k++));
      }
    },
    setLoop(ids) {
      looped = ids;
      for (const x of shades) x.remove();
      shades = [];
      if (!ids) return;
      // one box per stretch of neighbouring bars on a system
      let cur: { box: Box; right: number } | null = null;
      const put = () => {
        if (!cur) return;
        const b = cur.box;
        const d = h("div", { class: "fv-shade", "aria-hidden": "true" });
        d.style.cssText = `left:${b.x}px;top:${b.y}px;width:${cur.right - b.x}px;height:${b.h}px`;
        s.pages[b.page].append(d);
        shades.push(d);
        cur = null;
      };
      for (const [id, b] of s.boxes) {
        if (!ids.has(id)) { put(); continue; }
        if (cur && cur.box.system === b.system) cur.right = b.x + b.w;
        else { put(); cur = { box: b, right: b.x + b.w }; }
      }
      put();
    },
    setCheck(ids) {
      checked = ids;
      for (const x of frames) x.remove();
      frames = [];
      for (const id of ids ?? []) {
        const b = s.boxes.get(id);
        if (!b) continue;
        const d = h("div", { class: "fv-look", "aria-hidden": "true" });
        d.style.cssText = `left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px`;
        s.pages[b.page].append(d);
        frames.push(d);
      }
    },
    barAt(x, y, target) {
      const g = (target as Element | null)?.closest?.("g.measure");
      if (g && measures.has(g.id)) return g.id;
      for (let p = 0; p < s.pages.length; p++) {
        const page = s.pages[p];
        if (page.hidden) continue;
        const r = page.getBoundingClientRect();
        if (y < r.top || y > r.bottom || !r.width) continue;
        const k = r.width / (page.offsetWidth || r.width);
        const px = (x - r.left) / k, py = (y - r.top) / k;
        for (const [id, b] of s.boxes) if (b.page === p && px >= b.x && px < b.x + b.w && py >= b.y - 14 && py <= b.y + b.h + 14) return id;
      }
      return null;
    },
  };

  /** Where every bar is: the span of its staff lines (slurs and dynamics reach over the neighbours). */
  function measure() {
    let lastSys: Element | null = null;
    const pageRects = s.pages.map((p) => p.getBoundingClientRect());
    s.pages.forEach((p, pi) => {
      const pr = pageRects[pi];
      for (const g of p.querySelectorAll("g.measure")) {
        const lines = g.querySelectorAll(":scope > g.staff > path");
        const a = (lines[0] ?? g).getBoundingClientRect();
        const z = (lines[lines.length - 1] ?? g).getBoundingClientRect();
        const sys = g.closest("g.system");
        if (sys !== lastSys || !s.systems.length) {
          lastSys = sys;
          const sr = (sys ?? g).getBoundingClientRect();
          s.systems.push({ page: pi, top: sr.top - pr.top, bottom: sr.bottom - pr.top });
        }
        s.boxes.set(g.id, { page: pi, x: a.left - pr.left, y: a.top - pr.top - 8, w: a.width, h: z.bottom - a.top + 16, system: s.systems.length - 1 });
      }
    });
  }
  return s;
}
