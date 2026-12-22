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
  return shorten(rec, o).rec;
}

/** closeGaps, with the beats that were tapped moved as the notes are. */
function shorten(rec: Recording, o: MusicXmlOptions): { rec: Recording; beats?: Pick<MusicXmlOptions, "beatTimes" | "downbeat"> } {
  const m = o.meter ?? rec.meter;
  const step = m && !o.free && !o.beatTimes ? barMs(m) : 1;
  let prev = o.origin ?? rec.countIn, cut = 0;
  const cuts: { t: number; cut: number }[] = [];
  const shorter = (t: number) => {
    const gap = t - prev;
    if (gap > GAP_MS) cut += Math.floor((gap - KEEP_MS) / step) * step;
    if (gap > GAP_MS) cuts.push({ t, cut });
    prev = Math.max(prev, t);
    return t - cut;
  };
  const events = rec.events.map((e) => ({ t: shorter(e.t), msg: e.msg }));
  const out = recordingOf(events, { countIn: rec.countIn, meter: rec.meter, length: shorter(rec.length) });
  // a tap just before a note belongs to it, taps in the silence go
  const moved = (t: number) => {
    let k = cuts.length - 1;
    while (k >= 0 && t < cuts[k].t - KEEP_MS / 2) k--;
    return k + 1 < cuts.length && t > cuts[k + 1].t - (cuts[k + 1].cut - (cuts[k]?.cut ?? 0)) ? null : t - (cuts[k]?.cut ?? 0);
  };
  if (!o.beatTimes) return { rec: out };
  const to = o.beatTimes.map(moved), down = o.downbeat ?? 0;
  const gone = to.slice(0, Math.max(0, down)).filter((t) => t === null).length;
  return { rec: out, beats: { beatTimes: to.filter((t): t is number => t !== null), downbeat: down - gone } };
}

/** `own`: the player's recording, never refused for its length. */
export function writeScore(rec: Recording, o: MusicXmlOptions, own: boolean): Score {
  try {
    return toMusicXml(rec, o);
  } catch (e) {
    if (!own || !(e instanceof ScoreTooLongError)) throw e;
    const short = shorten(rec, o);
    return toMusicXml(short.rec, { ...o, ...short.beats, maxBars: Infinity });
  }
}
