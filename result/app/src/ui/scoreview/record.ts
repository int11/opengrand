// The recording view: tempo, meter, metronome and count-in are chosen, the piano is played, and the end is a score.
//  - what is recorded is the piano's MIDI out (score/capture.ts); the app's own clicks coming back are left out;
//  - with a count-in bar 1 begins after it, without one at the first note (written.ts originOf);
//  - nothing played is lost: the recording itself goes into the app's recordings while it is played and again when it
//    ends, before anything is made of it (keep.ts); the score follows into the same entry, and where it cannot be
//    written down the recording stays. Closing the view (its button, back, Esc) leaves it there, or - where it cannot be
//    kept - here until the view opens again. Only 「discard」 and 「record again」 throw it away, each after a second tap;
//  - the piano gone while it records ends the recording: nothing more would come.
import { t } from "../../i18n.ts";
import { PerformanceCapture, barMs, quarterMs, type Meter, type Recording } from "../../score/capture.ts";
import { loadEngine } from "../../score/load.ts";
import { RecClicker, beatsPerBar, isClick } from "../../score/recclick.ts";
import { sameScore } from "../../score/samescore.ts";
import { beatQ, timemapMarks } from "../../score/timeline.ts";
import { recordings } from "../../state/recordings.ts";
import { readJson, writeJson } from "../../state/settings.ts";
import { confirmTap } from "../confirm2.ts";
import type { AppContext } from "../context.ts";
import { h } from "../dom.ts";
import { BPM_MAX, BPM_MIN, METERS, type ScoreSource } from "../scorerec.ts";
import { correctedOf } from "./edited.ts";
import { exportFile, exportNames, type Written } from "./exports.ts";
import { Slot, begin as beginLive, keepsRaw } from "./keep.ts";
import { mountView } from "./layers.ts";
import { lost, onLost } from "./link.ts";
import { iconBtn, keepAwake, pianoRecords, setText, stepper, toast } from "./parts.ts";
import { mmss } from "./prefs.ts";
import { roll } from "./roll.ts";
import { layoutFor, sheet } from "./sheet.ts";
import { numbered } from "./names.ts";
import { openTapsView } from "./taps.ts";
import { canSendToPiano, sendToPiano } from "./topiano.ts";
import type { ScoreDoc } from "./view.ts";
import { originOf, rawTake, retitle, slow, stamp, storedSource, takeSummary, writeDown, writeDownAsync, type Take } from "./written.ts";

const REC_KEY = "ca79ng.scoreRec";
/** `auto`: played freely, the time signature is looked for in the playing */
interface RecPrefs { metronome: boolean; countIn: boolean; bpm: number; beats: number; beatType: number; auto: boolean }
function loadRecPrefs(): RecPrefs {
  const v = readJson<Partial<RecPrefs>>(REC_KEY, {});
  const m = METERS.find(([b, bt]) => b === v.beats && bt === v.beatType) ?? [4, 4];
  const bpm = Math.round(Number(v.bpm)) || 100;
  // off unless chosen: a player's own time is not the metronome's (owner 2026-12-23). Before `auto` was there they were
  // on by default, and stored as soon as the view opened: no choice
  const chosen = typeof v.auto === "boolean";
  return { metronome: chosen && v.metronome === true, countIn: chosen && v.countIn === true, bpm: Math.max(BPM_MIN, Math.min(BPM_MAX, bpm)), beats: m[0], beatType: m[1], auto: v.auto !== false };
}

interface Result {
  src: ScoreSource;
  take: Take;
  /** its entry in the app's recordings */
  slot: Slot;
  /** its entry stays: the user saved it, or closed the view, and that worked. Until then it may be in its entry
   *  already, and 「discard」 takes it out */
  stays?: boolean;
}
/** This often what is being played is kept, when there is more of it. */
export const AUTOSAVE_MS = 5000;
/** The score waits this long for the recording to be kept first; a store that takes longer goes on beside it. */
const KEEP_FIRST_MS = 1500;
/** The recordings that could not be kept when the view closed, oldest first: when it opens again the last one is shown
 *  and the others are tried again. */
