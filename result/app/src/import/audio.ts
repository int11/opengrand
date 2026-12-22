// A piano audio file (mp3, m4a, wav, flac, ogg: whatever the browser decodes) heard into notes, as a source for the
// score view: the piano can play it and the transcriber (score/transcribe.ts) writes it down.
//   decode (the browser, straight to the model's rate) -> mono -> worker (audioworker.ts) -> Recording -> ScoreSource
// Solo piano only: other instruments and voices become wrong notes. Callers sit behind `typeof __NO_SCORE__ ===
// "undefined"`, which keeps this out of the panel; the worker, ONNX Runtime and the models are files fetched on use.
import { t } from "../i18n.ts";
import { toSmf } from "../score/capture.ts";
import type { ScoreSource } from "../ui/scorerec.ts";
import { AUDIO_MODELS, DEFAULT_MODELS, MODELS_DIR, bestModel, type ModelId } from "./audiomodels.ts";
import { heardToRecording, type Heard } from "./audionotes.ts";
import type { AudioJob, AudioReply } from "./audioworker.ts";

declare const __AUDIO_WORKER__: string | undefined;
declare const __AUDIO_WASM__: string | undefined;
const WORKER_URL: string = typeof __AUDIO_WORKER__ === "string" ? __AUDIO_WORKER__ : "";
const WASM_URL: string = typeof __AUDIO_WASM__ === "string" ? __AUDIO_WASM__ : "";

/** The browser decodes the whole file at once, 10 MB (mono) to 40 MB (44.1 kHz stereo, resampled) a minute. */
export const MAX_MINUTES = 20;
/** A file that does not say how long it is may be this big: MAX_MINUTES of ordinary music (160 kbit/s). */
const MAX_UNKNOWN_BYTES = MAX_MINUTES * 60 * 20_000;
/** Fewer notes than this is not a piano piece. */
const MIN_NOTES = 4;

/** Strings a screen test may not reach (for the translation check). The one on an unknown length is in
 *  ui/musicimport.strings.ts: not in the panel's table. */
export const AUDIO_STRINGS = [
  "This audio file could not be read.", "The audio is longer than {n} minutes.", "No piano notes were heard.",
  "The transcription model could not be loaded.", "The transcription stopped: {e}", "Transcribed from audio",
];

export type AudioStage = "decode" | "model" | "listen" | "write";
export interface AudioProgress {
  stage: AudioStage;
  /** 0..1 over the whole job, never backwards */
  done: number;
}
export interface AudioOptions {
  onProgress?: (p: AudioProgress) => void;
  signal?: AbortSignal;
  /** default: the best this build has */
  model?: ModelId;
}

/** This build and browser can transcribe audio. */
export function audioAvailable(): boolean {
  return !!backend.worker && typeof OfflineAudioContext === "function";
}

/** The model a transcription here will use: the accurate one needs 2.5 GB of memory. */
export async function audioModel(): Promise<ModelId> {
  const gb = (navigator as { deviceMemory?: number }).deviceMemory ?? 8; // the browser says 8 for 8 and more
  return gb < 8 ? "basic-pitch" : bestModel(await backend.models());
}

/** What touches the browser (tests replace it). */
export interface AudioBackend {
  /** seconds, or null when the file does not say */
  duration(file: Blob): Promise<number | null>;
  /** mono samples */
  decode(file: Blob, rate: number, signal?: AbortSignal): Promise<Float32Array>;
  models(): Promise<unknown>;
  worker: (() => Worker) | null;
}

const browser: AudioBackend = {
  duration: (file) =>
    new Promise((done) => {
      const url = URL.createObjectURL(file);
      const a = document.createElement("audio");
      const end = (v: number | null) => {
        clearTimeout(timer);
        a.removeAttribute("src");
        URL.revokeObjectURL(url);
        done(v);
      };
      const timer = setTimeout(end, 5000, null);
      a.preload = "metadata";
      const told = () => {
        if (Number.isFinite(a.duration)) end(a.duration);
      };
      a.onloadedmetadata = () => {
        told();
        // written while it was recorded: the length is known once the end has been looked for
        if (a.duration === Infinity) a.currentTime = 1e7;
      };
      a.ondurationchange = told;
      a.onerror = () => end(null);
      a.src = url;
    }),
  async decode(file, rate, signal) {
    const data = await file.arrayBuffer();
    signal?.throwIfAborted();
    const b = await new OfflineAudioContext(1, 1, rate).decodeAudioData(data);
    signal?.throwIfAborted();
    const x = b.getChannelData(0);
    const n = b.numberOfChannels;
    for (let c = 1; c < n; c++) {
      const y = b.getChannelData(c);
      for (let i = 0; i < x.length; i++) x[i] += y[i];
    }
    if (n > 1) for (let i = 0; i < x.length; i++) x[i] /= n;
    return x.slice(); // its own buffer, to hand to the worker
  },
  models: () => fetch(new URL(`${MODELS_DIR}models.json`, document.baseURI)).then((r) => (r.ok ? r.json() : DEFAULT_MODELS)).catch(() => DEFAULT_MODELS),
  worker: WORKER_URL ? () => new Worker(new URL(WORKER_URL, document.baseURI), { type: "module" }) : null,
};
let backend = browser;
export function _setAudioBackendForTests(b: AudioBackend | null): void {
  backend = b ?? browser;
}

