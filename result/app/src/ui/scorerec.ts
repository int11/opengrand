// Record → score (score view 「악보」 → 「녹음」, ui/screens/score.ts): what the player plays on the piano is captured
// from the piano's MIDI out (score/capture.ts), written down as a score (score/transcribe.ts → score/musicxml.ts) and
// shown in the score view; the MusicXML and the recording itself (SMF, score/capture.ts toSmf - the master, lossless)
// can be saved as files.
//  - tempo and meter: from the open score (its tempo at the practice speed, its time signature), else ♩=100 4/4;
//  - count-in (one bar of claves, COUNTIN_KEY) and the metronome (CLICK_ACCENT / CLICK_BEAT) on channel 10, the
//    score player's sounds (score/recclick.ts); bar 1 starts after the count-in. The app's own clicks are not
//    recorded: channel-10 notes coming back from the piano (MIDI thru / local echo) are dropped;
//  - without a count-in bar 1 starts at the first note (with the metronome: at the bar of the clicks it falls in);
//  - not while the score plays, and the score does not play while recording (score.ts asks `recording`).
import { t } from "../i18n.ts";
import { PerformanceCapture, barMs, quarterMs, toSmf, type Meter, type Recording } from "../score/capture.ts";
import { keyName, type Key } from "../score/key.ts";
import { toMusicXml } from "../score/musicxml.ts";
import type { TranscribeOptions } from "../score/transcribe.ts";
import { RecClicker, isClick } from "../score/recclick.ts";
import { readJson, writeJson } from "../state/settings.ts";
import { confirmTap } from "./confirm2.ts";
import type { AppContext } from "./context.ts";
import { h } from "./dom.ts";
import { fileName, saveBytes } from "./savefile.ts";

/** Strings shown only in states a screen test may not reach (for the translation check). */
export const SCORE_REC_STRINGS = [
  "Connect to the piano to record.", "Nothing was recorded.", "Count-in…", "Recording · {time} · {n} notes", "Recording {date}",
  "{n} notes · ♩={bpm} · {meter} · {key}", "Saved {name}.", "This device cannot save files here.", "Discard this recording?",
  "Stop the score first.", "Recorded score", "Transcribed score", "{tonic} major", "{tonic} minor", "Play on the piano. Stop writes it down as a score.",
];

/** A finished recording or song file to write down and show with the result line (save MusicXML / MIDI, discard). */
export interface ScoreSource {
  rec: Recording;
  /** transcriber options beyond the defaults (grid auto, pedal marks) */
  opts: TranscribeOptions;
  title: string;
  /** what 「MIDI 저장」 saves; default the recording as SMF (capture.ts toSmf) */
  smf?: Uint8Array;
  /** the result line's heading; default 「녹음한 악보」 */
  label?: string;
}

// A song written down elsewhere (the Recorder tab's 「악보로 보기」, ui/recscore.ts) waits here until the score view
// shows (ui/screens/score.ts takes it).
let queued: ScoreSource | null = null;
export function queueScoreSource(s: ScoreSource): void {
  queued = s;
}
export function takeScoreSource(): ScoreSource | null {
  const s = queued;
  queued = null;
  return s;
}

export const METERS: readonly [number, number][] = [[2, 4], [3, 4], [4, 4], [5, 4], [3, 8], [6, 8], [9, 8], [12, 8], [2, 2]];
export const BPM_MIN = 30;
export const BPM_MAX = 240;

const REC_KEY = "ca79ng.scoreRec";
interface RecPrefs { metronome: boolean; countIn: boolean }
function loadRecPrefs(): RecPrefs {
  const v = readJson<Partial<RecPrefs>>(REC_KEY, {});
  return { metronome: v.metronome !== false, countIn: v.countIn !== false };
}

export interface ScoreRecorderDeps {
  ctx: AppContext;
  /** tempo and meter of the open score (null = none open) */
  defaults(): Meter | null;
  /** the score is playing now */
  playing(): boolean;
  /** recording started / ended: the score view disables what must not run meanwhile */
  changed(): void;
  /** show the transcription in the score view */
  show(xml: string, title: string): Promise<void>;
  /** the recording is discarded while it is shown: back to what was open before */
  discardShown(): Promise<void>;
  /** the score view shows this transcription now */
  showing(xml: string): boolean;
}

export interface ScoreRecorder {
  /** the 「녹음」 button (opens the setup) */
  button: HTMLButtonElement;
  /** setup / live panel */
  panel: HTMLElement;
  /** the last recording's line with its save / discard actions */
  result: HTMLElement;
  readonly recording: boolean;
  /** write down a recording / song file and show it with the result line */
  present(src: ScoreSource): Promise<void>;
  /** enable / disable after a playback state change */
  sync(): void;
  /** close the setup (another panel opened) */
  close(): void;
  /** the view goes away: a running recording is finished (written down), not lost */
  finish(): Promise<void>;
  dispose(): void;
}

