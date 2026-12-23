// The engraving engine (Verovio, LGPL-3.0, WebAssembly) is a separate file loaded the first time a score is opened:
// scripts/build.mjs builds src/score/engine.ts as score-engine-<hash>.js next to the app and names it in
// __SCORE_ENGINE__. The app bundle itself stays small; builds without that name (the panel's bundle,
// scripts/bundlecore.ts) have no score viewer.
import { type EngineWorker, type ScoreDesk, scoreDesk } from "./desk.ts";
import type { Places } from "./places.ts";
import { type Shelf, shelf, shelved } from "./shelf.ts";
import { browserIdb } from "../state/idbkept.ts";
import type { ExpansionMap, TimemapEntry, Written } from "./timeline.ts";

declare const __SCORE_ENGINE__: string | undefined;
declare const __APP_VERSION__: string;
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
/** What a score is, beside its picture. */
export interface Head {
  timemap: TimemapEntry[];
  /** repeated elements -> their ids in the playing order, the drawn one first (empty without repeats) */
  expansion?: ExpansionMap;
  /** which bars the timemap's measures are */
  written?: Written;
  /** Verovio's MIDI file of the score */
  midi: Uint8Array;
}
export interface Rendered extends Head {
  /** one SVG per page */
  pages: string[];
}
/** A page of the picture and where its bars are. */
export interface ScorePage { svg: string; at: Places }

/** The engraver itself. It works at once and holds the thread it runs on; the app asks it through loadEngine(). */
export interface ScoreEngine {
  /** Load a MusicXML score and draw it; null when Verovio cannot read it. */
  load(xml: string, o: LayoutOptions): Rendered | null;
  /** Draw the loaded score again for another width / scale / page height (the element ids stay; `transpose` needs
   *  load()). */
  layout(o: LayoutOptions): string[];
  /** the same in steps, the pages drawn one at a time; a page can be drawn between read() and sound() */
  steps?: {
    /** false when Verovio cannot read it. `bare`: it does not get to see the jump marks, which can crash it; the order
     *  they ask for is played all the same */
    read(xml: string, o: LayoutOptions, bare?: boolean): boolean;
    /** what the score read last plays; null when there is no bar in it */
    sound(): Head | null;
    layout(o: LayoutOptions): void;
    count(): number;
    page(i: number): string;
  };
}

let loader: (() => Promise<ScoreEngine>) | null = ENGINE_URL
  ? () => import(/* runtime URL, not bundled */ ENGINE_URL).then((m: { createEngine(): Promise<ScoreEngine> }) => m.createEngine())
  : null;
// the engine's file is a module worker too (engine.ts); an engine in this thread stands in where one does not start
let worker: (() => EngineWorker) | null = ENGINE_URL && typeof Worker === "function"
  ? () => new Worker(new URL(ENGINE_URL, document.baseURI), { type: "module" })
  : null;
let drawings = (): Shelf | null => (ENGINE_URL ? shelf(browserIdb(), `${__APP_VERSION__} ${ENGINE_URL}`) : null);
let desk: ScoreDesk | null = null;

/** This build can show scores. */
export function scoreAvailable(): boolean {
  return loader !== null;
}

/** The way to the engine, before the engine is there: a kept drawing needs none. */
export function openDesk(): ScoreDesk {
  if (!loader) throw new Error("no score engine in this build");
  return (desk ??= shelved(scoreDesk(loader, worker), drawings()));
}
/** The engine, loaded once (a failed load is tried again next time). It works beside the page; one that broke or hangs
 *  is replaced by itself. */
export async function loadEngine(): Promise<ScoreDesk> {
  const d = openDesk();
  await d.ready();
  return d;
}
/** The user is where scores are opened: have the engine ready. Not where it costs too much memory or data. */
export function warmEngine(): void {
  const n = navigator as Navigator & { deviceMemory?: number; connection?: { saveData?: boolean; type?: string } };
  if (!worker || (n.deviceMemory ?? 8) <= 2 || n.connection?.saveData || n.connection?.type === "cellular") return;
  openDesk().warm();
}

/** Tests: use this engine loader (null = a build without one), in a worker made by `w` and behind the shelf `kept` when given. */
export function _setEngineLoaderForTests(f: (() => Promise<ScoreEngine>) | null, w: (() => EngineWorker) | null = null, kept: Shelf | null = null): void {
  loader = f;
  worker = w;
  drawings = () => kept;
  desk = null;
}
