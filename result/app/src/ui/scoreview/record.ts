// The recording view: tempo, meter, metronome and count-in are chosen, the piano is played, and the end is a score.
//  - what is recorded is the piano's MIDI out (score/capture.ts); the app's own clicks coming back are left out;
//  - with a count-in bar 1 begins after it, without one at the first note (written.ts originOf);
//  - nothing played is lost by leaving: closing the view (its button, back, Esc) keeps an unsaved recording in the
//    app's recordings, or - where they cannot be kept - here until the view opens again. Only 「discard」 and
//    「record again」 throw it away, each after a second tap.
import { t } from "../../i18n.ts";
import { PerformanceCapture, barMs, quarterMs, type Meter } from "../../score/capture.ts";
import { loadEngine } from "../../score/load.ts";
import { RecClicker, beatsPerBar, isClick } from "../../score/recclick.ts";
import { beatQ, timemapMarks } from "../../score/timeline.ts";
import { recordings } from "../../state/recordings.ts";
import { readJson, writeJson } from "../../state/settings.ts";
import { confirmTap } from "../confirm2.ts";
import type { AppContext } from "../context.ts";
import { h } from "../dom.ts";
import { BPM_MAX, BPM_MIN, METERS, type ScoreSource } from "../scorerec.ts";
import { exportFile, exportNames } from "./exports.ts";
import { mountView } from "./layers.ts";
import { iconBtn, keepAwake, pianoRecords, setText, stepper, toast } from "./parts.ts";
import { mmss } from "./prefs.ts";
import { roll } from "./roll.ts";
import { layoutFor, sheet } from "./sheet.ts";
import { canSendToPiano, sendToPiano } from "./topiano.ts";
import type { ScoreDoc } from "./view.ts";
import { keepTake, originOf, retitle, slow, stamp, takeSummary, writeDown, writeDownAsync, type Take } from "./written.ts";

const REC_KEY = "ca79ng.scoreRec";
interface RecPrefs { metronome: boolean; countIn: boolean; bpm: number; beats: number; beatType: number }
function loadRecPrefs(): RecPrefs {
  const v = readJson<Partial<RecPrefs>>(REC_KEY, {});
  const m = METERS.find(([b, bt]) => b === v.beats && bt === v.beatType) ?? [4, 4];
  const bpm = Math.round(Number(v.bpm)) || 100;
  return { metronome: v.metronome !== false, countIn: v.countIn !== false, bpm: Math.max(BPM_MIN, Math.min(BPM_MAX, bpm)), beats: m[0], beatType: m[1] };
}

interface Result { src: ScoreSource; take: Take; /** id in the app's recordings once kept */ id: string | null; saving?: Promise<boolean> }
/** The recordings that could not be kept when the view closed, oldest first: when it opens again the last one is shown
 *  and the others are tried again. */
let drafts: Result[] = [];
export function _resetRecordForTests(): void { drafts = []; }
const undraft = (r: Result) => { drafts = drafts.filter((d) => d !== r); };

export interface RecordView {
  readonly root: HTMLElement;
  readonly open: boolean;
  close(): void;
}