const two = (n: number) => String(n).padStart(2, "0");
const stamp = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;
/** "G major" in the UI language. */
const keyText = (k: Key) => {
  const [tonic, mode] = keyName(k).split(" ");
  return mode === "minor" ? t("{tonic} minor", { tonic }) : t("{tonic} major", { tonic });
};
const clock = (ms: number) => { const s = Math.max(0, Math.floor(ms / 1000)); return `${Math.floor(s / 60)}:${two(s % 60)}`; };

/** Where bar 1 begins in a recording made without a count-in (see the header). */
export function originFor(rec: Recording, m: Meter, metronome: boolean): number | undefined {
  if (rec.countIn > 0) return undefined; // the recording's own
  const first = rec.notes.reduce((a, n) => Math.min(a, n.on), Infinity);
  if (!isFinite(first)) return 0;
  if (!metronome) return first;
  const bar = barMs(m);
  return Math.max(0, Math.floor((first + quarterMs(m) / 2) / bar)) * bar;
}

export function scoreRecorder(deps: ScoreRecorderDeps): ScoreRecorder {
  const { ctx } = deps;
  const prefs = loadRecPrefs();
  const savePrefs = () => writeJson(REC_KEY, prefs);
  let cap: PerformanceCapture | null = null;
  let meter: Meter | null = null;
  let liveTimer: ReturnType<typeof setInterval> | null = null;
  let last: { xml: string; smf: Uint8Array; title: string } | null = null;
  const session = () => ctx.session();
  const clicker = new RecClicker({
    send: (ms) => {
      const s = session();
      if (!s) return;
      if (ms.length > 1) s.sendRawMany(ms);
      else s.sendRaw(ms[0]);
    },
  });
  const onMidi = (e: Event) => {
    const m = (e as CustomEvent<Uint8Array>).detail;
    if (!cap || !m?.length || isClick(m)) return; // the app's own clicks echoed back are not the player's
    cap.feed(m);
  };

  const press = (b: HTMLElement, on: boolean) => {
    b.classList.toggle("on", on);
    b.setAttribute("aria-pressed", String(on));
  };
  const bpmIn = h("input", { type: "number", id: "score-rec-bpm", min: String(BPM_MIN), max: String(BPM_MAX), step: "1", inputmode: "numeric", "aria-label": t("Tempo") }) as HTMLInputElement;
  const meterSel = h("select", { id: "score-rec-meter", "aria-label": t("Time signature") },
    ...METERS.map(([b, bt]) => h("option", { value: `${b}/${bt}` }, `${b}/${bt}`))) as HTMLSelectElement;
  const metroBtn = h("button", { type: "button", "data-act": "score-rec-metronome", onclick: () => { prefs.metronome = !prefs.metronome; savePrefs(); draw(); } }, t("Metronome"));
  const countBtn = h("button", { type: "button", "data-act": "score-rec-countin", onclick: () => { prefs.countIn = !prefs.countIn; savePrefs(); draw(); } }, t("Count-in"));
  const startBtn = h("button", { type: "button", class: "primary", "data-act": "score-rec-start", onclick: () => start() }, t("Start recording"));
  const stopBtn = h("button", { type: "button", class: "primary", "data-act": "score-rec-stop", hidden: true, onclick: () => void stop() }, t("Stop"));
  const live = h("p", { class: "score-rec-live", id: "score-rec-live", role: "status" });
  const note = h("p", { class: "muted score-rec-note", id: "score-rec-note" }, t("Play on the piano. Stop writes it down as a score."));
  const group = (label: string, ...kids: (HTMLElement | string)[]) => h("div", { class: "score-group" }, h("span", { class: "score-label" }, label), ...kids);
  const setup = h("div", { class: "score-tools score-rec-setup" },
    group(t("Tempo"), h("span", { class: "score-val" }, "♩="), bpmIn),
    group(t("Time signature"), meterSel),
    group(t("Metronome"), metroBtn, countBtn));
  const panel = h("div", { class: "score-rec", id: "score-rec", hidden: true }, setup, h("div", { class: "score-rec-go" }, startBtn, stopBtn, live), note);

  const resultText = h("span", { class: "score-rec-sum", id: "score-rec-sum" });
  const resultMsg = h("span", { class: "muted score-rec-msg", id: "score-rec-msg", role: "status" });
  const save = async (kind: "xml" | "mid") => {
    if (!last) return;
    const name = fileName(last.title, kind === "xml" ? "musicxml" : "mid");
    const ok = kind === "xml"
      ? await saveBytes(name, new TextEncoder().encode(last.xml), "application/vnd.recordare.musicxml+xml")
      : await saveBytes(name, last.smf, "audio/midi");
    resultMsg.textContent = ok ? t("Saved {name}.", { name }) : t("This device cannot save files here.");
  };
  const saveXml = h("button", { type: "button", "data-act": "score-rec-save-xml", onclick: () => void save("xml") }, t("Save MusicXML"));
  const saveMid = h("button", { type: "button", "data-act": "score-rec-save-mid", onclick: () => void save("mid") }, t("Save MIDI"));
  const discard = h("button", { type: "button", "data-act": "score-rec-discard", onclick: (e: Event) => {
    confirmTap(e.currentTarget, t("Discard this recording?"), () => void drop());
  } }, t("Discard"));
  const resultLabel = h("b", {}, t("Recorded score"));
  const result = h("div", { class: "score-rec-result", id: "score-rec-result", hidden: true },
    h("div", { class: "score-rec-info" }, resultLabel, " ", resultText, " ", resultMsg),
    h("div", { class: "score-rec-acts" }, saveXml, saveMid, discard));

  const button = h("button", { type: "button", "data-act": "score-record", onclick: () => {
    if (panel.hidden) open();
    else if (!cap) panel.hidden = true;
    draw();
  } }, t("Record")) as HTMLButtonElement;

  const open = () => {
    const d = deps.defaults() ?? { bpm: 100, beats: 4, beatType: 4 };
    bpmIn.value = String(Math.max(BPM_MIN, Math.min(BPM_MAX, Math.round(d.bpm))));
    const v = `${d.beats}/${d.beatType}`;
    if (!METERS.some(([b, bt]) => `${b}/${bt}` === v)) meterSel.append(h("option", { value: v }, v));
    meterSel.value = v;
    live.textContent = "";
    panel.hidden = false;
  };

  function draw() {
    const rec = !!cap;
    const playing = deps.playing();
    press(button, !panel.hidden);
    button.disabled = playing && !rec;
    press(metroBtn, prefs.metronome);
    press(countBtn, prefs.countIn);
    for (const c of [bpmIn, meterSel, metroBtn, countBtn]) (c as HTMLInputElement).disabled = rec;
    startBtn.hidden = rec;
    startBtn.disabled = playing;
    stopBtn.hidden = !rec;
    panel.classList.toggle("on", rec);
    if (!rec && playing && !panel.hidden) live.textContent = t("Stop the score first.");
  }

  const tickLive = () => {
    if (!cap || !meter) return;
    const r = cap.snapshot();
    live.textContent = r.length < r.countIn ? t("Count-in…") : t("Recording · {time} · {n} notes", { time: clock(r.length - r.countIn), n: r.notes.length });
  };

  function start() {
    if (cap || deps.playing()) return;
    if (!session()) {
      live.textContent = t("Connect to the piano to record.");
      return;
    }
    const [b, bt] = meterSel.value.split("/").map(Number);
    const bpm = Math.max(BPM_MIN, Math.min(BPM_MAX, Math.round(Number(bpmIn.value) || 100)));
    bpmIn.value = String(bpm);
    meter = { bpm, beats: b || 4, beatType: bt || 4 };
    const countInBars = prefs.countIn ? 1 : 0;
    cap = new PerformanceCapture();
    const t0 = performance.now();
    cap.start({ meter, countInBars, now: () => performance.now() });
    ctx.midi.addEventListener("midi", onMidi);
    if (countInBars || prefs.metronome) clicker.start(meter, { countInBars, metronome: prefs.metronome }, t0);
    liveTimer = setInterval(tickLive, 250);
    tickLive();
    draw();
    deps.changed();
  }

  const end = (): Recording | null => {
    if (!cap) return null;
    ctx.midi.removeEventListener("midi", onMidi);
    clicker.stop();
    if (liveTimer) clearInterval(liveTimer);
    liveTimer = null;
    const r = cap.stop();
    cap = null;
    return r;
  };

  async function stop() {
    const r = end();
    const m = meter;
    draw();
    deps.changed();
    if (!r || !m) return;
    if (!r.notes.length) {
      live.textContent = t("Nothing was recorded.");
      return;
    }
    live.textContent = "";
    await present({ rec: r, title: t("Recording {date}", { date: stamp(new Date()) }), opts: { follow: true, meter: m, origin: originFor(r, m, prefs.metronome) } });
  }

  async function present(src: ScoreSource) {
    const { rec: r, title } = src;
    const { xml, transcription: tr } = toMusicXml(r, { title, grid: "auto", pedal: true, ...src.opts });
    const smf = src.smf ?? toSmf(r, { key: tr.key });
    last = { xml, smf, title };
    const m = tr.meter;
    resultLabel.textContent = src.label ?? t("Recorded score");
    resultText.textContent = t("{n} notes · ♩={bpm} · {meter} · {key}", { n: r.notes.length, bpm: Math.round(m.bpm), meter: `${m.beats}/${m.beatType}`, key: keyText(tr.key) });
    resultMsg.textContent = "";
    result.hidden = false;
    panel.hidden = true;
    draw();
    await deps.show(xml, title);
  }

  async function drop() {
    const was = last;
    last = null;
    result.hidden = true;
    if (was && deps.showing(was.xml)) await deps.discardShown();
  }

  draw();
  return {
    button,
    panel,
    result,
    get recording() { return !!cap; },
    present,
    sync: () => draw(),
    close() {
      if (!cap) panel.hidden = true;
      draw();
    },
    finish: () => (cap ? stop() : Promise.resolve()),
    dispose() {
      end();
    },
  };
}
