// 「치던 곡」: the score opened last, as a sheet of paper at the top of the Music tab - a library piece, a recording of
// this app or an imported score (state/lastscore.ts) - and the bar it was left at, where it opens again. Before anything
// was noted there, or when that thing is gone, it is the library piece opened last. Not in the panel's bundle.
import { t } from "../i18n.ts";
import { importStore } from "../state/importstore.ts";
import { type LastScore, loadLast } from "../state/lastscore.ts";
import { recordings } from "../state/recordings.ts";
import type { AppContext } from "./context.ts";
import { h } from "./dom.ts";
import { firstBarsOf } from "./importpictures.ts";
import { importKind, keptOpen } from "./musicimported.ts";
import { drawRecording } from "./musicrecs.ts";
import { onDispose } from "./scope.ts";
import { icon } from "./screens/songctl.ts";
import { loadPrefs } from "./scoreview/prefs.ts";

export interface LastPiece { id: string; title: string; by: string; picture: HTMLElement }
interface Shown extends LastPiece { kind: LastScore["kind"] }

export interface LastCard {
  el: HTMLElement;
  /** something was opened, renamed or deleted, or the library is there now */
  refresh(): void;
  hide(on: boolean): void;
}

/** `piece`: a library piece, or the one opened last when there is no such id; null while there is none. */
export function lastCard(ctx: AppContext, piece: (id?: string) => LastPiece | null): LastCard {
  const el = h("section", { class: "mu-last", hidden: true });
  let there = false, hidden = false;
  let turn = 0;

  const open = async (s: Shown, bar?: number) => {
    if (s.kind === "import") {
      const o = await keptOpen(s.id, bar).catch(() => null);
      return o ? ctx.views!.openScore(o) : refresh();
    }
    ctx.views!.openScore({ kind: s.kind, id: s.id, bar });
  };
  const draw = (s: Shown | null, last: LastScore | null) => {
    there = !!s;
    el.hidden = !there || hidden;
    if (!s) return;
    const at = last && last.kind === s.kind && last.id === s.id ? loadPrefs(last.hash) : null;
    const sub = `${s.by} · ${at?.bar ? t("from bar {n}", { n: at.barName! }) : t("Played last")}`;
    // the same card is not drawn again: its picture would blink
    const key = [s.kind, s.id, s.title, sub, at?.bar, s.picture.dataset.none].join("|");
    if (el.dataset.key === key) return;
    el.dataset.key = key;
    el.dataset.piece = s.id;
    el.replaceChildren(h("button", { type: "button", "data-act": "score-last", onclick: () => void open(s, at?.bar) },
      h("span", { class: "mu-paper" }, s.picture),
      h("span", { class: "mu-cap" },
        h("span", { class: "mu-cap-txt" }, h("span", { class: "mu-cap-name mu-serif" }, s.title), h("span", { class: "mu-cap-sub" }, sub)),
        h("span", { class: "mu-go", "aria-hidden": "true" }, icon("play")))));
  };
  /** The recording or the imported score as it is now. */
  const own = async (l: LastScore): Promise<Shown | null> => {
    if (l.kind === "recording") {
      const r = (await recordings()?.list())?.find((x) => x.id === l.id);
      if (!r) return null;
      const picture = h("span", { class: "mu-inc mu-notes" });
      void drawRecording(picture, r.id);
      return { kind: l.kind, id: r.id, title: r.title, by: t("My recordings"), picture };
    }
    const r = (await importStore().list()).find((x) => x.id === l.id);
    return r ? { kind: "import", id: r.id, title: r.title, by: importKind(r), picture: firstBarsOf(r) ?? h("span", { class: "mu-inc", "data-none": "1" }) } : null;
  };
  function refresh() {
    const me = ++turn;
    const last = loadLast();
    const library = (id?: string) => {
      const p = piece(id);
      draw(p && { ...p, kind: "library" }, last);
    };
    if (!last || last.kind === "library") return library(last?.id);
    void own(last).catch(() => null).then((s) => {
      if (me !== turn) return;
      if (s) draw(s, last);
      else library();
    });
  }
  const store = recordings();
  if (store) onDispose(store.onChange(refresh));
  onDispose(importStore().onChange(refresh));
  return {
    el, refresh,
    hide(on) {
      hidden = on;
      el.hidden = !there || on;
    },
  };
}
