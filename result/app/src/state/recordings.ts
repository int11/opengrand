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
}
export interface RecordingData { info: RecordingInfo; /** MusicXML */ xml: string; /** the recording itself (SMF), lossless */ smf: Uint8Array }

export interface RecordingStore {
  /** newest first */
  list(): Promise<RecordingInfo[]>;
  get(id: string): Promise<RecordingData | null>;
  add(r: { info: Omit<RecordingInfo, "id">; xml: string; smf: Uint8Array }): Promise<RecordingInfo>;
  rename(id: string, title: string): Promise<void>;
  remove(id: string): Promise<void>;
  /** the list changed; returns the unsubscribe */
  onChange(fn: () => void): () => void;
}

let store: RecordingStore | null = null;
export function setRecordingStore(s: RecordingStore | null): void { store = s; }
export function recordings(): RecordingStore | null { return store; }
