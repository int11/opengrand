// The Music tab: everything that plays, in one list, and one record button (2026-12: the Recorder tab went into it).
//
//   head      the tab's name, the search over all groups, ● Record
//   card      the piece of sheet music opened last (ui/musicscores.ts)
//   classes   Everything · Sheet music · My recordings · USB · Built-in songs
//   groups    sheet music (ui/musicscores.ts) · this app's recordings (ui/musicrecs.ts) · the piano's ten songs
//             (ui/recsongs.ts) · the USB memory (ui/files.ts) · the panel's built-in songs (ui/builtin.ts)
//   dock      the player bar, at the bottom, once something plays or was chosen: the piano's (piano songs and USB
//             files, ui/recorder.ts) or the panel's (built-in songs)
//
// Where there is a full score view (ctx.views) sheet music, app recordings and "View as score" open in it, and ● Record
// opens its recording view; recording into the piano's own memory stays next to the piano's songs. The panel has no
// score view: no sheet music, no app recordings, and ● Record is the piano's recorder (standby, first free song).
// The built-in songs play only on the panel, so elsewhere they are in their own class only and not in Everything.
import { t } from "../../i18n.ts";
import type { ParamStore } from "../../state/store.ts";
import { builtinPane } from "../builtin.ts";
import type { AppContext } from "../context.ts";
import { h } from "../dom.ts";
import { openImport } from "../musicimport.ts";
import { type RecsPane, recsPane } from "../musicrecs.ts";
import { type ScoresPane, scoresPane } from "../musicscores.ts";
import { recorderCore, type RecorderCore } from "../recorder.ts";
import { onDispose } from "../scope.ts";
import { ctxFor } from "./common.ts";
import { icon } from "./songctl.ts";

export {
  _resetMusicForTests, beatTicks, CM_RESULT, CM_SETUP, handParts, handVolumes, metroVolume, relativeSpeed,
  songSelectData, trackArray,
} from "../builtin.ts";
export { MUSIC_MODE } from "./songctl.ts";

declare const __NO_SCORE__: boolean | undefined;

type View = "all" | "scores" | "recs" | "usb" | "builtin";
type Group = "scores" | "recs" | "piano" | "usb" | "builtin";
const VIEW_TEXT: Record<View, string> = { all: "Everything", scores: "Sheet music", recs: "My recordings", usb: "USB", builtin: "Built-in songs" };

/** toggleAttribute, which Chrome has from 69 only (the panel's bundle is held to older calls: tests/bundlecore.test.ts). */
const flag = (el: Element, name: string, on: boolean) => (on ? el.setAttribute(name, "") : el.removeAttribute(name));

/** The class and the search words, per context (the tab is rebuilt on every visit and language change). */
const kept = new WeakMap<AppContext, { view: View; q: string }>();