let drafts: Result[] = [];
export function _resetRecordForTests(): void { drafts = []; }
const undraft = (r: Result) => { drafts = drafts.filter((d) => d !== r); };
/** Has the open view something that is in this page only? */
let unkept: () => boolean = () => false;
const onUnload = (e: BeforeUnloadEvent) => {
  if (!drafts.length && !unkept()) return;
  e.preventDefault(); // the browser asks before it closes the page
  e.returnValue = "";
};

export interface RecordView {
  readonly root: HTMLElement;
  readonly open: boolean;
  /** something is being played into it (from the count-in on) */
  readonly recording: boolean;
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
  let writing: ScoreSource | null = null; // on its way to becoming `res`
  let slot = new Slot(); // of the recording under way or being written
  let live1: ReturnType<typeof beginLive> | null = null; // its mark in the store while it is not finished
  let name = "";
  let keptEvents = 0;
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
  /** Neither the metronome nor the count-in: no tempo is given, and a time signature only when one is chosen. */
  const isFree = () => !prefs.metronome && !prefs.countIn;
  const AUTO = "auto";
  const autoOpt = h("option", { value: AUTO }, t("Auto meter"));
  const meterSel = h("select", { "aria-label": t("Time signature"), "data-act": "rec-meter", onchange: () => {
    if (isFree()) prefs.auto = meterSel.value === AUTO;
    if (meterSel.value !== AUTO) [prefs.beats, prefs.beatType] = meterSel.value.split("/").map(Number);
    savePrefs();
  } }, autoOpt, ...METERS.map(([b, bt]) => h("option", { value: `${b}/${bt}` }, `${b}/${bt}`))) as HTMLSelectElement;
  const pill = (key: "metronome" | "countIn", act: string, text: string) => {
    const b = h("button", { type: "button", class: "fv-pill", "data-act": act, "aria-pressed": String(prefs[key]), onclick: () => {
      prefs[key] = !prefs[key];
      b.setAttribute("aria-pressed", String(prefs[key]));
      savePrefs();
      drawHint();
    } }, text);
    return b;
  };
  const tempoRow = h("div", { class: "fv-rectempo" }, tempo.el, h("div", { class: "slider fv-slide" }, slide));
  const opts = h("div", { class: "fv-recopts" },
    tempoRow,
    h("div", { class: "fv-recpills" }, meterSel, pill("metronome", "rec-metronome", t("Metronome")), pill("countIn", "rec-countin", t("Count-in"))));
  const shutter = h("button", { type: "button", class: "fv-shut", "data-act": "rec-shutter", onclick: () => (cap ? stop() : start()) });
  const foot = h("div", { class: "fv-recfoot" }, opts, shutter, h("span"));

