// 「Import」 of the Music tab: one sheet for everything that can become a score. Pick a kind, or drop files on the sheet or
// on the Music screen: the extension says which kind takes them.
//   - score files (MusicXML, MXL, MIDI, KSO) are read here, kept and opened;
//   - the other kinds are converters with a screen of their own (IMPORTERS), shown inside this sheet: piano audio
//     (import/audiopanel.ts), PDF and photos of sheet music (import/omrpanel.ts). One more kind is one more entry there.
// What was opened from here stays in 「Sheet music」 (state/importstore.ts, ui/musicimported.ts). When it cannot be kept
// the sheet says why and offers to open it once.
// Not in the panel's bundle: callers sit behind `typeof __NO_SCORE__ === "undefined"`.
import { audioImport } from "../import/audiopanel.ts";
import { sheetImport } from "../import/omrpanel.ts";
import { t } from "../i18n.ts";
import { ScoreFileError, readScoreFile, scoreTitle } from "../score/mxl.ts";
import { type ImportData, importStore } from "../state/importstore.ts";
import type { AppContext } from "./context.ts";
import { h } from "./dom.ts";
import type { ScoreOpen } from "./fullviews.ts";
import { keptOpen } from "./musicimported.ts";
import { songFileScore } from "./recscore.ts";
import { openLayer } from "./scoreview/layers.ts";

type Kept = ImportData["open"];
/** A finished score: keep it and open it. `from`: what its row says it was. */
type Done = (open: Kept, from: string) => void;

export interface Importer {
  id: string;
  title(): string;
  hint: string;
  /** the extensions (lower case) and, for a file without one, the MIME types it takes */
  ext: RegExp;
  mime: RegExp;
  mount(done: Done): { el: HTMLElement; add(files: File[]): void | Promise<void>; dispose(): void };
}

/** Throws an Error with the reason to show: the file was moved, or is in a cloud folder that is offline. */
export const bytesOf = async (f: File): Promise<Uint8Array> => {
  try {
    return new Uint8Array(await f.arrayBuffer());
  } catch {
    throw new Error(t("This file could not be opened."));
  }
};

export const IMPORTERS: Importer[] = [
  {
    id: "audio", title: () => t("Piano audio"), hint: "MP3, M4A, WAV, FLAC, OGG", ext: /^(mp3|m4a|aac|wav|flac|ogg|opus)$/, mime: /^audio\/(?!x?-?midi?)/,
    mount(done) {
      const p = audioImport({ onOpen: (source) => done({ kind: "source", source }, "audio") });
      return { el: p.el, dispose: p.dispose, add: (files) => p.add(files[0]!) };
    },
  },
  {
    id: "sheet", title: () => t("PDF or photo of sheet music"), hint: "PDF, PNG, JPG", ext: /^(pdf|png|jpe?g|webp|bmp)$/, mime: /^(application\/pdf|image\/)/,
    mount(done) {
      const p = sheetImport({ onOpen: (f, bar) => done({ kind: "file", name: f.name, data: f.data, bar }, "PDF") });
      return {
        el: p.el, dispose: p.dispose,
        // several pages dropped at once come in any order: by name, numbers as numbers, as the screen's own field does
        add: async (files) => {
          const pages = [...files].sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
          p.add(await Promise.all(pages.map(async (f) => ({ name: f.name, data: await bytesOf(f) }))));
        },
      };
    },
  },
];

const SCORE_EXT: Record<string, string> = { musicxml: "MusicXML", xml: "MusicXML", mxl: "MusicXML", mid: "MIDI", midi: "MIDI", kso: "KSO" };
const extOf = (name: string) => /\.([^.]+)$/.exec(name)?.[1]!.toLowerCase() ?? "";

/** Who takes a file: "score", one of the importers, or null. */
export function takerOf(f: { name: string; type?: string }): "score" | Importer | null {
  const ext = extOf(f.name);
  if (Object.hasOwn(SCORE_EXT, ext)) return "score";
  return IMPORTERS.find((i) => i.ext.test(ext)) ?? IMPORTERS.find((i) => !!f.type && i.mime.test(f.type)) ?? null;
}

