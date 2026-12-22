// Basic Pitch (Spotify, Apache-2.0; Bittner et al., ICASSP 2022) - the small model that ships with the app. The network
// runs elsewhere (audioworker.ts); here are its windows and the note decoding, a port of its note_creation.py with the
// default settings. Two differences: times come from each window's real place in the audio (the original approximates
// it), and no pitch bends.
import type { HeardNote } from "./audionotes.ts";

export const NMP_RATE = 22050;
export const NMP_WINDOW = 43844; // samples the network takes
const FFT_HOP = 256;
const FRAMES = 172; // frames it returns
const KEYS = 88;
const OVERLAP = 30; // frames shared by two windows; half is dropped on each side
const EDGE = OVERLAP / 2;
const KEEP = FRAMES - OVERLAP;
const HOP = NMP_WINDOW - OVERLAP * FFT_HOP;
const LEAD = EDGE * FFT_HOP; // silence before the audio, so the first kept frame is at 0
const ONSET = 0.5;
const FRAME = 0.3;
const MIN_LEN = 11; // frames
const TOLERANCE = 11; // frames under FRAME that end a note
const LOW = 21;

export function nmpWindows(samples: number): number {
  return Math.max(1, Math.ceil((samples + LEAD) / HOP));
}

/** The samples of window `w`. */
export function nmpWindow(pcm: Float32Array, w: number): Float32Array {
  const x = new Float32Array(NMP_WINDOW);
  const at = w * HOP - LEAD;
  const from = Math.max(0, at);
  if (from < pcm.length) x.set(pcm.subarray(from, Math.min(pcm.length, at + NMP_WINDOW)), from - at);
  return x;
}

/** Collects the network's frames window by window (10 minutes: 2 x 18 MB), then finds the notes. */
export class NmpNotes {
  private readonly frames: Float32Array;
  private readonly onsets: Float32Array;
  private readonly n: number;

  constructor(windows: number) {
    this.n = windows * KEEP;
    this.frames = new Float32Array(this.n * KEYS);
    this.onsets = new Float32Array(this.n * KEYS);
  }

  add(w: number, frame: Float32Array, onset: Float32Array): void {
    this.frames.set(frame.subarray(EDGE * KEYS, (EDGE + KEEP) * KEYS), w * KEEP * KEYS);
    this.onsets.set(onset.subarray(EDGE * KEYS, (EDGE + KEEP) * KEYS), w * KEEP * KEYS);
  }

  static time(frame: number): number {
    return (Math.floor(frame / KEEP) * HOP + (frame % KEEP) * FFT_HOP) / NMP_RATE;
  }

  notes(): HeardNote[] {
    const { n, frames } = this;
    const onsets = this.withInferredOnsets();
    const left = frames.slice(); // energy not yet given to a note
    const out: HeardNote[] = [];
    const add = (a: number, b: number, k: number) => {
      let sum = 0;
      for (let i = a; i < b; i++) sum += frames[i * KEYS + k];
      out.push({ on: NmpNotes.time(a), off: NmpNotes.time(b), pitch: k + LOW, vel: Math.min(127, Math.max(1, Math.round((127 * sum) / (b - a)))) });
    };
    const take = (i: number, k: number) => {
      left[i * KEYS + k] = 0;
      if (k < KEYS - 1) left[i * KEYS + k + 1] = 0;
      if (k > 0) left[i * KEYS + k - 1] = 0;
    };

    // from each onset peak, latest first, as long as the key sounds
    for (let s = n - 2; s > 0; s--) {
      for (let k = KEYS - 1; k >= 0; k--) {
        const v = onsets[s * KEYS + k];
        if (v < ONSET || v <= onsets[(s - 1) * KEYS + k] || v <= onsets[(s + 1) * KEYS + k]) continue;
        let i = s + 1;
        let quiet = 0;
        for (; i < n - 1 && quiet < TOLERANCE; i++) quiet = left[i * KEYS + k] < FRAME ? quiet + 1 : 0;
        i -= quiet;
        if (i - s <= MIN_LEN) continue;
        for (let j = s; j < i; j++) take(j, k);
        add(s, i, k);
      }
    }

    // then what still sounds without an onset, loudest first
    const rest: number[] = [];
    for (let i = 0; i < left.length; i++) if (left[i] > FRAME) rest.push(i);
    rest.sort((a, b) => frames[b] - frames[a] || a - b);
    for (const at of rest) {
      if (!left[at]) continue;
      const mid = Math.floor(at / KEYS);
      const k = at % KEYS;
      left[at] = 0;
      let i = mid + 1;
      let quiet = 0;
      for (; i < n - 1 && quiet < TOLERANCE; i++) {
        quiet = left[i * KEYS + k] < FRAME ? quiet + 1 : 0;
        take(i, k);
      }
      const end = i - 1 - quiet;
      quiet = 0;
      for (i = mid - 1; i > 0 && quiet < TOLERANCE; i--) {
        quiet = left[i * KEYS + k] < FRAME ? quiet + 1 : 0;
        take(i, k);
      }
      const start = i + 1 + quiet;
      if (end - start > MIN_LEN) add(start, end, k);
    }
    return out.sort((a, b) => a.on - b.on || a.pitch - b.pitch);
  }

  /** The network's onsets, or a sudden rise of a key's energy where that is larger. */
  private withInferredOnsets(): Float32Array {
    const { frames, onsets } = this;
    const rise = new Float32Array(frames.length);
    let top = 0;
    let topRise = 0;
    for (const v of onsets) if (v > top) top = v;
    for (let i = 2 * KEYS; i < frames.length; i++) {
      const d = Math.min(frames[i] - frames[i - KEYS], frames[i] - frames[i - 2 * KEYS]);
      if (d > 0) {
        rise[i] = d;
        if (d > topRise) topRise = d;
      }
    }
    if (!topRise) return onsets;
    for (let i = 0; i < rise.length; i++) rise[i] = Math.max(onsets[i], (top * rise[i]) / topRise);
    return rise;
  }
}
