// The sheet music part of the Music tab (ui/screens/music.ts): the piece played last (musiclast.ts), and the
// score library as rows with the first bars of each piece, with the user's own imported scores (musicimported.ts) above. Not in the panel's bundle (__NO_SCORE__), and only where
// there is a full score view to open a piece in (ctx.views).
//
// The pictures are files drawn beforehand by scripts/incipits.ts (score-library/incipits/<id>.svg) and the browser reads
// one when its row comes near the screen: drawing them here would need Verovio (7 MB) before the first row, and about
// 0.9 s of work for 125 pieces. A piece without a picture yet shows its title only.
import { getLang, t } from "../i18n.ts";
import {
  collections, FAVORITES_KEY, fetchCatalog, searchText, searchWords, knownIds, type LibraryPiece as Piece, loadIds, RECENT_KEY, saveIds, sortPieces, STARTERS, toggleId,
} from "../score/library.ts";
import { warmEngine } from "../score/load.ts";
import type { AppContext } from "./context.ts";
import { h } from "./dom.ts";
import { openImport } from "./musicimport.ts";
import { addImportStrings } from "./musicimport.strings.ts";
import { importedPane } from "./musicimported.ts";
import { lastCard } from "./musiclast.ts";
import { onDispose } from "./scope.ts";

/** In 「Everything」 the library is this many rows: what was played last, the favorites, then well-known easy pieces (STARTERS). */
const SHORT = 8;
/** Rows made at a time in the whole list (789 pieces at once take over a second on a slow tablet). */
const CHUNK = 40;

// the list is read once per page, not per visit of the tab
let catalog: Promise<Piece[]> | null = null;
let known: Piece[] | null = null;
export function _resetMusicScoresForTests(): void {
  catalog = null;
  known = null;
}
const readCatalog = (): Promise<Piece[]> => (catalog ??= fetchCatalog((u) => fetch(u)).then((p) => (known = p), (e) => {
  catalog = null;
  throw e;
}));

const clock = (s: number) => `${Math.floor(s / 60)}:${String(Math.round(s % 60)).padStart(2, "0")}`;

export interface ScoresPane {
  /** 「치던 곡」: the score opened last; hidden while there is none */
  card: HTMLElement;
  el: HTMLElement;
  /** only the pieces these words are in; how many (null: the list is not read yet) */
  filter(q: string): number | null;
  /** the whole list with its filters (the 「Sheet music」 class), or the short one of 「Everything」 */
  full(on: boolean): void;
  /** the favorites and the last pieces may have changed in the score view */
  refresh(): void;
}

