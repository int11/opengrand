// The engraved score on the page: Verovio's SVG pages, where each bar and system is on them (score/places.ts), the box
// over the playing bar, the shade over the repeated bars, and the sounding notes. Every page has its place and size from
// the start; its picture is put in when it comes near the screen, and the ones farthest away are taken out again, so a
// long score weighs no more than a short one. While the score plays a bar change moves one box, a note change sets a
// class.
import type { LayoutOptions, ScorePage } from "../../score/load.ts";
import { places } from "../../score/places.ts";
import { cleanSvg } from "../../score/svgclean.ts";
import { lastAt, type Marks } from "../../score/timeline.ts";
import { h } from "../dom.ts";

export interface Box { page: number; x: number; y: number; w: number; h: number; system: number }
export interface System { page: number; top: number; bottom: number }

export interface Sheet {
  el: HTMLElement;
  pages: HTMLElement[];
  boxes: Map<string, Box>;
  /** how high system `i` reaches, with its slurs and pedal marks (its page's picture is put in for that) */
  system(i: number): System | undefined;
  /** new pictures (a load or another layout): all of them, or none yet and then one at a time with add() */
  draw(svgs: string[], marks: Marks): void;
  add(p: ScorePage): void;
  clear(): void;
  /** the pictures in sight, now (else they come with the next frames) */
  look(): void;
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

/** pictures kept in the page; beyond that the farthest from the one put in last go */
const KEPT = 16;

export function sheet(): Sheet {
  const el = h("div", { class: "fv-pages" });
  const mark = h("div", { class: "fv-mark", "aria-hidden": "true" });
  /** a page: its picture's text, its bars, the index of its first system, whether the picture is in */
  interface Leaf { svg: string; ids: string[]; sys: number; full: boolean }
  let systems: (System & { known: boolean })[] = [];
  let leaves: Leaf[] = [];
  let marks: Marks | null = null;
  let notes = new Map<string, Element>(); // of the pictures that are in
  let shades: HTMLElement[] = [];
  let frames: HTMLElement[] = [];
  let sounding = new Set<string>();
  let idx = 0;
  let at = -Infinity;
  let bar: string | null = null;
  let muted: readonly number[] = [];
  let looped: ReadonlySet<string> | null = null;
  let checked: ReadonlySet<string> | null = null;
  let range: { first: number | null; count: number } = { first: null, count: 1 };

  // pages near the screen, filled when nothing else is to do; the ones in sight at once
  const near = new Set<number>();
  let idle = 0;
  const later: (f: () => void) => number = typeof requestIdleCallback === "function" ? (f) => requestIdleCallback(f, { timeout: 500 }) : (f) => setTimeout(f, 30) as unknown as number;
  function fillNear() {
    idle = 0;
    for (const i of near) {
      near.delete(i);
      if (!leaves[i] || leaves[i].full) continue;
      fill(i);
      break;
    }
    if (near.size) idle = later(fillNear);
  }
  const soon = (i: number) => {
    if (!leaves[i] || leaves[i].full) return;
    near.add(i);
    idle ||= later(fillNear);
  };
  const lazy = typeof IntersectionObserver === "function"; // without it (no browser) every picture is in at once
  let eye: IntersectionObserver | null = null;
  const inSight = (r: DOMRectReadOnly) => r.bottom > 0 && r.top < innerHeight;
  /** Watches for pages coming near the edges of what scrolls them. */
  function watch(): IntersectionObserver {
    let root = el.parentElement;
    while (root && !/auto|scroll/.test(getComputedStyle(root).overflowY)) root = root.parentElement;
    return new IntersectionObserver((l) => {
      for (const e of l) {
        const i = s.pages.indexOf(e.target as HTMLElement);
        if (i < 0) continue;
        if (!e.isIntersecting) near.delete(i);
        else if (inSight(e.boundingClientRect)) fill(i);
        else soon(i);
      }
    }, { root, rootMargin: "120% 0px" });
  }

  const s: Sheet = {
    el,
    pages: [],
    boxes: new Map(),
    system(i) {
      const sy = systems[i];
      if (!sy || sy.known) return sy;
      const page = s.pages[sy.page];
      fill(sy.page);
      const g = page.querySelectorAll("g.system")[i - leaves[sy.page].sys]?.getBoundingClientRect();
      if (!g?.height) return sy; // not laid out: as high as its staves
      const top = page.getBoundingClientRect().top;
      sy.top = g.top - top;
      sy.bottom = g.bottom - top;
      sy.known = true;
      return sy;
    },
    clear() {
      eye?.disconnect();
      eye = null;
      near.clear();
      s.pages = [];
      s.boxes = new Map();
      systems = [];
      leaves = [];
      notes = new Map();
      shades = [];
      frames = [];
      sounding = new Set();
      marks = null;
      bar = null;
      el.replaceChildren();
    },
    draw(svgs, m) {
      const keep = bar;
      s.clear();
      marks = m;
      bar = keep;
      if (lazy) eye = watch();
      idx = 0;
      at = -Infinity;
      for (const svg of svgs) s.add({ svg, at: places(svg) });
    },
    add({ svg, at: p }) {
      const page = s.pages.length;
      const div = h("div", { class: "fv-page" });
      const leaf: Leaf = { svg, ids: [], sys: systems.length, full: false };
      for (const sy of p.systems) {
        systems.push({ page, top: sy.top, bottom: sy.bottom, known: false });
        for (const { id, ...b } of sy.bars) {
          leaf.ids.push(id);
          s.boxes.set(id, { page, ...b, system: systems.length - 1 });
        }
      }
      if (p.height) {
        // its own size, with or without the picture; the browser skips what is not in sight (score.css .fv-page.still)
        div.style.width = `${p.width}px`;
        div.style.height = `${p.height}px`;
        div.classList.add("still");
      }
      s.pages.push(div);
      leaves.push(leaf);
      hide(page);
      el.append(div);
      shade(page);
      frame(page);
      if (bar && leaf.ids.includes(bar)) putMark();
      if (!eye) fill(page);
      else if (range.first === null) eye.observe(div);
      else if (!div.hidden) fill(page);
      else turnTo();
    },
    look() {
      if (range.first === null) s.pages.forEach((p, i) => { if (!leaves[i].full && inSight(p.getBoundingClientRect())) fill(i); });
    },
    show(first, count) {
      const was = range.first;
      range = { first, count };
      s.pages.forEach((_, i) => hide(i));
      if (!eye) return;
      if (first === null) {
        if (was !== null) for (const p of s.pages) eye.observe(p);
        return;
      }
      eye.disconnect();
      near.clear();
      for (let i = first; i < first + count; i++) fill(i);
      turnTo();
    },
    setBar(id) {
      if (id === bar) return;
      bar = id;
      putMark();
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
          if (sounding.delete(id)) notes.get(id)?.classList.remove("sounding");
        }
        for (const id of e.on) {
          if (sounding.has(id)) continue;
          sounding.add(id);
          notes.get(id)?.classList.add("sounding");
        }
      }
    },
    silence() {
      for (const id of sounding) notes.get(id)?.classList.remove("sounding");
      sounding.clear();
      at = -Infinity;
      idx = 0;
    },
    setMuted(list) {
      const was = muted;
      muted = [...list];
      if (!list.length && !was.length) return;
      s.pages.forEach((p, i) => { if (leaves[i].full) mute(p); });
    },
    setLoop(ids) {
      looped = ids;
      for (const x of shades) x.remove();
      shades = [];
      s.pages.forEach((_, i) => shade(i));
    },
    setCheck(ids) {
      checked = ids;
      for (const x of frames) x.remove();
      frames = [];
      s.pages.forEach((_, i) => frame(i));
    },
    barAt(x, y, target) {
      const g = (target as Element | null)?.closest?.("g.measure");
      if (g && s.boxes.has(g.id)) return g.id;
      for (let p = 0; p < s.pages.length; p++) {
        const page = s.pages[p];
        if (page.hidden) continue;
        const r = page.getBoundingClientRect();
        if (y < r.top || y > r.bottom || !r.width) continue;
        const k = r.width / (page.offsetWidth || r.width);
        const px = (x - r.left) / k, py = (y - r.top) / k;
        for (const id of leaves[p].ids) {
          const b = s.boxes.get(id)!;
          if (px >= b.x && px < b.x + b.w && py >= b.y - 14 && py <= b.y + b.h + 14) return id;
        }
      }
      return null;
    },
  };

  function fill(i: number) {
    const leaf = leaves[i], page = s.pages[i];
    if (!leaf || leaf.full) return;
    const root = cleanSvg(leaf.svg);
    root.setAttribute("aria-hidden", "true");
    root.setAttribute("focusable", "false");
    for (const n of root.querySelectorAll("g.note")) {
      notes.set(n.id, n);
      if (sounding.has(n.id)) n.classList.add("sounding");
    }
    if (muted.length) mute(root);
    page.prepend(root);
    leaf.full = true;
    if (eye) drop(i);
  }
  function hide(i: number) {
    s.pages[i].hidden = range.first !== null && (i < range.first || i >= range.first + range.count);
  }
  /** The pages a turn away from the ones shown. */
  function turnTo() {
    const { first, count } = range;
    if (first === null) return;
    for (let i = first - count; i < first + 2 * count; i++) soon(i);
  }
  /** Too many pictures: the ones farthest from page `i` go. */
  function drop(i: number) {
    const full = leaves.flatMap((l, k) => (l.full ? [k] : []));
    if (full.length <= KEPT) return;
    const far = full.reduce((a, k) => (Math.abs(k - i) > Math.abs(a - i) ? k : a));
    const root = s.pages[far].querySelector("svg");
    for (const n of root?.querySelectorAll("g.note") ?? []) notes.delete(n.id);
    root?.remove();
    leaves[far].full = false;
    if (range.first !== null) return;
    eye!.unobserve(s.pages[far]);
    eye!.observe(s.pages[far]);
  }
  function putMark() {
    const b = bar ? s.boxes.get(bar) : undefined;
    if (!bar || !b) return mark.remove();
    mark.dataset.id = bar;
    mark.style.width = `${b.w}px`;
    mark.style.height = `${b.h}px`;
    mark.style.transform = `translate(${b.x}px, ${b.y}px)`;
    const page = s.pages[b.page];
    if (mark.parentElement !== page) page.append(mark);
  }
  function mute(root: Element) {
    for (const m of root.querySelectorAll("g.measure")) {
      let k = 0;
      for (const c of m.children) if (c.classList.contains("staff")) c.classList.toggle("muted", muted.includes(k++));
    }
  }
  const over = (i: number, cls: string, b: { x: number; y: number; w: number; h: number }) => {
    const d = h("div", { class: cls, "aria-hidden": "true" });
    d.style.cssText = `left:${b.x}px;top:${b.y}px;width:${b.w}px;height:${b.h}px`;
    s.pages[i].append(d);
    return d;
  };
  /** The repeated bars of page `i`: one box per stretch of neighbouring bars on a system. */
  function shade(i: number) {
    if (!looped) return;
    let cur = null as Box | null;
    const put = () => { if (cur) shades.push(over(i, "fv-shade", cur)); cur = null; };
    for (const id of leaves[i].ids) {
      const b = s.boxes.get(id)!;
      if (!looped.has(id)) { put(); continue; }
      if (cur && cur.system === b.system) cur = { ...cur, w: b.x + b.w - cur.x };
      else { put(); cur = b; }
    }
    put();
  }
  function frame(i: number) {
    for (const id of checked ?? []) {
      const b = s.boxes.get(id);
      if (b?.page === i) frames.push(over(i, "fv-look", b));
    }
  }
  return s;
}