export function openRecordView(ctx: AppContext, openScore: (doc: ScoreDoc, closed: () => void) => void, closed: () => void): RecordView {
  const prefs = loadRecPrefs();
  const savePrefs = () => writeJson(REC_KEY, prefs);
  const session = () => ctx.session();
  const awake = keepAwake();
  let cap: PerformanceCapture | null = null;
  let meter: Meter = { bpm: prefs.bpm, beats: prefs.beats, beatType: prefs.beatType };
  let t0 = 0, lead = 0;
  let timer: ReturnType<typeof setInterval> | null = null;
  let res: Result | null = null;
  let writing: ScoreSource | null = null; // a long one on its way to becoming `res`
  let starting = false;
  let dead = false;

  const clicker = new RecClicker({
    send: (ms) => {
      const s = session();
      if (!s) return;
      if (ms.length > 1) s.sendRawMany(ms);
      else s.sendRaw(ms[0]);
    },
  });
  const live = roll();
  const onMidi = (e: Event) => {
    const m = (e as CustomEvent<Uint8Array>).detail;
    if (!cap || !m?.length || isClick(m)) return; // the app's own clicks echoed back are not the player's
    cap.feed(m);
    live.feed(m, performance.now());
  };

  // ---- before and while recording ----
  const title = h("strong", { class: "fv-tt", role: "status" });
  const count = h("div", { class: "fv-count", "aria-hidden": "true" });
  const hint = h("div", { class: "fv-hello" }, h("b", {}, t("Play and it becomes a score")), h("span"),
    h("button", { type: "button", class: "fv-main", "data-act": "rec-connect", hidden: true, onclick: () => ctx.connect?.() }, t("Connect")));
  const mid = h("div", { class: "fv-mid" }, live.el, hint, count);
  const tempo = stepper({ down: t("Slower"), up: t("Faster") }, "rec-tempo", (d) => setBpm(prefs.bpm + d));
  const slide = h("input", { type: "range", min: String(BPM_MIN), max: String(BPM_MAX), step: "1", "aria-label": t("Tempo"), "data-act": "rec-tempo-slide",
    oninput: () => setBpm(Number(slide.value)) }) as HTMLInputElement;
  const meterSel = h("select", { "aria-label": t("Time signature"), "data-act": "rec-meter", onchange: () => {
    const [b, bt] = meterSel.value.split("/").map(Number);
    prefs.beats = b;
    prefs.beatType = bt;
    savePrefs();
  } }, ...METERS.map(([b, bt]) => h("option", { value: `${b}/${bt}` }, `${b}/${bt}`))) as HTMLSelectElement;
  meterSel.value = `${prefs.beats}/${prefs.beatType}`;
  const pill = (key: "metronome" | "countIn", act: string, text: string) => {
    const b = h("button", { type: "button", class: "fv-pill", "data-act": act, "aria-pressed": String(prefs[key]), onclick: () => {
      prefs[key] = !prefs[key];
      b.setAttribute("aria-pressed", String(prefs[key]));
      savePrefs();
      drawHint();
    } }, text);
    return b;
  };
  const opts = h("div", { class: "fv-recopts" },
    h("div", { class: "fv-rectempo" }, tempo.el, h("div", { class: "slider fv-slide" }, slide)),
    h("div", { class: "fv-recpills" }, meterSel, pill("metronome", "rec-metronome", t("Metronome")), pill("countIn", "rec-countin", t("Count-in"))));
  const shutter = h("button", { type: "button", class: "fv-shut", "data-act": "rec-shutter", onclick: () => (cap ? stop() : start()) });
  const foot = h("div", { class: "fv-recfoot" }, opts, shutter, h("span"));

  function setBpm(v: number) {
    prefs.bpm = Math.max(BPM_MIN, Math.min(BPM_MAX, Math.round(v)));
    setText(tempo.out, `♩ ${prefs.bpm}`);
    slide.value = String(prefs.bpm);
    slide.setAttribute("aria-valuetext", `♩ ${prefs.bpm}`);
    tempo.down.disabled = prefs.bpm <= BPM_MIN;
    tempo.up.disabled = prefs.bpm >= BPM_MAX;
    savePrefs();
  }
  const drawHint = () => {
    const [, text, connect] = hint.children as unknown as HTMLElement[];
    const off = !session();
    if (connect.hidden !== (!off || !ctx.connect)) connect.hidden = !connect.hidden;
    setText(text, off ? t("Connect to the piano to record.") : prefs.countIn ? t("It starts after one bar of count-in.") : t("Bar 1 starts with your first note."));
  };
  const watchPiano = setInterval(drawHint, 500);

  // ---- the result ----
  const pic = sheet();
  const preview = h("div", { class: "fv-preview" }, pic.el);
  const nameIn = h("input", { type: "text", class: "fv-name", "aria-label": t("Title"), "data-act": "rec-name", maxlength: "80", autocomplete: "off", spellcheck: "false",
    onchange: () => void rename(),
    onkeydown: (e: Event) => { if ((e as KeyboardEvent).key === "Enter") nameIn.blur(); } }) as HTMLInputElement;
  const summary = h("p", { class: "fv-hint", "data-out": "rec-summary" });
  const saveBtn = h("button", { type: "button", class: "fv-main", "data-act": "rec-save", onclick: () => void save() }, t("Save"));
  const btn = (act: string, text: string, onclick: (e: Event) => void) => h("button", { type: "button", class: "fv-btn", "data-act": act, onclick }, text);
  const file = (k: "xml" | "mid") => () => { if (res) void exportFile(res.take, k).then((s) => toast(s)); };
  const pianoBtn = btn("rec-to-piano", t("Put into the piano"), () => { if (res) sendToPiano(ctx, res.take); });
  const againBtn = btn("rec-again", t("Record again"), (e) => sure(e, t("Record again without saving this one?"), () => setup()));
  const dropBtn = btn("rec-discard", t("Discard"), (e) => sure(e, t("Discard this recording?"), () => { res = null; me.close(); }));
  const result = h("div", { class: "fv-result" },
    h("div", { class: "fv-reshead" }, nameIn, summary),
    preview,
    h("div", { class: "fv-resacts" },
      h("div", { class: "fv-acts" }, saveBtn, btn("rec-open", t("Open as score"), () => {
        if (!res) return;
        openScore({ xml: res.take.xml, title: res.take.title, written: res.take, last: res.id ? { kind: "recording", id: res.id } : undefined }, () => { if (!dead) void engrave(); });
      })),
      h("div", { class: "fv-acts" }, btn("rec-xml", exportNames().xml, file("xml")), btn("rec-mid", exportNames().mid, file("mid")), pianoBtn),
      h("div", { class: "fv-acts" }, againBtn, dropBtn)));

  const top = h("div", { class: "fv-top" }, iconBtn("close", t("Close"), "rec-close", () => me.close()), h("div", { class: "fv-names" }, title));
  const root = h("div", { class: "fv-record", role: "dialog", "aria-label": t("Record") }, top, mid, result, foot);
  root.dataset.view = "record";

  /** Throwing away what is not kept takes a second tap. */
  function sure(e: Event, question: string, run: () => void) {
    if (!res || res.id) return run();
    confirmTap(e.currentTarget, question, run);
  }
  function state(s: "setup" | "countin" | "rec" | "writing" | "result") {
    root.dataset.state = s;
    mid.hidden = foot.hidden = s === "result";
    result.hidden = s !== "result";
    const on = s === "countin" || s === "rec";
    hint.hidden = on || s === "writing";
    shutter.hidden = opts.hidden = s === "writing";
    opts.classList.toggle("off", on);
    for (const c of opts.querySelectorAll<HTMLInputElement>("button, input, select")) c.disabled = on;
    if (!on) setBpm(prefs.bpm);
    shutter.classList.toggle("stop", on);
    shutter.setAttribute("aria-label", on ? t("Stop") : t("Start recording"));
    awake.set(on);
    if (s === "setup") setText(title, t("New recording"));
    if (s === "writing") setText(title, t("Writing the score…"));
    if (s === "result") setText(title, "");
    if (!on) setText(count, "");
  }
  function setup() {
    res = null;
    pic.clear();
    state("setup");
    shutter.focus({ preventScroll: true });
  }

  const tick = () => {
    const at = performance.now() - t0;
    if (at < lead) {
      const beat = quarterMs(meter) * beatQ(meter);
      setText(count, String((Math.floor(at / beat) % beatsPerBar(meter)) + 1));
      return;
    }
    if (root.dataset.state === "countin") state("rec");
    setText(count, "");
    setText(title, t("Recording · {time} · {n} notes", { time: mmss(at - lead), n: live.count }));
  };
  function start() {
    if (cap || starting) return;
    if (!session()) return toast(t("Connect to the piano to record."), 5000, ctx.connect && { label: t("Connect"), run: ctx.connect });
    if (pianoRecords(ctx)) return;
    // a piano song or a USB file still playing ends first, or it would be under the playing
    const quiet = ctx.hush?.();
    if (!quiet) return begin();
    starting = true;
    void quiet.catch((e) => console.warn("[record]", e)).then((quiet) => {
      starting = false;
      if (quiet !== false && !dead && session() && !pianoRecords(ctx)) begin();
    });
  }
  function begin() {
    meter = { bpm: prefs.bpm, beats: prefs.beats, beatType: prefs.beatType };
    const countInBars = prefs.countIn ? 1 : 0;
    lead = countInBars * barMs(meter);
    cap = new PerformanceCapture();
    t0 = performance.now();
    cap.start({ meter, countInBars, now: () => performance.now() });
    ctx.midi.addEventListener("midi", onMidi);
    if (countInBars || prefs.metronome) clicker.start(meter, { countInBars, metronome: prefs.metronome }, t0);
    live.start(meter, t0, lead);
    state(lead ? "countin" : "rec");
    if (lead) setText(title, t("Count-in…"));
    timer = setInterval(tick, 50);
    tick();
  }
  /** End the recording; null = nothing was played. */
  function end(): ScoreSource | null {
    if (!cap) return null;
    const c = cap;
    cap = null;
    ctx.midi.removeEventListener("midi", onMidi);
    clicker.stop();
    live.stop();
    if (timer) clearInterval(timer);
    timer = null;
    const rec = c.stop();
    if (!rec.notes.length) return null;
    // neither clicks nor a count-in: the player followed no tempo, so the setup's bpm is only a guess (score/transcribe.ts free)
    return { rec, title: t("Recording {date}", { date: stamp(new Date()) }), opts: { follow: true, meter, origin: originOf(rec, meter, prefs.metronome), free: !prefs.metronome && rec.countIn <= 0 } };
  }
  /** End the recording, or the wait for its score, with the result at once; false = there is none. */
  function finish(): boolean {
    const src = writing ?? end();
    writing = null;
    if (!src) return false;
    res = { src, take: writeDown(src), id: null };
    return true;
  }
  function stop() {
    const src = end();
    if (!src) {
      setup();
      return toast(t("Nothing was recorded."));
    }
    writing = src;
    if (!slow(src)) return void (finish() && showResult());
    state("writing");
    void writeDownAsync(src).then((take) => {
      if (writing !== src) return; // the view was closed, or the page went away: finished there
      writing = null;
      res = { src, take, id: null };
      showResult();
    });
  }

  function showResult() {
    if (!res) return;
    nameIn.value = res.take.title;
    setText(summary, takeSummary(res.take));
    drawSaved();
    pianoBtn.hidden = !canSendToPiano(ctx);
    state("result");
    (saveBtn.hidden ? nameIn : saveBtn).focus({ preventScroll: true });
    void engrave();
  }
  function drawSaved() {
    saveBtn.hidden = !recordings();
    saveBtn.disabled = !!res?.id;
    setText(saveBtn, res?.id ? t("Saved") : t("Save"));
  }
  let laidW = 0;
  async function engrave() {
    const r0 = res;
    if (!r0) return;
    try {
      const engine = await loadEngine();
      if (dead || res !== r0 || !me.top) return; // the score view uses the same engine: drawn again when it closes
      laidW = preview.clientWidth;
      const { spread: _s, ...o } = layoutFor({ width: preview.clientWidth, height: preview.clientHeight, layout: "scroll", zoom: 0.9, transpose: 0 });
      const r = engine.load(r0.take.xml, o);
      if (r) {
        pic.draw(r.pages, timemapMarks(r.timemap, r.expansion));
        pic.show(null, 1);
      }
    } catch {
      preview.textContent = t("The score engine could not be loaded.");
    }
  }
  const ro = typeof ResizeObserver === "function" ? new ResizeObserver(() => {
    if (res && !result.hidden && Math.abs(preview.clientWidth - laidW) >= 16) void engrave();
  }) : null;
  ro?.observe(preview);

  async function rename() {
    const name = nameIn.value.trim();
    if (!res || !name || name === res.take.title) {
      if (res && !name) nameIn.value = res.take.title;
      return;
    }
    res.src = { ...res.src, title: name };
    res.take = retitle(res.take, name); // the title is written in the files too
    if (res.id) await recordings()?.rename(res.id, name).catch(() => toast(t("The recording could not be saved.")));
  }
  function keepNow(r: Result): Promise<boolean> {
    if (r.id) return Promise.resolve(true);
    const kept = r.take.title;
    return (r.saving ??= keepTake(r.take).then(async (info) => {
      r.id = info?.id ?? null;
      // renamed while it was being kept: rename() had no id to rename yet
      if (info && r.take.title !== kept) await recordings()?.rename(info.id, r.take.title).catch(() => toast(t("The recording could not be saved.")));
      return !!info;
    }).catch((e) => {
      console.error(e);
      return false;
    }).finally(() => { r.saving = undefined; }));
  }
  async function save() {
    const r = res;
    if (!r || r.saving) return;
    await rename();
    saveBtn.disabled = true;
    const ok = await keepNow(r);
    if (!dead && res === r) drawSaved();
    toast(ok ? t("Saved to recordings.") : t("The recording could not be saved."));
  }

  /** What is on the way out and not kept yet is kept. */
  function keepOnLeave() {
    const src = writing ?? end();
    writing = null;
    if (src && slow(src)) return void keepLater(src);
    if (src) res = { src, take: writeDown(src), id: null };
    const name = nameIn.value.trim();
    if (res && !result.hidden && name && name !== res.take.title) void rename();
    if (res && !res.id) keepAway(res);
  }
  /** A long one is written down after the view has closed - at once should the page go away meanwhile. */
  function keepLater(src: ScoreSource) {
    let done = false;
    const have = (take: Take) => {
      if (done) return;
      done = true;
      window.removeEventListener("pagehide", now);
      keepAway({ src, take, id: null });
    };
    const now = () => have(writeDown(src));
    window.addEventListener("pagehide", now);
    void writeDownAsync(src).then(have);
  }
  function keepAway(r: Result) {
    undraft(r);
    drafts.push(r); // until it is known to be kept
    void keepNow(r).then((ok) => {
      if (ok) undraft(r);
      toast(ok ? t("Saved to recordings.") : t("The recording is kept until the app closes. Open Record to see it again."), 5000);
    });
  }
  const onLeave = () => { if ((cap || writing) && finish()) showResult(); if (res && !res.id && recordings()) void keepNow(res).then(() => { if (!dead) drawSaved(); }); };
  window.addEventListener("pagehide", onLeave);

  const me = mountView(root, () => {
    keepOnLeave();
    dead = true;
    if (timer) clearInterval(timer);
    clearInterval(watchPiano);
    live.stop();
    awake.dispose();
    ro?.disconnect();
    window.removeEventListener("pagehide", onLeave);
    closed();
  });
  drawHint();
  const last = drafts.pop();
  for (const d of drafts) void keepNow(d).then((ok) => { if (ok) undraft(d); });
  if (last) {
    res = last;
    showResult();
    void last.saving?.then(() => { if (!dead && res === last) drawSaved(); }); // it was still being kept
  } else setup();
  return { root, get open() { return me.open; }, close: () => me.close() };
}
