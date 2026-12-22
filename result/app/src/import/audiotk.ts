// Transkun V2 (Yujia Yan, MIT; "Scoring Time Intervals using Non-Hierarchical Transformer for Automatic Piano
// Transcription", ISMIR 2024) - the accurate model, used where its files are installed (audiomodels.ts). The network
// comes as two ONNX files (audiorun.ts runs them); what ONNX does not hold is here, a port of the Python package:
// the log-mel front end with six windows, the semi-CRF decoding (which intervals of which key sound) and the joining
// of overlapping segments. Mono only.
import type { Heard } from "./audionotes.ts";

export const TK_RATE = 44100;
const WINDOW = 4096;
const FFT_HOP = 1024;
const MELS = 229;
const WINDOWS = 6;
const BINS = WINDOW / 2 + 1;
const EPS = 1e-5;
/** Tracks: the damper and the soft pedal, then the 88 keys. */
export const TK_TRACKS = 90;
const pitchOf = (track: number) => (track === 0 ? -64 : track === 1 ? -67 : track + 19);
export const TK_CTX = 256;

/** Seconds the network hears at once. Not a free choice: with 7.5 to 14 s it misses 25-50 % of the notes. */
const SEGMENT = 16;
/** Seconds from one segment to the next. The package uses 8; 12 finds the same notes in two thirds of the time. */
const STEP = 12;

// The learned Gaussian windows (width, centre) of the published checkpoint; the first window is a Hann window.
const SIGMA = [0.236730512333836, 0.30765897183262386, 0.6513310820283539, 0.3360314349397713, 0.22925056127856802];
const CENTRE = [0.3427625414090743, 0.44638014422124805, 0.49210236625152937, 0.5828544893888247, 0.7200335913436767];

export function tkWindows(): Float32Array[] {
  const out = [Float32Array.from({ length: WINDOW }, (_, i) => 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / WINDOW))];
  for (let w = 0; w < SIGMA.length; w++) {
    out.push(Float32Array.from({ length: WINDOW }, (_, i) => Math.exp(-0.5 * ((i - WINDOW * CENTRE[w]) / ((SIGMA[w] * WINDOW) / 2)) ** 2)));
  }
  return out;
}

/** Triangular mel filters (HTK scale, 30-8000 Hz): for each mel its first bin and weights. */
export function tkMels(): { from: number; w: Float32Array }[] {
  const mel = (f: number) => 2595 * Math.log10(1 + f / 700);
  const hz = (m: number) => 700 * (10 ** (m / 2595) - 1);
  const lo = mel(30);
  const step = (mel(8000) - lo) / (MELS + 1);
  const pts = Array.from({ length: MELS + 2 }, (_, i) => hz(lo + step * i));
  const out: { from: number; w: Float32Array }[] = [];
  for (let m = 0; m < MELS; m++) {
    let from = 0;
    const w: number[] = [];
    for (let b = 0; b < BINS; b++) {
      const f = (b * TK_RATE) / WINDOW;
      const v = Math.min((f - pts[m]) / (pts[m + 1] - pts[m]), (pts[m + 2] - f) / (pts[m + 2] - pts[m + 1]));
      if (v <= 0) continue;
      if (!w.length) from = b;
      w.push(v);
    }
    out.push({ from, w: Float32Array.from(w) });
  }
  return out;
}

/** In-place complex FFT of WINDOW points. */
class Fft {
  private readonly cos = new Float64Array(WINDOW / 2);
  private readonly sin = new Float64Array(WINDOW / 2);
  private readonly rev = new Uint16Array(WINDOW);
  constructor() {
    for (let i = 0; i < WINDOW / 2; i++) {
      this.cos[i] = Math.cos((2 * Math.PI * i) / WINDOW);
      this.sin[i] = -Math.sin((2 * Math.PI * i) / WINDOW);
    }
    const bits = Math.log2(WINDOW);
    for (let i = 0; i < WINDOW; i++) {
      let r = 0;
      for (let b = 0; b < bits; b++) if (i & (1 << b)) r |= 1 << (bits - 1 - b);
      this.rev[i] = r;
    }
  }
  run(re: Float64Array, im: Float64Array): void {
    for (let i = 0; i < WINDOW; i++) {
      const j = this.rev[i];
      if (j <= i) continue;
      const a = re[i];
      re[i] = re[j];
      re[j] = a;
      const b = im[i];
      im[i] = im[j];
      im[j] = b;
    }
    for (let half = 1; half < WINDOW; half *= 2) {
      const stride = WINDOW / (2 * half);
      for (let at = 0; at < WINDOW; at += 2 * half) {
        for (let k = 0; k < half; k++) {
          const c = this.cos[k * stride];
          const s = this.sin[k * stride];
          const p = at + k;
          const q = p + half;
          const x = re[q] * c - im[q] * s;
          const y = re[q] * s + im[q] * c;
          re[q] = re[p] - x;
          im[q] = im[p] - y;
          re[p] += x;
          im[p] += y;
        }
      }
    }
  }
}

