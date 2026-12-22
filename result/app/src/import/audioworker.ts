// The transcription worker (built as audio-worker-<hash>.js, started by audio.ts, never part of the app bundle): one
// job, then the page terminates it, which also gives the WebAssembly memory back. Cancel = terminate.
import * as ort from "onnxruntime-web/wasm";
import { AUDIO_MODELS, type ModelId } from "./audiomodels.ts";
import type { Heard } from "./audionotes.ts";
import { transcribePcm, type Ort } from "./audiorun.ts";

export interface AudioJob {
  model: ModelId;
  pcm: Float32Array;
  /** absolute URLs: the models' folder, ONNX Runtime's WebAssembly */
  dir: string;
  wasm: string;
}
export type AudioReply = { stage: "model" | "listen"; done: number } | { heard: Heard } | { error: string; missing?: boolean };

const scope = self as unknown as { onmessage: ((e: MessageEvent<AudioJob>) => void) | null; postMessage(m: AudioReply): void };

class Missing extends Error {}

async function get(url: string): Promise<Uint8Array> {
  const r = await fetch(url).catch(() => null);
  if (!r?.ok) throw new Missing(`${url.slice(url.lastIndexOf("/") + 1)}: ${r ? r.status : "offline"}`);
  return new Uint8Array(await r.arrayBuffer());
}

scope.onmessage = async ({ data: job }) => {
  try {
    scope.postMessage({ stage: "model", done: 0 });
    // as bytes: a server that does not know .wasm's MIME type does not matter
    ort.env.wasm.wasmBinary = await get(job.wasm);
    ort.env.wasm.numThreads = 1; // threads need cross-origin isolation, which the app's pages do not have
    const files = await Promise.all(AUDIO_MODELS[job.model].files.map((f) => get(job.dir + f)));
    scope.postMessage({ stage: "listen", done: 0 });
    const heard = await transcribePcm(ort as unknown as Ort, job.model, files, job.pcm, (done) => scope.postMessage({ stage: "listen", done }));
    scope.postMessage({ heard });
  } catch (e) {
    scope.postMessage({ error: e instanceof Error ? e.message : String(e), missing: e instanceof Missing });
  }
};
