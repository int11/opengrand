// Sheet music (Music tab, 「악보」): open a MusicXML score, see it engraved by Verovio, and have the piano play it from
// this device while the playing measure is marked and kept in view.
//  - files: .musicxml / .xml / .mxl (score/mxl.ts), or the bundled sample (score-samples/, a public-domain piece
//    encoded for this app);
//  - the engine (score/load.ts) is loaded the first time this view opens; the app bundle does not carry it;
//  - sound: score/player.ts sends note on/off and pedals on channel 1 through the connection (as ui/chords.ts); stop,
//    pause and a tab switch silence the piano;
//  - picture: Verovio's timemap gives each measure's and note's time (score/timeline.ts): the playing measure gets a
//    box behind it, sounding notes are coloured, and the view scrolls to keep the measure's system in sight.
// Not on the panel (music.ts does not offer it there): its WebView (Chrome 60-71) cannot run this Verovio build and
// the panel bundle is one inline script without a lazily loaded part.
import { t } from "../../i18n.ts";
import { loadEngine, type Rendered, type ScoreEngine } from "../../score/load.ts";
import { ScoreFileError, readScoreFile, scoreTitle } from "../../score/mxl.ts";
import { ScorePlayer, type PlayerState } from "../../score/player.ts";
import { type Marks, lastAt, smfToEvents, timemapMarks } from "../../score/timeline.ts";
import type { AppContext } from "../context.ts";
import { h } from "../dom.ts";
import { onDispose } from "../scope.ts";
import { icon, iconButton } from "./songctl.ts";

/** The bundled sample (scripts/build.mjs copies score-samples/ next to the app). */
export const SAMPLE_URL = "score-samples/minuet_g.musicxml";

/** The open score, kept across tab switches (the engine is kept by load.ts). */
const open = { xml: "", name: "" };
/** Tests: forget the open score. */
export function _resetScoreForTests(): void {
  open.xml = "";
  open.name = "";
}

/** Verovio's scale for a view `w` CSS px wide: smaller on a phone, larger on a tablet or desktop. */
export function scaleFor(w: number): number {
  return w < 600 ? 34 : w < 1000 ? 40 : 46;
}

