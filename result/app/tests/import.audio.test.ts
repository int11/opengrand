// Audio -> notes without a browser: Basic Pitch itself on made-up piano tones (ONNX Runtime Web as in the worker), and
// the parts of Transkun around its network (src/import/audiotk.ts) with a stand-in network - the 57 MB model is not in git.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { AUDIO_MODELS, bestModel } from "../src/import/audiomodels.ts";
import { NmpNotes, nmpWindow, nmpWindows } from "../src/import/audionmp.ts";
import { heardToRecording, untangle } from "../src/import/audionotes.ts";
import { transcribePcm, type Ort } from "../src/import/audiorun.ts";
import { TK_CTX, TK_RATE, TK_TRACKS, TkFeatures, tkIntervals, tkMels, tkShift, tkTranscribe, tkWindows } from "../src/import/audiotk.ts";
import { toSmf } from "../src/score/capture.ts";

/** struck strings: eight falling harmonics, dying away, damped at `off` */
function tones(rate: number, seconds: number, notes: [number, number, number][]): Float32Array {
  const x = new Float32Array(Math.round(rate * seconds));
  for (const [pitch, on, off] of notes) {
    const f = 440 * 2 ** ((pitch - 69) / 12);
    for (let i = Math.round(on * rate); i < Math.min(x.length, (off + 0.1) * rate); i++) {
      const s = i / rate - on;
      const env = Math.min(1, s / 0.004) * Math.exp(-1.5 * s) * (i / rate > off ? Math.exp(-40 * (i / rate - off)) : 1);
      for (let k = 1; k <= 8 && k * f < rate / 2; k++) x[i] += (0.15 / k ** 1.3) * env * Math.sin(2 * Math.PI * f * k * s) * Math.exp(-0.5 * k * s);
    }
  }
  return x;
}

test("Basic Pitch in ONNX Runtime Web finds a scale over a held bass, across a window's edge", async () => {
  const ort = await import("onnxruntime-web/wasm");
  ort.env.wasm.numThreads = 1;
  ort.env.wasm.wasmBinary = readFileSync("node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm");
  const m = AUDIO_MODELS["basic-pitch"];
  const want: [number, number, number][] = [60, 62, 64, 65, 67, 69, 71, 72].map((p, i) => [p, 0.3 + i * 0.4, 0.65 + i * 0.4]);
  want.push([43, 0.3, 3.4]);
  const done: number[] = [];
  const heard = await transcribePcm(ort as unknown as Ort, "basic-pitch", m.files.map((f) => new Uint8Array(readFileSync(`audio-models/${f}`))), tones(m.rate, 4, want), (d) => done.push(d));
  for (const [p, on] of want) assert.ok(heard.notes.some((n) => n.pitch === p && Math.abs(n.on - on) < 0.05), `key ${p} at ${on}: ${JSON.stringify(heard.notes.filter((n) => n.pitch === p))}`);
  // what this model adds: the held bass struck again under the melody, and faint overtones
  const extra = heard.notes.filter((n) => !want.some(([p, on]) => p === n.pitch && Math.abs(n.on - on) < 0.05) && n.pitch !== 43);
  assert.ok(extra.length <= 4 && extra.every((n) => want.some(([p]) => p + 24 === n.pitch)), JSON.stringify(extra));
  assert.equal(done.at(-1), 1);
  assert.ok(done.every((d, i) => !i || d > done[i - 1]));
});

test("Basic Pitch windows: every sample is covered, times run on across windows", () => {
  const pcm = Float32Array.from({ length: 100_000 }, (_, i) => i + 1);
  const n = nmpWindows(pcm.length);
  const seen = new Set<number>();
  for (let w = 0; w < n; w++) for (const v of nmpWindow(pcm, w)) if (v) seen.add(v);
  assert.equal(seen.size, pcm.length);
  assert.equal(nmpWindows(1), 1);
  assert.equal(NmpNotes.time(0), 0);
  for (let f = 1; f < 600; f++) {
    const d = NmpNotes.time(f) - NmpNotes.time(f - 1);
    assert.ok(d > 0 && d < 0.013, `frame ${f}: ${d}`);
  }
});

test("Transkun front end: windows, mel filters and the level of a sine", () => {
  const w = tkWindows();
  assert.equal(w.length, 6);
  assert.equal(w[0][0], 0);
  assert.ok(Math.abs(w[0][2048] - 1) < 1e-6);
  const mels = tkMels();
  assert.equal(mels.length, 229);
  assert.ok(mels.at(-1)!.from + mels.at(-1)!.w.length <= Math.ceil((8000 * 4096) / TK_RATE) + 1);
  const x = Float32Array.from({ length: TK_RATE }, (_, i) => Math.sin((2 * Math.PI * 1000 * i) / TK_RATE));
  const { data, frames } = new TkFeatures().of(x);
  assert.equal(frames, Math.ceil(TK_RATE / 1024) + 1);
  const row = Array.from({ length: 229 }, (_, m) => data[(20 * 229 + m) * 6]);
  const top = row.indexOf(Math.max(...row));
  const bin = mels[top].from + mels[top].w.length / 2;
  assert.ok(Math.abs((bin * TK_RATE) / 4096 - 1000) < 25, `loudest mel at ${(bin * TK_RATE) / 4096} Hz`);
  assert.ok([...data].every(Number.isFinite));
  assert.ok([...new TkFeatures().of(new Float32Array(5000)).data].every((v) => Math.abs(v) < 1e-6), "silence is 0");
});

