// The score view: the paper fills the screen, the bars above and below it go away while the score plays (a thin line
// at the bottom shows how far it is) and come back with a tap. The piano is played from this device (score/player.ts)
// and the playing bar is kept where it can be read, clear of the bars.
//  - a tap while it plays, or beside the music when it does not: the bars; on a bar when it does not: go there;
//  - pedals turn the page (score/pageturn.ts) while it does not play; Space, the arrows and Page Up / Down work too;
//  - tempo, transpose, hands and the repeat are kept per score, the rest for all scores (prefs.ts);
//  - 「Correct the score」 (editmode.ts): a tap then selects a note; each correction is drawn at once, in its place;
//  - pause, closing and the app going to the background silence the piano.
import { t } from "../../i18n.ts";
import { FAVORITES_KEY, loadIds, saveIds, toggleId } from "../../score/library.ts";
import type { ScoreDesk } from "../../score/desk.ts";
import { loadEngine, openDesk, type LayoutOptions, type Rendered, type ScorePage } from "../../score/load.ts";
import { PageTurner } from "../../score/pageturn.ts";
import { RATE_MAX, RATE_MIN, ScorePlayer, type CountIn, type PlayerState } from "../../score/player.ts";
import { type Ending, barEndings, lastOf, repeatOf, repeatSpans } from "../../score/repeat.ts";
import {
  type Marks, type Meter, COUNTIN_KEY, barMeters, beatQ, clickEvents, clickTimes, lastAt, meterOf, mergeEvents, qToMs, smfStaves, smfToEvents, timemapMarks,
} from "../../score/timeline.ts";
import { importStore } from "../../state/importstore.ts";
import { type LastScore, saveLast } from "../../state/lastscore.ts";
import type { Corrected } from "../../state/recordings.ts";
import type { AppContext } from "../context.ts";
import { h } from "../dom.ts";
import type { BarCheck } from "../fullviews.ts";
import { checkBar } from "./checkbar.ts";
import { adopt, correctedOf, readAgain } from "./edited.ts";
import { editMode } from "./editmode.ts";
import { exportFile, exportNames, type Written } from "./exports.ts";
import { mountView, openLayer, type Layer, type Mounted } from "./layers.ts";
import { lost, onLost, releaseLater } from "./link.ts";
import { fvIcon, iconBtn, keepAwake, pianoRecords, reducedMotion, setIcon, setText, toast, untilNext } from "./parts.ts";
import { pickBar } from "./pickbar.ts";
import { drawSpeed, handName, handOf, muteFor, practice, speedName, type Hand } from "./practice.ts";
import { DEFAULT_PREFS, ZOOM_MAX, ZOOM_MIN, loadPrefs, loadViewPrefs, mmss, prefsKey, savePrefs, saveViewPrefs, type ScorePrefs, type ViewPrefs } from "./prefs.ts";
import { fitsSpread, layoutFor, sheet } from "./sheet.ts";
import { barLabel, barNames, barStrip, barsLabel } from "./strip.ts";
import { hasTempo, tempoUnit } from "../../score/tempo.ts";
import { copyTitle } from "./names.ts";
import { canSendToPiano, sendToPiano } from "./topiano.ts";

/** What is shown. */
export interface ScoreDoc {
  xml: string;
  title: string;
  composer?: string;
  /** the score as it was before the user corrected it */
  of?: string;
  /** the credit line its license asks for */
  /** the collection a library piece is from and its number there; at the end of the sheet, before the attribution */
  about?: string;
  attribution?: string;
  /** quarters a minute where the file names no tempo, and whether that is only an estimate */
  bpm?: number;
  estimated?: boolean;
  /** library id (the star) */
  piece?: string;
  /** made on this device: it can be exported; `keep` = it is not among the recordings yet: put it there, and its id */
  written?: Written;
  keep?: (corrected?: Corrected) => Promise<string | null>;
  /** whoever opened it takes over at the end what could not be stored of its corrections (record.ts) */
  ownKept?: boolean;
  /** its corrections could not be read: it is shown as it was at first, and not corrected over them. Opens it again */
  unread?: () => void;
  /** start at this drawn bar (0-based) */
  bar?: number;
  /** the bars to look at (a converted PDF or photo) */
  check?: BarCheck[];
  /** what the Music tab's card offers to go on with */
  last?: Omit<LastScore, "hash">;
}

export interface ScoreView {
  readonly root: HTMLElement;
  readonly open: boolean;
  /** what is shown on the way: "Loading…", or why it cannot be shown */
  say(text: string, error?: boolean): void;
  show(doc: ScoreDoc): Promise<void>;
  close(): void;
}

/** ms the bars stay after a tap while the score plays */
export const BARS_MS = 2500;
/** px from the top of the free space to the system the view moves to */
const LEAD = 36;
/** ms a corrected note sounds */
const HEAR_MS = 400;

