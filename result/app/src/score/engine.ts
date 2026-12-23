// Verovio behind the ScoreEngine interface (load.ts). Built as its own file (scripts/build.mjs) and loaded at run time,
// so the WebAssembly engine (~7 MB, the module embeds it) is fetched only when a score is opened. The same file is the
// worker the app runs it in: started as one, it does the jobs desk.ts posts to it.
import createVerovioModule from "verovio/wasm";
import { VerovioToolkit } from "verovio/esm";
import { type Job, type Step, engrave } from "./engrave.ts";
import type { Head, LayoutOptions, Rendered, ScoreEngine } from "./load.ts";
import { type ExpansionMap, type TimemapEntry, type Written, drawnId } from "./timeline.ts";
import { dropStrokes, shortGraces } from "./graces.ts";
import { countBars, inOrder, playOrder, sameOrder, withoutJumps } from "./order.ts";
import { startRepeats } from "./repeats.ts";
import { backInTempo, withTempo } from "./tempo.ts";
import { markTuplets } from "./tuplets.ts";

/** Verovio's page width in its units for `o` (CSS px = units x scale / 100). */
function options(o: LayoutOptions) {
  const scale = Math.max(10, Math.min(120, Math.round(o.scale)));
  const pageWidth = Math.max(500, Math.min(60000, Math.round((o.width * 100) / scale)));
  const paged = !!o.pageHeight && o.pageHeight > 0;
  const strip = !!o.strip;
  const tr = Math.max(-12, Math.min(12, Math.round(o.transpose ?? 0)));
  return {
    inputFrom: "musicxml" as const, // never guessed from the text: the app opens nothing else
    scale,
    pageWidth: strip ? 60000 : pageWidth,
    adjustPageWidth: strip,
    // one long page for most pieces (the view scrolls), or pages of the view's height
    pageHeight: paged || o.chunkHeight ? Math.max(500, Math.min(60000, Math.round(((paged ? o.pageHeight! : o.chunkHeight!) * 100) / scale))) : 60000,
    adjustPageHeight: !paged,
    transpose: tr ? String(tr) : "", // semitones: Verovio spells the new key itself
    breaks: strip ? ("none" as const) : ("auto" as const),
    pageMarginLeft: strip ? 50 : 40,
    pageMarginRight: strip ? 50 : 40,
    pageMarginTop: strip ? 50 : 40,
    pageMarginBottom: strip ? 50 : 40,
    header: o.noHeader || strip ? ("none" as const) : ("auto" as const),
    footer: "none" as const,
  };
}

function base64Bytes(s: string): Uint8Array {
  const bin = atob(s);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
  return out;
}