/** Log-mel features of one segment, [frames, MELS, WINDOWS]. */
export class TkFeatures {
  private readonly windows = tkWindows();
  private readonly mels = tkMels();
  private readonly fft = new Fft();
  private readonly re = new Float64Array(WINDOW);
  private readonly im = new Float64Array(WINDOW);

  of(x: Float32Array): { data: Float32Array; frames: number } {
    const frames = Math.ceil(x.length / FFT_HOP) + 1;
    // gain: mean and deviation over all framed samples (a sample counts once per frame it is in, the padding too)
    const count = frames * WINDOW;
    let sum = 0;
    let sq = 0;
    for (let i = 0; i < x.length; i++) {
      const p = i + WINDOW / 2;
      const times = Math.min(frames - 1, Math.floor(p / FFT_HOP)) - Math.max(0, Math.ceil((p - WINDOW + 1) / FFT_HOP)) + 1;
      sum += x[i] * times;
      sq += x[i] * x[i] * times;
    }
    const mean = sum / count;
    const gain = 1 / (Math.sqrt(Math.max(0, sq - count * mean * mean) / (count - 1)) + 1e-8);
    const data = new Float32Array(frames * MELS * WINDOWS);
    const logEps = Math.log(EPS);
    const { re, im } = this;
    for (let f = 0; f < frames; f++) {
      const at = f * FFT_HOP - WINDOW / 2;
      for (let w = 0; w < WINDOWS; w += 2) {
        // two real windows in one complex transform
        const a = this.windows[w];
        const b = this.windows[w + 1];
        for (let i = 0; i < WINDOW; i++) {
          const j = at + i;
          const v = ((j >= 0 && j < x.length ? x[j] : 0) - mean) * gain;
          re[i] = v * a[i];
          im[i] = v * b[i];
        }
        this.fft.run(re, im);
        for (let m = 0; m < MELS; m++) {
          const { from, w: weights } = this.mels[m];
          let pa = 0;
          let pb = 0;
          for (let i = 0; i < weights.length; i++) {
            const k = from + i;
            const n = (WINDOW - k) % WINDOW;
            const ar = re[k] + re[n];
            const ai = im[k] - im[n];
            const br = im[k] + im[n];
            const bi = re[n] - re[k];
            pa += weights[i] * (ar * ar + ai * ai);
            pb += weights[i] * (br * br + bi * bi);
          }
          // /4: the split above; /WINDOW: the orthonormal transform
          const o = (f * MELS + m) * WINDOWS + w;
          data[o] = 1 - Math.log(pa / 4 / WINDOW + EPS) / logEps;
          data[o + 1] = 1 - Math.log(pb / 4 / WINDOW + EPS) / logEps;
        }
      }
    }
    return { data, frames };
  }
}

/** The best set of non-overlapping intervals per track. `S` is [end, begin, track], T x T x TK_TRACKS; intervals that
 *  begin before `start[track]` are not looked for (the segment before has them). */
export function tkIntervals(S: Float32Array, T: number, start: ArrayLike<number>, tracks = TK_TRACKS): [number, number][][] {
  const q = new Float64Array((T + 1) * tracks); // best score from frame b to the end; row T-1 is the last frame
  const next = new Int16Array(T * tracks).fill(-1); // -1: nothing begins here
  const best = new Float64Array(tracks);
  const ptr = new Int16Array(tracks);
  const diag = (b: number, k: number) => S[(b * T + b) * tracks + k];
  for (let k = 0; k < tracks; k++) q[(T - 1) * tracks + k] = Math.max(0, diag(T - 1, k));
  for (let b = T - 2; b >= 0; b--) {
    for (let k = 0; k < tracks; k++) best[k] = q[(b + 1) * tracks + k];
    ptr.fill(-1);
    for (let e = b + 1; e < T; e++) {
      const row = (e * T + b) * tracks;
      const qe = e * tracks;
      for (let k = 0; k < tracks; k++) {
        const v = q[qe + k] + S[row + k];
        if (v > best[k]) {
          best[k] = v;
          ptr[k] = e;
        }
      }
    }
    for (let k = 0; k < tracks; k++) {
      q[b * tracks + k] = best[k] + Math.max(0, diag(b, k));
      next[b * tracks + k] = ptr[k];
    }
  }
  const out: [number, number][][] = [];
  for (let k = 0; k < tracks; k++) {
    const path: [number, number][] = [];
    let j = start[k];
    while (j < T - 1) {
      if (diag(j, k) > 0) path.push([j, j]);
      const e = next[j * tracks + k];
      if (e < 0) j++;
      else {
        path.push([j, e]);
        j = e;
      }
    }
    if (j === T - 1 && diag(j, k) > 0) path.push([j, j]);
    out.push(path);
  }
  return out;
}

/** Sub-frame shift from its logit: the mean of a continuous Bernoulli, in frames. */
export function tkShift(logit: number): number {
  const mean = Math.abs(logit) < 1e-2 ? 0.5 + logit / 12 : 1 / (1 - Math.exp(-logit)) - 1 / logit;
  return Math.min(0.5, Math.max(-0.5, (mean - 0.5) / 0.99));
}

