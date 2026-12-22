// 「Imported scores」: the scores the user brought in (ui/musicimport.ts), at the head of the Music tab's sheet music
// (ui/musicscores.ts), from the app's own store (state/importstore.ts). There is nothing on the screen until something
// was imported; a storage that fails says why. Not in the panel's bundle.
import { getLang, t } from "../i18n.ts";
import { fold } from "../score/library.ts";
import { type ImportInfo, importStore } from "../state/importstore.ts";
import type { AppContext } from "./context.ts";
import { h } from "./dom.ts";
import type { ScoreOpen } from "./fullviews.ts";
import { keptRows } from "./keptrow.ts";
import { onDispose } from "./scope.ts";

/** In 「Everything」 only the newest ones. */
const SHORT = 3;

/** What is opened, under the name the user gave it. A MusicXML file that names itself keeps its own name inside. */
export function renamed(open: Extract<ScoreOpen, { kind: "file" | "source" }>, title: string): ScoreOpen {
  if (open.kind === "source") return { kind: "source", source: { ...open.source, title } };
  return { ...open, name: title + (/\.[^.]+$/.exec(open.name)?.[0] ?? "") };
}

export interface ImportedPane {
  el: HTMLElement;
  /** only the scores these words (folded) are in; how many */
  filter(words: string[]): number;
  full(on: boolean): void;
}

export function importedPane(ctx: AppContext, d: { more(): void; changed(): void }): ImportedPane {
  const store = importStore();
  let infos: ImportInfo[] = [];
  let words: string[] = [];
  let all = false;
  const status = h("p", { class: "muted mu-status", id: "imports-status", role: "status", hidden: true });
  const rows = h("div", { class: "list mu-list", id: "imports-list" });
  const moreBtn = h("button", { type: "button", class: "mu-more", "data-act": "imports-all", hidden: true, onclick: () => d.more() });
  const title = h("h3", {}, t("Imported scores"));
  const el = h("div", { class: "mu-imported", hidden: true }, title, status, rows, moreBtn);
  const say = (s: string) => {
    status.textContent = s;
    status.hidden = !s;
  };
  const failed = (e: unknown) => {
    say((e as Error)?.message || String(e));
    el.hidden = false;
  };
  const kindOf = (r: ImportInfo) => (r.from === "audio" ? t("Piano audio") : r.from);
  const open = async (r: ImportInfo) => {
    try {
      const got = await store.get(r.id);
      if (!got) return failed(new Error(t("The score is no longer there.")));
      ctx.views!.openScore(renamed(got.data.open, got.info.title));
    } catch (e) {
      failed(e);
    }
  };
  const make = keptRows(rows, "data-import");
  const match = () => infos.filter((r) => words.every((w) => fold(`${r.title} ${kindOf(r)}`).includes(w)));
  const draw = () => {
    const hit = match();
    const shown = all || words.length ? hit : hit.slice(0, SHORT);
    rows.replaceChildren(...shown.map((r) => make({
      id: r.id, title: r.title, acts: ["import-open", "import-more"],
      sub: new Date(r.created).toLocaleDateString(getLang(), { month: "short", day: "numeric" }),
      picture: h("span", { class: "mu-inc mu-kind", "data-none": "1" }, kindOf(r)),
      open: () => void open(r),
      rename: (to) => void store.rename(r.id, to).catch(failed),
      ask: t("Delete the score {name}?", { name: r.title }),
      remove: () => void store.remove(r.id).catch(failed),
    })));
    moreBtn.hidden = shown.length === hit.length;
    moreBtn.textContent = t("All {n} imported scores", { n: hit.length });
    el.hidden = !hit.length && status.hidden;
  };
  const read = async () => {
    try {
      infos = await store.list();
      say("");
    } catch (e) {
      infos = [];
      // a browser without a storage is told about when something is imported, not on every visit
      console.warn("[imports]", e);
    }
    draw();
    d.changed();
  };
  onDispose(store.onChange(() => void read()));
  void read();
  return {
    el,
    filter(w) {
      words = w;
      draw();
      return match().length;
    },
    full(on) {
      if (all === on) return;
      all = on;
      draw();
    },
  };
}
