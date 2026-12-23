// The small screen for omr.ts: pick a PDF or pictures → put them in order → progress with Cancel → the bars to check →
// open. It is one element to put anywhere (a sheet, a section); the caller opens the score:
//   const p = sheetImport({ onOpen: (f) => ctx.views?.openScore({ kind: "file", name: f.name, data: f.data }) });
//   box.append(p.el);   ... p.dispose() when the box goes (stops a running reader)
// Where no reader can run it says why and what to do instead.
import { addOmrStrings } from "./omr.strings.ts";
import { t } from "../i18n.ts";
import { clear, h } from "../ui/dom.ts";
import type { BarCheck } from "../ui/fullviews.ts";
import type { Work } from "../ui/importjobs.ts";
import { placeText, whyText } from "../ui/scoreview/checkbar.ts";
import { saveBytes } from "../ui/savefile.ts";
import { convertSheet, omrPlace, omrTools, OmrError, SUSPECT, sheetTitle, type OmrErrorCode, type OmrProgress, type OmrTool, type OmrWarning, type SheetFile } from "./omr.ts";

export interface SheetImportDeps {
  /** open the finished score; `bar` (0-based) when one of the bars to check was tapped */
  onOpen(file: ReadSheet, bar?: number): void;
  /** what it is doing, for a line outside of this screen; with it the screen says that it may be closed */
  onWork?(w: Work<ReadSheet>): void;
}
/** The score, with the bars to check against the paper. */
export interface ReadSheet extends SheetFile { check?: BarCheck[] }

export interface SheetImport {
  el: HTMLElement;
  /** hand files over from elsewhere (a drop on the window, "open with") */
  add(files: SheetFile[]): void;
  /** the screen goes: stop a running reader */
  dispose(): void;
}

const ACCEPT = ".pdf,.png,.jpg,.jpeg,.webp,.bmp,application/pdf,image/*";
const AUDIVERIS_URL = "https://github.com/Audiveris/audiveris/releases";
/** How many bars the list names before it says "and more" */
const BARS_MAX = 40;
/** Above this share of doubtful bars the reading is too poor to play from (real PDFs: good ones 0-8 %, poor ones from 16 %). */
const MANY = 0.12;

/** What to type to install homr (uv brings its own Python). */
export function homrSteps(windows: boolean): string[] {
  return [
    windows ? "winget install --id=astral-sh.uv -e" : "curl -LsSf https://astral.sh/uv/install.sh | sh",
    'uv tool install --python 3.12 "homr[cpu]"',
  ];
}

function errorText(code: OmrErrorCode): string {
  switch (code) {
    case "cancelled": return t("Cancelled.");
    case "busy": return t("Another file is still being converted.");
    case "badtype": return t("This file is not a PDF or a picture this app can read.");
    case "toobig": return t("The files are too large (100 MB each, 300 MB together).");
    case "bigpage": return t("The pages of this PDF are far larger than paper, which takes too much memory. Print it to a new PDF in A4 size and choose that.");
    case "badinput": return t("Pick up to 60 files.");
    case "timeout": return t("The reader stopped answering, so it was ended.");
    case "nooutput":
    case "empty": return t("No sheet music was found on the pages. A straight, evenly lit picture of the whole page works best.");
    case "notfound":
    case "unavailable": return t("The reader was not found on this computer.");
    default: return t("The reader failed.");
  }
}

function progressText(p: OmrProgress): string {
  if (p.stage === "download") return t("Downloading the reader's models (first time only)…");
  if (p.stage === "tidy") return t("Checking the bars…");
  if (p.stage === "read" && p.page) return p.pages && p.pages > 1 ? t("Reading page {n} of {m}…", { n: p.page, m: p.pages }) : t("Reading the page…");
  return t("Starting the reader…");
}