export function musicScreen(store: ParamStore, given?: AppContext): HTMLElement {
  const ctx = ctxFor(store, given);
  const root = h("div", { class: "screen music" });
  const state = kept.get(ctx) ?? { view: "all" as View, q: "" };
  kept.set(ctx, state);

  // ---- the parts ----
  let core: RecorderCore | null = null;
  const scores: ScoresPane | null = typeof __NO_SCORE__ === "undefined" && ctx.views ? scoresPane(ctx, { more: () => pickView("scores"), changed: () => layout() }) : null;
  const recs: RecsPane | null = typeof __NO_SCORE__ === "undefined" && ctx.views ? recsPane(ctx, { changed: () => layout() }) : null;
  const builtin = builtinPane(ctx, {
    running: () => !!core?.running(), quiet: () => core!.quiet(), recording: () => !!core?.recording(),
    changed: () => changed(),
  });
  let hush: AppContext["hush"];
  core = recorderCore(ctx, { root, changed: () => changed(), stopOthers: () => builtin.stopOwn(), needed: () => !!hush && ctx.hush === hush });
  const rec = core;

  // ---- head ----
  const q = h("input", { type: "search", id: "music-q", placeholder: t("Find a piece or composer"), "aria-label": t("Search"), autocomplete: "off", enterkeyhint: "search", value: state.q }) as HTMLInputElement;
  let qTimer: ReturnType<typeof setTimeout> | undefined;
  q.addEventListener("input", () => {
    // the built-in list alone is over a thousand names: one search per pause in the typing
    clearTimeout(qTimer);
    qTimer = setTimeout(() => {
      state.q = q.value;
      search();
    }, 80);
  });
  const recText = h("span", {}, t("Record"));
  const recBtn = h("button", { type: "button", class: "mu-rec", "data-act": "rec", onclick: () => (ctx.views && !rec.recording() ? ctx.views.openRecord() : rec.rec()) },
    h("i", { "aria-hidden": "true" }), recText);
  const head = h("div", { class: "mu-head" }, h("h1", {}, t("Music")),
    h("label", { class: "mu-search" }, icon("search"), q), recBtn);
  const off = h("p", { class: "mu-off", id: "music-off", role: "status" });

  // ---- groups ----
  const pianoRec = ctx.views
    ? h("button", { type: "button", class: "mu-quiet", "data-act": "rec-piano", onclick: () => rec.rec() }, `● ${t("Record into the piano")}`)
    : null;
  // where the songs are kept: said where the app is another device than the piano (words: musicimport.strings.ts)
  const where = (text: string) => (ctx.views ? h("p", { class: "mu-where" }, t(text)) : null);
  const group = (id: Group, title: string, body: HTMLElement, ...extra: (HTMLElement | null)[]) =>
    h("section", { class: "mu-group", "data-group": id }, h("div", { class: "mu-ghead" }, h("h2", {}, t(title)), ...extra), body);
  const none = h("p", { class: "mu-none", id: "music-none", role: "status", hidden: true });
  const groups: Partial<Record<Group, HTMLElement>> = {
    ...(scores ? { scores: scores.el } : {}),
    ...(recs ? { recs: recs.el } : {}),
    piano: group("piano", "Piano songs", rec.songs.pane, pianoRec, where("Kept inside the piano, up to 10 songs")),
    usb: group("usb", "USB memory", rec.usb.el, where("Files on the USB memory in the piano")),
    builtin: group("builtin", "Built-in songs", builtin.el, where("Came with the piano; they cannot be changed")),
  };
  /** Everything shows the built-in songs where they play. */
  const builtinInAll = ctx.panel || !ctx.views;
  const inView = (g: Group): boolean =>
    state.view === "all" ? g !== "builtin" || builtinInAll || !!state.q.trim()
      : state.view === "recs" ? g === "recs" || g === "piano" : g === state.view;

  // ---- classes ----
  const views = (["all", "scores", "recs", "usb", "builtin"] as View[]).filter((v) => v !== "scores" || scores);
  if (!views.includes(state.view)) state.view = "all";
  const chips = h("div", { class: "mu-chips", role: "group", "aria-label": t("Show") }, ...views.map((v) =>
    h("button", { type: "button", "data-view": v, onclick: () => pickView(v) }, t(VIEW_TEXT[v]))));
  function pickView(v: View) {
    // a question about the piano's song does not follow into another class, where it covers the end of the list
    if (v !== state.view) rec.dropAsk();
    state.view = v;
    layout();
    const b = chips.querySelector<HTMLElement>(`[data-view="${v}"]`);
    b?.scrollIntoView?.({ block: "nearest", inline: "nearest" });
    // from the end of a long list: the new one starts at its top
    const top = chips.getBoundingClientRect().top;
    if (top < 0) chips.scrollIntoView?.({ block: "start" });
  }

  // ---- dock: the bar that was used last; nothing there until there is something to play ----
  const dockRec = h("div", { hidden: true }, rec.bar);
  const dockBuiltin = h("div", { hidden: true }, builtin.bar);
  const dock = h("div", { class: "mu-dock", id: "music-dock", hidden: true }, dockRec, dockBuiltin);
  let docked: "" | "rec" | "builtin" = "";
  const showBar = (which: "rec" | "builtin") => {
    docked = which;
    dock.hidden = false;
    dockRec.hidden = which !== "rec";
    dockBuiltin.hidden = which !== "builtin";
  };
  let recLively = false, builtinLively = false;
  root.addEventListener("click", (e) => {
    const b = (e.target as Element | null)?.closest?.('[data-act="song-pick"], [data-act="file-pick"], [data-act="builtin-pick"]');
    if (b) showBar(b.getAttribute("data-act") === "builtin-pick" ? "builtin" : "rec");
  }, true);

  // ---- what the piano and the players say (also every 250 ms from the bar's own timer) ----
  function changed() {
    if (!core || !dock) return;
    const lively = core.lively(), own = builtin.active();
    if (lively && !recLively) showBar("rec");
    else if (own && !builtinLively) showBar("builtin");
    recLively = lively;
    builtinLively = own;
    const st = ctx.session()?.state;
    const offText = st === "ready" ? "" : st === "connecting" || st === "syncing" ? t("Connecting…") : t("Connect to the piano to see its songs and the USB memory.");
    flag(root, "data-off", !!offText);
    if (off.textContent !== offText) off.textContent = offText;
    const on = core.recording();
    if (recBtn.hasAttribute("data-on") !== on) {
      flag(recBtn, "data-on", on);
      recText.textContent = t(on ? "Stop recording" : "Record");
    }
    if (state.q.trim()) {
      // rows that came since the search was typed (a scan, a stick plugged in)
      const a = core.songs.filter(state.q), b = core.usb.shown();
      if (a !== hits.piano || b !== hits.usb) {
        hits.piano = a;
        hits.usb = b;
        layout();
      }
    }
  }

  // ---- search and layout ----
  const hits: Partial<Record<Group, number | null>> = {};
  function search() {
    const text = state.q;
    if (scores) hits.scores = scores.filter(text);
    if (recs) hits.recs = recs.filter(text);
    hits.piano = rec.songs.filter(text);
    hits.usb = rec.usb.filter(text);
    hits.builtin = builtin.filter(text);
    layout();
  }
  function layout() {
    if (!core) return; // a part that is ready at once, while the screen is still being built
    const searching = !!state.q.trim();
    if (searching && scores) hits.scores = scores.filter(state.q); // the list may have come after the words
    if (searching && recs && hits.recs === null) hits.recs = recs.filter(state.q);
    root.setAttribute("data-view", state.view);
    flag(root, "data-search", searching);
    chips.querySelectorAll("button").forEach((b) => b.setAttribute("aria-pressed", String(b.getAttribute("data-view") === state.view)));
    scores?.full(state.view === "scores");
    let any = false;
    for (const [g, el] of Object.entries(groups) as [Group, HTMLElement][]) {
      const show = inView(g) && !(searching && hits[g] === 0);
      if (show) any = true;
      if (el.hidden === show) el.hidden = !show;
    }
    none.hidden = any;
    none.textContent = any ? "" : t("Nothing matches. Try another word.");
    if (scores) cardBox.hidden = state.view !== "all" && state.view !== "scores";
  }
  const cardBox = h("div", { class: "mu-cardbox" }, scores ? scores.card : null);

  // back from a score or recording view: it may have changed the favorites, the last pieces and a piano song (the app's
  // recordings say so themselves)
  if (ctx.views && typeof MutationObserver === "function") {
    const isView = (x: Node) => (x as Element).classList?.contains("fv");
    const back = new MutationObserver((ms) => {
      if (!ms.some((x) => [...x.removedNodes].some(isView)) || [...document.documentElement.children].some(isView)) return;
      scores?.refresh();
      rec.refresh();
      if (state.q) search();
    });
    back.observe(document.documentElement, { childList: true });
    onDispose(() => back.disconnect());
  }

  // a score that plays or a recording that starts there ends what these players have running (never the piano's recording)
  if (typeof __NO_SCORE__ === "undefined" && ctx.views) {
    // Both stay when the tab goes: a score is also opened from a message over another tab, and the piano plays on. They
    // follow the piano until the next Music tab takes over, or the connection they know ends.
    const link = ctx.session();
    const same = () => ctx.session() === link;
    ctx.hush = hush = () => {
      builtin.stopOwn();
      return same() && rec.running() ? rec.quiet() : null;
    };
    ctx.pianoRec = () => (same() && rec.recording() ? { stop: () => rec.stop() } : null);
    // the lists use the whole width of a wide window (styles/musicapp.css); the other tabs keep the page's
    document.body.classList.add("mu-wide");
    onDispose(() => {
      if (ctx.hush === hush) document.body.classList.remove("mu-wide"); // else: the tab was built again before this one went
    });
  }

  // files dropped on the screen (desktop, tablet with a file manager beside it) go to the import sheet
  if (typeof __NO_SCORE__ === "undefined" && ctx.views) {
    const over = (on: boolean) => (e: Event) => {
      const d = (e as DragEvent).dataTransfer;
      if (!d || !Array.from(d.types ?? []).includes("Files")) return;
      e.preventDefault();
      flag(root, "data-drop", on);
      if (e.type === "drop") openImport(ctx, Array.from(d.files));
    };
    root.addEventListener("dragover", over(true));
    root.addEventListener("dragleave", over(false));
    root.addEventListener("drop", over(false));
  }

  root.append(head, off, ...(scores ? [cardBox] : []), chips, none, ...(Object.values(groups) as HTMLElement[]), dock, rec.sheet);
  if (state.q) search();
  else layout();
  changed();
  return root;
}
