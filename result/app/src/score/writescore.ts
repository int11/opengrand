// A recording or song file written down, however long it is: a file that would become an endless score is refused
// (transcribe.ts ScoreTooLongError), a player's own recording is always written - without its long silences when it would
// not fit otherwise (the piano left alone with the recording running).
import { barMs, recordingOf, type Recording } from "./capture.ts";
import { toMusicXml, type MusicXmlOptions } from "./musicxml.ts";
import { ScoreTooLongError } from "./transcribe.ts";

export type Score = ReturnType<typeof toMusicXml>;

/** A silence longer than this is shortened, to about KEEP_MS. */
const GAP_MS = 30_000;
const KEEP_MS = 4000;

/** `rec` with its long silences cut short, by whole bars where a tempo is given (the bar lines stay where they were). */
export function closeGaps(rec: Recording, o: MusicXmlOptions = {}): Recording {
  const m = o.meter ?? rec.meter;
  const step = m && !o.free ? barMs(m) : 1;
  let prev = o.origin ?? rec.countIn, cut = 0;
  const shorter = (t: number) => {
    const gap = t - prev;
    if (gap > GAP_MS) cut += Math.floor((gap - KEEP_MS) / step) * step;
    prev = Math.max(prev, t);
    return t - cut;
  };
  const events = rec.events.map((e) => ({ t: shorter(e.t), msg: e.msg }));
  return recordingOf(events, { countIn: rec.countIn, meter: rec.meter, length: shorter(rec.length) });
}

/** `own`: the player's recording, never refused for its length. */
export function writeScore(rec: Recording, o: MusicXmlOptions, own: boolean): Score {
  try {
    return toMusicXml(rec, o);
  } catch (e) {
    if (!own || !(e instanceof ScoreTooLongError)) throw e;
    return toMusicXml(closeGaps(rec, o), { ...o, maxBars: Infinity });
  }
}
