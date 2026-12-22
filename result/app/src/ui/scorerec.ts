// What the score and recording views are given (ui/fullviews.ts): a recording or song file to write down as a score, and
// the meters and tempos a recording can be made in.
import type { Recording } from "../score/capture.ts";
import type { TranscribeOptions } from "../score/transcribe.ts";

/** A finished recording or song file to write down and show. */
export interface ScoreSource {
  rec: Recording;
  /** transcriber options beyond the defaults (grid auto, pedal marks) */
  opts: TranscribeOptions;
  title: string;
  /** what 「MIDI 저장」 saves; default the recording as SMF (capture.ts toSmf) */
  smf?: Uint8Array;
  /** played by the user: written down however long it is (score/writescore.ts); default when there is no `smf` */
  own?: boolean;
  /** the options it was first written with, when it is written again with others (ui/scoreview/taps.ts) */
  made?: TranscribeOptions;
  /** what kind of score it is, in words; default 「녹음한 악보」 */
  label?: string;
}

export const METERS: readonly [number, number][] = [[2, 4], [3, 4], [4, 4], [5, 4], [3, 8], [6, 8], [9, 8], [12, 8], [2, 2]];
export const BPM_MIN = 30;
export const BPM_MAX = 240;
