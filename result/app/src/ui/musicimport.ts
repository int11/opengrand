// 「Import」 of the Music tab: one sheet for everything that can become a score. Pick a kind, or drop files on the sheet or
// on the Music screen: the extension says which kind takes them.
//   - score files (MusicXML, MXL, MIDI, KSO) are read here, kept and opened;
//   - the other kinds are converters with a screen of their own (IMPORTERS), shown inside this sheet: piano audio
//     (import/audiopanel.ts), PDF and photos of sheet music (import/omrpanel.ts). One more kind is one more entry there.
// A conversion belongs to the app, not to the sheet: closed meanwhile it goes on, 「Sheet music」 has a line for it
// (ui/importjobs.ts), and its score is kept as soon as it is there. Only Cancel ends it.
// What was opened from here stays in 「Sheet music」 (state/importstore.ts, ui/musicimported.ts). When it cannot be kept
// the sheet says why and offers to open it once.
// Not in the panel's bundle: callers sit behind `typeof __NO_SCORE__ === "undefined"`.
import { audioImport } from "../import/audiopanel.ts";
import { sheetImport } from "../import/omrpanel.ts";
import { t } from "../i18n.ts";
import { ScoreFileError, readScoreFile, scoreTitle } from "../score/mxl.ts";
import { scoreFileProblem } from "./musicimport.strings.ts";
import { type ImportData, importStore } from "../state/importstore.ts";
import type { AppContext } from "./context.ts";
import { h } from "./dom.ts";
import type { ScoreOpen } from "./fullviews.ts";
import { dropJob, putJob, type Work } from "./importjobs.ts";
import { keptOpen } from "./musicimported.ts";
import { songFileScore } from "./recscore.ts";
import { openLayer } from "./scoreview/layers.ts";
import { toast } from "./scoreview/parts.ts";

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
  /** every file is a score of its own, one after the other; else the files of one time are one score's pages */
  single?: boolean;
  /** `done`: open the score. `work`: what it is doing; the finished score comes through it too, to be kept at once.
   *  `files`: its own field got several files */
  mount(done: Done, work: (w: Work<{ open: Kept; from: string }>) => void, files: (f: File[]) => void): { el: HTMLElement; add(files: File[]): void | Promise<void>; dispose(): void };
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
    id: "audio", title: () => t("Piano audio"), hint: "MP3, M4A, WAV, FLAC, OGG", ext: /^(mp3|m4a|aac|wav|flac|ogg|opus)$/, mime: /^audio\/(?!x?-?midi?)/, single: true,
    mount(done, work, files) {
      const p = audioImport({
        onFiles: files,
        onOpen: (source) => done({ kind: "source", source }, "audio"),
        onWork: (w) => work(w.state === "done" ? { ...w, result: { open: { kind: "source", source: w.result }, from: "audio" } } : w),
      });
      return { el: p.el, dispose: p.dispose, add: (files) => p.add(files[0]!) };
    },
  },
  {
    id: "sheet", title: () => t("PDF or photo of sheet music"), hint: "PDF, PNG, JPG", ext: /^(pdf|png|jpe?g|webp|bmp)$/, mime: /^(application\/pdf|image\/)/,
    mount(done, work) {
      const p = sheetImport({
        onOpen: (f, bar) => done({ kind: "file", ...f, bar }, "PDF"),
        onWork: (w) => work(w.state === "done" ? { ...w, result: { open: { kind: "file", ...w.result }, from: "PDF" } } : w),
      });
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
  if (Object.prototype.hasOwnProperty.call(SCORE_EXT, ext)) return "score";
  return IMPORTERS.find((i) => i.ext.test(ext)) ?? IMPORTERS.find((i) => !!f.type && i.mime.test(f.type)) ?? null;
}

/** A score file checked before it is kept: its title; throws an Error with the reason to show. */
async function titleOf(name: string, data: Uint8Array): Promise<string> {
  const plain = name.replace(/\.[^.]+$/, "");
  if (SCORE_EXT[extOf(name)] === "MusicXML") {
    try {
      return scoreTitle(await readScoreFile(data)) || plain;
    } catch (e) {
      throw e instanceof ScoreFileError ? new Error(scoreFileProblem(e)) : e;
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

// ---- the converters at work, whether the sheet is open or not ----
interface Live {
  by: Importer;
  panel: ReturnType<Importer["mount"]>;
  running: boolean;
  /** the finished score, being kept: Open does not keep it again */
  kept: Promise<string> | null;
  /** files whose turn comes after the one at work (`single` ones) */
  next: File[];
  /** more than one was handed over: each result is named */
  many?: boolean;
  /** what could not be converted while the sheet was closed: said when the last one is through */
  bad: string[];
}
const live = new Map<string, Live>();
const plain = (o: Kept) => (o.kind === "source" ? o.source.title : o.name.replace(/\.[^.]+$/, ""));
const names = (l: File[]) => l.map((f) => f.name).join(", ");
const cannotKeep = (e: unknown) => `${t("The score cannot be kept here.")} ${(e as Error)?.message || e} `;

function end(l: Live): void {
  if (live.get(l.by.id) !== l) return;
  live.delete(l.by.id);
  l.next = [];
  l.panel.dispose();
  dropJob(l.by.id);
}

/** The converter `by`: the one at work, or a new one. */
function converter(ctx: AppContext, by: Importer): Live {
  const old = live.get(by.id);
  if (old) return old;
  const { id } = by;
  const shown = () => !!sheet?.shows(l);
  const line = (title: string, text: string, failed: boolean, frac?: number) =>
    putJob({ id, title, text, failed, frac, show: () => openImport(ctx, [], by), stop: () => end(l) });
  /** The next file that waits; false: there is none. */
  const next = (): boolean => {
    const f = l.next.shift();
    if (!f) return false;
    void l.panel.add([f]);
    return true;
  };
  const l: Live = {
    by, running: false, kept: null, next: [], bad: [],
    panel: by.mount((open, from) => void sheet?.finish(l, open, from), (w) => {
      l.running = w.state === "run";
      if (w.state === "run") {
        l.kept = null;
        const more = l.next.length ? ` · ${t("Waiting: {name}", { name: names(l.next) })}` : "";
        return line(w.title, w.text + more, false, w.frac);
      }
      if (w.state === "failed") {
        // its own screen says it, but that is the next one's when there is one
        if (!shown()) l.bad.push(`${w.title}: ${w.text}`);
        else if (l.next.length) sheet!.told(`${w.title}: ${w.text}`, false);
        // after its screen has said what it has to say
        return queueMicrotask(() => {
          if (next()) return;
          l.many = false;
          if (l.bad.length && !shown()) line(w.title, l.bad.length > 1 ? l.bad.join("\n") : w.text, true);
          else dropJob(id);
        });
      }
      if (w.state !== "done") {
        dropJob(id);
        // Cancel ends all of it
        l.many = false;
        const left = l.next.splice(0);
        if (left.length && shown()) sheet!.told(t("Not converted: {name}", { name: names(left) }), false);
        return;
      }
      if (!l.next.length) dropJob(id);
      const { open, from } = w.result;
      const kept = (l.kept = keep(open, plain(open), from));
      const several = l.next.length > 0 || l.many;
      l.many = several;
      kept.then((key) => {
        if (shown()) sheet!.told(several ? t("「{name}」 is now in Sheet music.", { name: plain(open) }) : t("The score is now in Sheet music."), true);
        if (next()) return;
        l.many = false;
        if (shown()) return;
        if (l.bad.length) {
          l.running = false;
          line(plain(open), l.bad.join("\n"), true);
        } else end(l);
        // nothing on the screen is closed for it: a recording may run there
        const free = !document.querySelector("html > .fv");
        toast(t("「{name}」 is now in Sheet music.", { name: plain(open) }), 8000,
          free ? { label: t("Open it"), run: () => void keptOpen(key).then((o) => ctx.views!.openScore(o ?? open), () => ctx.views!.openScore(open)) } : undefined);
      }, (e) => {
        if (l.kept === kept) l.kept = null; // Open tries again
        // the storage is full or missing: the ones after it would be lost as well
        const left = l.next.splice(0);
        const why = [cannotKeep(e).trim(), left.length ? t("Not converted: {name}", { name: names(left) }) : ""].filter(Boolean).join("\n");
        if (!shown()) line(w.title, why, true);
        else if (left.length) sheet!.told(why, false);
      });
    }, (files) => sheet?.add(files)),
  };
  live.set(id, l);
  return l;
}

interface Sheet {
  add(files: File[]): void;
  show(by: Importer): void;
  shows(l: Live): boolean;
  /** a converter's result: a line under what is already said about the files */
  told(text: string, ok: boolean): void;
  finish(l: Live | null, open: Kept, from: string): Promise<void>;
}
let sheet: Sheet | null = null;

/** Open the sheet, or hand `files` to the one that is open; `by`: at that converter. */
export function openImport(ctx: AppContext, files: File[] = [], by?: Importer): void {
  if (!sheet) sheet = build(ctx);
  if (by) sheet.show(by);
  if (files.length) sheet.add(files);
}

function build(ctx: AppContext): Sheet {
  const dlg = h("dialog", { class: "sheet mu-import", id: "import-sheet", "aria-labelledby": "import-title" }) as HTMLDialogElement;
  const status = h("p", { class: "mu-import-status", id: "import-status", role: "status" });
  const title = h("h3", { id: "import-title", tabindex: "-1" }, t("Import"));
  const body = h("div", {});
  let on: Live | null = null;
  const say = (text: string, ok = false) => {
    status.textContent = text;
    status.classList.toggle("ok", ok);
  };
  // which files wait: said until none does
  let waits = "";
  const told = (text: string, ok: boolean) => {
    const before = status.textContent!.split("\n").filter((x) => x && x !== text && (x !== waits || on?.next.length));
    say([...before, text].join("\n"), ok && (!before.length || status.classList.contains("ok")));
  };

  /** The converter's screen goes; what it has at work goes on. */
  const leave = () => {
    const l = on;
    on = null;
    if (l && !l.running) end(l);
  };
  // at once, not at the dialog's own `close` event: that comes later, when the score's layer is already over this one
  let over = false;
  const gone = () => {
    if (over) return;
    over = true;
    layer.close();
    if (typeof dlg.close === "function" && dlg.open) dlg.close();
    sheet = null;
    leave();
    dlg.remove();
  };
  // back closes the sheet, as Escape does
  const layer = openLayer(gone);
  /** Keep, then open: the list behind the score is right when the user comes back. */
  const finish = async (l: Live | null, open: Kept, from: string, title = plain(open)) => {
    const go = (o: ScoreOpen) => {
      gone();
      ctx.views!.openScore(o);
    };
    let id: string;
    try {
      id = await (l?.kept ?? keep(open, title, from));
    } catch (e) {
      status.classList.remove("ok");
      status.replaceChildren(cannotKeep(e), h("button", { type: "button", "data-act": "import-open-anyway", onclick: () => go(open) }, t("Open it once")));
      return;
    }
    // as the list opens it: the same file may be there already under a name the user gave it
    go((await keptOpen(id, open.bar).catch(() => null)) ?? open);
  };

  /** `more`: what is to be said about the other files; then nothing is opened over it. A converter may have said
   *  something meanwhile: that stays, under it */
  const scoreFiles = async (files: File[], more: string[], alone: boolean) => {
    const first = more.join("\n");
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
    if (alone && good.length === 1 && !bad.length) return finish(null, good[0]!.open, good[0]!.from, good[0]!.title);
    let kept = 0;
    for (const g of good) {
      try {
        await keep(g.open, g.title, g.from);
        kept++;
      } catch (e) {
        bad.push(`${g.title}: ${(e as Error)?.message || e}`);
      }
    }
    const ok = !bad.length && !more.length;
    more.unshift(...[kept === 1 ? t("The score is now in Sheet music.") : kept ? t("{n} scores are now in Sheet music.", { n: kept }) : "", ...bad].filter(Boolean));
    const since = status.textContent!.startsWith(first) ? status.textContent!.slice(first.length).trim() : "";
    say([...more, since].filter(Boolean).join("\n"), ok && !since);
  };

  const mount = (by: Importer) => {
    if (on?.by === by) return;
    leave();
    say("");
    on = converter(ctx, by);
    if (!on.running) dropJob(by.id); // a failed one: its screen says why
    body.replaceChildren(h("button", { type: "button", class: "mu-quiet", "data-act": "import-back", onclick: () => kinds() }, `‹ ${t("Back")}`), on.panel.el);
    title.focus();
  };
  const add = (files: File[]) => {
    say("");
    const by = files.map((f) => ({ f, to: takerOf(f) }));
    const scores = by.filter((x) => x.to === "score").map((x) => x.f);
    const none = by.filter((x) => !x.to).map((x) => x.f);
    const more = none.length ? [t("This kind of file cannot be imported: {name}", { name: names(none) })] : [];
    const tell = () => say(more.join("\n"));
    // PDF and photos last: their screen stays, it asks for the order of the pages
    for (const i of IMPORTERS) {
      let mine = by.filter((x) => x.to === i).map((x) => x.f);
      if (!mine.length) continue;
      mount(i);
      const l = on!;
      if (i.single) {
        // one after the other: each is a score of its own
        const wait = l.running ? mine : mine.slice(1);
        mine = l.running ? [] : mine.slice(0, 1);
        l.next.push(...wait);
        if (wait.length) more.push((waits = t("One after the other. Waiting: {name}", { name: names(wait) })));
      } else if (l.running) {
        more.push(t("One at a time. Not taken: {name}", { name: names(mine) }));
        mine = [];
      }
      if (mine.length) void Promise.resolve(l.panel.add(mine)).catch((e) => {
        more.push(`${names(mine)}: ${(e as Error)?.message || e}`);
        if (!over) tell();
      });
    }
    tell();
    if (scores.length) void scoreFiles(scores, more, scores.length === files.length);
  };

  const input = h("input", { type: "file", id: "score-file", multiple: true, hidden: true, accept: Object.keys(SCORE_EXT).map((x) => `.${x}`).join(","), onchange: () => {
    const files = Array.from(input.files ?? []);
    input.value = "";
    if (files.length) add(files);
  } }) as HTMLInputElement;
  const kind = (id: string, title: string, hint: string, go: () => void) =>
    h("button", { type: "button", class: "item mu-import-kind", "data-kind": id, onclick: go }, h("b", {}, title), h("span", {}, live.get(id)?.running ? t("Converting…") : hint));
  function kinds() {
    const from = on?.by.id;
    leave();
    say("");
    body.replaceChildren(
      h("div", { class: "list" }, kind("score", t("Score file"), "MusicXML, MXL, MIDI, KSO", () => input.click()),
        ...IMPORTERS.map((i) => kind(i.id, i.title(), i.hint, () => mount(i)))),
      h("p", { class: "muted mu-import-drop" }, t("Or drop files here.")));
    if (from) body.querySelector<HTMLElement>(`[data-kind="${from}"]`)?.focus();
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
  dlg.addEventListener("close", gone);
  const show = () => {
    if (typeof dlg.showModal === "function") dlg.showModal();
    else dlg.setAttribute("open", "");
  };
  dlg.append(title, body, status, input,
    h("button", { type: "button", "data-act": "import-close", onclick: gone }, t("Close")));
  document.body.append(dlg);
  show();
  return { add, show: mount, shows: (l) => on === l, told, finish };
}
