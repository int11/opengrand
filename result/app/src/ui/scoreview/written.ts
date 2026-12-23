// A recording (or a song file) written down as a score, ready to be shown, kept (state/recordings.ts) and exported.
import { t } from "../../i18n.ts";
import { readSmf } from "../../protocol/kso.ts";
import { barMs, quarterMs, recordingOf, toSmf, type Meter, type Recording } from "../../score/capture.ts";
import { keyName } from "../../score/key.ts";
import { ScoreTooLongError } from "../../score/transcribe.ts";
import { writeScore, type Score } from "../../score/writescore.ts";
import type { WriteReply } from "../../score/writeworker.ts";
import { recordings, type RecordingData, type RecordingInfo } from "../../state/recordings.ts";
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

/** The meter a score is written in. Played freely, 4/4 is only where the setup stands before anyone chooses: the time
 *  signature is then looked for in the playing. */
export const meterTold = (m: Meter | undefined, free?: boolean): Meter | undefined => (free && m?.beats === 4 && m.beatType === 4 ? undefined : m);

const jobOf = ({ rec, title, opts, smf, own }: ScoreSource) => ({ rec, opts: { title, grid: "auto" as const, pedal: true, ...opts }, own: own ?? !smf });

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
/** ... and from this length on, however few the notes: a silence costs the square of its length (two notes an hour apart
 *  over 1 s, a broken file of a few notes over hours half a minute). */
export const SLOW_MS = 10 * 60_000;
export const slow = ({ rec: { notes } }: ScoreSource): boolean =>
  !!startWorker && (notes.length >= SLOW_NOTES || notes.reduce((m, n) => Math.max(m, n.off), 0) - notes.reduce((m, n) => Math.min(m, n.on), Infinity) >= SLOW_MS);

/** A song file or a kept recording still not written down after this is given up. 10,000 notes take 1 s on a desktop PC. */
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

/** MusicXML under another title. */
function titled(xml: string, title: string): string {
  const esc = title.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");
  return xml.replace(/<movement-title>[^<]*</, () => `<movement-title>${esc}<`);
}

/** The same score under another name. */
export function retitle(w: Take, title: string): Take {
  return { ...w, title, xml: titled(w.xml, title), info: { ...w.info, title } };
}

/** The recording itself with no score yet (xml ""): enough to write it down later (storedTake). `live`: keep.ts. */
export function rawTake({ rec, title, opts, smf }: ScoreSource, live?: string): Take {
  const m = rec.meter ?? opts.meter ?? { bpm: 120, beats: 4, beatType: 4 };
  return {
    title,
    xml: "",
    smf: smf ?? toSmf(rec),
    meter: { beats: m.beats, beatType: m.beatType },
    info: {
      title,
      created: Date.now(),
      bars: 0,
      key: "",
      bpm: Math.round(m.bpm),
      notes: rec.notes.length,
      durationMs: Math.max(0, Math.round(rec.length - rec.countIn)),
      raw: { countIn: rec.countIn, length: rec.length, meter: rec.meter, origin: opts.origin, free: opts.free, live },
    },
  };
}

/** What rawTake() was made from. */
function sourceOf({ info, smf }: RecordingData): ScoreSource {
  const r = info.raw!;
  const f = readSmf(smf);
  const ms = 60000 / (f.ppq * (r.meter?.bpm ?? 120)); // capture.ts toSmf: one tempo throughout
  const events = f.events.filter((e) => e.status < 0xf0).map((e) => ({ t: e.tick * ms, msg: Uint8Array.of(e.status, e.d1, e.d2) }));
  const rec = recordingOf(events, { countIn: r.countIn, meter: r.meter, length: r.length });
  return { rec, title: info.title, smf, own: true, opts: { follow: true, meter: meterTold(r.meter, r.free), origin: r.origin, free: r.free } };
}

/** A recording of the app as it is shown and exported: its score under its present title, written down now (and kept)
 *  when it has none yet. null = it is not there; throws, with the reason for the user, when it cannot be written down -
 *  the recording stays. */
export async function storedTake(id: string, busy?: () => void): Promise<Written | null> {
  const store = recordings();
  const r = await store?.get(id);
  if (!store || !r) return null;
  if (!r.info.raw) return { title: r.info.title, xml: titled(r.xml, r.info.title), smf: r.smf };
  let take: Take;
  try {
    take = await writeDownAsync(sourceOf(r), busy);
  } catch (e) {
    console.error("[score]", e);
    throw new Error(t("This recording could not be written down as a score. The playing itself is safe in My recordings, and can be saved from there as a MIDI file."));
  }
  const now = (await store.get(id))?.info; // renamed or deleted meanwhile
  const w = now ? retitle(take, now.title) : take;
  if (now?.raw) {
    await store.update?.(id, { info: { ...w.info, created: now.created }, xml: w.xml, smf: w.smf })
      .catch((e) => console.error("[recordings]", e)); // shown all the same, and written down again next time
  }
  return w;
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
