// The beat told after playing: the take is heard again, the player taps on every beat - on the screen or with any piano
// key - and the score is written anew with its bars there (score/taps.ts reads the taps). In the same place: only another
// time signature, without tapping.
//  - the player's playing is not touched: the new score replaces the old one only when the user keeps it;
//  - a tap counts at the moment it was made (the event's own time), in the time of the take;
//  - piano keys that tap are neither recorded nor sent again; the app's own notes echoed back are not taps;
//  - leaving with more than a few taps takes a second step, by its button, back or Esc alike;
//  - back one bar, or another place while paused: the taps after it go, and the take comes in a little before it.
import { t } from "../../i18n.ts";
import { toSmf } from "../../score/capture.ts";
import { loadEngine } from "../../score/load.ts";
import { ScorePlayer } from "../../score/player.ts";
import { isClick } from "../../score/recclick.ts";
import { tapUnits } from "../../score/taps.ts";
import { smfToEvents, timemapMarks } from "../../score/timeline.ts";
import type { AppContext } from "../context.ts";
import { h } from "../dom.ts";
import { METERS, type ScoreSource } from "../scorerec.ts";
import type { Written } from "./exports.ts";
import { CONFIRM } from "../confirm2.ts";
import { type Layer, mountView, openLayer } from "./layers.ts";
import { lost, onLost, releaseLater } from "./link.ts";
import { iconBtn, keepAwake, pianoRecords, row, segmented, setText, stepper, toast } from "./parts.ts";
import { takeRoll } from "./roll.ts";
import { layoutFor, sheet } from "./sheet.ts";
import { takeSummary, writeDownAsync, type Take } from "./written.ts";

export interface TapsTask {
  src: ScoreSource;
  /** the score it has now */
  old: Written | null;
  meter: { beats: number; beatType: number };
  /** the old score was changed by hand */
  edited?: boolean;
  /** Put the new score in its place; false = it could not be. */
  keep(take: Take): Promise<boolean>;
}
export interface TapsView { readonly root: HTMLElement; readonly open: boolean; close(): void }

/** Before the first note: time to get ready (ms). */
export const TAP_LEAD = { ms: 3000 };
/** The take comes in this long before the place it goes on from. */
const RUN_UP = 2500;
/** After the last note a last tap still counts. */
const TAIL = 1200;
/** Two hands, or the fingers of a chord: one tap. */
const ONE_TAP = 70;
/** What the piano sends back of a note the app plays comes within this. */
const ECHO = 200;
const LEAST = 4;

const UNIT: Record<number, string> = { 6: "Eighth note", 12: "Quarter note", 18: "Dotted quarter note", 24: "Half note", 36: "Dotted half note" };

