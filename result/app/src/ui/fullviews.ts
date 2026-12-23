// The two full-screen views over the tabs, and who opens them. The Music tab (library list) only says what to open;
// the views own everything inside (ui/scoreview). main.ts sets ctx.views; it stays unset where
// there is no score view (the panel's bundle, __NO_SCORE__).
import type { ScoreSource } from "./scorerec.ts";

/** A drawn bar (0-based) that was probably read wrong from a picture, under its printed number (import/omrclean.ts). */
export interface BarCheck {
  bar: number;
  number: number | string;
  why: "long" | "short" | "key" | "pitch" | "octave" | "double" | "trimmed";
  /** where on paper: page of the file and line on it, both from 1 */
  page?: number;
  line?: number;
}

/** `bar`: start there (0-based index of the drawn bar) */
export type ScoreOpen =
  /** a piece of the library (score/library.ts id) */
  | { kind: "library"; id: string; bar?: number }
  /** a recording of this app (state/recordings.ts id) */
  | { kind: "recording"; id: string; bar?: number }
  /** a song written down elsewhere: a piano song, a MIDI file on the USB memory. `kept`: its id among the imported
   *  scores (state/importstore.ts), when it is one */
  | { kind: "source"; source: ScoreSource; bar?: number; kept?: string }
  /** a file the user picked: MusicXML, MXL, MIDI, KSO. `title`: the name it has in the list, over the file's own.
   *  `check`: its bars to look at (a converted PDF or photo) */
  | { kind: "file"; name: string; data: Uint8Array; title?: string; bar?: number; kept?: string; check?: BarCheck[];
    /** a copy of a library piece: what the library said of it */
    from?: { composer?: string; about?: string; attribution?: string; bpm?: number; estimated?: boolean } };

export interface FullViews {
  openScore(o: ScoreOpen): void;
  /** the recording view: count-in, live notes, then the result as a score */
  openRecord(): void;
  /** a recording of this app is heard again, its beats are tapped, and its score is written anew (ui/scoreview/taps.ts).
   *  `back`: from its score, which is shown again afterwards */
  openTaps(id: string, back?: boolean): void;
}
