// Writing a long performance down as a score takes seconds (transcribe.ts), so it is done here, beside the page: one
// recording in, its MusicXML out, then the page ends the worker. Built as score-worker-<hash>.js (scripts/build.mjs),
// started by ui/scoreview/written.ts, which does the same on the page where this cannot run.
import type { Recording } from "./capture.ts";
import { type MusicXmlOptions, toMusicXml } from "./musicxml.ts";

export interface WriteJob { rec: Recording; opts: MusicXmlOptions }
export type WriteReply = ReturnType<typeof toMusicXml> | { error: string };

const scope = globalThis as unknown as { onmessage: ((e: MessageEvent<WriteJob>) => void) | null; postMessage(m: WriteReply): void };
scope.onmessage = ({ data }) => {
  try {
    scope.postMessage(toMusicXml(data.rec, data.opts));
  } catch (e) {
    scope.postMessage({ error: String((e as Error)?.message ?? e) });
  }
};
