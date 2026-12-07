// The score library browser (score view 「악보」 → 「악보 목록」, ui/screens/score.ts): the pieces of
// score-library/index.json (score/library.ts) in a list with a search box, composer / collection filters, ☆ favorites
// and the recently opened pieces. The list is fetched the first time the browser opens. A tap on a piece hands it to
// the score view, which loads it as it loads a file; once it is shown the piece goes to the front of 「최근」.
// The filters show only when there is something to choose (one composer = no composer filter), so the browser looks
// the same with one piece as with a hundred and fifty; the list scrolls inside its own box.
import { t } from "../i18n.ts";
import {
  FAVORITES_KEY, RECENT_KEY, type LibraryPiece, collections, composers, fetchCatalog, filterPieces, knownIds, licenseLabel, loadIds, pushRecent, saveIds,
  sortPieces, toggleId,
} from "../score/library.ts";
import { h } from "./dom.ts";

/** Strings shown only in states a screen test may not reach (for the translation check). */
export const SCORE_LIB_STRINGS = [
  "Loading the library…", "The library could not be loaded.", "No favorites yet. Tap ☆ next to a piece.", "No pieces opened yet.",
  "No piece matches.", "{n} pieces", "1 piece", "Level {n}", "Opening {title}…", "This piece could not be opened.", "Try again",
];

type Tab = "all" | "fav" | "recent";

export interface ScoreLibraryDeps {
  /** load the piece into the score view; false when it could not be opened */
  open(p: LibraryPiece): Promise<boolean>;
  /** opening is not possible now (recording) */
  blocked(): boolean;
  /** shown / hidden */
  toggled?(on: boolean): void;
}

export interface ScoreLibrary {
  el: HTMLElement;
  readonly isOpen: boolean;
  /** show (fetching the list the first time) / hide */
  toggle(show?: boolean): void;
  /** the piece shown now came from the library: mark it */
  setCurrent(id: string): void;
}