/** What was mended or is odd about the whole score, one line each. */
function noteLines(ws: OmrWarning[]): string[] {
  const out: string[] = [];
  const bars = (k: OmrWarning["kind"]) => [...new Set(ws.filter((w) => w.kind === k).map((w) => w.number))].join(", ");
  for (const w of ws) {
    if (w.kind === "time-added") out.push(t("No time signature was read at bar {n}. {s} fits the bars.", { n: w.number ?? 1, s: w.time ?? "" }));
    if (w.kind === "time-changed") out.push(t("The time signature at bar {n} did not fit the bars. Changed to {s}.", { n: w.number ?? 1, s: w.time ?? "" }));
    if (w.kind === "one-staff") out.push(t("Only one staff was found, so both hands are not told apart."));
    if (w.kind === "page") out.push(t("Nothing was read on page {n}. Its bars are missing.", { n: w.page ?? 0 }));
    if (w.kind === "piece") out.push(t("Another piece or movement seems to start at bar {n}.", { n: w.number ?? 1 }));
    if (w.kind === "aside") out.push(t("A small extra staff with another version of a few bars was left out."));
    if (w.kind === "parts") out.push(t("More than one instrument was found."));
  }
  if (bars("triplets")) out.push(t("Read as triplets or other tuplets to fit the bar: {bars}", { bars: bars("triplets") }));
  return out;
}

async function copy(text: string, said: HTMLElement): Promise<void> {
  try {
    await navigator.clipboard.writeText(text);
    said.textContent = t("Copied");
  } catch {
    said.textContent = t("Could not copy");
  }
  setTimeout(() => (said.textContent = ""), 2000);
}

