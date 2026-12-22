// A recording (or a song file) written down as a score, ready to be shown, kept (state/recordings.ts) and exported.
import { t } from "../../i18n.ts";
import { barMs, quarterMs, toSmf, type Meter, type Recording } from "../../score/capture.ts";
import { keyName } from "../../score/key.ts";
import { ScoreTooLongError } from "../../score/transcribe.ts";
import { writeScore, type Score } from "../../score/writescore.ts";
import type { WriteReply } from "../../score/writeworker.ts";
import { recordings, type RecordingInfo } from "../../state/recordings.ts";
import type { ScoreSource } from "../scorerec.ts";
import { barCount, type Written } from "./exports.ts";
import { keyLabel } from "./parts.ts";

export interface Take extends Written {
  info: Omit<RecordingInfo, "id">;
  meter: { beats: number; beatType: number };
}

const two = (n: number) => String(n).padStart(2, "0");
export const stamp = (d: Date) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())} ${two(d.getHours())}:${two(d.getMinutes())}`;

/** Where bar 1 begins in a recording made without a count-in: the first note, or with the metronome the click bar it
 *  falls in. */
export function originOf(rec: Recording, m: Meter, metronome: boolean): number | undefined {
  if (rec.countIn > 0) return undefined; // the recording's own
  const first = rec.notes.reduce((a, n) => Math.min(a, n.on), Infinity);
  if (!isFinite(first)) return 0;
  if (!metronome) return first;
  const bar = barMs(m);
  return Math.max(0, Math.floor((first + quarterMs(m) / 2) / bar)) * bar;
}

const jobOf = ({ rec, title, opts, smf }: ScoreSource) => ({ rec, opts: { title, grid: "auto" as const, pedal: true, ...opts }, own: !smf });

/** Throws ScoreTooLongError for a song file that lasts too long; what was played here is always written. */
export function writeDown(src: ScoreSource): Take {
  const { rec, opts, own } = jobOf(src);
  return takeOf(src, writeScore(rec, opts, own));
}

declare const __SCORE_WORKER__: string | undefined;
const WORKER_URL: string = typeof __SCORE_WORKER__ === "string" ? __SCORE_WORKER__ : "";
let startWorker: (() => Worker) | null = WORKER_URL && typeof Worker === "function" ? () => new Worker(new URL(WORKER_URL, document.baseURI)) : null;
export function _setWriteWorkerForTests(w: (() => Worker) | null): void { startWorker = w; }

/** From this many notes on it is work the screen would stand still for: 0.1 s on a desktop PC, several times that on a
 *  tablet (2000 notes: 0.8 s on the PC). */
export const SLOW_NOTES = 150;
export const slow = (src: ScoreSource): boolean => !!startWorker && src.rec.notes.length >= SLOW_NOTES;

/** A song file still not written down after this is given up. 10,000 notes take 1 s on a desktop PC. */
export const WRITE_LIMIT = { ms: 5 * 60_000 };

/** writeDown() beside the page when it is long: `busy` is called first. Where the worker cannot run, on the page. */
export async function writeDownAsync(src: ScoreSource, busy?: () => void): Promise<Take> {
  if (!slow(src)) return writeDown(src);
  busy?.();
  let w: Worker | null = null;
  let limit: ReturnType<typeof setTimeout> | undefined;
  try {
    const got = await new Promise<WriteReply>((ok, no) => {
      w = startWorker!();
      w.onmessage = (e: MessageEvent<WriteReply>) => ok(e.data);
      w.onerror = (e) => no(new Error(e.message || "the worker did not start"));
      w.postMessage(jobOf(src));
      if (src.smf) limit = setTimeout(() => no(new ScoreTooLongError()), WRITE_LIMIT.ms);
    });
    if ("error" in got) throw got.tooLong ? new ScoreTooLongError() : new Error(got.error);
    return takeOf(src, got);
  } catch (e) {
    if (e instanceof ScoreTooLongError) throw e; // the page would stand still for as long
    console.warn("[score] written down on the page:", e);
    return writeDown(src);
  } finally {
    clearTimeout(limit);
    (w as Worker | null)?.terminate();
  }
}

/** The same score under another name. */
export function retitle(w: Take, title: string): Take {
  const esc = title.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return { ...w, title, xml: w.xml.replace(/<movement-title>[^<]*</, () => `<movement-title>${esc}<`), info: { ...w.info, title } };
}

function takeOf(src: ScoreSource, { xml, transcription: tr }: Score): Take {
  const { rec, title } = src;
  return {
    title,
    xml,
    smf: src.smf ?? toSmf(rec, { key: tr.key }),
    meter: { beats: tr.meter.beats, beatType: tr.meter.beatType },
    info: {
      title,
      created: Date.now(),
      bars: barCount(xml),
      key: keyName(tr.key),
      bpm: Math.round(tr.meter.bpm),
      notes: rec.notes.length,
      durationMs: Math.max(0, Math.round(rec.length - rec.countIn)),
    },
  };
}

export function takeSummary(w: Take): string {
  const i = w.info;
  return [t("{n} bars", { n: i.bars }), keyLabel(i.key), `♩ = ${i.bpm}`, `${w.meter.beats}/${w.meter.beatType}`, t("{n} notes", { n: i.notes })].join(" · ");
}

/** Keep it in the app's recordings; null = there is no such store on this surface. Throws when it cannot be kept. */
export async function keepTake(w: Take): Promise<RecordingInfo | null> {
  const store = recordings();
  if (!store) return null;
  return store.add({ info: { ...w.info, title: w.title }, xml: w.xml, smf: w.smf });
}