export function openScoreView(ctx: AppContext, title: string, closed: () => void): ScoreView {
  let engine: ScoreDesk | null = null;
  let score: Rendered | null = null; // what is on the screen
  let doc: ScoreDoc | null = null;
  let hash = "";
  let marks: Marks | null = null;
  let names: string[] = []; // the numbers printed over the drawn bars
  let endings: (Ending | null)[] = []; // the 1st / 2nd ending each drawn bar is under
  let looped: number[] = []; // the places in the playing order the repeat plays
  let meters: Meter[] = []; // the time signature in each drawn bar
  let midi: Uint8Array | null = null;
  let staves = 0;
  let unit = 1; // the note the tempo is counted in
  let from: "mark" | "estimate" | "none" = "mark";
  let prefs: ScorePrefs = { ...DEFAULT_PREFS };
  const view = loadViewPrefs();
  let firstPass = new Map<string, number>(); // drawn bar -> its first place in the playing order
  let cur = -1; // the bar at the playing position (playing order)
  let moved = false; // since it was opened: only then the bar it is left at is a new one
  let page = 0; // page layouts: the first page shown
  let laid: ViewPrefs["layout"] = view.layout, spread = 1; // how the picture on the screen is laid out
  let laidW = 0, laidH = 0;
  let dead = false;
  const session = () => ctx.session();
  const awake = keepAwake();

  const player = new ScorePlayer({
    send: (m) => session()?.sendRaw(m),
    sendMany: (ms) => session()?.sendRawMany(ms),
    onPos: (ms) => follow(ms),
    onState: (s) => drawState(s),
  });

  // ---- the page ----
  const pic = sheet();
  const head = h("h1", { class: "fv-title" });
  const by = h("p", { class: "fv-by" });
  const credit = h("p", { class: "fv-credit" });
  const note = h("p", { class: "fv-note", role: "status" });
  const paperIn = h("div", { class: "fv-sheet" }, head, by, pic.el, credit);
  const paper = h("div", { class: "fv-paper", "data-act": "paper" }, note, paperIn);

  const topTitle = h("strong", { class: "fv-tt" }, title);
  const topBar = h("span", { class: "fv-tb", id: "fv-bar" });
  const star = iconBtn("star", t("Favorite"), "favorite", () => {
    if (!doc?.piece) return;
    saveIds(FAVORITES_KEY, toggleId(loadIds(FAVORITES_KEY), doc.piece));
    drawStar();
  }, { hidden: true });
  const share = iconBtn("share", t("Save or export"), "export", () => menu(), { hidden: true, "aria-haspopup": "true" });
  const fix = iconBtn("pencil", t("Correct the score"), "edit", () => correct(), { hidden: true });
  const menuBox = h("div", { class: "fv-menu", role: "group", "aria-label": t("Save or export"), hidden: true });
  const top = h("div", { class: "fv-top" },
    iconBtn("back", t("Back"), "back", () => me.close()),
    h("div", { class: "fv-names" }, topTitle, topBar), fix, share, star, menuBox);
  const strip = barStrip({
    seek: (i, done) => {
      if (!marks) return;
      if (player.state === "playing" && !done) return setText(topBar, barLabel(marks.measures[i], names));
      player.seek(marks.measures[i]?.t ?? 0);
    },
    loop: (a, b, done, place) => setLoop(a, b, done, place),
  });
  const pill = (act: string, onclick: () => void, ...kids: (Node | string)[]) => h("button", { type: "button", class: "fv-pill", "data-act": act, onclick }, ...kids);
  const handText = h("span");
  const hand = pill("hands", () => {
    const order: Hand[] = ["both", "right", "left"];
    setMute(muteFor(order[(order.indexOf(handOf(prefs.mute)) + 1) % 3]));
  }, fvIcon("hands"), handText);
  const picks = pickBar({
    bars: () => marks?.bars ?? 0,
    names: () => names,
    at: () => marks?.measures[Math.max(0, cur)]?.bar ?? 0,
    barOf: (id) => marks?.measures.find((m) => m.id === id)?.bar ?? -1,
    last: (x, n) => lastOf(marks!.measures, endings, x, n, marks!.bars),
    first: (bar) => pic.setLoop(bar === null ? null : new Set(marks!.measures.filter((m) => m.bar === bar).map((m) => m.id))),
    done: (a, b) => setLoop(a, b, true),
    toggled: (on) => {
      loopBtn.classList.toggle("on", on);
      root.classList.toggle("picking", on);
      if (!on) return void loopBtn.focus({ preventScroll: true });
      player.pause();
      prac.toggle(false);
    },
  });
  const checks = checkBar((bar) => {
    const m = marks?.measures.find((x) => x.bar === bar);
    if (m) player.seek(m.t);
    edit.clear(); // what is selected would be out of sight
    if (m && edit.on) reveal(bar);
  }, () => { pic.setCheck(null); root.classList.remove("checking"); });
  top.append(checks.el);
  const loopBtn = pill("loop", () => {
    if (picks.on) return picks.stop();
    if (prefs.from !== null) return clearLoop();
    picks.start();
  }, fvIcon("repeat"), h("span", {}, t("Repeat bars")));
  const tempoText = h("span");
  const tempoBtn = pill("tempo", () => prac.toggle(), tempoText);
  const pracBtn = pill("practice", () => prac.toggle(), fvIcon("tune"), h("span", {}, t("Practice")));
  pracBtn.setAttribute("aria-label", t("Practice settings"));
  const playBtn = h("button", { type: "button", class: "fv-play", "data-act": "play", onclick: () => playPause() });
  const goBtns = [
    iconBtn("first", t("To the start"), "first", () => player.seek(0)),
    iconBtn("prev", t("Previous bar"), "prev", () => stepBar(-1)),
    iconBtn("next", t("Next bar"), "next", () => stepBar(1)),
  ];
  const edit = editMode({
    pic,
    bars: (l) => barsLabel(l, names),
    draw: (xml) => relay(xml),
    reveal: (i) => reveal(i),
    hear: (keys) => hear(keys),
    pause: () => player.pause(),
    play: () => playPause(),
    changed: () => entry(),
    reload: () => {
      const d = doc!;
      void readAgain(d).then(() => { if (!dead) return me.show(d); }).catch((e) => { if (!dead) say((e as Error).message, true); });
    },
    toggled: (on) => {
      root.classList.toggle("fixing", on);
      if (on) return;
      if (prefs.transpose) void redraw();
      if (!dead) fix.focus({ preventScroll: true });
    },
  });
  const bottom = h("div", { class: "fv-bottom" }, picks.el, edit.el, strip.el,
    h("div", { class: "fv-ctl" },
      h("div", { class: "fv-l" }, hand, loopBtn),
      h("div", { class: "fv-tr" }, goBtns[0], goBtns[1], playBtn, goBtns[2]),
      h("div", { class: "fv-r" }, tempoBtn, pracBtn)));
  const thin = h("i", { class: "fv-thin", "aria-hidden": "true" });
  const edgeL = iconBtn("prev", t("Previous page"), "page-prev", () => turnPage(-1), { hidden: true });
  const edgeR = iconBtn("next", t("Next page"), "page-next", () => turnPage(1), { hidden: true });
  edgeL.classList.add("fv-edge", "l");
  edgeR.classList.add("fv-edge", "r");

  const speed = () => ({ bpm: (marks?.tempo ?? 0) * prefs.rate, rate: prefs.rate, unit, from });
  const prac = practice({
    state: () => ({ ...speed(), transpose: prefs.transpose, mute: prefs.mute, staves, view, spreadFits: fitsSpread(paper.clientWidth, paper.clientHeight) }),
    rate: (v) => {
      prefs.rate = Math.max(RATE_MIN, Math.min(RATE_MAX, v));
      player.setRate(prefs.rate);
      keep();
      drawTimes(true);
      drawControls();
    },
    mute: (list) => setMute(list),
    metronome: (on) => {
      view.metronome = on;
      saveViewPrefs(view);
      if (midi) player.setEvents(events(), false);
    },
    countIn: (on) => { view.countIn = on; saveViewPrefs(view); },
    transpose: (v) => transpose(v),
    pageTurn: (m) => { view.pageTurn = turner.mode = m; saveViewPrefs(view); },
    zoom: (v) => setZoom(v),
    layout: (l) => {
      if (l === view.layout) return;
      view.layout = l;
      saveViewPrefs(view);
      void redraw();
      drawControls();
    },
    toggled: (on) => {
      for (const b of [tempoBtn, pracBtn]) b.setAttribute("aria-expanded", String(on));
      root.classList.toggle("prac-open", on);
      if (on) showBars(true);
      else hideLater();
    },
  });
  const root = h("div", { class: "fv-score loading", role: "dialog", "aria-label": title },
    paper, thin, edgeL, edgeR, top, bottom, prac.el);
  root.dataset.view = "score";

  // ---- the bars ----
  let hideTimer: ReturnType<typeof setTimeout> | null = null;
  const shown = () => !root.classList.contains("bare");
  function showBars(on: boolean) {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
    if (on === shown() || (!on && edit.on)) return;
    if (!on && (top.contains(document.activeElement) || bottom.contains(document.activeElement))) root.focus({ preventScroll: true });
    root.classList.toggle("bare", !on);
    if (!on) closeMenu();
    if (on && player.state === "playing") keepInView(false);
  }
  function hideLater() {
    if (hideTimer) clearTimeout(hideTimer);
    hideTimer = null;
    if (player.state !== "playing" || !shown() || prac.open) return;
    hideTimer = setTimeout(() => showBars(false), BARS_MS);
  }
  for (const b of [top, bottom]) for (const ev of ["pointerdown", "pointermove", "keydown"]) b.addEventListener(ev, hideLater);
  // a mouse near an edge brings them while the score plays
  root.addEventListener("pointermove", (e: PointerEvent) => {
    if (e.pointerType !== "mouse" || player.state !== "playing") return;
    const r = root.getBoundingClientRect();
    if (e.clientY - r.top < 60 || r.bottom - e.clientY < 90) { showBars(true); hideLater(); }
  });

  // ---- playing ----
  const events = () => {
    if (!midi || !marks || !doc) return [];
    const notes = smfToEvents(midi, { mute: new Set(prefs.mute), at: marks.qt });
    return view.metronome ? mergeEvents(notes, clickEvents(clickTimes(marks, meters))) : notes;
  };
  const countIn = (): CountIn | null => {
    if (!view.countIn || !marks || !doc) return null;
    const at = marks.measures[Math.max(0, lastAt(marks.measures, player.position))];
    const m = meters[at?.bar ?? 0] ?? meterOf(doc.xml);
    const bq = beatQ(m);
    const q = at?.q ?? 0;
    const beatMs = qToMs(marks.qt, q + bq) - qToMs(marks.qt, q);
    if (!(beatMs > 0)) return null;
    const n = Math.max(1, Math.round((m.beats * 4) / m.beatType / bq));
    return { ms: n * beatMs, events: clickEvents(Array.from({ length: n }, (_, i) => ({ t: i * beatMs, accent: i === 0 })), 100, COUNTIN_KEY) };
  };
  function playPause() {
    if (player.state === "playing") return player.pause();
    if (!marks) return;
    turner.cancel();
    picks.stop();
    if (pianoRecords(ctx)) return;
    if (lost(ctx)) toast(t("Not connected: the score plays without sound."));
    prac.toggle(false);
    // a piano song or a USB file still playing ends first; a second tap meanwhile takes the play back
    if (waiting) return void (waiting = null);
    const quiet = ctx.hush?.();
    if (!quiet) return player.play(countIn());
    const me1 = (waiting = {});
    void quiet.catch((e) => console.warn("[score]", e)).then((quiet) => {
      if (waiting !== me1) return;
      waiting = null;
      if (quiet === false || dead || !marks || document.hidden || pianoRecords(ctx)) return;
      player.play(countIn());
    });
  }
  let waiting: object | null = null;
  function stepBar(d: -1 | 1) {
    if (!marks) return;
    const l = marks.measures;
    // back within the first moment of a bar goes to the one before, later to its start
    let i = cur + d;
    if (d < 0 && l[cur] && player.position - l[cur].t > 700 * player.rate) i = cur;
    player.seek(l[Math.max(0, Math.min(l.length - 1, i))]?.t ?? 0);
  }
  function setMute(list: number[]) {
    prefs.mute = list;
    keep();
    pic.setMuted(list);
    if (midi) player.setEvents(events(), true);
    drawControls();
  }
  const keep = () => savePrefs(hash, prefs);
  /** Keep the bar it is left at (played to its end: none), for 「from bar n」 on the Music tab's card. */
  function remember(ended = false) {
    if (!(moved || ended) || !marks || dead) return;
    const bar = ended ? 0 : marks.measures[cur]?.bar ?? 0;
    if (bar === (prefs.bar ?? 0)) return;
    prefs.bar = bar || undefined;
    prefs.barName = bar ? String(names[bar] ?? bar + 1) : undefined;
    keep();
  }
  // The repeat is kept as drawn bars; what it plays, colours and says all come from the one answer of repeatOf().
  /** `near`: the place in the playing order it was set at (a passage played twice: the pass being looked at) */
  function applyLoop(near = Math.max(0, cur)) {
    const ms = marks?.measures;
    const l = ms && prefs.from !== null && prefs.to !== null ? repeatOf(ms, endings, prefs.from, prefs.to, near) : null;
    looped = l?.places ?? [];
    player.setLoop(l && repeatSpans(ms!, l.places, player.duration));
    strip.setLoop(l, prefs.from ?? 0, prefs.to ?? 0);
    pic.setLoop(l && new Set(l.places.map((p) => ms![p].id)));
    return l;
  }
  function setLoop(a: number, b: number, done: boolean, near?: number) {
    prefs.from = Math.min(a, b);
    prefs.to = Math.max(a, b);
    if (!done) return strip.setLoop(repeatOf(marks!.measures, endings, a, b, near ?? Math.max(0, cur)), a, b);
    keep();
    const l = applyLoop(near);
    if (l && !l.places.includes(cur)) player.seek(marks!.measures[l.places[0]].t);
    drawControls();
  }
  function clearLoop() {
    prefs.from = prefs.to = null;
    keep();
    applyLoop();
    drawControls();
  }

  // ---- readouts ----
  let shownS = -1;
  function drawTimes(force = false) {
    const ms = player.position / player.rate;
    const s = Math.floor(ms / 1000);
    if (s === shownS && !force) return;
    shownS = s;
    strip.setTimes(mmss(ms), mmss(player.duration / player.rate));
  }
  let drawn: PlayerState = "stopped";
  let swapping = false; // the same score is being loaded again: its stop is not one of the user's
  /** Also called when it plays on after a jump or with other messages: the bars then go in their own time. */
  function drawState(s: PlayerState) {
    if (swapping) return;
    const on = s === "playing", on0 = drawn === "playing";
    drawn = s;
    root.classList.toggle("playing", on);
    edit.playing(on);
    setIcon(playBtn, on ? "pause" : "play", on ? t("Pause") : t("Play"));
    awake.set(on);
    if (on && on0) hideLater();
    else if (on) {
      showBars(false);
      keepInView(true);
    } else showBars(true);
    if (s === "stopped") pic.silence();
    if (!on) remember(s === "stopped");
  }
  function drawStar() {
    star.hidden = !doc?.piece;
    const on = !!doc?.piece && loadIds(FAVORITES_KEY).includes(doc.piece);
    star.setAttribute("aria-pressed", String(on));
  }
  function drawControls() {
    const hx = handOf(prefs.mute);
    hand.hidden = staves !== 2;
    setText(handText, handName(hx));
    hand.classList.toggle("on", hx !== "both");
    const on = prefs.from !== null;
    loopBtn.setAttribute("aria-pressed", String(on));
    drawSpeed(tempoText, speed());
    tempoBtn.setAttribute("aria-label", `${t("Tempo")} ${speedName(speed())}`);
    drawEdges();
    for (const b of [...goBtns, playBtn, loopBtn]) b.disabled = !marks;
    if (prac.open) prac.sync();
  }

  function drawEdges() {
    const paged = laid !== "scroll" && pic.pages.length > spread;
    edgeL.hidden = !paged || page <= 0;
    edgeR.hidden = !paged || page + spread >= pic.pages.length;
  }

  function follow(ms: number) {
    if (!marks || dead) return;
    const i = lastAt(marks.measures, ms + 0.5);
    const m = marks.measures[Math.max(0, i)];
    if (i !== cur) {
      moved ||= cur >= 0;
      cur = Math.max(0, i);
      strip.setPos(cur);
      pic.setBar(m?.id ?? null);
      setText(topBar, barLabel(m, names));
      keepInView(false);
    }
    pic.setSound(ms);
    thin.style.transform = `scaleX(${player.duration ? Math.min(1, ms / player.duration) : 0})`;
    drawTimes();
  }

  // ---- keeping the bar in sight ----
  let anim = 0;
  let animEnd: ReturnType<typeof setTimeout> | null = null;
  const stopScroll = () => {
    if (anim) cancelAnimationFrame(anim);
    if (animEnd) clearTimeout(animEnd);
    anim = 0;
    animEnd = null;
  };
  function scrollTo(y: number, smooth: boolean) {
    stopScroll();
    const from = paper.scrollTop;
    const to = Math.max(0, Math.min(paper.scrollHeight - paper.clientHeight, y));
    if (Math.abs(to - from) < 2) return;
    if (!smooth || document.hidden || reducedMotion()) {
      paper.scrollTop = to;
      return;
    }
    const t0 = performance.now(), D = 260;
    const step = (now: number) => {
      const k = Math.min(1, Math.max(0, (now - t0) / D));
      paper.scrollTop = from + (to - from) * (1 - (1 - k) ** 3);
      anim = k < 1 ? requestAnimationFrame(step) : 0;
      if (k >= 1) stopScroll();
    };
    anim = requestAnimationFrame(step);
    // a covered desktop window gets no frames: be there anyway
    animEnd = setTimeout(() => { stopScroll(); paper.scrollTop = to; }, D + 120);
  }
  /**
   * Bring the playing bar's system into the free space between the bars (the bars gone: the whole screen). While it
   * plays the view moves on when the system is in the lower part, so what comes next is always there to read.
   */
  function keepInView(jump: boolean) {
    if ((edit.on || relaying) && player.state !== "playing") return; // the bar being corrected stays where it is
    const m = marks?.measures[cur];
    const b = m && pic.boxes.get(m.id);
    if (!b) return;
    if (laid !== "scroll" && (b.page < page || b.page >= page + spread)) {
      page = Math.floor(b.page / spread) * spread;
      showPages();
    }
    const s = pic.system(b.system);
    const H = paper.clientHeight;
    if (!s || !H) return;
    const y = pic.pages[b.page].offsetTop + paperIn.offsetTop;
    const topPad = shown() ? top.offsetHeight : 0, lowPad = shown() ? bottom.offsetHeight : 12;
    const free = H - topPad - lowPad;
    const playing = player.state === "playing";
    // the system with its ties and pedal marks, or - higher than the space - the bar's own staves
    const fits = s.bottom - s.top + 16 <= free;
    const y0 = y + (fits ? s.top : b.y), y1 = y + (fits ? s.bottom : b.y + b.h);
    const at0 = y0 - paper.scrollTop, at1 = y1 - paper.scrollTop;
    const low = playing && laid === "scroll" ? topPad + free * 0.66 : H - lowPad;
    if (at0 >= topPad && at1 <= Math.max(low, topPad + (y1 - y0) + 1)) return;
    if (laid !== "scroll") {
      // the page as a whole when it fits, else as little as needed
      const need = at0 < topPad ? at0 - topPad - 8 : at1 - (H - lowPad) + 8;
      const pageTop = y - (H - pic.pages[b.page].offsetHeight) / 2;
      return scrollTo(playing && !shown() ? pageTop : paper.scrollTop + need, !jump);
    }
    const lead = Math.max(0, Math.min(LEAD, free - (y1 - y0)));
    scrollTo(y0 - topPad - lead, !jump);
  }
  function showPages() {
    const paged = laid !== "scroll";
    root.classList.toggle("paged", paged);
    root.classList.toggle("spread", paged && spread > 1);
    pic.show(paged ? page : null, spread);
    head.hidden = by.hidden = paged && page > 0;
    drawControls();
  }
  function turnPage(d: -1 | 1): boolean {
    if (!marks) return false;
    if (laid === "scroll") {
      const free = paper.clientHeight - (shown() ? top.offsetHeight + bottom.offsetHeight : 0);
      scrollTo(paper.scrollTop + d * Math.max(120, free * 0.85), true);
      return true;
    }
    const to = page + d * spread;
    if (to < 0 || to >= pic.pages.length) return false;
    page = to;
    showPages();
    scrollTo(pic.pages[page].offsetTop + paperIn.offsetTop - (paper.clientHeight - pic.pages[page].offsetHeight) / 2, false);
    return true;
  }
  const turner = new PageTurner({ turn: (d) => turnPage(d) });
  turner.mode = view.pageTurn;
  const onMidi = (e: Event) => {
    const m = (e as CustomEvent<Uint8Array>).detail;
    if (m) turner.feed(m, !!marks && player.state !== "playing" && layer.top);
  };
  ctx.midi.addEventListener("midi", onMidi);

  // ---- drawing ----
  // The engraver works beside the page. What is on the screen stays, and can be played, until the page with the playing
  // bar is there; the other pages follow. A new wish or closing ends the drawing under way: only the last one counts.
  let job: AbortController | null = null;
  let busyTimer: ReturnType<typeof setTimeout> | null = null;
  function begin(): AbortController {
    job?.abort();
    if (busyTimer) clearTimeout(busyTimer);
    busyTimer = setTimeout(() => root.classList.add("busy"), 350);
    return (job = new AbortController());
  }
  function calm() {
    if (busyTimer) clearTimeout(busyTimer);
    busyTimer = null;
    root.classList.remove("busy");
  }
  function ended(j: AbortController) {
    if (job !== j) return;
    job = null;
    calm();
  }
  const plan = (d = doc) => {
    laidW = paper.clientWidth;
    laidH = paper.clientHeight;
    const { spread, ...o } = layoutFor({ width: laidW, height: laidH, layout: view.layout, zoom: view.zoom, transpose: edit.on ? 0 : prefs.transpose });
    return { o: { ...o, bpm: d?.bpm } as LayoutOptions, spread, layout: view.layout };
  };
  /** Take the pages of a drawing. When the one with the bar to show is there it replaces what is on the screen; `fresh`
   *  goes before that when the score was read (again): its ids, times and sound are new. `still`: this drawn bar stays
   *  where it is on the screen. */
  function pagesTo(p: ReturnType<typeof plan>, bar: (m: Marks) => number, fresh: (s: Rendered, m: Marks) => void, still?: () => number) {
    let wait: ScorePage[] | null = [];
    let m: Marks | null = null;
    return (pg: ScorePage, i: number, count: number, s: Rendered) => {
      if (!wait) return added(pg);
      m ??= s === score ? marks! : timemapMarks(s.timemap, s.expansion, s.written);
      wait.push(pg);
      const hold = still?.();
      const id = hold === undefined ? m.measures[Math.max(0, bar(m))]?.id : m.measures.find((x) => x.bar === hold)?.id;
      const on = id ? wait.findIndex((x) => holds(x, id)) : -1;
      // held in its place: with the page after it, which may be in sight as well
      if (i < count - 1 && (on < 0 || (hold !== undefined && i === on))) return;
      const y = hold === undefined ? null : barY(hold);
      const pages = wait;
      wait = null;
      calm();
      laid = p.layout;
      spread = p.spread;
      const isNew = s !== score;
      if (y !== null) pic.el.style.minHeight = `${pic.el.offsetHeight}px`; // the pages that follow: it can stay scrolled there
      const seen = isNew && !score && pic.pages.length ? paper.scrollTop : 0; // of the first page, already there (glimpse)
      if (isNew) fresh(s, m);
      pic.show(null, 1);
      pic.draw([], m);
      pages.forEach((x) => pic.add(x));
      pic.setMuted(prefs.mute);
      const at = m.measures[Math.max(0, cur)]?.id;
      pic.setBar(at ?? null);
      if (isNew || player.state !== "stopped") pic.setSound(player.position);
      const b = hold !== undefined && id ? pic.boxes.get(id) : at ? pic.boxes.get(at) : undefined;
      page = b ? Math.floor(b.page / spread) * spread : 0;
      showPages();
      if (y !== null) paper.scrollTop += (barY(hold!) ?? y) - y;
      else if (isNew && !moved && cur <= 0) { // opened at its start: with the title
        stopScroll();
        paper.scrollTop = seen;
      } else keepInView(true);
      pic.look();
    };
  }
  /** How far from the top of the paper on the screen drawn bar `i` is. */
  function barY(i: number): number | null {
    const id = marks?.measures.find((m) => m.bar === i)?.id, b = id && pic.boxes.get(id);
    return b ? pic.pages[b.page].offsetTop + paperIn.offsetTop + b.y - paper.scrollTop : null;
  }
  /** The free space between the bars of the view. */
  const clearOf = () => ({ y0: top.offsetHeight, y1: paper.clientHeight - bottom.offsetHeight });
  /** The drawn bar to hold in its place: the one worked on when it is in sight, else the first in sight. */
  function heldBar(): number {
    const { y0, y1 } = clearOf();
    const seen = (i: number) => { const y = barY(i); return y !== null && !pic.pages[pic.boxes.get(marks!.measures.find((m) => m.bar === i)!.id)!.page].hidden && y >= y0 - 20 && y < y1; };
    if (edit.bar >= 0 && seen(edit.bar)) return edit.bar;
    return marks?.measures.find((m) => { const b = pic.boxes.get(m.id); return b && seen(m.bar); })?.bar ?? Math.max(0, edit.bar);
  }
  /** Drawn bar `i` clear of the bars of the view, moving no more than needed. */
  function reveal(i: number): void {
    const id = marks?.measures.find((m) => m.bar === i)?.id, b = id && pic.boxes.get(id);
    if (!b || !paper.clientHeight) return;
    if (laid !== "scroll" && (b.page < page || b.page >= page + spread)) {
      page = Math.floor(b.page / spread) * spread;
      showPages();
    }
    const y = barY(i)!, { y0, y1 } = clearOf(), PAD = 24;
    if (y < y0 + PAD) scrollTo(paper.scrollTop + y - y0 - PAD, true);
    else if (y + b.h > y1 - PAD) scrollTo(paper.scrollTop + Math.min(y - y0 - PAD, y + b.h - y1 + PAD), true);
  }
  // A correction: the score is read again with it. One reading at a time, then the newest text; what is on the screen
  // stays until then and the bar worked on does not move.
  let relaying = false;
  let wanted: string | null = null;
  let newest = "";
  let relayed: Promise<void> = Promise.resolve();
  let cut: (() => void) | null = null; // the pages still to come of a picture that is already an old one
  function relay(xml: string): void {
    newest = wanted = xml;
    cut?.();
    if (!relaying) relayed = relayAll();
  }
  async function relayAll(): Promise<void> {
    relaying = true;
    let again = false;
    try {
      while (wanted !== null && !dead && engine) {
        const xml = wanted, p = plan();
        wanted = null;
        job?.abort();
        calm();
        const j = (job = new AbortController());
        try {
          const r = await engine.load(xml, p.o, { signal: j.signal, more: pagesTo(p, () => cur, (r, m) => {
            swap(r, m);
            cut = () => j.abort();
            if (wanted === null) queueMicrotask(() => edit.drawn());
          }, heldBar) });
          again = false;
          if (!r && wanted === null) edit.failed(); // the engine cannot read it: trying again gives the same
        } catch (e) {
          if (j.signal.aborted) continue;
          console.error(e);
          if (wanted !== null) continue;
          if (again) edit.failed();
          else wanted = xml;
          again = !again;
        } finally {
          cut = null;
          if (job === j) job = null;
        }
      }
    } finally {
      relaying = false;
      pic.el.style.minHeight = "";
    }
  }
  const holds = (p: ScorePage, id: string) => p.at.systems.some((s) => s.bars.some((b) => b.id === id));
  /** One more page of the drawing on the screen. */
  function added(p: ScorePage) {
    pic.add(p);
    drawEdges();
    const id = marks?.measures[cur]?.id;
    if (id && holds(p, id)) keepInView(true); // it went on to a bar that was not drawn yet
  }
  /** Draw the open score for the size and the settings there are now. */
  async function redraw(again = false): Promise<void> {
    if (!engine || !score || dead) return;
    if (edit.on || relaying) return relay(newest);
    const j = begin(), p = plan();
    try {
      await engine.layout(score, p.o, { signal: j.signal, more: pagesTo(p, () => cur, swap) });
    } catch (e) {
      if (j.signal.aborted) return;
      console.error(e);
      if (!again) return redraw(true); // the engine broke down on the open score: once more with a new one
      player.pause();
      say(t("This score could not be read."), true);
    } finally {
      ended(j);
    }
  }
  const markChecks = () => pic.setCheck(root.classList.contains("checking") ? new Set(doc!.check!.flatMap((c) => marks!.measures.find((m) => m.bar === c.bar)?.id ?? [])) : null);
  /** The open score as the engine read it again (transposed, or by a new engine: its bars and notes have new ids). The
   *  place is kept and it plays on. */
  function swap(r: Rendered, m: Marks) {
    const pos = player.position, on = player.state === "playing";
    take(r, m);
    swapping = true;
    try { player.load(events(), m.end); } finally { swapping = false; }
    applyLoop();
    markChecks();
    cur = -1;
    player.seek(pos);
    if (on) player.play();
    if (on && player.state !== "playing") drawState("paused"); // it has nothing to play now
    drawControls();
  }
  function setZoom(z: number) {
    const v = Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, Math.round(z * 100) / 100));
    if (v === view.zoom) return;
    view.zoom = v;
    saveViewPrefs(view);
    void redraw();
    drawControls();
  }
  function transpose(v: number) {
    const to = Math.max(-12, Math.min(12, v));
    if (!engine || !doc || to === prefs.transpose) return;
    prefs.transpose = to;
    keep();
    void redraw();
    drawControls();
  }
  function take(r: Rendered, m: Marks) {
    score = r;
    marks = m;
    names = barNames(doc!.xml, marks.bars);
    endings = barEndings(doc!.xml, marks.bars);
    meters = barMeters(doc!.xml, marks.bars);
    unit = tempoUnit(doc!.xml);
    from = hasTempo(doc!.xml) || (doc!.bpm && !doc!.estimated) ? "mark" : doc!.bpm ? "estimate" : "none";
    midi = r.midi;
    staves = smfStaves(r.midi);
    firstPass = new Map();
    marks.measures.forEach((m, i) => { if (!firstPass.has(m.id)) firstPass.set(m.id, i); });
  }
  /** Correct this score; a piece of the library: a copy of it. */
  function correct(): void {
    const d = doc;
    if (!d || !marks) return;
    if (d.unread) return void toast(t("Your earlier corrections could not be read, so nothing can be corrected here now."), 8000, { label: t("Open it again"), run: d.unread });
    if (d.piece) {
      return untilNext(toast(t("The pieces of the library stay as they are. You can correct a copy, kept in Imported scores."), 10000, {
        label: t("Make a copy"),
        run: () => void adoptCopy(d).then(() => {
          if (dead) return;
          setText(topTitle, d.title);
          setText(head, d.title);
          root.setAttribute("aria-label", d.title);
          entry();
          correct();
        }).catch((e) => toast(t("The corrections could not be saved: {why}", { why: (e as Error).message }), 8000)),
      }));
    }
    waiting = null;
    player.pause();
    picks.stop();
    prac.toggle(false);
    closeMenu();
    edit.start(d);
  }
  /** An entry of the user's own for a piece of the library, under a name that tells the two apart. */
  async function adoptCopy(d: ScoreDoc): Promise<void> {
    const { title } = d;
    d.title = copyTitle(title, await importStore().list());
    await adopt(d).catch((e) => { d.title = title; throw e; });
  }
  /** The score may have been given an entry of its own, or been corrected. */
  function entry(): void {
    if (!doc) return;
    if (doc.last && inEntry !== doc.last.id) {
      inEntry = doc.last.id;
      hash = prefsKey(doc.xml, doc.last);
      keep();
      saveLast({ ...doc.last, hash });
    }
    share.hidden = !doc.written && doc.of === undefined;
    drawStar();
  }
  let inEntry: string | undefined;
  /** Sound keys on the piano for a moment. */
  function hear(keys: readonly number[]): void {
    const s = session();
    if (!s || lost(ctx) || ctx.pianoRec?.()) return;
    const l = keys.slice(0, 10);
    for (const k of l) s.sendRaw(Uint8Array.of(0x90, k, 64));
    if (l.length) setTimeout(() => { for (const k of l) session()?.sendRaw(Uint8Array.of(0x80, k, 0)); }, HEAR_MS);
  }
  /** What is exported: as the score is now. A corrected one sounds as it is written, not as it was played. */
  async function outgoing(): Promise<Written> {
    const d = doc!;
    if (d.of === undefined) return { ...d.written!, xml: d.xml };
    await relayed;
    if (!prefs.transpose) return { title: d.title, xml: d.xml, smf: midi! };
    const r = await engine!.load(d.xml, { ...plan().o, transpose: 0 });
    if (!r) throw new Error("not read");
    return { title: d.title, xml: d.xml, smf: r.midi };
  }
  let sizeTimer: ReturnType<typeof setTimeout> | null = null;
  const onSize = () => {
    if (sizeTimer) clearTimeout(sizeTimer);
    sizeTimer = setTimeout(() => {
      const w = paper.clientWidth, hh = paper.clientHeight;
      if (!w || (Math.abs(w - laidW) < 16 && (view.layout === "scroll" || Math.abs(hh - laidH) < 16))) return void (w && (moved || cur > 0) && keepInView(false)); // at its start the title stays
      void redraw();
    }, 200);
  };
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(onSize) : null;
  ro?.observe(paper);

  // ---- touch, mouse, keys on the paper ----
  let noTap = 0;
  paper.addEventListener("click", (e: MouseEvent) => {
    if (performance.now() < noTap || (e.target as Element).closest?.("a, button")) return;
    if (edit.on) return edit.tap(e.clientX, e.clientY, e.target);
    if (prac.open || !menuBox.hidden) { prac.toggle(false); closeMenu(); return; }
    if (player.state === "playing") {
      showBars(!shown());
      hideLater();
      return;
    }
    const id = marks && pic.barAt(e.clientX, e.clientY, e.target);
    const i = id ? firstPass.get(id) : undefined;
    if (picks.on) return void (id && picks.tap(id));
    if (i === undefined) return showBars(!shown());
    // a bar played twice: the pass being looked at stays when it is the same bar's neighbour in time
    const near = marks!.measures.reduce((best, m, k) => (m.id === id && Math.abs(k - cur) < Math.abs(best - cur) && cur > 0 && marks!.measures[cur].pass === m.pass ? k : best), i);
    // with a repeat on: the bar where the repeat plays it
    player.seek(marks!.measures[looped.find((p) => marks!.measures[p].id === id) ?? near].t);
  });
  // two fingers: the picture follows at once, the engraving when they lift
  let pinch: { d: number; z: number; k: number } | null = null;
  let swipe: { x: number; y: number } | null = null;
  const dist = (e: TouchEvent) => Math.hypot(e.touches[0].clientX - e.touches[1].clientX, e.touches[0].clientY - e.touches[1].clientY);
  paper.addEventListener("touchstart", (e) => {
    stopScroll();
    swipe = e.touches.length === 1 && laid !== "scroll" ? { x: e.touches[0].clientX, y: e.touches[0].clientY } : null;
    if (e.touches.length !== 2 || !marks) return;
    pinch = { d: Math.max(1, dist(e)), z: view.zoom, k: 1 };
    const r = pic.el.getBoundingClientRect();
    pic.el.style.transformOrigin = `50% ${(e.touches[0].clientY + e.touches[1].clientY) / 2 - r.top}px`;
  }, { passive: true });
  paper.addEventListener("touchmove", (e) => {
    if (!pinch || e.touches.length !== 2) return;
    e.preventDefault();
    pinch.k = Math.max(ZOOM_MIN / pinch.z, Math.min(ZOOM_MAX / pinch.z, dist(e) / pinch.d));
    pic.el.style.transform = `scale(${pinch.k})`;
  }, { passive: false });
  const touchEnd = (e: TouchEvent) => {
    if (pinch && e.touches.length < 2) {
      const z = pinch.z * pinch.k;
      pinch = null;
      noTap = performance.now() + 350;
      pic.el.style.transform = pic.el.style.transformOrigin = "";
      setZoom(z);
      return;
    }
    const c = e.changedTouches?.[0];
    if (swipe && c && e.type === "touchend" && !e.touches.length) {
      const dx = c.clientX - swipe.x, dy = c.clientY - swipe.y;
      if (Math.abs(dx) > 60 && Math.abs(dx) > 2 * Math.abs(dy) && player.state !== "playing") {
        noTap = performance.now() + 350;
        turnPage(dx < 0 ? 1 : -1);
      }
    }
    swipe = null;
  };
  paper.addEventListener("touchend", touchEnd);
  paper.addEventListener("touchcancel", touchEnd);
  paper.addEventListener("wheel", (e) => {
    stopScroll();
    if (!e.ctrlKey || !marks) return;
    e.preventDefault();
    if (performance.now() < noTap) return;
    noTap = performance.now() + 120;
    setZoom(e.deltaY < 0 ? view.zoom * 1.15 : view.zoom / 1.15);
  }, { passive: false });
  root.addEventListener("keydown", (e: KeyboardEvent) => {
    const el = e.target as Element;
    if (edit.on && !e.defaultPrevented && !el.closest("input, select") && edit.key(e)) return e.preventDefault();
    if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
    if (e.key === "Tab") { showBars(true); hideLater(); return; }
    if (el.closest("input, select, .fv-prac")) return;
    const act: Record<string, () => void> = {
      ArrowLeft: () => stepBar(-1), ArrowRight: () => stepBar(1), Home: () => player.seek(0),
      PageUp: () => turnPage(-1), PageDown: () => turnPage(1),
    };
    if (e.key === " " && !el.closest("button, a")) act[" "] = playPause;
    if (!act[e.key]) return;
    e.preventDefault();
    act[e.key]();
  });

  // ---- save or export ----
  let menuLayer: Layer | null = null;
  const closeMenu = () => menuLayer?.close();
  function menu() {
    if (menuLayer) return closeMenu();
    if (!doc?.written && doc?.of === undefined) return;
    const names = exportNames(doc!.of !== undefined);
    const item = (act: string, text: string, run: (e: Event) => void) => h("button", { type: "button", "data-act": act, onclick: run }, text);
    const file = (k: "xml" | "mid") => () => { closeMenu(); void outgoing().then((w) => exportFile(w, k)).then((s) => toast(s)).catch(unread); };
    const unread = (e: unknown) => { console.error(e); toast(t("This score could not be read.")); };
    menuBox.replaceChildren(
      ...(doc!.keep ? [item("keep", t("Save to recordings"), () => {
        closeMenu();
        void doc!.keep!(correctedOf(doc!)).then((ok) => {
          if (ok && doc) { doc.keep = undefined; doc.last ??= { kind: "recording", id: ok }; }
          toast(ok ? t("Saved to recordings.") : t("The recording could not be saved."));
        });
      })] : []),
      item("export-xml", names.xml, file("xml")),
      item("export-mid", names.mid, file("mid")),
      ...(ctx.views && doc!.last?.kind === "recording" ? [item("rec-taps", t("Tap the beats"), () => { closeMenu(); player.pause(); ctx.views!.openTaps(doc!.last!.id, true); })] : []),
      ...(canSendToPiano(ctx) ? [item("to-piano", t("Put into the piano"), () => { closeMenu(); player.pause(); void outgoing().then((w) => { if (!dead) sendToPiano(ctx, w); }).catch(unread); })] : []));
    menuBox.hidden = false;
    share.setAttribute("aria-expanded", "true");
    menuLayer = openLayer(() => {
      menuLayer = null;
      menuBox.hidden = true;
      share.setAttribute("aria-expanded", "false");
      if (menuBox.contains(document.activeElement)) share.focus({ preventScroll: true });
    });
    menuBox.querySelector("button")?.focus({ preventScroll: true });
  }

  // ---- life ----
  const onLeave = () => {
    waiting = null;
    player.pause();
    remember();
  };
  const onVis = () => { if (document.hidden) onLeave(); };
  document.addEventListener("visibilitychange", onVis);
  window.addEventListener("pagehide", onLeave);

  const offLost = onLost(ctx, () => {
    waiting = null;
    if (player.state !== "playing") return;
    releaseLater(ctx, player.down()); // the piano did not hear these end
    player.pause();
    toast(t("The connection to the piano was lost: the score is paused."), 6000);
  });

  const layer: Mounted = mountView(root, () => {
    remember();
    dead = true;
    job?.abort();
    if (busyTimer) clearTimeout(busyTimer);
    offLost();
    player.stop();
    turner.cancel();
    stopScroll();
    awake.dispose();
    ro?.disconnect();
    if (sizeTimer) clearTimeout(sizeTimer);
    if (hideTimer) clearTimeout(hideTimer);
    ctx.midi.removeEventListener("midi", onMidi);
    document.removeEventListener("visibilitychange", onVis);
    window.removeEventListener("pagehide", onLeave);
    closed();
  });

  const say = (text: string, error = false) => {
    setText(note, text);
    note.hidden = !text;
    root.classList.toggle("loading", !!text && !error);
    paperIn.hidden = !!text;
    bottom.hidden = !!text;
  };
  /** The first page of `d`, to read while the rest is worked out: the same page stays when opened() comes. */
  function glimpse(d: ScoreDoc, p: ReturnType<typeof plan>, pg: ScorePage) {
    calm();
    say("");
    setText(head, d.title);
    setText(by, d.composer ?? "");
    laid = p.layout;
    spread = p.spread;
    page = 0;
    pic.add(pg);
    showPages();
    pic.look();
  }
  /** The first pages of `d` are there. */
  function opened(d: ScoreDoc, r: Rendered, m: Marks, start: number) {
    say("");
    doc = d;
    setText(head, d.title);
    setText(by, d.composer ?? "");
    credit.replaceChildren(...[d.about, d.attribution, t("Engraving: Verovio (LGPL-3.0).")].filter(Boolean).map((x) => h("span", {}, x)));
    take(r, m);
    prefs.mute = prefs.mute.filter((x) => x < staves);
    if (prefs.mute.length >= staves) prefs.mute = [];
    if (prefs.from === null && prefs.a != null && prefs.b != null) {
      const old = m.measures.slice(prefs.a, prefs.b + 1).map((x) => x.bar);
      if (old.length) { prefs.from = Math.min(...old); prefs.to = Math.max(...old); }
    }
    delete prefs.a;
    delete prefs.b;
    if (prefs.from === null || prefs.to === null || prefs.to >= m.bars || prefs.from > prefs.to) prefs.from = prefs.to = null;
    player.load(events(), m.end);
    player.setRate(prefs.rate);
    strip.setBars(m.measures, names);
    checks.set(d.check ?? [], d.bar);
    root.classList.toggle("checking", !!d.check?.length);
    applyLoop();
    markChecks();
    share.hidden = !d.written && d.of === undefined;
    fix.hidden = false;
    inEntry = d.last?.id;
    drawStar();
    drawTimes(true);
    drawControls();
    paper.scrollTop = 0;
    cur = -1;
    player.seek(m.measures[start]?.t ?? 0);
    moved = false;
    if (d.last) saveLast({ ...d.last, hash });
  }

  void loadEngine().catch(() => {}); // it starts while the score is fetched; show() tells when it cannot
  drawState("stopped");
  drawControls();
  say(t("Loading the score…"));

  const me: ScoreView = {
    root,
    get open() { return layer.open; },
    say,
    async show(d) {
      setText(topTitle, d.title);
      root.setAttribute("aria-label", d.title);
      hash = prefsKey(d.xml, d.last);
      prefs = loadPrefs(hash);
      const j = begin(), p = plan(d);
      const start = (m: Marks) => (d.bar === undefined ? 0 : Math.max(0, m.measures.findIndex((x) => x.bar === d.bar)));
      let r: Rendered | null = null;
      try {
        engine ??= openDesk();
        // two pages side by side come together, and a score opened further on shows that place first
        const first = d.bar === undefined && p.spread === 1 ? (pg: ScorePage) => glimpse(d, p, pg) : undefined;
        const load = (keep: boolean) => engine!.load(d.xml, p.o, { signal: j.signal, keep, first: keep || !d.piece ? first : undefined, more: pagesTo(p, start, (s, m) => {
          opened(d, s, m, start(m));
          // the window or the zoom changed while it was read
          if (JSON.stringify(plan()) !== JSON.stringify(p)) queueMicrotask(() => void redraw());
        }) });
        r = await load(!!d.piece).catch((e) => {
          if (j.signal.aborted || score || !d.piece) throw e;
          return load(false); // a kept drawing damaged before the page to show: drawn anew
        });
      } catch (e) {
        if (j.signal.aborted) return;
        console.error(e);
        if (score) return redraw(true); // some of it is there already
        if (!(await loadEngine().catch(() => null))) return say(t("The score engine could not be loaded."), true);
      } finally {
        ended(j);
      }
      if (!r) return say(t("This score could not be read."), true);
    },
    close: () => layer.close(),
  };
  return me;
}
