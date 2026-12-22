// The small screen for audio.ts: pick a piano recording -> progress with Cancel -> the notes found -> open as a score.
// One element to put anywhere (a sheet, a section); the caller opens the score. Callers sit
// behind `typeof __NO_SCORE__ === "undefined"` (not in the panel's bundle):
//   const p = audioImport({ onOpen: (source) => ctx.views?.openScore({ kind: "source", source }) });
//   box.append(p.el);   ... p.dispose() when the box goes (stops the work)
// Styles: styles/audio.css.
import { t } from "../i18n.ts";
import { clear, h } from "../ui/dom.ts";
import type { Work } from "../ui/importjobs.ts";
import type { ScoreSource } from "../ui/scorerec.ts";
import { MAX_MINUTES, audioAvailable, audioModel, transcribeAudio, type AudioProgress } from "./audio.ts";

export interface AudioImportDeps {
  onOpen(source: ScoreSource): void;
  /** several files were picked or dropped at once; without it only the first is taken */
  onFiles?(files: File[]): void;
  /** what it is doing, for a line outside of this screen; with it the screen says that it may be closed */
  onWork?(w: Work<ScoreSource>): void;
}
export interface AudioImport {
  el: HTMLElement;
  /** hand a file over from elsewhere (a drop on the window, "open with"); ignored while one is in work */
  add(file: File): void;
  dispose(): void;
}

const ACCEPT = "audio/*,.mp3,.m4a,.aac,.wav,.flac,.ogg,.opus";

function progressText(p: AudioProgress): string {
  if (p.stage === "decode") return t("Reading the audio file…");
  if (p.stage === "model") return t("Loading the transcription model…");
  return t("Listening for notes… {p} %", { p: Math.floor(p.done * 100) });
}

export function audioImport(deps: AudioImportDeps): AudioImport {
  const el = h("div", { class: "audioimp" });
  let stop: AbortController | null = null;
  let gone = false;
  const title = (s: string) => h("h3", { tabindex: "-1" }, s);

  const pick = (message = "", focus = false) => {
    if (!audioAvailable()) {
      el.replaceChildren(title(t("Score from a piano recording")), h("p", { class: "muted" }, t("This browser cannot transcribe audio.")));
      return;
    }
    const take = (list: FileList | null | undefined) => {
      if (!list?.[0]) return;
      if (list.length > 1 && deps.onFiles) deps.onFiles(Array.from(list));
      else void run(list[0]);
    };
    const input = h("input", { type: "file", id: "audio-file", class: "audioimp-input", accept: ACCEPT, multiple: !!deps.onFiles, onchange: () => take(input.files) });
    const drop = h("label", { class: "audioimp-drop", for: "audio-file" }, h("strong", {}, t("Choose an audio file")), h("span", {}, t("or drop it here")));
    const over = (on: boolean) => (e: Event) => {
      e.preventDefault();
      drop.classList.toggle("over", on);
    };
    drop.addEventListener("dragover", over(true));
    drop.addEventListener("dragleave", over(false));
    drop.addEventListener("drop", (e) => {
      over(false)(e);
      take((e as DragEvent).dataTransfer?.files);
    });
    const how = h("p", { class: "muted" });
    el.replaceChildren(
      title(t("Score from a piano recording")),
      input,
      drop,
      h("p", { class: "audioimp-status", role: "status" }, message),
      h("p", { class: "muted" }, t("Solo piano only, up to {n} minutes. Voices and other instruments turn into wrong notes.", { n: MAX_MINUTES })),
      how,
    );
    if (focus) input.focus();
    void audioModel().then((m) => {
      how.textContent =
        m === "transkun" ? t("This takes about as long as the music plays, or a little longer.") : t("The result is a rough draft: expect missing and extra notes, more with a lot of pedal.");
    });
  };

  const run = async (file: File) => {
    if (stop || gone) return;
    const ctl = (stop = new AbortController());
    const bar = h("progress", { max: 1, id: "audio-bar" });
    const text = h("label", { for: "audio-bar", class: "audioimp-lead" }, progressText({ stage: "decode", done: 0 }));
    const cancel = h("button", { type: "button", "data-act": "audio-cancel", onclick: () => ctl.abort() }, t("Cancel"));
    el.replaceChildren(title(file.name), text, bar, ...(deps.onWork ? [h("p", { class: "muted" }, t("You can close this. It goes on, and the score is put in Sheet music."))] : []), cancel);
    cancel.focus();
    const work = (frac?: number) => deps.onWork?.({ state: "run", title: file.name, text: text.textContent!, frac });
    work();
    try {
      const source = await transcribeAudio(file, {
        signal: ctl.signal,
        onProgress: (p) => {
          text.textContent = progressText(p);
          if (p.stage === "listen" || p.stage === "write") bar.value = p.done;
          work(p.stage === "listen" || p.stage === "write" ? p.done : undefined);
        },
      });
      stop = null;
      if (!gone) done(source);
    } catch (e) {
      stop = null;
      if (gone) return;
      const why = ctl.signal.aborted ? "" : e instanceof Error ? e.message : String(e);
      pick(why, true);
      deps.onWork?.(why ? { state: "failed", title: file.name, text: why } : { state: "idle" });
    }
  };

  const done = (source: ScoreSource) => {
    const open = h("button", { type: "button", class: "primary", "data-act": "audio-open", onclick: () => deps.onOpen(source) }, t("View as score"));
    const lead = h("p", { class: "audioimp-lead", role: "status" });
    el.replaceChildren(
      title(source.title),
      lead,
      h("div", { class: "audioimp-act" }, open, h("button", { type: "button", "data-act": "audio-again", onclick: () => pick("", true) }, t("Another file"))),
    );
    lead.textContent = t("{n} notes heard.", { n: source.rec.notes.length }); // after it is in the page, so it is announced
    open.focus();
    deps.onWork?.({ state: "done", title: source.title, result: source });
  };

  pick();
  return {
    el,
    add: (f) => void run(f),
    dispose() {
      gone = true;
      stop?.abort();
      clear(el);
    },
  };
}