test("Transkun decoding picks the best set of intervals (against trying them all)", () => {
  const T = 5;
  let seed = 7;
  const rnd = () => ((seed = (seed * 16807) % 2147483647) / 2147483647) * 2 - 1.2;
  for (let round = 0; round < 40; round++) {
    const S = Float32Array.from({ length: T * T * 2 }, rnd);
    const at = (b: number, e: number, k: number) => S[(e * T + b) * 2 + k];
    const best = (k: number, b: number): number => {
      if (b === T - 1) return Math.max(0, at(b, b, k));
      let v = best(k, b + 1);
      for (let e = b + 1; e < T; e++) v = Math.max(v, at(b, e, k) + best(k, e));
      return v + Math.max(0, at(b, b, k));
    };
    const start = [0, round % T];
    tkIntervals(S, T, start, 2).forEach((path, k) => {
      const sum = path.reduce((a, [b, e]) => a + at(b, e, k), 0);
      assert.ok(Math.abs(sum - best(k, start[k])) < 1e-6);
      assert.ok(path.every(([b], i) => b >= start[k] && (!i || b >= path[i - 1][1])), "in order, no overlap");
    });
  }
});

test("Transkun sub-frame shift: 0 at logit 0, continuous, within half a frame", () => {
  assert.equal(tkShift(0), 0);
  assert.ok(Math.abs(tkShift(0.0099) - tkShift(0.0101)) < 1e-4);
  assert.ok(tkShift(3) > 0.2 && tkShift(3) < 0.5 && Math.abs(tkShift(3) + tkShift(-3)) < 1e-9);
  assert.ok(tkShift(500) <= 0.5 && tkShift(-500) >= -0.5 && Number.isFinite(tkShift(-800)));
});

test("Transkun segments: a note over a segment's edge stays one note, each note comes once", async () => {
  // key, on, off in seconds; the steps are 12 s, a segment hears 16 s
  const truth: [number, number, number][] = [[60, 0.5, 1.5], [60, 11, 14], [64, 7, 13.5], [67, 13, 19], [48, 5, 22], [72, 21, 23]];
  const pedal: [number, number] = [6, 13];
  const T = 691;
  const S = new Float32Array(T * T * TK_TRACKS);
  const ctx = new Float32Array(TK_TRACKS * T * TK_CTX);
  let call = 0;
  const net = {
    async main(_f: Float32Array, frames: number) {
      assert.equal(frames, T);
      S.fill(-5);
      const from = Math.round((call++ * Math.ceil((12 * TK_RATE) / 1024) * 1024 - 4 * TK_RATE) / 1024); // this segment's first frame
      for (const [track, on, off] of [...truth.map(([p, a, b]) => [p - 19, a, b]), [0, ...pedal]]) {
        const a = Math.round((on * TK_RATE) / 1024) - from;
        const b = Math.round((off * TK_RATE) / 1024) - from;
        if (b <= 0 || a >= T - 1) continue;
        S[(Math.min(b, T - 1) * T + Math.max(a, 0)) * TK_TRACKS + track] = 5;
      }
      return { S, ctx };
    },
    async heads(_a: Float32Array, n: number) {
      const vel = new Float32Array(n * 128);
      for (let i = 0; i < n; i++) vel[i * 128 + 80] = 1;
      return { vel, of: Float32Array.from({ length: n * 4 }, (_, i) => (i % 4 < 2 ? 0 : -1)) }; // cut at the segment's edge = not its own begin or end
    },
  };
  const done: number[] = [];
  const h = await tkTranscribe(net, new Float32Array(24 * TK_RATE), (d) => done.push(d));
  const got = h.notes.map((n) => [n.pitch, n.on, n.off]).sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  const want = truth.sort((a, b) => a[0] - b[0] || a[1] - b[1]);
  assert.equal(got.length, want.length, JSON.stringify(got));
  got.forEach((g, i) => {
    assert.equal(g[0], want[i][0]);
    assert.ok(Math.abs(g[1] - want[i][1]) < 0.025 && Math.abs(g[2] - want[i][2]) < 0.025, `${g} / ${want[i]}`);
  });
  assert.ok(h.notes.every((n) => n.vel === 80));
  assert.deepEqual(h.pedals.map((p) => [p.cc, p.v, Math.round(p.t)]), [[64, 80, 6], [64, 0, 13]]);
  assert.equal(done.at(-1), 1);
});

test("heard notes -> recording -> SMF: releases first, one key once at a time, velocities 1..127", () => {
  const notes = [{ on: 1, off: 2.5, pitch: 60, vel: 300 }, { on: 2, off: 3, pitch: 60, vel: 0 }, { on: 2, off: 2, pitch: 61, vel: 5 }];
  assert.deepEqual(untangle(notes).map((n) => [n.pitch, n.on, n.off]), [[60, 1, 2], [60, 2, 3]]);
  const rec = heardToRecording({ notes, pedals: [{ t: 1, cc: 64, v: 90 }, { t: 2.8, cc: 64, v: 0 }] }, 4);
  assert.deepEqual(rec.notes.map((n) => [n.pitch, n.vel, n.on, n.off]), [[60, 127, 1000, 2000], [60, 1, 2000, 3000]]);
  assert.deepEqual(rec.pedals.map((p) => [p.t, p.cc, p.v]), [[1000, 64, 90], [2800, 64, 0]]);
  assert.equal(rec.length, 4000);
  assert.ok(toSmf(rec).length > 50);
});

test("the accurate model is used when the build has it", () => {
  assert.equal(bestModel(["basic-pitch", "transkun"]), "transkun");
  assert.equal(bestModel(["basic-pitch"]), "basic-pitch");
  assert.equal(bestModel({}), "basic-pitch");
});
