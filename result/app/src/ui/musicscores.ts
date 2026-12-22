// The sheet music part of the Music tab (ui/screens/music.ts): the piece played last as a sheet of paper, and the
// score library as rows with the first bars of each piece. Not in the panel's bundle (__NO_SCORE__), and only where
// there is a full score view to open a piece in (ctx.views).
//
// The pictures are files drawn beforehand by scripts/incipits.ts (score-library/incipits/<id>.svg) and the browser reads
// one when its row comes near the screen: drawing them here would need Verovio (7 MB) before the first row, and about
// 0.9 s of work for 125 pieces. A piece without a picture yet shows its title only.
import { getLang, t } from "../i18n.ts";
import {
  collections, composers, FAVORITES_KEY, fetchCatalog, fold, knownIds, type LibraryPiece, licenseLabel, loadIds, RECENT_KEY, saveIds, sortPieces,
  toggleId,
} from "../score/library.ts";
import type { AppContext } from "./context.ts";
import { h } from "./dom.ts";
import { icon } from "./screens/songctl.ts";

/** Fields newer score lists have (Korean names); an older list leaves them out. */
type Piece = LibraryPiece & { titleKo?: string; composerKo?: string };

/** In 「Everything」 the library is this many rows (what was played last, the favorites, then the list's start). */
const SHORT = 8;
const ACCEPT = ".musicxml,.xml,.mxl,.mid,.midi,.kso";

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

