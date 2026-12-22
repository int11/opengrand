// The engraving engine (Verovio, LGPL-3.0, WebAssembly) is a separate file loaded the first time a score is opened:
// scripts/build.mjs builds src/score/engine.ts as score-engine-<hash>.js next to the app and names it in
// __SCORE_ENGINE__. The app bundle itself stays small; builds without that name (the panel's bundle,
// scripts/bundlecore.ts) have no score viewer.
import type { ExpansionMap, TimemapEntry } from "./timeline.ts";

declare const __SCORE_ENGINE__: string | undefined;
const ENGINE_URL: string = typeof __SCORE_ENGINE__ === "string" ? __SCORE_ENGINE__ : "";

export interface LayoutOptions {
  /** the width to fill, CSS px */
  width: number;
  /** Verovio's scale in percent (a staff space is 0.9 px at 10) */
  scale: number;
  /** pages of this height (CSS px) instead of one long page */
  pageHeight?: number;
  /** without pageHeight: cut the long sheet into pages of at most this height (CSS px), each as high as what is on it,
   *  so a view can leave out the drawing of what is not in sight */
  chunkHeight?: number;
  /** no title and composer above the music (the view shows its own) */
  noHeader?: boolean;
  /** everything on one line without a header, the page as large as what is on it (score/incipit.ts); `width` says nothing */
  strip?: boolean;
  /** semitones up (down < 0), -12..12: applied when the score is loaded (the sound and the picture) */
  transpose?: number;
  /** quarters a minute for a score that names no tempo (read by load(); without it such a score plays at 120) */
  bpm?: number;
}
export interface Rendered {
  /** one SVG per page */
  pages: string[];
  timemap: TimemapEntry[];
  /** repeated elements -> their ids in the playing order, the drawn one first (empty without repeats) */
  expansion?: ExpansionMap;
  /** Verovio's MIDI file of the score */
  midi: Uint8Array;
}
export interface ScoreEngine {
  /** Load a MusicXML score and draw it; null when Verovio cannot read it. */
  load(xml: string, o: LayoutOptions): Rendered | null;
  /** Draw the loaded score again for another width / scale / page height (the element ids stay; `transpose` needs
   *  load()). */
  layout(o: LayoutOptions): string[];
}

let loader: (() => Promise<ScoreEngine>) | null = ENGINE_URL
  ? () => import(/* runtime URL, not bundled */ ENGINE_URL).then((m: { createEngine(): Promise<ScoreEngine> }) => m.createEngine())
  : null;
let engine: Promise<ScoreEngine> | null = null;

/** `e` until it throws: from then on its WebAssembly memory cannot be trusted and every later score would fail, so the
 *  next loadEngine() makes a new one. */
function guarded(e: ScoreEngine, self: () => unknown): ScoreEngine {
  const run = <T>(f: () => T): T => {
    try {
      return f();
    } catch (err) {
      if (engine === self()) engine = null;
      throw err;
    }
  };
  return { load: (xml, o) => run(() => e.load(xml, o)), layout: (o) => run(() => e.layout(o)) };
}

/** The engine, loaded once (a failed load is tried again next time). Ask again after it threw. */
export function loadEngine(): Promise<ScoreEngine> {
  if (!loader) return Promise.reject(new Error("no score engine in this build"));
  if (engine) return engine;
  const made: Promise<ScoreEngine> = loader().then((e) => guarded(e, () => made)).catch((e) => {
    if (engine === made) engine = null;
    throw e;
  });
  return (engine = made);
}

/** Tests: use this engine loader (null = a build without one). */
export function _setEngineLoaderForTests(f: (() => Promise<ScoreEngine>) | null): void {
  loader = f;
  engine = null;
}