export function scoreLibrary(deps: ScoreLibraryDeps): ScoreLibrary {
  let pieces: LibraryPiece[] | null = null;
  let loading: Promise<void> | null = null;
  let tab: Tab = "all";
  let composer = "";
  let collection = "";
  let favs = loadIds(FAVORITES_KEY);
  let recent = loadIds(RECENT_KEY);
  let current = "";
  let busy = false;

  const status = h("p", { class: "muted", id: "score-lib-status", role: "status" });
  const q = h("input", { type: "search", id: "score-lib-q", placeholder: t("Search title, composer or collection"), "aria-label": t("Search"), autocomplete: "off" }) as HTMLInputElement;
  q.addEventListener("input", () => draw());
  const tabBtn = (id: Tab, label: string) => h("button", { type: "button", "data-tab": id, onclick: () => { tab = id; draw(); } }, label);
  const tabs = h("div", { class: "segmented score-lib-tabs", id: "score-lib-tabs" },
    tabBtn("all", t("All pieces")), tabBtn("fav", `★ ${t("Favorites")}`), tabBtn("recent", t("Recent")));
  const composerSel = h("select", { id: "score-lib-composer", "aria-label": t("Composer") }) as HTMLSelectElement;
  const collectionSel = h("select", { id: "score-lib-collection", "aria-label": t("Collection") }) as HTMLSelectElement;
  composerSel.addEventListener("change", () => { composer = composerSel.value; collection = ""; draw(); });
  collectionSel.addEventListener("change", () => { collection = collectionSel.value; draw(); });
  const filters = h("div", { class: "score-lib-filters" }, composerSel, collectionSel);
  const count = h("p", { class: "muted score-lib-count", id: "score-lib-count" });
  const list = h("div", { class: "list score-lib-list", id: "score-lib-list" });
  const body = h("div", { class: "score-lib-body" }, h("div", { class: "score-lib-head" }, q, tabs), filters, count, list);
  const el = h("div", { class: "score-lib", id: "score-lib", hidden: true }, status, body);

  const opt = (value: string, label: string) => h("option", { value }, label);
  const fillSelects = (all: LibraryPiece[]) => {
    const cs = composers(all);
    composerSel.replaceChildren(opt("", t("All composers")), ...cs.map((c) => opt(c.composer, `${c.composer} (${c.count})`)));
    if (composer && !cs.some((c) => c.composer === composer)) composer = "";
    composerSel.value = composer;
    composerSel.hidden = cs.length < 2;
    const cols = collections(all, composer || undefined);
    collectionSel.replaceChildren(opt("", t("All collections")), ...cols.map((c) => opt(c.collection, `${c.collection} (${c.count})`)));
    if (collection && !cols.some((c) => c.collection === collection)) collection = "";
    collectionSel.value = collection;
    // one collection that is all the pieces shown is no choice
    const shown = composer ? all.filter((p) => p.composer === composer).length : all.length;
    collectionSel.hidden = cols.length === 0 || (cols.length === 1 && cols[0].count === shown);
    filters.hidden = composerSel.hidden && collectionSel.hidden;
  };

  const row = (p: LibraryPiece) => {
    const fav = favs.includes(p.id);
    // a license that asks for credit is named in the row; its full credit line is shown with the score
    const sub = [p.composer, [p.collection, p.number].filter(Boolean).join(" "), p.difficulty ? t("Level {n}", { n: p.difficulty }) : "", licenseLabel(p.license)]
      .filter(Boolean).join(" · ");
    const item = h("button", { type: "button", class: "item score-lib-item", "data-piece": p.id, onclick: () => void pick(p) },
      h("span", { class: "score-lib-title" }, p.title), h("span", { class: "score-lib-sub" }, sub));
    item.classList.toggle("on", p.id === current);
    item.disabled = busy || deps.blocked();
    const star = h("button", { type: "button", class: "star", "data-fav": p.id, title: t("Favorite"), "aria-label": t("Favorite"), "aria-pressed": String(fav), onclick: () => {
      favs = toggleId(favs, p.id);
      saveIds(FAVORITES_KEY, favs);
      draw();
    } }, fav ? "★" : "☆");
    return h("div", { class: "sound-item" }, item, star);
  };

  function draw() {
    for (const b of Array.from(tabs.children) as HTMLElement[]) {
      const on = b.dataset.tab === tab;
      b.classList.toggle("on", on);
      b.setAttribute("aria-pressed", String(on));
    }
    if (!pieces) {
      body.hidden = true;
      return;
    }
    body.hidden = false;
    fillSelects(pieces);
    const f = { query: q.value, composer: composer || undefined, collection: collection || undefined };
    const shown = tab === "all" ? sortPieces(filterPieces(pieces, f)) : filterPieces(pieces, { ...f, ids: tab === "fav" ? favs : recent });
    count.textContent = shown.length === 1 ? t("1 piece") : t("{n} pieces", { n: shown.length });
    const none = tab === "fav" && !favs.length ? t("No favorites yet. Tap ☆ next to a piece.")
      : tab === "recent" && !recent.length ? t("No pieces opened yet.")
        : t("No piece matches.");
    list.replaceChildren(...(shown.length ? shown.map(row) : [h("p", { class: "muted" }, none)]));
  }

  const load = () => {
    loading ??= (async () => {
      status.textContent = t("Loading the library…");
      try {
        pieces = await fetchCatalog((u) => fetch(u));
        favs = knownIds(favs, pieces);
        recent = knownIds(recent, pieces);
        status.textContent = "";
      } catch (e) {
        console.error(e);
        status.replaceChildren(t("The library could not be loaded."), " ",
          h("button", { type: "button", "data-act": "score-lib-retry", onclick: () => { loading = null; void load(); } }, t("Try again")));
      }
      draw();
    })();
    return loading;
  };

  async function pick(p: LibraryPiece) {
    if (busy || deps.blocked()) return;
    busy = true;
    draw();
    status.textContent = t("Opening {title}…", { title: p.title });
    let ok = false;
    try {
      ok = await deps.open(p);
    } catch (e) {
      console.error(e);
    }
    busy = false;
    if (!ok) {
      status.textContent = t("This piece could not be opened.");
      draw();
      return;
    }
    status.textContent = "";
    current = p.id;
    recent = pushRecent(recent, p.id);
    saveIds(RECENT_KEY, recent);
    lib.toggle(false);
  }

  const lib: ScoreLibrary = {
    el,
    get isOpen() { return !el.hidden; },
    toggle(show = el.hidden) {
      el.hidden = !show;
      deps.toggled?.(show);
      if (!show) return;
      draw();
      void load();
    },
    setCurrent(id) {
      current = id;
    },
  };
  return lib;
}