export function sheetImport(deps: SheetImportDeps): SheetImport {
  addOmrStrings();
  const el = h("div", { class: "omr", id: "omr" });
  let files: SheetFile[] = [];
  let tools: OmrTool[] = [];
  let tool = "";
  let stop: AbortController | null = null;
  let gone = false;

  const show = (...c: Parameters<typeof h>[2][]) => {
    clear(el);
    for (const x of c) if (x) el.append(x as Node);
  };
  const lead = (s: string) => h("p", { class: "omr-lead" }, s);

  // ---- nothing can run here ----
  const elsewhere = () => show(
    h("h3", {}, t("Sheet music from a PDF or photo")),
    lead(omrPlace() === "old-desktop" ? t("This version of the desktop app cannot do this yet. Update the app first.") : t("This works in the desktop app only.")),
    h("p", { class: "muted" }, t("Reading notes from a picture takes a separate program and a computer's memory. A browser and a phone app cannot run one.")),
    h("ol", { class: "omr-steps" },
      h("li", {}, t("On your computer, convert the PDF or photos in the OpenGrand desktop app.")),
      h("li", {}, t("Save the result as a file and send it to this device.")),
      h("li", {}, t("Open the file here. MusicXML files (.musicxml, .mxl) open on every device."))));

  // ---- no reader installed ----
  const install = () => {
    const platform = (globalThis as { ca79Desktop?: { platform?: string } }).ca79Desktop?.platform;
    const steps = homrSteps(platform === "win32");
    show(
      h("h3", {}, t("Sheet music from a PDF or photo")),
      lead(t("A free reader has to be installed first.")),
      h("p", { class: "muted" }, t("homr reads PDFs, scans and photos. It needs about 600 MB. Type these two lines into {app}:", { app: platform === "win32" ? "PowerShell" : t("a terminal") })),
      h("ol", { class: "omr-steps" }, ...steps.map((s) => {
        const said = h("span", { class: "omr-said", role: "status" });
        return h("li", {}, h("code", {}, s), h("button", { type: "button", "aria-label": `${t("Copy")}: ${s}`, onclick: () => void copy(s, said) }, t("Copy")), said);
      })),
      h("p", { class: "muted" }, t("Audiveris is the other choice: it has an installer and is faster, but it needs a clean PDF or a sharp, straight scan.") + " ",
        h("a", { href: AUDIVERIS_URL, target: "_blank", rel: "noopener" }, t("Audiveris downloads"))),
      h("button", { type: "button", class: "primary", "data-act": "omr-recheck", onclick: () => void start() }, t("Check again")));
  };

  // ---- pick and order ----
  const said = h("p", { class: "omr-status", role: "status" });
  const take = async (list: FileList | null | undefined) => {
    const add: SheetFile[] = [];
    // a file manager hands several pages over in any order: by name, numbers as numbers
    const sorted = Array.from(list ?? []).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    const bad: string[] = [];
    for (const f of sorted) {
      try {
        add.push({ name: f.name, data: new Uint8Array(await f.arrayBuffer()) });
      } catch {
        bad.push(f.name); // moved, or in a cloud folder that is offline
      }
    }
    if (!(add.length || bad.length) || gone || stop) return;
    files.push(...add);
    pick(bad.length ? `${bad.join(", ")}: ${t("This file could not be opened.")}` : "");
  };
  const pick = (message = "", detail = "") => {
    const input = h("input", { type: "file", id: "omr-file", class: "omr-input", accept: ACCEPT, multiple: true, onchange: (e: Event) => void take((e.target as HTMLInputElement).files) });
    const drop = h("label", { class: files.length ? "omr-drop small" : "omr-drop", for: "omr-file" },
      h("strong", {}, files.length ? t("Add pages") : t("Choose a PDF or photos")),
      files.length ? null : h("span", {}, t("or drop them here")));
    const over = (on: boolean) => (e: Event) => { e.preventDefault(); drop.classList.toggle("over", on); };
    drop.addEventListener("dragover", over(true));
    drop.addEventListener("dragleave", over(false));
    drop.addEventListener("drop", (e) => { over(false)(e); void take((e as DragEvent).dataTransfer?.files); });
    const move = (i: number, by: number) => {
      files.splice(i + by, 0, ...files.splice(i, 1));
      pick();
      el.querySelectorAll<HTMLElement>(".omr-files li")[i + by]?.querySelector<HTMLElement>(by < 0 ? "button:not(:disabled)" : "button:nth-of-type(2):not(:disabled), button:not(:disabled)")?.focus();
    };
    const found = tools.filter((x) => x.found);
    said.textContent = message;
    show(
      h("h3", {}, t("Sheet music from a PDF or photo")),
      input, drop,
      files.length > 1 ? h("p", { class: "muted" }, t("Pages are read from top to bottom.")) : null,
      files.length ? h("ol", { class: "omr-files" }, ...files.map((f, i) => h("li", {},
        h("span", { class: "omr-name" }, f.name),
        files.length > 1 ? h("button", { type: "button", disabled: i === 0, "aria-label": t("Move {name} up", { name: f.name }), onclick: () => move(i, -1) }, "↑") : null,
        files.length > 1 ? h("button", { type: "button", disabled: i === files.length - 1, "aria-label": t("Move {name} down", { name: f.name }), onclick: () => move(i, 1) }, "↓") : null,
        h("button", { type: "button", "aria-label": t("Remove {name}", { name: f.name }), onclick: () => { files.splice(i, 1); pick(); } }, "×")))) : null,
      found.length > 1 ? h("label", { class: "row" }, h("span", {}, t("Reader")),
        h("select", { id: "omr-tool", onchange: (e: Event) => { tool = (e.target as HTMLSelectElement).value; } },
          ...found.map((x) => h("option", { value: x.id, selected: x.id === tool }, x.id === "homr" ? t("homr (scans, photos, PDF)") : t("{name} (clean PDF or sharp scan, faster)", { name: x.name }))))) : null,
      said,
      detail ? h("details", { class: "omr-detail" }, h("summary", {}, t("Details")), h("pre", {}, detail)) : null,
      files.length ? h("button", { type: "button", class: "primary big", "data-act": "omr-read", onclick: () => void read() }, t("Read the score")) : null,
      h("p", { class: "muted" }, t("Clean prints of easy to middling pieces read best. Dense concert pieces and old scans need correcting afterwards.")),
      files.length ? h("p", { class: "muted" }, t("A page takes about half a minute on a fast PC, longer on others. You can keep using the app.")) : null);
  };

  // ---- reading ----
  const read = async () => {
    const ctl = (stop = new AbortController());
    const bar = h("progress", { max: 1, id: "omr-bar" });
    const text = h("label", { for: "omr-bar", class: "omr-lead" }, progressText({ stage: "start" }));
    const cancel = h("button", { type: "button", "data-act": "omr-cancel", onclick: () => { cancel.disabled = true; text.textContent = t("Stopping…"); ctl.abort(); } }, t("Cancel"));
    const name = sheetTitle(files);
    show(h("h3", {}, name), text, bar, deps.onWork ? h("p", { class: "muted" }, t("You can close this. It goes on, and the score is put in Sheet music.")) : null, cancel);
    cancel.focus();
    const work = (frac?: number) => deps.onWork?.({ state: "run", title: name, text: text.textContent!, frac });
    work();
    try {
      const r = await convertSheet(files, {
        tool, signal: ctl.signal,
        onProgress: (p) => {
          if (ctl.signal.aborted) return;
          text.textContent = progressText(p);
          if (p.frac === undefined) bar.removeAttribute("value");
          else bar.value = p.frac;
          work(p.frac);
        },
      });
      stop = null;
      if (!gone) done(r.xml, r.warnings, r.bars);
    } catch (e) {
      stop = null;
      if (gone) return;
      const err = e instanceof OmrError ? e : new OmrError("failed", String(e));
      if (err.code === "notfound") void start();
      else pick(errorText(err.code), err.code === "cancelled" ? "" : err.detail);
      deps.onWork?.(err.code === "cancelled" ? { state: "idle" } : { state: "failed", title: name, text: errorText(err.code) });
    }
  };

  // ---- the result ----
  const done = (xml: string, ws: OmrWarning[], bars: number) => {
    const name = `${sheetTitle(files) || "score"}.musicxml`;
    const seen = new Set<number>();
    const look = ws.filter((w) => w.bar !== undefined && SUSPECT.includes(w.kind) && !seen.has(w.bar) && !!seen.add(w.bar));
    const check = look.map((w): BarCheck => ({ bar: w.bar!, number: w.number ?? w.bar! + 1, why: w.kind as BarCheck["why"], ...(w.page && w.line ? { page: w.page, line: w.line } : {}) }));
    const out: ReadSheet = { name, data: new TextEncoder().encode(xml), ...(check.length ? { check } : {}) };
    const notes = noteLines(ws);
    const state = h("p", { class: "omr-status", role: "status" });
    show(
      h("h3", { tabindex: "-1" }, sheetTitle(files)),
      lead(look.length ? t("{n} bars read. Check {m} of them against the paper.", { n: bars, m: look.length }) : t("{n} bars read. Nothing stood out.", { n: bars })),
      look.length > 3 && look.length > bars * MANY ? h("p", { class: "omr-lead" }, t("That is a lot. Scores with many notes at once, small notes or tuplets read badly. Correct this one before you play from it.")) : null,
      look.length ? h("ul", { class: "omr-bars" }, ...check.slice(0, BARS_MAX).map((w) => h("li", {},
        h("button", { type: "button", "data-bar": w.bar, onclick: () => deps.onOpen(out, w.bar) }, h("b", {}, placeText(w)), h("span", {}, whyText(w.why)))))) : null,
      look.length > BARS_MAX ? h("p", { class: "muted" }, t("and {n} more", { n: look.length - BARS_MAX })) : null,
      notes.length ? h("ul", { class: "omr-notes" }, ...notes.map((s) => h("li", {}, s))) : null,
      h("p", { class: "muted" }, t("Not every mistake is found this way, above all single wrong notes. Play it through once with the paper beside it.")),
      h("div", { class: "omr-act" },
        h("button", { type: "button", class: "primary", "data-act": "omr-open", onclick: () => deps.onOpen(out) }, t("Open the score")),
        h("button", { type: "button", "data-act": "omr-save", onclick: async () => {
          const r = await saveBytes(name, out.data, "application/vnd.recordare.musicxml+xml");
          state.textContent = r.status === "saved" ? "" : r.status === "cancelled" ? t("Cancelled.") : t("Could not save the file.");
        } }, t("Save as a file")),
        h("button", { type: "button", "data-act": "omr-again", onclick: () => { files = []; pick(); } }, t("Another one"))),
      state);
    el.querySelector<HTMLElement>("h3")?.focus();
    deps.onWork?.({ state: "done", title: sheetTitle(files) || "score", result: out });
  };

  async function start(): Promise<void> {
    if (omrPlace() !== "desktop") return elsewhere();
    tools = await omrTools().catch(() => []);
    if (gone) return;
    const found = tools.filter((x) => x.found);
    if (!found.length) return install();
    if (!found.some((x) => x.id === tool)) tool = found[0].id;
    pick();
  }

  void start();
  return {
    el,
    add(f) { if (!stop && !gone) { files.push(...f); if (tools.some((x) => x.found)) pick(); } },
    dispose() { gone = true; stop?.abort(); },
  };
}
