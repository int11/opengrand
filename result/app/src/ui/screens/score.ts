// Sheet music (Music tab, 「악보」): open a MusicXML score, see it engraved by Verovio, and have the piano play it from
// this device while the playing measure is marked and kept in view.
//  - files: .musicxml / .xml / .mxl (score/mxl.ts), or the bundled sample (score-samples/, a public-domain piece
//    encoded for this app);
//  - the engine (score/load.ts) is loaded the first time this view opens; the app bundle does not carry it;
//  - sound: score/player.ts sends note on/off and pedals on channel 1 through the connection (as ui/chords.ts), the
//    messages of one instant in one write (session.sendRawMany); stop, pause, a tab switch and the app going to the
//    background silence the piano;
//  - picture: Verovio's timemap gives each measure's and note's time (score/timeline.ts): the playing measure gets a
//    box behind it, sounding notes are coloured, and the view keeps the measure's system (or page) in sight. Repeats
//    (repeat barlines, endings, D.C. / D.S.) play expanded and each pass marks the drawn bar (timeline.ts drawnId);
//    the bar readout says which pass, and a tapped bar that is played twice starts at its first pass.
// Practice tools (as Kawai's score app, records PiaBookPlayer analysis §2): tempo 0.5-2x, transpose ±12 (Verovio
// re-engraves the score in the new key and its MIDI follows - one source for both), one hand / staff muted, tap a bar
// to start there, A-B repeat over bars, metronome clicks (channel 10 click notes, as the stock shell) with an optional
// one-bar count-in, pedal page turn (score/pageturn.ts), zoom (buttons, pinch) and a paged layout (two pages side by
// side on a wide screen). Tempo, transpose, hands and A-B are kept per score (hash of the file) in this device's storage.
// Not on the panel (music.ts does not offer it there): its WebView (Chrome 60-71) cannot run this Verovio build and
// the panel bundle is one inline script without a lazily loaded part.
import { t } from "../../i18n.ts";
import { loadEngine, type LayoutOptions, type Rendered, type ScoreEngine } from "../../score/load.ts";
import { ScoreFileError, readScoreFile, scoreTitle } from "../../score/mxl.ts";
import { PAGE_TURN_MODES, PageTurner, type PageTurnMode } from "../../score/pageturn.ts";
import { RATE_MAX, RATE_MIN, ScorePlayer, type CountIn, type PlayerState } from "../../score/player.ts";
import {
  type Marks, COUNTIN_KEY, beatQ, clickEvents, clickTimes, lastAt, meterOf, mergeEvents, qToMs, smfStaves, smfToEvents, timemapMarks,
} from "../../score/timeline.ts";
import { fetchPiece, type LibraryPiece } from "../../score/library.ts";
import { readJson, writeJson } from "../../state/settings.ts";
import type { AppContext } from "../context.ts";
import { h } from "../dom.ts";
import { onDispose } from "../scope.ts";
import { scoreLibrary } from "../scorelib.ts";
import { scoreRecorder, takeScoreSource } from "../scorerec.ts";
import { songFileScore } from "../recscore.ts";
import { icon, iconButton } from "./songctl.ts";

/** The bundled sample (scripts/build.mjs copies score-samples/ next to the app). */
export const SAMPLE_URL = "score-samples/minuet_g.musicxml";

/** The open score, kept across tab switches (the engine is kept by load.ts). `attribution` = the library piece's
 *  credit line (its license asks for one), `piece` = its library id. */
const open = { xml: "", name: "", hash: "", attribution: "", piece: "" };
/** Tests: forget the open score. */
export function _resetScoreForTests(): void {
  open.xml = "";
  open.name = "";
  open.hash = "";
  open.attribution = "";
  open.piece = "";
}

/** Verovio's scale for a view `w` CSS px wide: smaller on a phone, growing with the width so a wide screen (a
 *  landscape tablet) is filled with readable notes rather than long thin systems. */
export function scaleFor(w: number): number {
  return w < 600 ? 34 : Math.max(40, Math.min(72, Math.round(w / 20)));
}

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 2.5;

