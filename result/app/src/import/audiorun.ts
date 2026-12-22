// Runs a transcription model on mono samples: the networks through ONNX Runtime (handed in, so that Node tests and
// scripts can use the same code), everything around them in audionmp.ts and audiotk.ts. One window is in work at a time,
// so memory does not grow with the length except for the samples and Basic Pitch's note maps (4 MB a minute).
import type { InferenceSession, Tensor } from "onnxruntime-web/wasm";
import { NMP_WINDOW, NmpNotes, nmpWindow, nmpWindows } from "./audionmp.ts";
import type { Heard } from "./audionotes.ts";
import { TK_CTX, tkTranscribe } from "./audiotk.ts";
import type { ModelId } from "./audiomodels.ts";

export interface Ort {
  InferenceSession: { create(model: Uint8Array, o?: InferenceSession.SessionOptions): Promise<InferenceSession> };
  Tensor: new (type: "float32", data: Float32Array, dims: number[]) => Tensor;
}

const floats = (t: Tensor) => t.data as Float32Array;

export async function transcribePcm(ort: Ort, id: ModelId, files: Uint8Array[], pcm: Float32Array, progress: (done: number) => void): Promise<Heard> {
  const sessions: InferenceSession[] = [];
  try {
    for (const f of files) sessions.push(await ort.InferenceSession.create(f, { executionProviders: ["wasm"] }));
    if (id === "basic-pitch") {
      const [s] = sessions;
      const n = nmpWindows(pcm.length);
      const out = new NmpNotes(n);
      for (let w = 0; w < n; w++) {
        const r = await s.run({ [s.inputNames[0]]: new ort.Tensor("float32", nmpWindow(pcm, w), [1, NMP_WINDOW, 1]) });
        out.add(w, floats(r["StatefulPartitionedCall:1"]), floats(r["StatefulPartitionedCall:2"]));
        progress((w + 1) / n);
      }
      return { notes: out.notes(), pedals: [] };
    }
    const [main, heads] = sessions;
    return await tkTranscribe(
      {
        async main(features, frames) {
          const r = await main.run({ featuresBatch: new ort.Tensor("float32", features, [1, frames, 229, 6]) });
          return { S: floats(r.S), ctx: floats(r.ctx) };
        },
        async heads(attr, n) {
          const r = await heads.run({ attr: new ort.Tensor("float32", attr, [n, 3 * TK_CTX]) });
          return { vel: floats(r.velLogits), of: floats(r.ofRaw) };
        },
      },
      pcm,
      progress,
    );
  } finally {
    for (const s of sessions) await s.release();
  }
}
