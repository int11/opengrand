// A recording (or a song file) written down as a score, ready to be shown, kept (state/recordings.ts) and exported.
import { t } from "../../i18n.ts";
import { barMs, quarterMs, toSmf, type Meter, type Recording } from "../../score/capture.ts";
import { keyName } from "../../score/key.ts";
import { toMusicXml } from "../../score/musicxml.ts";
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

export function writeDown(src: ScoreSource): Take {
  const { rec, title } = src;
  const { xml, transcription: tr } = toMusicXml(rec, { title, grid: "auto", pedal: true, ...src.opts });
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