export async function createEngine(): Promise<ScoreEngine> {
  const tk = new VerovioToolkit(await createVerovioModule());
  let plain: ReadonlySet<string> = new Set(); // grace notes drawn without the stroke they are loaded with
  /** What the document read last plays; null when there is no measure in it (not a score Verovio understood). Repeats
   *  are played expanded: the timemap and the MIDI have every pass, the SVG the measures once. */
  const sound = (): Omit<Head, "midi" | "written"> | null => {
    const timemap = tk.renderToTimemap({ includeMeasures: true, includeRests: false }) as TimemapEntry[];
    if (!timemap.some((e) => e.measureOn)) return null;
    let expansion: ExpansionMap = {};
    try {
      const e = tk.renderToExpansionMap() as unknown;
      if (e && typeof e === "object" && !Array.isArray(e)) expansion = e as ExpansionMap;
    } catch { /* no expansion: the rend suffix is cut off instead (drawnId) */ }
    return { timemap, expansion };
  };
  let last: { score: string; order: number[]; opts: ReturnType<typeof options> & { xmlIdSeed: number } } | null = null; // what read() read
  const steps = {
    read(xml: string, o: LayoutOptions, bare = false): boolean {
      last = null;
      const opts = { ...options(o), xmlIdSeed: 1 + Math.floor(Math.random() * 0x7ffffffe) };
      tk.setOptions(opts);
      const graces = shortGraces(xml);
      plain = graces.plain;
      let score = startRepeats(markTuplets(graces.xml));
      const order = playOrder(score);
      if (bare) score = withoutJumps(score);
      score = backInTempo(withTempo(score, o.bpm), order);
      if (!tk.loadData(score) || tk.getPageCount() < 1) return false;
      last = { score, order, opts };
      return true;
    },
    sound(): Head | null {
      if (!last) return null;
      const { score, order, opts } = last;
      last = null;
      let head = sound();
      if (!head) return null;
      let midi: string | null = null;
      let written: Written | undefined = { order, bars: countBars(score) };
      const ids = head.timemap.flatMap((e) => (e.measureOn ? [drawnId(e.measureOn, head!.expansion)] : []));
      if (!sameOrder(order, ids, score)) {
        // Verovio would play the bars in another order (order.ts): its own copy of the score is read with the right
        // one, for the sound, then the score again, for the picture; the same seed gives the same ids
        const own = tk.getMEI({ removeIds: false }), mei = inOrder(own, order);
        let played = false;
        if (mei) {
          tk.setOptions({ ...opts, inputFrom: "mei", transpose: "", breaks: "none" });
          const right = tk.loadData(mei) ? sound() : null;
          if (right) {
            head = right;
            played = right.timemap.filter((e) => e.measureOn).length === order.length;
            midi = tk.renderToMIDI();
          }
          tk.setOptions(opts);
          if (!tk.loadData(score)) return null;
        }
        if (!played) {
          const at = new Map([...own.matchAll(/<measure\b[^>]*?\sxml:id="([^"]+)"/g)].map((m, i) => [m[1], i]));
          written = midi === null && ids.every((id) => at.has(id)) ? { order: ids.map((id) => at.get(id)!), bars: at.size } : undefined;
        }
      }
      return { ...head, written, midi: base64Bytes(midi ?? tk.renderToMIDI()) };
    },
    layout(o: LayoutOptions): void {
      tk.setOptions(options(o));
      tk.redoLayout();
    },
    count: () => tk.getPageCount(),
    page: (i: number) => dropStrokes(tk.renderToSVG(i + 1), plain),
  };
  const pages = () => Array.from({ length: steps.count() }, (_, i) => steps.page(i));
  return {
    steps,
    load(xml: string, o: LayoutOptions): Rendered | null {
      const head = steps.read(xml, o) ? steps.sound() : null;
      return head && { ...head, pages: pages() };
    },
    layout(o: LayoutOptions): string[] {
      steps.layout(o);
      return pages();
    },
  };
}

/** What a worker says: it can take jobs; a step of job `n`; the job is over (done, or stopped as asked); it broke. */
export type FromWorker = { ready: true } | { n: number; step: Step } | { n: number; over: true } | { n: number; error: string };
export type ToWorker = { n: number; job: Job } | { stop: number };

interface WorkerScope {
  WorkerGlobalScope?: unknown;
  document?: unknown;
  postMessage(m: FromWorker): void;
  onmessage: ((e: MessageEvent<ToWorker>) => void) | null;
}

/** Do the jobs of the page this worker belongs to, one after another. */
async function serve(w: WorkerScope): Promise<void> {
  const e = await createEngine();
  // a turn of the event loop between two steps: a stop is heard there
  const turn = new MessageChannel();
  let go = () => {};
  turn.port1.onmessage = () => go();
  const breath = () => new Promise<void>((r) => { go = r; turn.port2.postMessage(0); });
  let stop = -1;
  w.onmessage = (m) => {
    if ("stop" in m.data) return void (stop = m.data.stop);
    const { n, job } = m.data;
    void (async () => {
      try {
        for (const step of engrave(e, job)) {
          w.postMessage({ n, step });
          await breath();
          if (stop === n) break;
        }
        w.postMessage({ n, over: true });
      } catch (err) {
        w.postMessage({ n, error: String(err) });
      }
    })();
  };
  w.postMessage({ ready: true });
}

const scope = globalThis as unknown as WorkerScope;
if (scope.WorkerGlobalScope && !scope.document) void serve(scope).catch((e) => setTimeout(() => { throw e; }));