/** The browser cannot stop decoding: after a cancel the next file waits for it, or two would share the memory. */
let decoding: Promise<unknown> = Promise.resolve();

const aborted = () => new DOMException("cancelled", "AbortError");

/** `p`, or a rejection as soon as `signal` aborts (what cannot be stopped goes on unheard). */
function orAbort<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise((ok, no) => {
    const stop = () => no(aborted());
    if (signal.aborted) stop();
    signal.addEventListener("abort", stop, { once: true });
    p.then(ok, no).finally(() => signal.removeEventListener("abort", stop));
  });
}

function listen(start: () => Worker, job: AudioJob, progress: (s: "model" | "listen", done: number) => void, signal?: AbortSignal): Promise<Heard> {
  const w = start();
  const heard = new Promise<Heard>((ok, no) => {
    w.onmessage = ({ data: m }: MessageEvent<AudioReply>) => {
      if ("stage" in m) progress(m.stage, m.done);
      else if ("heard" in m) ok(m.heard);
      else no(new Error(m.missing ? t("The transcription model could not be loaded.") : t("The transcription stopped: {e}", { e: m.error })));
    };
    w.onerror = (e) => no(new Error(e.message ? t("The transcription stopped: {e}", { e: e.message }) : t("The transcription model could not be loaded.")));
    w.postMessage(job, [job.pcm.buffer as ArrayBuffer]);
  });
  return orAbort(heard, signal).finally(() => w.terminate());
}

/** Throws an Error whose text can be shown (translated), or an AbortError DOMException after `signal`. */
export async function transcribeAudio(file: File, o: AudioOptions = {}): Promise<ScoreSource> {
  const { signal, onProgress } = o;
  const start = backend.worker;
  if (!start) throw new Error(t("The transcription model could not be loaded."));
  const step = (stage: AudioStage, done: number) => {
    if (!signal?.aborted) onProgress?.({ stage, done });
  };
  signal?.throwIfAborted();
  step("decode", 0);
  const tooLong = () => new Error(t("The audio is longer than {n} minutes.", { n: MAX_MINUTES }));
  // before decoding: hours of music would fill the memory
  const says = await orAbort(backend.duration(file), signal);
  if ((says ?? 0) > MAX_MINUTES * 60) throw tooLong();
  if (says === null && file.size > MAX_UNKNOWN_BYTES) throw new Error(t("This audio file does not say how long it is, and it is too large to try. Save it as MP3 or WAV first."));
  const model = o.model ?? (await orAbort(audioModel(), signal));
  const { rate } = AUDIO_MODELS[model];
  await orAbort(decoding, signal);
  const decoded = backend.decode(file, rate, signal);
  decoding = decoded.catch(() => {});
  const pcm = await orAbort(
    decoded.catch(() => {
      throw new Error(t("This audio file could not be read."));
    }),
    signal,
  );
  const seconds = pcm.length / rate;
  if (seconds > MAX_MINUTES * 60) throw tooLong();
  step("model", 0.05);
  const base = document.baseURI;
  const job: AudioJob = { model, pcm, dir: new URL(MODELS_DIR, base).href, wasm: new URL(WASM_URL, base).href };
  const heard = await listen(start, job, (s, done) => step(s, s === "model" ? 0.05 : 0.08 + 0.9 * done), signal);
  if (heard.notes.length < MIN_NOTES) throw new Error(t("No piano notes were heard."));
  step("write", 0.98);
  const title = file.name.replace(/\.[^.]+$/, "");
  const rec = heardToRecording(heard, seconds);
  step("write", 1);
  return { rec, opts: {}, title, smf: toSmf(rec), label: t("Transcribed from audio") };
}