export function mmss(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** FNV-1a of the score text: the key its practice settings are kept under. */
export function scoreHash(xml: string): string {
  let x = 0x811c9dc5;
  for (let i = 0; i < xml.length; i++) {
    x ^= xml.charCodeAt(i);
    x = Math.imul(x, 0x01000193) >>> 0;
  }
  return x.toString(16).padStart(8, "0");
}

/** What is kept per score. `mute` = staves left out (0 = top), a / b = bars (0-based). */
export interface ScorePrefs { rate: number; transpose: number; mute: number[]; a: number | null; b: number | null; used?: number }
const PREFS_KEY = "ca79ng.scorePrefs";
const PREFS_MAX = 40;
export const DEFAULT_PREFS: ScorePrefs = { rate: 1, transpose: 0, mute: [], a: null, b: null };

export function loadPrefs(hash: string): ScorePrefs {
  const all = readJson<Record<string, Partial<ScorePrefs>>>(PREFS_KEY, {});
  const p = { ...DEFAULT_PREFS, ...(all[hash] ?? {}) };
  const num = (v: unknown, d: number) => (typeof v === "number" && isFinite(v) ? v : d);
  const bar = (v: unknown) => (typeof v === "number" && v >= 0 && Number.isInteger(v) ? v : null);
  return {
    rate: Math.max(RATE_MIN, Math.min(RATE_MAX, num(p.rate, 1))),
    transpose: Math.max(-12, Math.min(12, Math.round(num(p.transpose, 0)))),
    mute: Array.isArray(p.mute) ? p.mute.filter((x) => Number.isInteger(x) && x >= 0 && x < 64) : [],
    a: bar(p.a),
    b: bar(p.b),
  };
}

export function savePrefs(hash: string, p: ScorePrefs): void {
  if (!hash) return;
  const all = readJson<Record<string, ScorePrefs>>(PREFS_KEY, {});
  all[hash] = { ...p, used: Date.now() };
  const keys = Object.keys(all);
  if (keys.length > PREFS_MAX) {
    keys.sort((x, y) => (all[x].used ?? 0) - (all[y].used ?? 0));
    for (const k of keys.slice(0, keys.length - PREFS_MAX)) delete all[k];
  }
  writeJson(PREFS_KEY, all);
}

/** The view's own settings (all scores): pedal page turn, layout, metronome, count-in, zoom. */
export interface ViewPrefs { pageTurn: PageTurnMode; layout: "scroll" | "pages"; metronome: boolean; countIn: boolean; zoom: number }
const VIEW_KEY = "ca79ng.scoreView";
export function loadViewPrefs(): ViewPrefs {
  const v = readJson<Partial<ViewPrefs>>(VIEW_KEY, {});
  return {
    // on by default as in Kawai's score app: only while a score is shown and not playing
    pageTurn: PAGE_TURN_MODES.includes(v.pageTurn as PageTurnMode) ? (v.pageTurn as PageTurnMode) : "sostenuto",
    layout: v.layout === "pages" ? "pages" : "scroll",
    metronome: v.metronome === true,
    countIn: v.countIn === true,
    zoom: typeof v.zoom === "number" && isFinite(v.zoom) ? Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, v.zoom)) : 1,
  };
}

export interface ScoreSection {
  el: HTMLElement;
  /** the view became visible: load the engine and draw the open score */
  shown(): void;
  /** the view is hidden or the screen goes: stop playing (silences the piano) */
  hidden(): void;
}

const SVGNS = "http://www.w3.org/2000/svg";