/** A score file checked before it is kept: its title; throws an Error with the reason to show. */
async function titleOf(name: string, data: Uint8Array): Promise<string> {
  const plain = name.replace(/\.[^.]+$/, "");
  if (SCORE_EXT[extOf(name)] === "MusicXML") {
    try {
      return scoreTitle(await readScoreFile(data)) || plain;
    } catch (e) {
      throw e instanceof ScoreFileError ? new Error(e.code === "big" ? t("This score is too large to open.") : t("This file is not a MusicXML score.")) : e;
    }
  }
  const s = songFileScore(name, data);
  if (typeof s === "string") throw new Error(s);
  if (!s.rec.notes.length) throw new Error(t("The file has no notes."));
  return s.title || plain;
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
/** Keep it, unless the very same file is there already; the id it is kept under. */
async function keep(given: Kept, title: string, from: string): Promise<string> {
  const store = importStore();
  const { bar: _once, ...open } = given; // where to start is for this time only
  if (open.kind === "file") {
    for (const i of await store.list()) {
      const old = i.from === from ? (await store.get(i.id))?.data.open : undefined;
      if (old?.kind === "file" && same(old.data, open.data)) return i.id;
    }
  }
  return (await store.add({ title, created: Date.now(), from }, { open })).id;
}

let sheet: { add(files: File[]): void } | null = null;

/** Open the sheet, or hand `files` to the one that is open. */
export function openImport(ctx: AppContext, files: File[] = []): void {
  if (!sheet) sheet = build(ctx);
  if (files.length) sheet.add(files);
}

function build(ctx: AppContext): { add(files: File[]): void } {
  const dlg = h("dialog", { class: "sheet mu-import", id: "import-sheet", "aria-labelledby": "import-title" }) as HTMLDialogElement;
  const status = h("p", { class: "mu-import-status", id: "import-status", role: "status" });
  const body = h("div", {});
  let on: { by: Importer; panel: ReturnType<Importer["mount"]> } | null = null;

  const busy = () => !!body.querySelector("progress");
  // at once, not at the dialog's own `close` event: that comes later, when the score's layer is already over this one
  const gone = () => {
    if (over) return;
    over = true;
    layer.close();
    if (typeof dlg.close === "function" && dlg.open) dlg.close();
    on?.panel.dispose();
    on = null;
    dlg.remove();
    sheet = null;
  };
  // Back closes the sheet, as Escape does; a conversion that has been running for minutes is not thrown away
  let over = false;
  const back = () => {
    if (over) return;
    if (!busy()) return gone();
    status.textContent = t("Still working. Press Cancel to stop it.");
    // not from in here: the layers are being closed down to where the page went back to
    setTimeout(() => { if (!over) layer = openLayer(back); }, 0);
  };
  let layer = openLayer(back);
  /** Keep, then open: the list behind the score is right when the user comes back. */
  const finish = async (open: Kept, title: string, from: string) => {
    const go = (o: ScoreOpen) => {
      gone();
      ctx.views!.openScore(o);
    };
    let id: string;
    try {
      id = await keep(open, title, from);
    } catch (e) {
      status.replaceChildren(`${t("The score cannot be kept here.")} ${(e as Error)?.message || e} `,
        h("button", { type: "button", "data-act": "import-open-anyway", onclick: () => go(open) }, t("Open it once")));
      return;
    }
    // as the list opens it: the same file may be there already under a name the user gave it
    go((await keptOpen(id, open.bar).catch(() => null)) ?? open);
  };
  const done: Done = (open, from) => void finish(open, open.kind === "source" ? open.source.title : open.name.replace(/\.[^.]+$/, ""), from);

  const scoreFiles = async (files: File[]) => {
    const bad: string[] = [];
    const good: { open: Kept; title: string; from: string }[] = [];
    for (const f of files) {
      try {
        const data = await bytesOf(f);
        good.push({ open: { kind: "file", name: f.name, data }, title: await titleOf(f.name, data), from: SCORE_EXT[extOf(f.name)]! });
      } catch (e) {
        bad.push(`${f.name}: ${(e as Error)?.message || e}`);
      }
    }
    if (good.length === 1 && !bad.length) return finish(good[0]!.open, good[0]!.title, good[0]!.from);
    let kept = 0;
    for (const g of good) {
      try {
        await keep(g.open, g.title, g.from);
        kept++;
      } catch (e) {
        bad.push(`${g.title}: ${(e as Error)?.message || e}`);
      }
    }
    status.classList.toggle("ok", !bad.length);
    status.textContent = [kept ? t("{n} scores are now in Sheet music.", { n: kept }) : "", ...bad].filter(Boolean).join("\n");
  };

  const mount = (by: Importer) => {
    if (on?.by === by) return;
    on?.panel.dispose();
    on = { by, panel: by.mount(done) };
    body.replaceChildren(h("button", { type: "button", class: "mu-quiet", "data-act": "import-back", onclick: () => kinds() }, `‹ ${t("Back")}`), on.panel.el);
  };
  const add = (files: File[]) => {
    status.textContent = "";
    status.classList.remove("ok");
    const by = files.map((f) => ({ f, to: takerOf(f) }));
    const scores = by.filter((x) => x.to === "score").map((x) => x.f);
    const none = by.filter((x) => !x.to).map((x) => x.f.name);
    const first = by.find((x) => x.to && x.to !== "score")?.to as Importer | undefined;
    if (first) {
      mount(first);
      void Promise.resolve(on!.panel.add(by.filter((x) => x.to === first).map((x) => x.f))).catch((e) => {
        if (!over) status.textContent = `${files.map((f) => f.name).join(", ")}: ${(e as Error)?.message || e}`;
      });
    }
    if (none.length) status.textContent = t("This kind of file cannot be imported: {name}", { name: none.join(", ") });
    else if (scores.length) void scoreFiles(scores);
  };

  const input = h("input", { type: "file", id: "score-file", multiple: true, hidden: true, accept: Object.keys(SCORE_EXT).map((x) => `.${x}`).join(","), onchange: () => {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (files.length) add(files);
  } }) as HTMLInputElement;
  const kind = (id: string, title: string, hint: string, go: () => void) =>
    h("button", { type: "button", class: "item mu-import-kind", "data-kind": id, onclick: go }, h("b", {}, title), h("span", {}, hint));
  function kinds() {
    on?.panel.dispose();
    on = null;
    status.textContent = "";
    body.replaceChildren(
      h("div", { class: "list" }, kind("score", t("Score file"), "MusicXML, MXL, MIDI, KSO", () => input.click()),
        ...IMPORTERS.map((i) => kind(i.id, i.title(), i.hint, () => mount(i)))),
      h("p", { class: "muted mu-import-drop" }, t("Or drop files here.")));
  }
  kinds();

  // a file dropped anywhere on the sheet, also on a converter's own field: the extension decides, not the place
  const drag = (e: Event) => {
    e.preventDefault();
    dlg.classList.toggle("over", e.type === "dragover");
  };
  dlg.addEventListener("dragover", drag);
  dlg.addEventListener("dragleave", drag);
  dlg.addEventListener("drop", (e) => {
    drag(e);
    e.stopPropagation();
    dlg.querySelectorAll(".over").forEach((x) => x.classList.remove("over"));
    const files = Array.from((e as DragEvent).dataTransfer?.files ?? []);
    if (files.length) add(files);
  }, true);
  // Escape does not throw away a conversion that has been running for minutes; Cancel and Close do
  dlg.addEventListener("cancel", (e) => {
    if (busy()) e.preventDefault();
  });
  dlg.addEventListener("close", gone);
  const show = () => {
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.setAttribute("open", "");
  };
  dlg.append(h("h3", { id: "import-title" }, t("Import")), body, status, input,
    h("button", { type: "button", "data-act": "import-close", onclick: gone }, t("Close")));
  document.body.append(dlg);
  show();
  return { add };
}