export function mmss(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

export interface ScoreSection {
  el: HTMLElement;
  /** the view became visible: load the engine and draw the open score */
  shown(): void;
  /** the view is hidden or the screen goes: stop playing (silences the piano) */
  hidden(): void;
}

export function scoreSection(ctx: AppContext): ScoreSection {
  let engine: ScoreEngine | null = null;
  let marks: Marks | null = null;
  let width = 0;
  let curMeasure = -1;
  const sounding = new Set<Element>();
  let noteIdx = 0; // the next marks.notes entry to apply

  const status = h("p", { class: "muted", id: "score-status" });
  const title = h("div", { class: "score-title", id: "score-title" });
  const pages = h("div", { class: "score-pages", id: "score-pages" });
  const view = h("div", { class: "score-view", id: "score-view", tabindex: "-1" }, pages);
  const timeOut = h("span", { class: "score-time", id: "score-time" }, "0:00 / 0:00");
  const barOut = h("span", { class: "score-bar", id: "score-bar" });

  const player = new ScorePlayer({
    send: (m) => ctx.session()?.sendRaw(m),
    onPos: (ms) => follow(ms),
    onState: (s) => drawState(s),
  });

  const say = (s: string) => (status.textContent = s);

  // ---- transport ----
  const playBtn = iconButton("play", t("Play"), { class: "primary", "data-act": "score-play", onclick: () => toggle() });
  const stopBtn = iconButton("stop", t("Stop"), { "data-act": "score-stop", onclick: () => player.stop() });
  const toggle = () => {
    if (!marks) return;
    if (player.state === "playing") player.pause();
    else {
      if (!ctx.session()) say(t("Not connected: the score plays without sound."));
      player.play();
    }
  };
  function drawState(s: PlayerState) {
    const playing = s === "playing";
    const label = playing ? t("Pause") : t("Play");
    playBtn.replaceChildren(icon(playing ? "pause" : "play"));
    playBtn.title = label;
    playBtn.setAttribute("aria-label", label);
    playBtn.disabled = !marks;
    stopBtn.disabled = s === "stopped";
  }

  // ---- the picture ----
  const byId = (id: string) => pages.querySelector(`[id="${id}"]`);
  const clearMarks = () => {
    pages.querySelectorAll(".score-mark").forEach((r) => r.remove());
    pages.querySelectorAll(".playing").forEach((g) => g.classList.remove("playing"));
    for (const n of sounding) n.classList.remove("sounding");
    sounding.clear();
    curMeasure = -1;
    noteIdx = 0;
  };
  /** A box behind measure `g`, in the SVG's own units (independent of CSS zoom). */
  const markMeasure = (g: SVGGraphicsElement) => {
    g.classList.add("playing");
    if (typeof g.getBBox !== "function") return;
    let b: DOMRect;
    try {
      b = g.getBBox();
    } catch {
      return;
    }
    if (!b.width || !g.parentNode) return;
    const r = document.createElementNS("http://www.w3.org/2000/svg", "rect");
    r.setAttribute("class", "score-mark");
    r.setAttribute("x", String(b.x - 80));
    r.setAttribute("y", String(b.y - 260));
    r.setAttribute("width", String(b.width + 160));
    r.setAttribute("height", String(b.height + 520));
    r.setAttribute("rx", "90");
    g.parentNode.insertBefore(r, g);
  };
  /** Keep the measure's system in the view: when it is outside, scroll it to a fifth from the top. */
  const keepInView = (g: Element) => {
    const sys = g.closest(".system") ?? g;
    const vr = view.getBoundingClientRect();
    const sr = sys.getBoundingClientRect();
    if (!vr.height || !view.clientHeight) return;
    const k = vr.height / view.clientHeight; // rect px per CSS px (the tablet tier zooms the page)
    const top = (sr.top - vr.top) / k, bottom = (sr.bottom - vr.top) / k;
    if (top >= 8 && bottom <= view.clientHeight - 8) return;
    const to = view.scrollTop + top - view.clientHeight / 5;
    if (typeof view.scrollTo === "function") view.scrollTo({ top: Math.max(0, to), behavior: "smooth" });
    else view.scrollTop = Math.max(0, to);
  };
  function follow(ms: number) {
    timeOut.textContent = `${mmss(ms)} / ${mmss(player.duration)}`;
    if (!marks) return;
    const m = lastAt(marks.measures, ms);
    if (m !== curMeasure) {
      pages.querySelectorAll(".score-mark").forEach((r) => r.remove());
      pages.querySelectorAll("g.playing").forEach((g) => g.classList.remove("playing"));
      curMeasure = m;
      barOut.textContent = m >= 0 ? t("Bar {n}", { n: m + 1 }) : "";
      const g = m >= 0 ? byId(marks.measures[m].id) : null;
      if (g) {
        markMeasure(g as SVGGraphicsElement);
        if (player.state === "playing") keepInView(g);
      }
    }
    // sounding notes: forward from where we were; a jump back starts again from the beginning
    const ni = lastAt(marks.notes, ms) + 1;
    if (ni < noteIdx) {
      for (const n of sounding) n.classList.remove("sounding");
      sounding.clear();
      noteIdx = 0;
    }
    if (ni - noteIdx > 400) noteIdx = Math.max(0, ni - 400); // a long jump forward: only the recent past matters
    for (; noteIdx < ni; noteIdx++) {
      const e = marks.notes[noteIdx];
      for (const id of e.off) {
        const n = byId(id);
        if (n) { n.classList.remove("sounding"); sounding.delete(n); }
      }
      for (const id of e.on) {
        const n = byId(id);
        if (n) { n.classList.add("sounding"); sounding.add(n); }
      }
    }
    if (player.state === "stopped") {
      for (const n of sounding) n.classList.remove("sounding");
      sounding.clear();
      noteIdx = 0;
    }
  }

  const drawPages = (svgs: string[]) => {
    clearMarks();
    pages.innerHTML = svgs.join("");
  };
  const measure = () => Math.max(280, Math.floor(view.clientWidth || pages.clientWidth || 800) - 4);

  const show = (r: Rendered) => {
    drawPages(r.pages);
    marks = timemapMarks(r.timemap);
    const events = smfToEvents(r.midi);
    player.load(events, marks.end);
    view.scrollTop = 0;
    follow(0);
    drawState("stopped");
  };

  const render = async () => {
    if (!open.xml) {
      say(t("Open a MusicXML file or the sample."));
      return;
    }
    title.textContent = open.name;
    if (!engine) {
      say(t("Loading the score engine…"));
      try {
        engine = await loadEngine();
      } catch (e) {
        console.error(e);
        say(t("The score engine could not be loaded."));
        return;
      }
    }
    width = measure();
    const r = engine.load(open.xml, { width, scale: scaleFor(width) });
    if (!r) {
      marks = null;
      pages.replaceChildren();
      player.load([], 0);
      drawState("stopped");
      say(t("This score could not be read."));
      return;
    }
    show(r);
    say(ctx.session() ? "" : t("Not connected: the score plays without sound."));
  };

  // a width change (rotation, window size) draws the same score again for the new width; the ids stay
  let relayoutTimer: ReturnType<typeof setTimeout> | null = null;
  const relayout = () => {
    if (!engine || !marks) return;
    const w = measure();
    if (Math.abs(w - width) < 16) return;
    width = w;
    const svgs = engine.layout({ width, scale: scaleFor(width) });
    drawPages(svgs);
    follow(player.position);
  };
  const ro = typeof ResizeObserver === "function"
    ? new ResizeObserver(() => {
        if (relayoutTimer) clearTimeout(relayoutTimer);
        relayoutTimer = setTimeout(() => { relayoutTimer = null; relayout(); }, 200);
      })
    : null;
  ro?.observe(view);

  // ---- opening ----
  const openXml = async (xml: string, name: string) => {
    player.stop();
    open.xml = xml;
    open.name = scoreTitle(xml) || name;
    await render();
  };
  const fileIn = h("input", { type: "file", accept: ".musicxml,.xml,.mxl", id: "score-file", hidden: true }) as HTMLInputElement;
  fileIn.addEventListener("change", async () => {
    const f = fileIn.files?.[0];
    fileIn.value = "";
    if (!f) return;
    try {
      const xml = await readScoreFile(new Uint8Array(await f.arrayBuffer()));
      await openXml(xml, f.name.replace(/\.(musicxml|xml|mxl)$/i, ""));
    } catch (e) {
      say(e instanceof ScoreFileError ? t("This file is not a MusicXML score.") : t("This score could not be read."));
    }
  });
  const openSample = async () => {
    try {
      const res = await fetch(SAMPLE_URL);
      if (!res.ok) throw new Error(String(res.status));
      await openXml(await res.text(), "Minuet in G");
    } catch {
      say(t("The sample could not be loaded."));
    }
  };

  const el = h("section", { class: "card score", id: "score" },
    h("h3", {}, t("Sheet music")),
    h("div", { class: "score-open" },
      h("button", { "data-act": "score-open", onclick: () => fileIn.click() }, t("Open file")),
      h("button", { "data-act": "score-sample", onclick: () => void openSample() }, t("Sample: Minuet in G")),
      fileIn),
    status,
    h("div", { class: "score-transport" }, playBtn, stopBtn, h("div", { class: "score-info" }, title, h("div", { class: "score-pos" }, barOut, timeOut))),
    view,
    h("p", { class: "muted score-credit" }, t("Engraving: Verovio (LGPL-3.0).")));
  drawState("stopped");

  let rendered = false;
  const shown = () => {
    if (rendered && engine) return relayout();
    rendered = true;
    void render();
  };
  const hidden = () => player.stop();
  onDispose(() => {
    player.stop();
    ro?.disconnect();
    if (relayoutTimer) clearTimeout(relayoutTimer);
  });
  return { el, shown, hidden };
}