export function openTapsView(ctx: AppContext, o: TapsTask, closed: () => void): TapsView {
  let meter = METERS.find(([b, bt]) => b === o.meter.beats && bt === o.meter.beatType) ?? METERS[2];
  let unit = tapUnits(...meter)[0];
  let taps: number[] = []; // ms of the take
  let down = 0; // the tap that is beat 1
  let exact = false;
  let tapped = false; // the new score is made from the taps
  let take: Take | null = null;
  let run = 0; // the newest writing counts
  let dead = false;
  const session = () => ctx.session();
  const awake = keepAwake();
  /** taps from one beat 1 to the next */
  const per = () => Math.max(1, Math.round((meter[0] * 48) / meter[1] / unit));
  const beatOf = (i: number) => ((((i - down) % per()) + per()) % per()) + 1;

  // ---- the take, heard again: its first note TAP_LEAD ms after the player's 0 ----
  const notes = [...o.src.rec.notes].sort((a, b) => a.on - b.on);
  const first = notes[0]?.on ?? 0, last = notes[notes.length - 1]?.on ?? 0;
  const shift = TAP_LEAD.ms - first;
  const sent = new Map<number, number>(); // key -> when the app struck it, until its echo came
  const mark = (m: Uint8Array) => { if ((m[0] & 0xf0) === 0x90 && m[2]) sent.set(m[1], performance.now()); };
  const player = new ScorePlayer({
    send: (m) => { mark(m); session()?.sendRaw(m); },
    sendMany: (ms) => { ms.forEach(mark); session()?.sendRawMany(ms); },
    onPos: () => drawPlace(),
    onState: (s) => { if (s === "stopped" && !dead && root.dataset.state === "tap" && began) finish(); else drawPlay(); },
  });
  const events = smfToEvents(o.src.smf ?? toSmf(o.src.rec)).map((e) => ({ t: Math.max(0, e.t + shift), msg: e.msg }));
  let began = false;
  let skipTo = -Infinity; // taps up to here are kept ones being heard again
  const place = () => player.position - shift;
  let moved = false; // another place was chosen while paused

  // ---- choosing ----
  const meterSel = (act: string, change: () => void) => {
    const s = h("select", { "aria-label": t("Time signature"), "data-act": act, onchange: () => {
      const [b, bt] = s.value.split("/").map(Number);
      meter = METERS.find((m) => m[0] === b && m[1] === bt)!;
      change();
    } }, ...METERS.map(([b, bt]) => h("option", { value: `${b}/${bt}` }, `${b}/${bt}`))) as HTMLSelectElement;
    return s;
  };
  const time = meterSel("tap-meter", () => { unit = tapUnits(...meter)[0]; down = 0; drawChoice(); });
  const unitBox = h("div");
  const slow = h("p", { class: "fv-hint" }, t("When it is slow, tap every eighth note."));
  const firstSel = h("select", { "aria-label": t("First tap"), "data-act": "tap-first", onchange: () => { down = -Number(firstSel.value); } }) as HTMLSelectElement;
  const onlyBtn = h("button", { type: "button", class: "fv-btn", "data-act": "tap-only", onclick: () => { tapped = false; void write(); } }, t("Change only the time signature"));
  const startBtn = h("button", { type: "button", class: "fv-main", "data-act": "tap-start", onclick: () => begin() }, t("Start tapping"));
  const firstRow = row(t("First tap"), firstSel);
  const choose = h("div", { class: "fv-tapset" },
    h("h2", {}, t("Hear it again and tap along")),
    h("p", { class: "fv-hint" }, t("Tap the screen or any piano key on every beat. The bar lines are drawn there, also where you slow down.")),
    row(t("Time signature"), time), row(t("Tap on"), unitBox), slow, firstRow,
    h("div", { class: "fv-acts" }, startBtn, onlyBtn));
  function drawChoice() {
    time.value = meter.join("/");
    unitBox.replaceChildren(segmented(t("Tap on"), "tap-unit", tapUnits(...meter).map((u) => [String(u), t(UNIT[u])] as const), String(unit), (v) => { unit = Number(v); down = 0; drawFirst(); }).el);
    drawFirst();
    onlyBtn.disabled = !!o.old && meter[0] === o.meter.beats && meter[1] === o.meter.beatType;
  }
  function drawFirst() {
    slow.hidden = unit !== 18;
    firstRow.hidden = per() < 2;
    firstSel.replaceChildren(...Array.from({ length: per() }, (_, i) => h("option", { value: String(i) }, t("Beat {n}", { n: i + 1 }))));
    firstSel.value = String(beatOf(0) - 1);
  }

  // ---- tapping ----
  const live = takeRoll();
  const big = h("div", { class: "fv-count", "aria-hidden": "true" });
  const pad = h("button", { type: "button", class: "fv-pad", "data-act": "tap", "aria-label": t("Tap here"),
    onpointerdown: (e: Event) => { e.preventDefault(); tap(e.timeStamp); },
    onkeydown: (e: Event) => {
      const k = e as KeyboardEvent;
      if (k.key !== " " && k.key !== "Enter") return;
      k.preventDefault();
      if (!k.repeat) tap(k.timeStamp);
    } }, live.el, big);
  const slide = h("input", { type: "range", min: "0", max: String(Math.max(1, Math.round(last - first))), step: "10", "aria-label": t("Place"), "data-act": "tap-place",
    oninput: () => { moved = true; player.pause(); player.seek(Number(slide.value) + TAP_LEAD.ms); } }) as HTMLInputElement;
  const say = h("p", { class: "fv-hint", role: "status" });
  const btn = (act: string, text: string, onclick: () => void) => h("button", { type: "button", class: "fv-btn", "data-act": act, onclick }, text);
  const playBtn = btn("tap-play", t("Pause"), () => (player.state === "playing" ? player.pause() : goOn(moved ? place() : Infinity)));
  const oneBtn = btn("tap-one", t("This is beat 1"), () => { if (taps.length) { down = taps.length - 1; drawCount(); } });
  const backBtn = btn("tap-back", t("Back one bar"), () => {
    const i = taps.length - 1 - Math.max(per(), 2);
    goOn(i < 0 ? -Infinity : taps[i]);
  });
  const doneBtn = btn("tap-done", t("Finish here"), () => finish());
  const foot = h("div", { class: "fv-tapfoot" }, h("div", { class: "slider fv-slide" }, slide), say,
    h("div", { class: "fv-acts" }, backBtn, playBtn, oneBtn, doneBtn));

  function tap(stamp: number) {
    if (root.dataset.state !== "tap" || player.state !== "playing") return;
    const ago = performance.now() - stamp;
    const at = place() - (ago > 0 && ago < 300 ? ago : 0);
    if (at < first - TAP_LEAD.ms / 2 || at <= skipTo || at - (taps[taps.length - 1] ?? -Infinity) < ONE_TAP) return;
    taps.push(at);
    drawCount();
  }
  const onMidi = (e: Event) => {
    const m = (e as CustomEvent<Uint8Array>).detail;
    if (!m || (m[0] & 0xf0) !== 0x90 || !m[2] || isClick(m)) return;
    const now = performance.now(), was = sent.get(m[1]);
    sent.delete(m[1]);
    if (was !== undefined && now - was < ECHO) return;
    tap(now);
  };
  /** Play, whatever else the piano is playing ended first. */
  let waiting: object | null = null;
  function play() {
    if (pianoRecords(ctx)) return;
    if (lost(ctx)) toast(t("Not connected: it moves on the screen without sound."));
    const quiet = ctx.hush?.();
    began = true;
    if (!quiet) return player.play();
    const mine = (waiting = {});
    void quiet.catch((e) => console.warn("[taps]", e)).then((ok) => {
      if (waiting !== mine || ok === false || dead || document.hidden || root.dataset.state !== "tap" || pianoRecords(ctx)) return;
      player.play();
    });
  }
  function begin() {
    taps = [];
    guarding();
    exact = false;
    skipTo = -Infinity;
    began = false;
    player.load(events, last + shift + TAIL);
    state("tap");
    live.start(notes, place, () => taps.map((x, i) => ({ t: x, beat: beatOf(i) })));
    drawCount();
    play();
    pad.focus({ preventScroll: true });
  }
  /** From `ms` of the take on: later taps go. */
  function goOn(ms: number) {
    moved = false;
    taps = taps.filter((x) => x <= ms);
    const n = taps.length;
    skipTo = n > 1 ? taps[n - 1] + (taps[n - 1] - taps[n - 2]) / 2 : n ? taps[0] + ONE_TAP : -Infinity;
    if (player.state === "playing") player.pause();
    player.seek(Math.max(0, (n ? Math.min(taps[n - 1], ms) : isFinite(ms) ? ms : first) + shift - (n || isFinite(ms) ? RUN_UP : TAP_LEAD.ms)));
    drawCount();
    play();
  }
  function finish() {
    if (taps.length < LEAST) {
      toast(t("Tap at least four beats."));
      halt();
      return state("choose");
    }
    halt();
    tapped = true;
    void write();
  }
  function halt() {
    waiting = null;
    began = false;
    if (player.state !== "stopped") player.stop();
    live.stop();
  }
  function drawCount() {
    const n = taps.length;
    unask(); // tapping on: not leaving
    guarding();
    oneBtn.disabled = backBtn.disabled = !n;
    pad.classList.toggle("one", n > 0 && beatOf(n - 1) === 1);
    drawPlace();
    drawPlay();
  }
  function drawPlace() {
    if (root.dataset.state !== "tap") return;
    const at = place(), togo = Math.ceil((first - at) / 1000);
    const heard = taps.filter((x) => x <= at + 1).length;
    setText(big, !taps.length && togo > 0 ? String(togo) : heard ? String(beatOf(heard - 1)) : "");
    pad.classList.toggle("wait", !taps.length);
    if (document.activeElement !== slide || player.state === "playing") slide.value = String(Math.round(Math.max(0, at - first)));
  }
  function drawPlay() {
    const on = player.state === "playing";
    awake.set(on);
    setText(playBtn, on ? t("Pause") : t("Go on"));
    setText(say, on || !began ? t("{n} taps", { n: taps.length }) : t("Paused. Choose a place; the taps after it are made again."));
  }

  // ---- the new score ----
  const pic = sheet();
  const preview = h("div", { class: "fv-preview" }, pic.el);
  const summary = h("p", { class: "fv-hint", "data-out": "tap-summary" });
  const which = segmented(t("The new score"), "tap-which", [["new", t("New")], ["old", t("Before")]], "new", (v) => { shown = v; void engrave(); });
  let shown: "new" | "old" = "new";
  const time2 = meterSel("tap-meter2", () => { if (!tapped) down = 0; void write(); });
  const bars = stepper({ down: t("Beat 1 one tap earlier"), up: t("Beat 1 one tap later") }, "tap-bar", (d) => { down += d; void write(); });
  setText(bars.out, t("Beat 1"));
  const repaired = h("p", { class: "fv-hint", role: "status", "data-out": "tap-repaired" });
  const exactBtn = h("button", { type: "button", class: "fv-pill", "data-act": "tap-exact", onclick: () => { exact = !exact; void write(); } }, t("Count my taps as they are"));
  const keepBtn = h("button", { type: "button", class: "fv-main", "data-act": "tap-keep", onclick: () => void keep() }, t("Keep the new score"));
  const againBtn = btn("tap-again", t("Tap again"), () => { drawChoice(); state("choose"); });
  const edited = h("p", { class: "fv-hint", "data-out": "tap-edited", hidden: !o.edited }, t("Changes you made in the old score by hand are not in the new one."));
  const result = h("div", { class: "fv-result" },
    h("div", { class: "fv-reshead" }, o.old && which.el, summary, repaired, edited),
    preview,
    h("div", { class: "fv-resacts" },
      h("div", { class: "fv-acts" }, keepBtn, btn("tap-old", o.old ? t("Keep the old one") : t("Close"), () => close())),
      h("div", { class: "fv-acts" }, time2, bars.el, exactBtn),
      h("div", { class: "fv-acts" }, againBtn)));

  async function write() {
    const mine = ++run;
    const was = root.dataset.state!;
    const [beats, beatType] = meter;
    const m = { bpm: o.src.opts.meter?.bpm ?? o.src.rec.meter?.bpm ?? 100, beats, beatType };
    const made = o.src.made ?? o.src.opts;
    const src: ScoreSource = { ...o.src, made, opts: { ...made, meter: m, ...(tapped && { beatTimes: taps, beatUnit: unit, downbeat: down, beatExact: exact }) } };
    if (was !== "done") state("writing");
    try {
      const got = await writeDownAsync(src);
      if (dead || run !== mine) return;
      take = got;
    } catch (e) {
      console.error("[taps]", e);
      if (dead || run !== mine) return;
      toast(t("This recording could not be written down as a score."));
      if (was !== "done") state("choose");
      return;
    }
    shown = "new";
    which.set("new");
    drawResult();
    state("done");
    if (was !== "done") keepBtn.focus({ preventScroll: true });
    void engrave();
  }
  function drawResult() {
    setText(summary, takeSummary(take!));
    // with taps only the meters that have a beat of this length
    for (const op of time2.options) op.hidden = op.disabled = tapped && !tapUnits(...(op.value.split("/").map(Number) as [number, number])).includes(unit);
    time2.value = meter.join("/");
    bars.el.hidden = !tapped || per() < 2;
    const r = take!.taps;
    const some = !!r && r.added + r.removed > 0;
    setText(repaired, [r?.added && t("Missed taps put in: {n}.", { n: r.added }), r?.removed && t("Extra taps taken out: {n}.", { n: r.removed })].filter(Boolean).join(" "));
    exactBtn.hidden = !tapped || !(some || exact);
    exactBtn.setAttribute("aria-pressed", String(exact));
  }
  let drawing: AbortController | null = null;
  let laidW = 0;
  async function engrave() {
    drawing?.abort();
    const xml = shown === "old" ? o.old?.xml : take?.xml;
    if (!xml) return;
    const j = (drawing = new AbortController());
    try {
      const engine = await loadEngine();
      if (dead || j.signal.aborted) return;
      laidW = preview.clientWidth;
      const { spread: _s, ...l } = layoutFor({ width: preview.clientWidth, height: preview.clientHeight, layout: "scroll", zoom: 0.9, transpose: 0 });
      await engine.load(xml, l, { signal: j.signal, more: (p, i, _n, r) => {
        if (!i) pic.draw([], timemapMarks(r.timemap, r.expansion, r.written));
        pic.add(p);
        if (!i) pic.look();
      } });
    } catch {
      if (!dead && !j.signal.aborted) toast(t("The score engine could not be loaded."));
    }
  }
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
    if (take && !result.hidden && Math.abs(preview.clientWidth - laidW) >= 16) void engrave();
  }) : null;
  ro?.observe(preview);
  let keeping = false;
  async function keep() {
    if (!take || keeping) return;
    keeping = keepBtn.disabled = true;
    const ok = await o.keep(take).catch((e) => { console.error("[taps]", e); return false; });
    keeping = keepBtn.disabled = false;
    toast(ok ? t("The score is changed. The playing itself is as it was.") : t("The recording could not be saved."));
    if (ok && !dead) close();
  }

  // ---- the page ----
  const title = h("strong", { class: "fv-tt", role: "status" });
  const top = h("div", { class: "fv-top" }, iconBtn("close", t("Close"), "tap-close", () => leave()), h("div", { class: "fv-names" }, title));
  const ask = h("p", { class: "confirm-ask", role: "alert", "data-out": "tap-ask", hidden: true });
  const root = h("div", { class: "fv-record fv-taps", role: "dialog", "aria-label": t("Tap the beats") }, top, ask, choose, pad, foot, result);
  root.dataset.view = "taps";
  function state(s: "choose" | "tap" | "writing" | "done") {
    root.dataset.state = s;
    choose.hidden = s !== "choose";
    pad.hidden = foot.hidden = s !== "tap";
    result.hidden = s !== "done";
    if (s !== "tap") awake.set(false);
    setText(title, s === "writing" ? t("Writing the score…") : s === "done" ? t("The new score") : t("Tap the beats"));
  }

  // A layer cannot refuse to close, so while there are taps to lose one more lies over the view: back and Esc close that
  // one, which asks; the next closes the view.
  let guard: Layer | null = null;
  let asked = 0; // when (0: not asked)
  let askTimer: ReturnType<typeof setTimeout> | undefined;
  /** The state or the number of taps changed. */
  function guarding() {
    const lose = !dead && taps.length > LEAST;
    if (!lose) unask();
    if (lose && !asked) hold();
    else if (!lose) quietly(() => guard?.close());
  }
  function hold() {
    guard ??= openLayer(() => {
      guard = null;
      if (!silent) leave();
    });
  }
  let silent = false; // the guard closes without asking
  function quietly(run: () => void) {
    silent = true;
    run();
    silent = false;
  }
  const close = () => quietly(() => me.close());
  function unask() {
    clearTimeout(askTimer);
    asked = 0;
    ask.hidden = true;
  }
  function leave() {
    const now = Date.now();
    if (taps.length <= LEAST || (asked && now - asked >= CONFIRM.gapMs)) return close();
    if (!asked) {
      asked = now;
      pause();
      ask.hidden = false;
      setText(ask, t("Leave without the new score? Your {n} taps are lost. Do it once more to leave.", { n: taps.length }));
      clearTimeout(askTimer);
      askTimer = setTimeout(() => { unask(); guarding(); }, CONFIRM.ms);
    }
    // a key held down or a double tap is not two decisions: back and Esc still meet the guard for that long
    const rest = CONFIRM.gapMs - (now - asked);
    if (rest <= 0) return quietly(() => guard?.close());
    setTimeout(() => { if (asked && !dead) hold(); }); // not while the layers are being closed
    setTimeout(() => { if (asked) quietly(() => guard?.close()); }, rest);
  }
  const pause = () => { if (root.dataset.state === "tap") { waiting = null; player.pause(); drawPlay(); } };
  const onHide = () => { if (document.hidden) pause(); };
  ctx.midi.addEventListener("midi", onMidi);
  document.addEventListener("visibilitychange", onHide);
  window.addEventListener("pagehide", pause);
  const offLost = onLost(ctx, () => {
    if (player.state !== "playing") return;
    releaseLater(ctx, player.down());
    pause();
    toast(t("Not connected: it moves on the screen without sound."));
  });
  const me = mountView(root, () => {
    dead = true;
    clearTimeout(askTimer);
    run++;
    drawing?.abort();
    halt();
    awake.dispose();
    ro?.disconnect();
    ctx.midi.removeEventListener("midi", onMidi);
    document.removeEventListener("visibilitychange", onHide);
    window.removeEventListener("pagehide", pause);
    offLost();
    closed();
  });
  drawChoice();
  state("choose");
  startBtn.focus({ preventScroll: true });
  return { root, get open() { return me.open; }, close };
}
