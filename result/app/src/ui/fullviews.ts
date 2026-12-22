// The two full-screen views over the tabs, and who opens them. The Music tab (library list) only says what to open;
// the views own everything inside (ui/scoreview). main.ts sets ctx.views; it stays unset where
// there is no score view (the panel's bundle, __NO_SCORE__).
import type { ScoreSource } from "./scorerec.ts";

/** `bar`: start there (0-based index of the drawn bar) */
export type ScoreOpen =
  /** a piece of the library (score/library.ts id) */
  | { kind: "library"; id: string; bar?: number }
  /** a recording of this app (state/recordings.ts id) */
  | { kind: "recording"; id: string; bar?: number }
  /** a song written down elsewhere: a piano song, a MIDI file on the USB memory. `kept`: its id among the imported
   *  scores (state/importstore.ts), when it is one */
  | { kind: "source"; source: ScoreSource; bar?: number; kept?: string }
  /** a file the user picked: MusicXML, MXL, MIDI, KSO. `title`: the name it has in the list, over the file's own */
  | { kind: "file"; name: string; data: Uint8Array; title?: string; bar?: number; kept?: string };

export interface FullViews {
  openScore(o: ScoreOpen): void;
  /** the recording view: count-in, live notes, then the result as a score */
  openRecord(): void;
}