export function scoreSection(ctx: AppContext): ScoreSection {
  let engine: ScoreEngine | null = null;
  let marks: Marks | null = null;
  let midi: Uint8Array | null = null;
  let staves = 0;
  let width = 0;
  let curMeasure = -1;
  let visible = false;
  const sounding = new Set<Element>();
  let noteIdx = 0; // the next marks.notes entry to apply
  let measureIdx = new Map<string, number>();
  let prefs: ScorePrefs = { ...DEFAULT_PREFS };
  const view$ = loadViewPrefs();
  let repeat = false;
  let spread = 0; // paged layout: the spread shown

  const status = h("p", { class: "muted", id: "score-status" });
  const title = h("div", { class: "score-title", id: "score-title" });
  const pages = h("div", { class: "score-pages", id: "score-pages" });
  const view = h("div", { class: "score-view", id: "score-view", tabindex: "-1", hidden: true }, pages);
  const timeOut = h("span", { class: "score-time", id: "score-time" }, "0:00 / 0:00");
  const barOut = h("span", { class: "score-bar", id: "score-bar" });

  const session = () => ctx.session();
  const player = new ScorePlayer({
    send: (m) => session()?.sendRaw(m),
    sendMany: (ms) => session()?.sendRawMany(ms),
    onPos: (ms) => follow(ms),
    onState: (s) => drawState(s),
  });

  const say = (s: string) => (status.textContent = s);

  // ---- the library and record → score (ui/scorelib.ts, ui/scorerec.ts) ----
  /** what was open before a recording was shown (its Discard goes back to it) */
  let beforeRec: { xml: string; name: string; attribution: string; piece: string } | null = null;
  let recShown = "";
  const lib = scoreLibrary({
    blocked: () => rec.recording,
    toggled: (on) => press(openBtns[0], on),
    open: async (p: LibraryPiece) => {
      const xml = await fetchPiece(p, (u) => fetch(u));
      await openXml(xml, p.title, { attribution: p.attribution, piece: p.id });
      return open.piece === p.id && !!marks;
    },
  });
  const rec = scoreRecorder({
    ctx,
    defaults: () => {
      if (!open.xml) return null;
      const m = meter();
      return { bpm: marks?.tempo ? marks.tempo * prefs.rate : 100, beats: m.beats, beatType: m.beatType };
    },
    playing: () => player.state === "playing",
    changed: () => {
      const r = rec.recording;
      for (const b of openBtns) b.disabled = r;
      if (r) { lib.toggle(false); turner.cancel(); }
      drawState(player.state);
    },
    show: async (xml, name) => {
      // a recording shown over another recording goes back to the score before both
      if (!beforeRec || open.xml !== recShown) beforeRec = { xml: open.xml, name: open.name, attribution: open.attribution, piece: open.piece };
      recShown = xml;
      await openXml(xml, name);
    },
    showing: (xml) => open.xml === xml,
    discardShown: async () => {
      const b = beforeRec;
      beforeRec = null;
      if (b?.xml) return openXml(b.xml, b.name, { attribution: b.attribution, piece: b.piece });
      player.stop();
      open.xml = open.name = open.hash = open.attribution = open.piece = "";
      marks = null;
      midi = null;
      pages.replaceChildren();
      await render();
    },
  });
  const savePrefsNow = () => savePrefs(open.hash, prefs);
  const saveView = () => writeJson(VIEW_KEY, view$);

  // ---- transport ----
  const playBtn = iconButton("play", t("Play"), { class: "primary", "data-act": "score-play", onclick: () => toggle() });
  const stopBtn = iconButton("stop", t("Stop"), { "data-act": "score-stop", onclick: () => player.stop() });
  const toggle = () => {
    if (!marks || rec.recording) return;
    if (player.state === "playing") player.pause();
    else {
      if (!session()) say(t("Not connected: the score plays without sound."));
      turner.cancel();
      player.play(view$.countIn ? countIn() : null);
    }
  };
  function drawState(s: PlayerState) {
    const playing = s === "playing";
    const label = playing ? t("Pause") : t("Play");
    playBtn.replaceChildren(icon(playing ? "pause" : "play"));
    playBtn.title = label;
    playBtn.setAttribute("aria-label", label);
    playBtn.disabled = !marks || rec.recording;
    stopBtn.disabled = s === "stopped";
    rec.sync();
  }

  // ---- what plays ----
  const meter = () => meterOf(open.xml);
  const buildEvents = () => {
    if (!midi || !marks) return [];
    const notes = smfToEvents(midi, { mute: new Set(prefs.mute) });
    return view$.metronome ? mergeEvents(notes, clickEvents(clickTimes(marks, meter()))) : notes;
  };
  /** One bar of clicks at the start point's tempo and meter. */
  const countIn = (): CountIn | null => {
    if (!marks || !marks.measures.length) return null;
    const m = meter();
    const bq = beatQ(m);
    const at = player.position;
    const mi = Math.max(0, lastAt(marks.measures, at));
    const q = marks.measures[mi].q;
    const beatMs = qToMs(marks.qt, q + bq) - qToMs(marks.qt, q);
    if (!(beatMs > 0)) return null;
    const n = Math.max(1, Math.round((m.beats * 4) / m.beatType / bq));
    const clicks = Array.from({ length: n }, (_, k) => ({ t: k * beatMs, accent: k === 0 }));
    return { ms: n * beatMs, events: clickEvents(clicks, 100, COUNTIN_KEY) };
  };
  const loopRange = (): { a: number; b: number } | null => {
    if (!repeat || !marks || prefs.a === null) return null;
    const ms = marks.measures;
    const a = prefs.a, b = Math.max(a, prefs.b ?? a);
    if (a >= ms.length) return null;
    return { a: ms[a].t, b: b + 1 < ms.length ? ms[b + 1].t : player.duration };
  };
  const applyLoop = () => {
    player.setLoop(loopRange());
    drawAB();
    drawTools();
  };

  /** The drawn bar number of playing-order measure `i`, and which pass when it is played again (a repeat). */
  const barLabel = (i: number) => {
    const m = marks?.measures[i];
    if (!m) return t("Bar {n}", { n: i + 1 });
    return m.pass > 1 ? t("Bar {n} · pass {p}", { n: m.bar + 1, p: m.pass }) : t("Bar {n}", { n: m.bar + 1 });
  };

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
  const boxBehind = (g: SVGGraphicsElement, cls: string, pad = 0): SVGRectElement | null => {
    if (typeof g.getBBox !== "function") return null;
    let b: DOMRect;
    try {
      b = g.getBBox();
    } catch {
      return null;
    }
    if (!b.width || !g.parentNode) return null;
    const r = document.createElementNS(SVGNS, "rect");
    r.setAttribute("class", cls);
    r.setAttribute("x", String(b.x - 80 + pad));
    r.setAttribute("y", String(b.y - 260));
    r.setAttribute("width", String(b.width + 160 - 2 * pad));
    r.setAttribute("height", String(b.height + 520));
    r.setAttribute("rx", "90");
    g.parentNode.insertBefore(r, g);
    return r;
  };
  const markMeasure = (g: SVGGraphicsElement) => {
    g.classList.add("playing");
    boxBehind(g, "score-mark");
  };
  /** The repeat range: a band behind its bars and an A / B over its ends. */
  const drawAB = () => {
    pages.querySelectorAll(".score-loop, .score-ab-label").forEach((r) => r.remove());
    pages.querySelectorAll("g.in-loop").forEach((g) => g.classList.remove("in-loop"));
    if (!marks || prefs.a === null) return;
    const a = prefs.a, b = prefs.b ?? a;
    const bands = new Map<string, SVGRectElement | null>(); // a range over a repeat plays some bars twice: one band each
    for (let i = a; i <= b && i < marks.measures.length; i++) {
      const g = byId(marks.measures[i].id) as SVGGraphicsElement | null;
      if (!g) continue;
      if (!bands.has(g.id)) {
        g.classList.add("in-loop");
        bands.set(g.id, boxBehind(g, repeat ? "score-loop" : "score-loop off", 80)); // bar to bar: no overlap
      }
      const r = bands.get(g.id)!;
      for (const [which, at] of [["A", a], ["B", b]] as const) {
        if (i !== at || !r) continue;
        if (which === "B" && prefs.b === null) continue;
        const x = Number(r.getAttribute("x")), y = Number(r.getAttribute("y")), w = Number(r.getAttribute("width"));
        const tx = document.createElementNS(SVGNS, "text");
        tx.setAttribute("class", "score-ab-label");
        tx.setAttribute("x", String(which === "A" ? x + 40 : x + w - 300));
        tx.setAttribute("y", String(y + 330));
        tx.setAttribute("font-size", "320");
        tx.textContent = which;
        r.after(tx);
      }
    }
  };
  /** Muted staves drawn faint. Verovio draws each bar's staves in order (0 = top). */
  const drawMuted = () => {
    const mute = new Set(prefs.mute);
    pages.querySelectorAll("g.measure").forEach((m) => {
      let i = 0;
      for (const c of Array.from(m.children)) {
        if (!c.classList.contains("staff")) continue;
        c.classList.toggle("muted", mute.has(i++));
      }
    });
  };

  const k = () => {
    const vr = view.getBoundingClientRect();
    return vr.height && view.clientHeight ? vr.height / view.clientHeight : 1; // rect px per CSS px (the tablet tier zooms)
  };
  // Our own short animation plus a timer that lands on the target anyway: in the desktop app (Electron, 12-06 piano
  // run) a window that is covered gets no animation frames, so `scrollTo({behavior: "smooth"})` never moved and the
  // pedal page turn did nothing. The page must still turn when nobody is looking at it smoothly.
  let scrollAnim = 0;
  let scrollEnd: ReturnType<typeof setTimeout> | null = null;
  const scrollTo = (top: number) => {
    const y = Math.max(0, Math.min(top, view.scrollHeight - view.clientHeight));
    if (scrollAnim) cancelAnimationFrame(scrollAnim);
    scrollAnim = 0;
    if (scrollEnd !== null) clearTimeout(scrollEnd);
    scrollEnd = setTimeout(() => { scrollEnd = null; if (scrollAnim) cancelAnimationFrame(scrollAnim); scrollAnim = 0; view.scrollTop = y; }, 250);
    const from = view.scrollTop, d = y - from;
    if (typeof requestAnimationFrame !== "function" || Math.abs(d) < 2 || document.hidden) { view.scrollTop = y; return; }
    const t0 = performance.now(), dur = 180;
    const step = (now: number) => {
      const p = Math.min(1, (now - t0) / dur);
      view.scrollTop = from + d * (1 - (1 - p) * (1 - p));
      scrollAnim = p < 1 ? requestAnimationFrame(step) : 0;
    };
    scrollAnim = requestAnimationFrame(step);
  };
  /** Top / bottom of `el` in the view's scroll coordinates (CSS px). */
  const span = (el: Element) => {
    const vr = view.getBoundingClientRect(), r = el.getBoundingClientRect(), f = k();
    return { top: (r.top - vr.top) / f + view.scrollTop, bottom: (r.bottom - vr.top) / f + view.scrollTop };
  };

  // paged layout: pages side by side, a spread at a time
  const paged = () => view$.layout === "pages";
  const perSpread = () => (paged() && view.clientWidth >= 900 && view.clientWidth > view.clientHeight ? 2 : 1);
  const pageEls = () => Array.from(pages.children) as HTMLElement[];
  const spreads = () => Math.max(1, Math.ceil(pageEls().length / perSpread()));
  const showSpread = (n: number) => {
    const per = perSpread();
    spread = Math.max(0, Math.min(spreads() - 1, n));
    pageEls().forEach((p, i) => (p.style.display = !paged() || Math.floor(i / per) === spread ? "" : "none"));
    pageOut.textContent = paged() ? `${spread + 1} / ${spreads()}` : "";
  };

  /** Keep the measure in the view: its page's spread, or its system scrolled to a fifth from the top. */
  const keepInView = (g: Element) => {
    if (paged()) {
      const p = pageEls().findIndex((el) => el.contains(g));
      if (p >= 0 && Math.floor(p / perSpread()) !== spread) showSpread(Math.floor(p / perSpread()));
      return;
    }
    const sys = g.closest(".system") ?? g;
    if (!view.clientHeight) return;
    const s = span(sys);
    if (s.top >= view.scrollTop + 8 && s.bottom <= view.scrollTop + view.clientHeight - 8) return;
    scrollTo(s.top - view.clientHeight / 5);
  };

  /** A page turn (pedal or button): the next / previous spread, or a screen of systems. */
  const turnPage = (dir: 1 | -1) => {
    if (!marks) return;
    if (paged()) return showSpread(spread + dir);
    const systems = Array.from(pages.querySelectorAll("g.system")).map(span);
    const top = view.scrollTop, h = view.clientHeight;
    if (dir > 0) {
      // the first system not wholly in view goes to the top
      const s = systems.find((x) => x.bottom > top + h + 2 && x.top > top + 2);
      scrollTo(s ? s.top - 8 : top + h);
    } else {
      // the first system that ends within the screen above this one
      const s = systems.find((x) => x.top >= top - h - 2);
      scrollTo(s && s.top < top - 2 ? s.top - 8 : top - h);
    }
  };
  const turner = new PageTurner({ turn: (d) => turnPage(d) });
  turner.mode = view$.pageTurn;
  const onMidi = (e: Event) => {
    const m = (e as CustomEvent<Uint8Array>).detail;
    // the piano's pedals: read only (never sent back); a press while playing belongs to the music
    turner.feed(m, visible && !!marks && player.state !== "playing" && !rec.recording);
  };
  ctx.midi.addEventListener("midi", onMidi);

  function follow(ms: number) {
    timeOut.textContent = `${mmss(ms)} / ${mmss(player.duration)}`;
    if (!marks) return;
    const m = lastAt(marks.measures, ms);
    if (m !== curMeasure) {
      pages.querySelectorAll(".score-mark").forEach((r) => r.remove());
      pages.querySelectorAll("g.playing").forEach((g) => g.classList.remove("playing"));
      curMeasure = m;
      barOut.textContent = m >= 0 ? barLabel(m) : "";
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
    pages.classList.toggle("paged", paged());
    drawMuted();
    drawAB();
    showSpread(spread);
  };
  const measureW = () => Math.max(280, Math.floor(view.clientWidth || pages.clientWidth || 800) - 4);
  const layoutOpts = (): LayoutOptions => {
    const per = perSpread();
    const pw = per === 2 ? Math.floor((width - 16) / 2) : width;
    const o: LayoutOptions = { width: pw, scale: Math.round(scaleFor(pw) * view$.zoom), transpose: prefs.transpose };
    if (paged()) o.pageHeight = Math.max(240, (view.clientHeight || 600) - 20);
    return o;
  };

  const show = (r: Rendered) => {
    drawPages(r.pages);
    marks = timemapMarks(r.timemap, r.expansion);
    midi = r.midi;
    staves = smfStaves(r.midi);
    measureIdx = new Map();
    // a repeated measure is in marks.measures once per pass: a tap on it means its first pass
    marks.measures.forEach((m, i) => { if (!measureIdx.has(m.id)) measureIdx.set(m.id, i); });
    prefs.mute = prefs.mute.filter((s) => s < staves);
    if (prefs.a !== null && prefs.a >= marks.measures.length) { prefs.a = null; prefs.b = null; }
    if (prefs.b !== null && (prefs.a === null || prefs.b < prefs.a || prefs.b >= marks.measures.length)) prefs.b = null;
    player.load(buildEvents(), marks.end);
    player.setRate(prefs.rate);
    drawMuted();
    applyLoop();
    view.scrollTop = 0;
    showSpread(0);
    follow(0);
    drawState("stopped");
  };

  const engineReady = async (): Promise<boolean> => {
    if (engine) return true;
    say(t("Loading the score engine…"));
    try {
      engine = await loadEngine();
      return true;
    } catch (e) {
      console.error(e);
      say(t("The score engine could not be loaded."));
      return false;
    }
  };

  const showEmpty = (yes: boolean) => {
    empty.hidden = !yes;
    view.hidden = yes;
    tools.hidden = yes || !toolsOpen;
    toolsBtn.hidden = yes;
    transport.hidden = yes;
  };

  const render = async () => {
    if (!open.xml) {
      say("");
      showEmpty(true);
      return;
    }
    title.textContent = open.name;
    credit.textContent = open.attribution;
    if (!(await engineReady()) || !engine) return;
    showEmpty(false);
    width = measureW();
    const r = engine.load(open.xml, layoutOpts());
    if (!r) {
      marks = null;
      midi = null;
      pages.replaceChildren();
      player.load([], 0);
      drawState("stopped");
      drawTools();
      say(t("This score could not be read."));
      return;
    }
    show(r);
    drawTools();
    say(session() ? "" : t("Not connected: the score plays without sound."));
  };

  // a width change (rotation, window size), zoom or layout change draws the same score again; the ids stay
  let relayoutTimer: ReturnType<typeof setTimeout> | null = null;
  const relayout = (force = false) => {
    if (!engine || !marks) return;
    const w = measureW();
    if (!force && Math.abs(w - width) < 16) return;
    width = w;
    const svgs = engine.layout(layoutOpts());
    drawPages(svgs);
    curMeasure = -1;
    follow(player.position);
  };
  const ro = typeof ResizeObserver === "function"
    ? new ResizeObserver(() => {
        if (relayoutTimer) clearTimeout(relayoutTimer);
        relayoutTimer = setTimeout(() => { relayoutTimer = null; relayout(); }, 200);
      })
    : null;
  ro?.observe(view);

  /** Transpose: Verovio loads the score again in the new key (sound and picture); the place is kept. */
  const retranspose = () => {
    if (!engine || !open.xml) return;
    const wasPlaying = player.state === "playing";
    const at = player.position;
    const r = engine.load(open.xml, layoutOpts());
    if (!r) return;
    const a = prefs.a, b = prefs.b;
    show(r);
    prefs.a = a;
    prefs.b = b;
    applyLoop();
    if (at > 0) player.seek(at);
    if (wasPlaying) player.play();
  };

  // ---- tapping the score: a bar = the start point, or A / B while repeating ----
  pages.addEventListener("click", (e) => {
    if (!marks || pinching) return;
    const g = (e.target as Element | null)?.closest?.("g.measure");
    const i = g ? measureIdx.get(g.id) : undefined;
    if (i === undefined) return;
    if (repeat) {
      if (prefs.a === null || prefs.b !== null || i < prefs.a) {
        prefs.a = i;
        prefs.b = null;
      } else prefs.b = i;
      savePrefsNow();
      applyLoop();
      if (prefs.b === null) player.seek(marks.measures[i].t);
    } else player.seek(marks.measures[i].t);
  });

  // ---- zoom: buttons and pinch ----
  const setZoom = (z: number) => {
    const v = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(z * 100) / 100));
    if (v === view$.zoom) return;
    view$.zoom = v;
    saveView();
    drawTools();
    relayout(true);
  };
  let pinching = false;
  let pinch0 = 0;
  let pinchRatio = 1;
  const dist = (e: TouchEvent) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
  view.addEventListener("touchstart", (e) => {
    if (e.touches.length !== 2) return;
    pinching = true;
    pinch0 = dist(e) || 1;
    pinchRatio = 1;
  }, { passive: true });
  view.addEventListener("touchmove", (e) => {
    if (!pinching || e.touches.length !== 2) return;
    e.preventDefault();
    pinchRatio = dist(e) / pinch0;
    pages.style.transformOrigin = "50% 0";
    pages.style.transform = `scale(${pinchRatio})`;
  }, { passive: false });
  const pinchEnd = (e: TouchEvent) => {
    if (!pinching || e.touches.length > 0) return;
    pages.style.transform = "";
    const r = pinchRatio;
    setTimeout(() => (pinching = false), 50); // the click that may follow the lift is not a tap on a bar
    if (Math.abs(r - 1) > 0.05) setZoom(view$.zoom * r);
  };
  view.addEventListener("touchend", pinchEnd);
  view.addEventListener("touchcancel", pinchEnd);

  // ---- the practice tools ----
  const tempoIn = h("input", { type: "range", id: "score-tempo", min: String(RATE_MIN), max: String(RATE_MAX), step: "0.05", value: "1", "aria-label": t("Tempo") }) as HTMLInputElement;
  const tempoOut = h("span", { class: "score-val", id: "score-tempo-val" });
  const setRate = (r: number) => {
    prefs.rate = Math.max(RATE_MIN, Math.min(RATE_MAX, Math.round(r * 100) / 100));
    player.setRate(prefs.rate);
    savePrefsNow();
    drawTools();
  };
  tempoIn.addEventListener("input", () => setRate(Number(tempoIn.value)));
  const trOut = h("span", { class: "score-val", id: "score-transpose" });
  const setTranspose = (v: number) => {
    const n = Math.max(-12, Math.min(12, v));
    if (n === prefs.transpose) return;
    prefs.transpose = n;
    savePrefsNow();
    drawTools();
    retranspose();
  };
  const handBox = h("div", { class: "segmented score-hands", id: "score-hands" });
  const setMute = (m: number[]) => {
    prefs.mute = [...new Set(m)].filter((s) => s < staves).sort();
    savePrefsNow();
    player.setEvents(buildEvents(), true);
    drawMuted();
    drawTools();
  };
  const repeatBtn = h("button", { type: "button", "data-act": "score-repeat", onclick: () => { repeat = !repeat; applyLoop(); } }, t("Repeat A-B"));
  const abClear = h("button", { type: "button", "data-act": "score-ab-clear", onclick: () => { prefs.a = null; prefs.b = null; savePrefsNow(); applyLoop(); } }, t("Clear"));
  const abOut = h("span", { class: "muted score-ab", id: "score-ab" });
  const metroBtn = h("button", { type: "button", "data-act": "score-metronome", onclick: () => {
    view$.metronome = !view$.metronome;
    saveView();
    player.setEvents(buildEvents(), false);
    drawTools();
  } }, t("Metronome"));
  const countBtn = h("button", { type: "button", "data-act": "score-countin", onclick: () => { view$.countIn = !view$.countIn; saveView(); drawTools(); } }, t("Count-in"));
  const zoomOut = h("span", { class: "score-val", id: "score-zoom" });
  const layoutBtn = h("button", { type: "button", "data-act": "score-layout", onclick: () => {
    view$.layout = paged() ? "scroll" : "pages";
    saveView();
    spread = 0;
    drawTools();
    relayout(true);
    curMeasure = -1;
    follow(player.position);
  } });
  const pageTurnSel = h("select", { id: "score-pageturn", "aria-label": t("Pedal page turn") },
    h("option", { value: "off" }, t("Off")),
    h("option", { value: "sostenuto" }, t("Middle pedal: once next, twice back")),
    h("option", { value: "soft" }, t("Middle pedal next, left pedal back"))) as HTMLSelectElement;
  pageTurnSel.addEventListener("change", () => {
    view$.pageTurn = pageTurnSel.value as PageTurnMode;
    turner.mode = view$.pageTurn;
    turner.cancel();
    saveView();
  });
  const pageOut = h("span", { class: "score-val", id: "score-page" });
  const pagePrev = h("button", { type: "button", "data-act": "score-page-prev", "aria-label": t("Previous page"), onclick: () => turnPage(-1) }, "‹");
  const pageNext = h("button", { type: "button", "data-act": "score-page-next", "aria-label": t("Next page"), onclick: () => turnPage(1) }, "›");

  const press = (b: HTMLElement, on: boolean) => {
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  };
  function drawTools() {
    tempoIn.value = String(prefs.rate);
    const bpm = marks?.tempo ? ` · ♩=${Math.round(marks.tempo * prefs.rate)}` : "";
    tempoOut.textContent = `×${prefs.rate.toFixed(2)}${bpm}`;
    trOut.textContent = prefs.transpose > 0 ? `+${prefs.transpose}` : String(prefs.transpose);
    // hands: two staves = right / left hand; more = a button per staff (pressed = it plays)
    const mute = new Set(prefs.mute);
    if (staves === 2) {
      const which = mute.has(1) && !mute.has(0) ? "right" : mute.has(0) && !mute.has(1) ? "left" : "both";
      handBox.replaceChildren(...([["both", t("Both hands"), []], ["right", t("Right hand"), [1]], ["left", t("Left hand"), [0]]] as const).map(([id, label, m]) => {
        const b = h("button", { type: "button", "data-hand": id, onclick: () => setMute([...m]) }, label);
        press(b, which === id);
        return b;
      }));
    } else {
      handBox.replaceChildren(...Array.from({ length: staves > 2 ? staves : 0 }, (_, i) => {
        const b = h("button", { type: "button", "data-staff": String(i), onclick: () => setMute(mute.has(i) ? prefs.mute.filter((x) => x !== i) : [...prefs.mute, i]) }, t("Staff {n}", { n: i + 1 }));
        press(b, !mute.has(i));
        return b;
      }));
    }
    handGroup.hidden = staves < 2;
    press(repeatBtn, repeat);
    abClear.toggleAttribute("disabled", prefs.a === null);
    abOut.textContent = prefs.a === null
      ? (repeat ? t("Tap the first bar") : "")
      : prefs.b === null
        ? `A ${barLabel(prefs.a)}${repeat ? ` · ${t("tap the last bar")}` : ""}`
        : `A ${barLabel(prefs.a)} – B ${barLabel(prefs.b)}`;
    press(metroBtn, view$.metronome);
    press(countBtn, view$.countIn);
    zoomOut.textContent = `${Math.round(view$.zoom * 100)}%`;
    layoutBtn.textContent = paged() ? t("Layout: pages") : t("Layout: fit width");
    pageTurnSel.value = view$.pageTurn;
    pageNav.hidden = !paged();
  }
  const group = (label: string, ...kids: (HTMLElement | string)[]) =>
    h("div", { class: "score-group" }, h("span", { class: "score-label" }, label), ...kids);
  const handGroup = group(t("Hands"), handBox);
  const pageNav = h("div", { class: "score-pagenav" }, pagePrev, pageOut, pageNext);
  const tools = h("div", { class: "score-tools", id: "score-tools" },
    group(t("Tempo"), tempoIn, tempoOut, h("button", { type: "button", "data-act": "score-tempo-reset", onclick: () => setRate(1) }, t("Reset"))),
    group(t("Transpose"),
      h("button", { type: "button", "data-act": "score-tr-down", "aria-label": t("Down a semitone"), onclick: () => setTranspose(prefs.transpose - 1) }, "−"),
      trOut,
      h("button", { type: "button", "data-act": "score-tr-up", "aria-label": t("Up a semitone"), onclick: () => setTranspose(prefs.transpose + 1) }, "+"),
      h("button", { type: "button", "data-act": "score-tr-reset", onclick: () => setTranspose(0) }, t("Reset"))),
    handGroup,
    group(t("Repeat"), repeatBtn, abClear, abOut),
    group(t("Metronome"), metroBtn, countBtn),
    group(t("View"),
      h("button", { type: "button", "data-act": "score-zoom-out", "aria-label": t("Smaller"), onclick: () => setZoom(view$.zoom / 1.15) }, "−"),
      zoomOut,
      h("button", { type: "button", "data-act": "score-zoom-in", "aria-label": t("Larger"), onclick: () => setZoom(view$.zoom * 1.15) }, "+"),
      layoutBtn),
    group(t("Pedal page turn"), pageTurnSel));
  // phones: the tools fold away behind one button; wider screens show them
  const wide = () => (window.innerWidth || 800) >= 600;
  let toolsOpen = wide();
  let toolsChosen = false; // the user folded / unfolded them: keep that
  const toolsBtn = iconButton("options", t("Practice tools"), { "data-act": "score-tools", onclick: () => {
    toolsChosen = true;
    toolsOpen = !toolsOpen;
    tools.hidden = !toolsOpen;
    press(toolsBtn, toolsOpen);
  } });
  press(toolsBtn, toolsOpen);
  tools.hidden = true;

  // ---- opening ----
  const openXml = async (xml: string, name: string, from: { attribution?: string; piece?: string } = {}) => {
    player.stop();
    open.xml = xml;
    open.name = scoreTitle(xml) || name;
    open.hash = scoreHash(xml);
    open.attribution = from.attribution ?? "";
    open.piece = from.piece ?? "";
    lib.setCurrent(open.piece);
    prefs = loadPrefs(open.hash);
    repeat = prefs.a !== null;
    spread = 0;
    await render();
  };
  const fileIn = h("input", { type: "file", accept: ".musicxml,.xml,.mxl,.mid,.midi,.kso", id: "score-file", hidden: true }) as HTMLInputElement;
  fileIn.addEventListener("change", async () => {
    const f = fileIn.files?.[0];
    fileIn.value = "";
    if (!f) return;
    // a MIDI file (or a piano song's KSO) is written down as a score (ui/recscore.ts)
    if (/\.(mid|midi|kso)$/i.test(f.name)) {
      const src = songFileScore(f.name, new Uint8Array(await f.arrayBuffer()));
      return typeof src === "string" ? void say(src) : rec.present(src);
    }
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

  const empty = h("div", { class: "score-empty", id: "score-empty" },
    h("div", { class: "score-empty-mark", "aria-hidden": "true" }, "𝄞"),
    h("p", {}, t("Open a MusicXML file or the sample.")),
    h("p", { class: "muted" }, "MusicXML: .musicxml · .xml · .mxl · MIDI: .mid"));
  const transport = h("div", { class: "score-transport" }, playBtn, stopBtn,
    h("div", { class: "score-info" }, title, h("div", { class: "score-pos" }, barOut, timeOut)), pageNav, toolsBtn);

  const libBtn = h("button", { "data-act": "score-library", onclick: () => {
    rec.close();
    lib.toggle();
  } }, t("Library"));
  const openBtns = [
    libBtn,
    h("button", { "data-act": "score-open", onclick: () => fileIn.click() }, t("Open file")),
    h("button", { "data-act": "score-sample", onclick: () => void openSample() }, t("Sample: Minuet in G")),
  ] as HTMLButtonElement[];
  rec.button.addEventListener("click", () => lib.toggle(false));
  const credit = h("p", { class: "muted score-attrib", id: "score-attrib" });

  const el = h("section", { class: "card score", id: "score" },
    h("h3", {}, t("Sheet music")),
    h("div", { class: "score-open" }, ...openBtns, rec.button, fileIn),
    lib.el,
    rec.panel,
    status,
    rec.result,
    empty,
    transport,
    credit,
    tools,
    view,
    h("p", { class: "muted score-credit" }, t("Engraving: Verovio (LGPL-3.0).")));
  drawState("stopped");
  drawTools();
  showEmpty(!open.xml);
  if (open.xml) {
    prefs = loadPrefs(open.hash);
    repeat = prefs.a !== null;
  }

  // the app goes to the background (screen off, another app): pause - timers slow down there and the shell may let
  // the connection go; pause sends every held key off, the pedals up, CC 123 and CC 120
  const onHide = () => {
    if (player.state === "playing" && (typeof document === "undefined" || document.visibilityState === "hidden")) player.pause();
  };
  const onPageHide = () => { if (player.state === "playing") player.pause(); };
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", onPageHide);

  let rendered = false;
  const shown = () => {
    visible = true;
    if (!toolsChosen && toolsOpen !== wide()) {
      toolsOpen = wide();
      press(toolsBtn, toolsOpen);
      if (open.xml && engine) tools.hidden = !toolsOpen;
    }
    const src = takeScoreSource(); // a piano song sent here to be shown as a score (ui/recscore.ts)
    if (src) {
      rendered = true;
      return void rec.present(src);
    }
    if (rendered && engine) return relayout();
    rendered = true;
    void render();
  };
  const hidden = () => {
    visible = false;
    turner.cancel();
    player.stop();
    void rec.finish(); // a recording running when the view goes is written down, not lost
  };
  onDispose(() => {
    visible = false;
    rec.dispose();
    player.stop();
    turner.cancel();
    ro?.disconnect();
    if (relayoutTimer) clearTimeout(relayoutTimer);
    ctx.midi.removeEventListener("midi", onMidi);
    document.removeEventListener("visibilitychange", onHide);
    window.removeEventListener("pagehide", onPageHide);
  });
  return { el, shown, hidden };
}