interface Event { start: number; end: number; vel: number; hasOnset: boolean; hasOffset: boolean }
export interface TkNet {
  /** features [frames, MELS, WINDOWS] -> S [frames, frames, TRACKS] and ctx [TRACKS, frames, CTX] */
  main(features: Float32Array, frames: number): Promise<{ S: Float32Array; ctx: Float32Array }>;
  /** [n, 3 * CTX] -> velocity logits [n, 128] and [n, 4] shifts and presences */
  heads(attr: Float32Array, n: number): Promise<{ vel: Float32Array; of: Float32Array }>;
}

/** The whole piece: segment after segment through the network, joined into notes and pedal moves. */
export async function tkTranscribe(net: TkNet, pcm: Float32Array, progress: (done: number) => void): Promise<Heard> {
  const front = new TkFeatures();
  const pad = Math.ceil((SEGMENT - STEP) * TK_RATE);
  const total = pcm.length + 2 * pad;
  const step = Math.ceil((STEP * TK_RATE) / FFT_HOP);
  const size = Math.ceil(SEGMENT * TK_RATE);
  const lastFrame = Math.round(size / FFT_HOP);
  const frameSec = FFT_HOP / TK_RATE;
  const tracks: Event[][] = Array.from({ length: TK_TRACKS }, () => []);
  let start: number[] = new Array(TK_TRACKS).fill(Math.floor(pad / FFT_HOP));

  for (let at = 0; at < total; at += step * FFT_HOP) {
    const x = new Float32Array(size);
    const from = Math.max(0, at - pad);
    const to = Math.min(pcm.length, at - pad + size);
    if (to > from) x.set(pcm.subarray(from, to), from - (at - pad));
    const { data, frames } = front.of(x);
    const { S, ctx } = await net.main(data, frames);
    const paths = tkIntervals(S, frames, start);
    const n = paths.reduce((a, p) => a + p.length, 0);
    const begin = (at - pad) / TK_RATE;
    start = new Array(TK_TRACKS).fill(0);
    if (n) {
      const attr = new Float32Array(n * 3 * TK_CTX);
      let i = 0;
      paths.forEach((p, k) => {
        for (const [a, b] of p) {
          const ca = (k * frames + a) * TK_CTX;
          const cb = (k * frames + b) * TK_CTX;
          for (let c = 0; c < TK_CTX; c++) {
            attr[i + c] = ctx[ca + c];
            attr[i + TK_CTX + c] = ctx[cb + c];
            attr[i + 2 * TK_CTX + c] = ctx[ca + c] * ctx[cb + c];
          }
          i += 3 * TK_CTX;
        }
      });
      const { vel, of } = await net.heads(attr, n);
      i = 0;
      paths.forEach((p, k) => {
        let lastEnd = 0;
        let lastDone = 0;
        for (const [a, b] of p) {
          const s = Math.max((a + tkShift(of[4 * i])) * frameSec, lastEnd);
          const e = Math.max((b + tkShift(of[4 * i + 1])) * frameSec, s + 1e-8);
          lastEnd = e;
          let v = 0;
          for (let c = 1; c < 128; c++) if (vel[128 * i + c] > vel[128 * i + v]) v = c;
          const ev: Event = {
            start: Math.max(0, s + begin),
            end: 0,
            vel: v,
            hasOnset: a > 0 || of[4 * i + 2] > 0,
            hasOffset: b < lastFrame || of[4 * i + 3] > 0,
          };
          ev.end = Math.max(e + begin, ev.start);
          if (ev.hasOffset) lastDone = b;
          join(tracks[k], ev);
          i++;
        }
        start[k] = Math.max(lastDone - step, 0);
      });
    }
    progress(Math.min(1, (at + step * FFT_HOP) / total));
  }

  const heard: Heard = { notes: [], pedals: [] };
  tracks.forEach((list, k) => {
    if (!list.length) return;
    list[list.length - 1].hasOffset = true;
    const pitch = pitchOf(k);
    const done = list.filter((e) => e.hasOffset);
    done.forEach((e, i) => {
      const end = i + 1 < done.length ? Math.min(e.end, done[i + 1].start) : e.end;
      if (end <= e.start) return;
      if (pitch > 0) heard.notes.push({ on: e.start, off: end, pitch, vel: Math.max(1, e.vel) });
      else {
        const cc = pitch === -64 ? 64 : 67;
        heard.pedals.push({ t: e.start, cc, v: Math.max(1, e.vel) }, { t: end, cc, v: 0 });
      }
    });
  });
  heard.notes.sort((a, b) => a.on - b.on || a.pitch - b.pitch);
  heard.pedals.sort((a, b) => a.t - b.t || a.v - b.v);
  return heard;
}

/** An event of the next segment: what overlaps the last one is the same note heard again. */
function join(list: Event[], e: Event): void {
  const last = list[list.length - 1];
  if (last && e.start < last.end) {
    if (e.hasOnset) list[list.length - 1] = e;
    else {
      last.hasOffset = e.hasOffset;
      last.end = Math.max(e.end, last.end);
    }
  } else if (e.hasOnset) list.push(e);
}