  function setBpm(v: number) {
    prefs.bpm = Math.max(BPM_MIN, Math.min(BPM_MAX, Math.round(v)));
    drawBpm();
    savePrefs();
  }
  function drawBpm() {
    setText(tempo.out, `♩ ${prefs.bpm}`);
    slide.value = String(prefs.bpm);
    slide.setAttribute("aria-valuetext", `♩ ${prefs.bpm}`);
    tempo.down.disabled = prefs.bpm <= BPM_MIN;
    tempo.up.disabled = prefs.bpm >= BPM_MAX;
  }
  const drawHint = () => {
    const [, text, connect] = hint.children as unknown as HTMLElement[];
    const off = lost(ctx);
    if (connect.hidden !== (!off || !ctx.connect)) connect.hidden = !connect.hidden;
    const free = isFree();
    if (tempoRow.hidden !== free) tempoRow.hidden = free;
    if (autoOpt.disabled === free) autoOpt.disabled = autoOpt.hidden = !free;
    const v = free && prefs.auto ? AUTO : `${prefs.beats}/${prefs.beatType}`;
    if (meterSel.value !== v) meterSel.value = v;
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
  const unsaved = h("p", { class: "fv-unsaved", role: "alert", "data-out": "rec-unsaved" });
  const saveBtn = h("button", { type: "button", class: "fv-main", "data-act": "rec-save", onclick: () => void save() }, t("Save"));
  const btn = (act: string, text: string, onclick: (e: Event) => void) => h("button", { type: "button", class: "fv-btn", "data-act": act, onclick }, text);
  /** The score as it is shown. */
  const shown = (w: Take) => w.corrected?.xml ?? w.xml;
  /** What leaves the app. A corrected score sounds as it is written, not as it was played (as view.ts outgoing). */
  async function out(run: (w: Written) => void) {
    const r = res;
    if (!r) return;
    const { title, corrected, smf } = r.take, xml = shown(r.take);
    if (corrected && sound?.xml !== xml) await engrave();
    if (dead || res !== r) return;
    if (corrected && sound?.xml !== xml) return void toast(t("This score could not be read."));
    run({ title, xml, smf: corrected ? sound!.midi : smf });
  }
  const file = (k: "xml" | "mid") => () => void out((w) => void exportFile(w, k).then((s) => toast(s)));
  const pianoBtn = btn("rec-to-piano", t("Put into the piano"), () => void out((w) => sendToPiano(ctx, w, () => { if (!dead && undrawn) void engrave(); })));
  const againBtn = btn("rec-again", t("Record again"), (e) => sure(e, t("Record again without saving this one?"), () => { drop(); setup(); }));
  const dropBtn = btn("rec-discard", t("Discard"), (e) => sure(e, t("Discard this recording?"), () => { drop(); me.close(); }));
  const openBtn = btn("rec-open", t("Open as score"), () => {
    const r = res;
    if (!r) return;
    const { take, slot } = r;
    const doc: ScoreDoc = { xml: shown(take), of: take.corrected?.of, title: take.title, written: take, ownKept: true, last: slot.id ? { kind: "recording", id: slot.id } : undefined,
      keep: slot.id || !recordings() ? undefined : async (corrected) => {
        r.take = { ...r.take, corrected };
        const ok = await keepNow(r, true);
        r.stays ||= ok;
        return ok ? r.slot.id : null;
      } };
    openScore(doc, () => {
      follow(r, doc);
      if (!dead && res === r) showResult();
    });
  });
  /** `d`, opened from here, has closed: what was corrected there is in the result from now on. */
  function follow(r: Result, d: ScoreDoc) {
    const c = correctedOf(d), { take, slot } = r;
    if (!sameScore(d.of ?? d.xml, take.xml)) { // another window had put another score into its entry, and it was read again
      const { corrected: _, ...rest } = take;
      r.take = { ...rest, title: d.title, xml: d.of ?? d.xml, ...(c && { corrected: c }) };
      return void recordings()?.get(slot.id!).then((e) => {
        if (!e || r.take.xml !== (d.of ?? d.xml)) return;
        r.take = { ...r.take, info: e.info };
        slot.read(r.take);
        if (!dead && res === r) { setText(summary, takeSummary(r.take)); drawSaved(); }
      }).catch((e) => console.error("[recordings]", e));
    }
    if (c?.xml === take.corrected?.xml) return;
    r.take = { ...take, corrected: c };
    if (slot.id || slot.busy) void keepNow(r).then(() => { if (!dead && res === r) drawSaved(); });
  }
  const tapsBtn = btn("rec-taps", t("Tap the beats"), async () => {
    const r = res;
    if (!r) return;
    tapsBtn.disabled = true;
    const kept = r.slot.id && r.slot.has(r.take) ? await storedSource(r.slot.id).catch(() => null) : null; // changed in another window meanwhile
    tapsBtn.disabled = false;
    if (dead || res !== r) return;
    openTapsView(ctx, { src: r.src, old: r.take.xml ? kept?.old ?? { ...r.take, xml: shown(r.take) } : null, meter: r.take.meter, edited: kept?.edited ?? !!r.take.corrected, taps: (kept ?? r.take.info.made)?.taps, keep: async (take) => {
      r.take = retitle(take, r.take.title);
      if (r.slot.id || r.slot.busy) return (await keepNow(r)) || r.slot.gone; // in its entry already: the same entry
      return true;
    } }, () => { if (!dead && res === r) showResult(); });
  });
  const xmlBtn = btn("rec-xml", exportNames().xml, file("xml"));
  const midBtn = btn("rec-mid", exportNames().mid, file("mid"));
  const result = h("div", { class: "fv-result" },
    h("div", { class: "fv-reshead" }, nameIn, summary, unsaved),
    preview,
    h("div", { class: "fv-resacts" },
      h("div", { class: "fv-acts" }, saveBtn, openBtn, tapsBtn),
      h("div", { class: "fv-acts" }, xmlBtn, midBtn, pianoBtn),
      h("div", { class: "fv-acts" }, againBtn, dropBtn)));

  const top = h("div", { class: "fv-top" }, iconBtn("close", t("Close"), "rec-close", () => me.close()), h("div", { class: "fv-names" }, title));
  const root = h("div", { class: "fv-record", role: "dialog", "aria-label": t("Record") }, top, mid, result, foot);
  root.dataset.view = "record";

  const saved = (r: Result) => !!r.stays && r.slot.has(r.take);
  /** Throwing away what the user has not kept takes a second tap. */
  function sure(e: Event, question: string, run: () => void) {
    if (!res || saved(res)) return run();
    confirmTap(e.currentTarget, question, run);
  }
  function drop() {
    if (res && !res.stays) void res.slot.drop();
    res = null;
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
    if (!on) drawBpm();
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
    setText(title, t("Recording · {time} · {n} notes", { time: mmss(at - lead), n: live.count }) + (slot.why ? ` · ${t("Not saved yet")}` : ""));
  };
  function start() {
    if (cap || starting) return;
    if (lost(ctx)) return toast(t("Connect to the piano to record."), 5000, ctx.connect && { label: t("Connect"), run: ctx.connect });
    if (pianoRecords(ctx)) return;
    // a piano song or a USB file still playing ends first, or it would be under the playing
    const quiet = ctx.hush?.();
    if (!quiet) return begin();
    starting = true;
    void quiet.catch((e) => console.warn("[record]", e)).then((quiet) => {
      starting = false;
      if (quiet !== false && !dead && !lost(ctx) && !pianoRecords(ctx)) begin();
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
    slot = new Slot();
    live1?.end();
    live1 = keepsRaw() ? beginLive() : null;
    name = t("Recording {date}", { date: stamp(new Date()) });
    const mine = name;
    void recordings()?.list().then((l) => { if (name === mine) name = numbered(mine, l); }).catch(() => {}); // a second one this minute
    keptEvents = 0;
    if (live1) saver = setInterval(autosave, AUTOSAVE_MS);
    timer = setInterval(tick, 50);
    tick();
  }
  let saver: ReturnType<typeof setInterval> | undefined;
  /** What has been played so far, should the app end now. */
  function autosave() {
    if (!cap || !live1) return;
    const rec = cap.snapshot();
    if (!rec.notes.length || rec.events.length === keptEvents) return;
    keptEvents = rec.events.length;
    const s = slot, before = s.why;
    void s.put(rawTake(sourceOf(rec), live1.who)).then((ok) => {
      if (ok || s !== slot || !cap) return;
      keptEvents = 0; // tried again in a few seconds, played on or not
      if (!before) toast(t("What you are playing is not being saved. {e} It stays here as long as this page is open.", { e: s.why }), 10000);
    });
  }
  // neither clicks nor a count-in: the player followed no tempo, so the setup's bpm is only a guess (score/transcribe.ts free)
  const sourceOf = (rec: Recording): ScoreSource => {
    const free = !prefs.metronome && rec.countIn <= 0;
    return { rec, title: name, opts: { follow: true, meter: free && prefs.auto ? undefined : meter, origin: originOf(rec, meter, prefs.metronome), free } };
  };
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
    clearInterval(saver);
    const rec = c.stop();
    if (rec.notes.length) return sourceOf(rec);
    live1?.end();
    return null;
  }
  /** The score, or the recording itself when it cannot be written down. */
  function written(src: ScoreSource): Take {
    try {
      return writeDown(src);
    } catch (e) {
      console.error("[record]", e);
      return rawTake(src);
    }
  }
  function stop() {
    const src = end();
    if (!src) {
      setup();
      return toast(t("Nothing was recorded."));
    }
    if (!live1 && !slow(src)) return have(src, written(src));
    writing = src;
    state("writing");
    const score = live1
      ? Promise.race([slot.put(rawTake(src, live1.who)), new Promise((r) => setTimeout(r, KEEP_FIRST_MS))]).then(() => (writing === src ? writeDownAsync(src) : null))
      : writeDownAsync(src);
    void score.catch((e) => {
      console.error("[record]", e);
      return rawTake(src);
    }).then((take) => {
      if (writing !== src || !take) return; // the view was closed, or the page went away: finished there
      writing = null;
      have(src, take);
    });
  }
  function have(src: ScoreSource, take: Take) {
    res = { src, take, slot };
    const r = res;
    if (live1) void keepNow(r).then(() => { if (!dead && res === r) drawSaved(); }).finally(live1.end);
    showResult();
  }

  function showResult() {
    if (!res) return;
    nameIn.value = res.take.title;
    setText(summary, takeSummary(res.take));
    drawSaved();
    pianoBtn.hidden = !canSendToPiano(ctx);
    openBtn.hidden = xmlBtn.hidden = !res.take.xml;
    setText(midBtn, exportNames(!!res.take.corrected).mid);
    state("result");
    (saveBtn.hidden ? nameIn : saveBtn).focus({ preventScroll: true });
    void engrave();
  }
  function drawSaved() {
    saveBtn.hidden = !recordings();
    const is = !!res && saved(res);
    saveBtn.disabled = is;
    setText(saveBtn, is ? t("Saved") : t("Save"));
    const why = res?.slot.why;
    setText(unsaved, why ? t("Not saved. {e} Save it again, or save it as a file.", { e: why }) : "");
  }
  let laidW = 0;
  let undrawn = false;
  let sound: { xml: string; midi: Uint8Array } | null = null; // of the corrected score drawn last, as the engraver plays it
  let drawing: AbortController | null = null;
  async function engrave() {
    drawing?.abort();
    const r0 = res;
    if (!r0) return;
    if (!r0.take.xml) {
      pic.clear();
      preview.replaceChildren(h("p", { class: "fv-hint" }, t("This recording could not be written down as a score. The playing itself is safe: it stays in My recordings, and opening it there tries again.")));
      return;
    }
    if (pic.el.parentNode !== preview) preview.replaceChildren(pic.el);
    try {
      const engine = await loadEngine();
      if (dead || res !== r0) return;
      undrawn = !me.top;
      if (undrawn) return; // the score view uses the same engine: drawn when what is over this view closes
      laidW = preview.clientWidth;
      const { spread: _s, ...o } = layoutFor({ width: preview.clientWidth, height: preview.clientHeight, layout: "scroll", zoom: 0.9, transpose: 0 });
      const j = (drawing = new AbortController());
      const xml = shown(r0.take);
      const r = await engine.load(xml, o, { signal: j.signal, more: (p, i, _n, r) => {
        if (!i) pic.draw([], timemapMarks(r.timemap, r.expansion, r.written));
        pic.add(p);
        if (!i) pic.look();
      } }).catch((e) => { if (!j.signal.aborted) throw e; });
      if (r) sound = { xml, midi: r.midi };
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
    const { slot, take } = res;
    if (!slot.id && !slot.busy) return;
    if (!(await slot.put(take)) && !slot.gone) toast(t("The recording could not be saved."));
    if (!dead && res?.slot === slot) drawSaved();
  }
  const keepNow = (r: Result, asked = false): Promise<boolean> => r.slot.put(r.take, asked);
  let saving = false;
  async function save() {
    const r = res;
    if (!r || saving) return;
    saving = true;
    saveBtn.disabled = true;
    await rename();
    const ok = await keepNow(r, true);
    r.stays ||= ok;
    saving = false;
    if (!dead && res === r) drawSaved();
    toast(ok ? t("Saved to recordings.") : t("The recording could not be saved."));
  }

  /** What is on the way out and not kept yet is kept. */
  function keepOnLeave() {
    const src = writing ?? end();
    writing = null;
    if (src && (live1 || slow(src))) return keepLater(src);
    if (src) res = { src, take: written(src), slot };
    const name = nameIn.value.trim();
    if (res && !result.hidden && name && name !== res.take.title) void rename();
    if (res && !saved(res)) keepAway(res);
  }
  /** The recording at once, its score after the view has closed. */
  function keepLater(src: ScoreSource) {
    const r: Result = { src, take: rawTake(src), slot };
    const l = live1;
    if (l) keepAway(r); // no longer marked live: it is in the list from now on
    let done = false;
    const have = (take: Take | null) => {
      if (done) return;
      done = true;
      window.removeEventListener("pagehide", now);
      if (take) r.take = take;
      if (!l) keepAway(r);
      else void keepNow(r).then((ok) => { if (ok || r.slot.gone) undraft(r); }).finally(l.end);
    };
    const now = () => { if (!l) have(written(src)); }; // the page goes away: with `l` the recording is kept already
    window.addEventListener("pagehide", now);
    void writeDownAsync(src).then(have, (e) => {
      console.error("[record]", e);
      have(null);
    });
  }
  function keepAway(r: Result) {
    undraft(r);
    drafts.push(r); // until it is known to be kept
    void keepNow(r).then((ok) => {
      r.stays ||= ok;
      if (ok || r.slot.gone) undraft(r);
      if (r.slot.gone) return;
      toast(ok ? t("Saved to recordings.") : t("The recording is kept until the app closes. Open Record to see it again."), 5000);
    });
  }
  const onLeave = () => {
    if (live1) {
      if (cap) stop(); // kept first of all, still marked: should the page be gone now, the next start says so
      else if (res && !res.slot.has(res.take)) void keepNow(res);
      return;
    }
    const src = writing ?? end();
    writing = null;
    if (src) have(src, written(src));
    const r = res;
    if (r && !saved(r) && recordings()) void keepNow(r).then((ok) => { r.stays ||= ok; if (!dead && res === r) drawSaved(); });
  };
  const onHide = () => { if (document.hidden) autosave(); };
  window.addEventListener("pagehide", onLeave);
  window.addEventListener("beforeunload", onUnload); // stays: a recording may wait in `drafts` after the view closed
  unkept = () => (cap ? live.count > 0 : writing ? !slot.id || slot.busy || !!slot.why : (!!res && !res.slot.gone && !res.slot.has(res.take)));
  document.addEventListener("visibilitychange", onHide);
  const offLost = onLost(ctx, () => {
    if (!cap) return;
    stop();
    toast(t("The connection to the piano was lost, so the recording ended there."), 6000);
  });

  const me = mountView(root, () => {
    keepOnLeave();
    dead = true;
    drawing?.abort();
    unkept = () => false;
    if (timer) clearInterval(timer);
    clearInterval(watchPiano);
    live.stop();
    awake.dispose();
    ro?.disconnect();
    window.removeEventListener("pagehide", onLeave);
    document.removeEventListener("visibilitychange", onHide);
    offLost();
    clearInterval(saver);
    closed();
  });
  drawHint();
  const last = drafts.pop();
  for (const d of drafts) void keepNow(d).then((ok) => { if (ok || d.slot.gone) undraft(d); });
  if (last) {
    res = last;
    showResult();
    // it was still being kept, or could not be: tried again
    void keepNow(last).then((ok) => { last.stays ||= ok; if (!dead && res === last) drawSaved(); });
  } else setup();
  return { root, get open() { return me.open; }, get recording() { return !!cap; }, close: () => me.close() };
}