export function scoresPane(ctx: AppContext, d: { more(): void; changed(): void }): ScoresPane {
  let favs = loadIds(FAVORITES_KEY);
  let recent = loadIds(RECENT_KEY);
  let failed = false;
  let all = false;
  let favOnly = false;
  let composer = "";
  let collection = "";
  let level = 0;
  let words: string[] = [];
  const ko = getLang() === "ko";
  const title = (p: Piece) => (ko && p.titleKo) || p.title;
  const by = (p: Piece) => (ko && p.composerKo) || p.composer;
  const hay = new Map<string, string>();
  const text = (p: Piece) => {
    let s = hay.get(p.id);
    if (s === undefined) hay.set(p.id, (s = searchText(p)));
    return s;
  };

  const open = (p: Piece) => {
    // the score view puts it to the front of the last pieces once it is there (refresh)
    ctx.views!.openScore({ kind: "library", id: p.id });
  };
  const picture = (p: Piece, lazy = true): HTMLElement => {
    const img = h("img", { src: `score-library/incipits/${p.id}.svg`, alt: "", loading: lazy ? "lazy" : undefined, decoding: "async", draggable: "false" });
    const box = h("span", { class: "mu-inc" }, img);
    img.addEventListener("error", () => {
      img.remove();
      box.setAttribute("data-none", "1");
    });
    return box;
  };

  addImportStrings();
  const imported = importedPane(ctx, { more: d.more, changed: d.changed });
  // in the order people read: by the composer's name as it is written here. Made once per list
  let sorted: Piece[] = [];
  let index = new Map<string, Piece>();
  /** names two pieces share (「미뉴에트 1」 of Handel's No. 9 and No. 14): their rows show the number too */
  const twice = new Set<string>();
  const name = (p: Piece) => `${by(p)}|${title(p)}`;
  const read = () => {
    if (!known || sorted.length) return;
    const names = new Intl.Collator(getLang(), { numeric: true });
    sorted = sortPieces(known);
    if (ko) sorted = sorted.map((p, i) => ({ p, i })).sort((a, b) => names.compare(by(a.p), by(b.p)) || a.i - b.i).map((x) => x.p);
    index = new Map(sorted.map((p) => [p.id, p]));
    const once = new Set<string>();
    for (const p of sorted) (once.has(name(p)) ? twice : once).add(name(p));
  };
  const byId = (id: string | undefined) => index.get(id ?? "");
  const last = lastCard(ctx, (id) => {
    const p = byId(id) ?? (known ? knownIds(recent, known).map(byId)[0] : undefined);
    return p ? { id: p.id, title: title(p), by: by(p), picture: picture(p, false) } : null;
  });
  const status = h("p", { class: "muted mu-status", id: "scores-status", role: "status" });
  const favBtn = h("button", { type: "button", class: "chip", "data-act": "scores-fav", "aria-pressed": "false", onclick: () => { favOnly = !favOnly; draw(); } }, `★ ${t("Favorites")}`);
  const composerSel = h("select", { id: "scores-composer", "aria-label": t("Composer") }) as HTMLSelectElement;
  const collectionSel = h("select", { id: "scores-collection", "aria-label": t("Collection") }) as HTMLSelectElement;
  composerSel.addEventListener("change", () => { composer = composerSel.value; collection = ""; draw(); });
  collectionSel.addEventListener("change", () => { collection = collectionSel.value; draw(); });
  const levelSel = h("select", { id: "scores-level", "aria-label": t("Difficulty") }) as HTMLSelectElement;
  levelSel.addEventListener("change", () => { level = +levelSel.value; draw(); });
  const filters = h("div", { class: "mu-filters", hidden: true }, favBtn, composerSel, collectionSel, levelSel);
  const rows = h("div", { class: "list mu-list", id: "scores-list" });
  const moreBtn = h("button", { type: "button", class: "mu-more", "data-act": "scores-all", hidden: true, onclick: () => d.more() });

  const importBtn = h("button", { type: "button", class: "mu-quiet", "data-act": "import", onclick: () => openImport(ctx) }, `＋ ${t("Import")}`);

  const star = (b: HTMLElement, on: boolean) => {
    b.setAttribute("aria-pressed", String(on));
    b.textContent = on ? "★" : "☆";
  };
  const row = (p: Piece): HTMLElement => {
    const fav = favs.includes(p.id);
    // what one picks a piece by. Its collection, number and license line are with the score (scoreview: the end of the sheet)
    const sub = [by(p), twice.has(name(p)) ? p.number : "", p.difficulty ? t("Level {n}", { n: p.difficulty }) : "", p.seconds ? clock(p.seconds) : ""]
      .filter(Boolean).join(" · ");
    return h("div", { class: "mu-row", "data-piece": p.id },
      h("button", { type: "button", class: "mu-open", "data-act": "score-open", onclick: () => open(p) },
        picture(p),
        h("span", { class: "mu-txt" }, h("span", { class: "mu-name mu-serif" }, title(p)), h("span", { class: "mu-sub" }, sub))),
      h("button", { type: "button", class: "mu-star", "data-fav": p.id, "aria-label": `${t("Favorite")}: ${title(p)}`, "aria-pressed": String(fav), onclick: (e: Event) => {
        favs = toggleId(favs, p.id);
        saveIds(FAVORITES_KEY, favs);
        const on = favs.includes(p.id);
        star(e.currentTarget as HTMLElement, on);
        if (favOnly) draw(); // else the row stays where it is under the finger
      } }, fav ? "★" : "☆"));
  };

  // what the choices are made of; they are made again only when that changes
  let filled: string | null = null;
  const fillSelects = () => {
    if (filled === composer) return;
    filled = composer;
    const opt = (value: string | number, label: string) => h("option", { value }, label);
    const count = <K,>(key: (p: Piece) => K) => sorted.reduce((m, p) => m.set(key(p), (m.get(key(p)) ?? 0) + 1), new Map<K, number>());
    const cs = count((p) => p.composer);
    const name = new Map(sorted.map((p) => [p.composer, by(p)]));
    composerSel.replaceChildren(opt("", t("All composers")), ...[...cs].map(([c, n]) => opt(c, `${name.get(c)} (${n})`)));
    composerSel.value = composer;
    composerSel.hidden = cs.size < 2;
    const cols = collections(sorted, composer || undefined);
    const colOpt = (c: { collection: string; count: number }) => opt(c.collection, `${c.collection} (${c.count})`);
    // all composers: over a hundred collections, under the names of their composers
    collectionSel.replaceChildren(opt("", t("All collections")), ...(composer ? cols.map(colOpt)
      : [...cs.keys()].map((c) => ({ c, of: cols.filter((x) => x.composer === c) })).filter((g) => g.of.length)
        .map((g) => h("optgroup", { label: name.get(g.c) }, ...g.of.map(colOpt)))));
    collectionSel.value = collection;
    // one collection that is all the pieces shown is no choice
    collectionSel.hidden = cols.length === 0 || (cols.length === 1 && cols[0].count === (composer ? cs.get(composer) : sorted.length));
    const levels = count((p) => p.difficulty);
    levelSel.replaceChildren(opt("", t("All levels")), ...[1, 2, 3, 4, 5].filter((n) => levels.has(n)).map((n) => opt(n, `${t("Level {n}", { n })} (${levels.get(n)})`)));
    levelSel.value = level ? String(level) : "";
    levelSel.hidden = levels.size < 2;
  };

  // the rows are made as the list is scrolled to: `rest` waits for the line under them to come near
  let rest: Piece[] = [];
  const end = h("div", { class: "mu-end", "aria-hidden": "true" });
  const grow = () => {
    rows.append(...rest.splice(0, CHUNK).map(row));
    if (!rest.length) return;
    // told again when the line is still near after these rows
    near?.unobserve(end);
    near?.observe(end);
  };
  const near = typeof IntersectionObserver === "undefined" ? null
    : new IntersectionObserver((e) => { if (e[e.length - 1].isIntersecting && rest.length) grow(); }, { rootMargin: "1500px 0px" });
  onDispose(() => near?.disconnect());

  let drawn = "";
  let hits: number | null = null;
  function draw() {
    if (!known) {
      hits = null;
      return;
    }
    read();
    const id = (list: string[]) => list.map(byId).filter((p): p is Piece => !!p);
    filters.hidden = !all;
    favBtn.classList.toggle("on", favOnly);
    favBtn.setAttribute("aria-pressed", String(favOnly));
    let shown = sorted;
    if (all) {
      fillSelects();
      if (favOnly) shown = id(favs);
      if (composer) shown = shown.filter((p) => p.composer === composer);
      if (collection) shown = shown.filter((p) => p.collection === collection);
      if (level) shown = shown.filter((p) => p.difficulty === level);
    }
    if (words.length) shown = shown.filter((p) => words.every((w) => text(p).includes(w)));
    hits = shown.length;
    const short = !all && !words.length;
    if (short) shown = [...new Set([...id(recent), ...id(favs), ...id([...STARTERS]), ...shown])].slice(0, SHORT);
    moreBtn.hidden = !short || sorted.length <= shown.length;
    moreBtn.textContent = t("All {n} pieces of sheet music", { n: sorted.length });
    status.textContent = shown.length || words.length ? "" : favOnly && !favs.length ? t("No favorites yet. Tap ☆ next to a piece.") : t("No piece matches.");
    status.hidden = !status.textContent;
    const key = shown.map((p) => p.id).join("|");
    if (key !== drawn) {
      drawn = key;
      rows.replaceChildren();
      rest = [...shown];
      if (near) grow();
      else rows.append(...rest.splice(0).map(row));
    }
  }

  const load = async () => {
    failed = false;
    status.hidden = false;
    status.replaceChildren(h("i", { class: "spinner", "aria-hidden": "true" }), t("Loading the library…"));
    try {
      await readCatalog();
      read();
      favs = knownIds(favs, known!);
      recent = knownIds(recent, known!);
    } catch (e) {
      console.error(e);
      failed = true;
      status.replaceChildren(t("The library could not be loaded."), " ", h("button", { type: "button", "data-act": "scores-retry", onclick: () => void load() }, t("Try again")));
    }
    draw();
    last.refresh();
    d.changed();
  };
  // a piece may be opened next: its engine is made ready once the tab has been there for a moment
  const idle: (f: () => void) => void = typeof requestIdleCallback === "function" ? (f) => void requestIdleCallback(f, { timeout: 3000 }) : (f) => f();
  const warm = setTimeout(() => idle(() => { if (!gone) warmEngine(); }), 1000);
  let gone = false;
  onDispose(() => { gone = true; clearTimeout(warm); });
  read();
  last.refresh();
  if (known) draw();
  else void load();

  const el = h("section", { class: "mu-group", "data-group": "scores" },
    h("div", { class: "mu-ghead" }, h("h2", {}, t("Sheet music")), importBtn, h("p", { class: "mu-where" }, t("Come with this app, or imported by you and kept on this device"))),
    imported.el, filters, status, rows, end, moreBtn);
  return {
    card: last.el, el,
    filter(q) {
      words = searchWords(q);
      last.hide(!!words.length);
      draw();
      const own = imported.filter(words);
      return failed ? own : hits === null ? null : hits + own;
    },
    full(on) {
      if (all === on) return;
      all = on;
      imported.full(on);
      draw();
    },
    refresh() {
      imported.refresh();
      if (known) recent = knownIds(loadIds(RECENT_KEY), known);
      last.refresh();
      if (!known) return;
      favs = knownIds(loadIds(FAVORITES_KEY), known);
      draw();
      for (const b of Array.from(rows.querySelectorAll<HTMLElement>("[data-fav]"))) star(b, favs.includes(b.dataset.fav!));
    },
  };
}
