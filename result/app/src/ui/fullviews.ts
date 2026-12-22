// The two full-screen views over the tabs, and who opens them. The Music tab (library list) only says what to open;
// the views own everything inside (ui/screens/score.ts, ui/scorerec.ts). main.ts sets ctx.views; it stays unset where
// there is no score view (the panel's bundle, __NO_SCORE__).
import type { ScoreSource } from "./scorerec.ts";

export type ScoreOpen =
  /** a piece of the library (score/library.ts id); `bar`: start there (0-based index of the drawn bar) */
  | { kind: "library"; id: string; bar?: number }
  /** a recording of this app (state/recordings.ts id) */
  | { kind: "recording"; id: string }
  /** a song written down elsewhere: a piano song, a MIDI file on the USB memory */
  | { kind: "source"; source: ScoreSource }
  /** a file the user picked: MusicXML, MXL, MIDI, KSO */
  | { kind: "file"; name: string; data: Uint8Array };

export interface FullViews {
  openScore(o: ScoreOpen): void;
  /** the recording view: count-in, live notes, then the result as a score */
  openRecord(): void;
}
