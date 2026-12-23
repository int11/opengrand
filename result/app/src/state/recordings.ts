// The app's own recordings (「내 녹음」): what the recording view saves and the library lists. The contract; the store
// behind it is set with setRecordingStore().
export interface RecordingInfo {
  id: string;
  title: string;
  /** ms since the epoch */
  created: number;
  bars: number;
  /** key.ts keyName, e.g. "C major" */
  key: string;
  bpm: number;
  notes: number;
  durationMs: number;
  /** set = only the recording itself (`smf`) is there and the score is not written down yet: `xml` is "", bars 0, key "".
   *  What the score will need is in here (ui/scoreview/written.ts storedTake writes it when it is opened). */
  raw?: RawRecording;
  /** what the score was written from, to write it again another way (ui/scoreview/taps.ts); not in old recordings */
  made?: RawRecording;
}
export interface RawRecording {
  /** ms from the start of the recording to bar 1 */
  countIn: number;
  /** ms */
  length: number;
  /** what the player was given, and how to read it (score/transcribe.ts) */
  meter?: { bpm: number; beats: number; beatType: number };
  origin?: number;
  free?: boolean;
  /** no time signature was chosen: it is looked for in the playing */
  auto?: boolean;
  /** the beats the user tapped (score/taps.ts Tapped), as they were tapped: ms of the recording; `unit`: ticks from tap to
   *  tap, 12 = a quarter; `down`: the index of a tap that is beat 1, also outside the taps; `exact`: none is put in or
   *  taken out. Only in `made` */
  taps?: { times: number[]; unit: number; down: number; exact?: boolean };
  /** it is still being played, or the app ended while it was: who is recording (ui/scoreview/keep.ts recover) */
  live?: string;
}
/** A score the user corrected (score/edit.ts): `xml` is shown, `of` is the text it was made from, to go back to. */
export interface Corrected { xml: string; of: string }
export interface RecordingData { info: RecordingInfo; /** MusicXML */ xml: string; /** the recording itself (SMF), lossless */ smf: Uint8Array; corrected?: Corrected }

export interface RecordingStore {
  /** newest first */
  list(): Promise<RecordingInfo[]>;
  get(id: string): Promise<RecordingData | null>;
  add(r: { info: Omit<RecordingInfo, "id">; xml: string; smf: Uint8Array; corrected?: Corrected }): Promise<RecordingInfo>;
  rename(id: string, title: string): Promise<void>;
  remove(id: string): Promise<void>;
  /** Other contents under the same id; rejects when it is gone. A store without it is given only finished recordings. */
  update?(id: string, r: { info: Omit<RecordingInfo, "id">; xml: string; smf: Uint8Array; corrected?: Corrected }): Promise<void>;
  /** Keep the corrected score beside the written one (null: none any more); rejects when it is gone. An update() without
   *  one ends it: it was made from the score that was there before. `on`: what the entry held when it was read (`xml`: the
   *  score shown); with something else in it now, nothing is written and it rejects with ChangedError (idbkept.ts). */
  correct?(id: string, c: Corrected | null, on?: Corrected): Promise<void>;
  /** the list changed; returns the unsubscribe */
  onChange(fn: () => void): () => void;
}

let store: RecordingStore | null = null;
export function setRecordingStore(s: RecordingStore | null): void { store = s; }
export function recordings(): RecordingStore | null { return store; }