export interface ScoresPane {
  /** 「치던 곡」: the piece opened last; hidden while there is none */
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
  let words: string[] = [];
  const ko = getLang() === "ko";
  const title = (p: Piece) => (ko && p.titleKo) || p.title;
  const by = (p: Piece) => (ko && p.composerKo) || p.composer;
  const hay = new Map<string, string>();
  const text = (p: Piece) => {
    let s = hay.get(p.id);
    if (s === undefined) hay.set(p.id, (s = fold([p.title, p.composer, p.collection, p.number, p.titleKo, p.composerKo].filter(Boolean).join(" "))));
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

  const card = h("section", { class: "mu-last", hidden: true });
  const status = h("p", { class: "muted mu-status", id: "scores-status", role: "status" });
  const favBtn = h("button", { type: "button", class: "chip", "data-act": "scores-fav", "aria-pressed": "false", onclick: () => { favOnly = !favOnly; draw(); } }, `★ ${t("Favorites")}`);
  const composerSel = h("select", { id: "scores-composer", "aria-label": t("Composer") }) as HTMLSelectElement;
  const collectionSel = h("select", { id: "scores-collection", "aria-label": t("Collection") }) as HTMLSelectElement;
  composerSel.addEventListener("change", () => { composer = composerSel.value; collection = ""; draw(); });
  collectionSel.addEventListener("change", () => { collection = collectionSel.value; draw(); });
  const filters = h("div", { class: "mu-filters", hidden: true }, favBtn, composerSel, collectionSel);
  const rows = h("div", { class: "list mu-list", id: "scores-list" });
  const moreBtn = h("button", { type: "button", class: "mu-more", "data-act": "scores-all", hidden: true, onclick: () => d.more() });

  // a file of this device: MusicXML and MXL are scores already, MID and KSO are written down by the score view
  const file = h("input", { type: "file", accept: ACCEPT, hidden: true, id: "score-file" }) as HTMLInputElement;
  file.addEventListener("change", async () => {
    const f = file.files?.[0];
    file.value = "";
    if (f) ctx.views!.openScore({ kind: "file", name: f.name, data: new Uint8Array(await f.arrayBuffer()) });
  });
  const fileBtn = h("button", { type: "button", class: "mu-quiet", "data-act": "score-open-file", onclick: () => file.click() }, t("Open file"));

  const star = (b: HTMLElement, on: boolean) => {
    b.setAttribute("aria-pressed", String(on));
    b.textContent = on ? "★" : "☆";
  };
  const row = (p: Piece): HTMLElement => {
    const fav = favs.includes(p.id);
    // a license that asks for credit is named in the row; its full credit line is shown with the score
    const sub = [by(p), [p.collection, p.number].filter(Boolean).join(" "), p.difficulty ? t("Level {n}", { n: p.difficulty }) : "", licenseLabel(p.license)]
      .filter(Boolean).join(" · ");
    return h("div", { class: "mu-row", "data-piece": p.id },
      h("button", { type: "button", class: "mu-open", "data-act": "score-open", onclick: () => open(p) },
        picture(p),
        h("span", { class: "mu-txt" }, h("span", { class: "mu-name mu-serif" }, title(p)), h("span", { class: "mu-sub" }, sub))),
      h("button", { type: "button", class: "mu-star", "data-fav": p.id, "aria-label": t("Favorite"), "aria-pressed": String(fav), onclick: (e: Event) => {
        favs = toggleId(favs, p.id);
        saveIds(FAVORITES_KEY, favs);
        const on = favs.includes(p.id);
        star(e.currentTarget as HTMLElement, on);
        if (favOnly) draw(); // else the row stays where it is under the finger
      } }, fav ? "★" : "☆"));
  };

  const fillSelects = (pieces: Piece[]) => {
    const opt = (value: string, label: string) => h("option", { value }, label);
    const cs = composers(pieces);
    const name = (c: string) => { const p = ko ? pieces.find((x) => x.composer === c) : undefined; return p ? by(p) : c; };
    composerSel.replaceChildren(opt("", t("All composers")), ...cs.map((c) => opt(c.composer, `${name(c.composer)} (${c.count})`)));
    composerSel.value = composer;
    composerSel.hidden = cs.length < 2;
    const cols = collections(pieces, composer || undefined);
    collectionSel.replaceChildren(opt("", t("All collections")), ...cols.map((c) => opt(c.collection, `${c.collection} (${c.count})`)));
    collectionSel.value = collection;
    // one collection that is all the pieces shown is no choice
    const shown = composer ? pieces.filter((p) => p.composer === composer).length : pieces.length;
    collectionSel.hidden = cols.length === 0 || (cols.length === 1 && cols[0].count === shown);
  };

  let drawn = "";
  let hits: number | null = null;
  function draw() {
    if (!known) {
      hits = null;
      return;
    }
    const pieces = known;
    const id = (list: string[]) => list.map((x) => pieces.find((p) => p.id === x)).filter((p): p is Piece => !!p);
    // the card: the piece opened last
    const last = words.length ? undefined : id(recent)[0];
    if (last && card.getAttribute("data-piece") !== last.id) {
      card.setAttribute("data-piece", last.id);
      card.replaceChildren(h("button", { type: "button", "data-act": "score-last", onclick: () => { const p = pieces.find((x) => x.id === last.id); if (p) open(p); } },
        h("span", { class: "mu-paper" }, picture(last, false)),
        h("span", { class: "mu-cap" },
          h("span", { class: "mu-cap-txt" }, h("span", { class: "mu-cap-name mu-serif" }, title(last)), h("span", { class: "mu-cap-sub" }, `${t("Played last")} · ${by(last)}`)),
          h("span", { class: "mu-go", "aria-hidden": "true" }, icon("play")))));
    }
    card.hidden = !last;

    filters.hidden = !all;
    favBtn.classList.toggle("on", favOnly);
    favBtn.setAttribute("aria-pressed", String(favOnly));
    let shown = sortPieces(pieces) as Piece[];
    if (all) {
      fillSelects(pieces);
      if (favOnly) shown = id(favs);
      if (composer) shown = shown.filter((p) => p.composer === composer);
      if (collection) shown = shown.filter((p) => p.collection === collection);
    }
    if (words.length) shown = shown.filter((p) => words.every((w) => text(p).includes(w)));
    hits = shown.length;
    const short = !all && !words.length;
    if (short) shown = [...new Set([...id(recent), ...id(favs), ...shown])].slice(0, SHORT);
    moreBtn.hidden = !short || pieces.length <= shown.length;
    moreBtn.textContent = t("All {n} pieces of sheet music", { n: pieces.length });
    status.textContent = shown.length || words.length ? "" : favOnly && !favs.length ? t("No favorites yet. Tap ☆ next to a piece.") : t("No piece matches.");
    status.hidden = !status.textContent;
    const key = shown.map((p) => p.id).join("|");
    if (key !== drawn) {
      drawn = key;
      rows.replaceChildren(...shown.map(row));
    }
  }

  const load = async () => {
    failed = false;
    status.hidden = false;
    status.replaceChildren(h("i", { class: "spinner", "aria-hidden": "true" }), t("Loading the library…"));
    try {
      await readCatalog();
      favs = knownIds(favs, known!);
      recent = knownIds(recent, known!);
    } catch (e) {
      console.error(e);
      failed = true;
      status.replaceChildren(t("The library could not be loaded."), " ", h("button", { type: "button", "data-act": "scores-retry", onclick: () => void load() }, t("Try again")));
    }
    draw();
    d.changed();
  };
  if (known) draw();
  else void load();

  const el = h("section", { class: "mu-group", "data-group": "scores" },
    h("div", { class: "mu-ghead" }, h("h2", {}, t("Sheet music")), fileBtn, file),
    filters, status, rows, moreBtn);
  return {
    card, el,
    filter(q) {
      words = fold(q).split(/\s+/).filter(Boolean);
      draw();
      return failed ? 0 : hits;
    },
    full(on) {
      if (all === on) return;
      all = on;
      draw();
    },
    refresh() {
      if (!known) return;
      favs = knownIds(loadIds(FAVORITES_KEY), known);
      recent = knownIds(loadIds(RECENT_KEY), known);
      draw();
      for (const b of Array.from(rows.querySelectorAll<HTMLElement>("[data-fav]"))) star(b, favs.includes(b.dataset.fav!));
    },
  };
}
