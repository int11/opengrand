// Verovio behind the ScoreEngine interface (load.ts). Built as its own file (scripts/build.mjs) and loaded at run time,
// so the WebAssembly engine (~7 MB, the module embeds it) is fetched only when a score is opened.
import createVerovioModule from "verovio/wasm";
import { VerovioToolkit } from "verovio/esm";
import type { LayoutOptions, Rendered, ScoreEngine } from "./load.ts";
import type { ExpansionMap, TimemapEntry } from "./timeline.ts";
import { dropStrokes, shortGraces } from "./graces.ts";
import { startRepeats } from "./repeats.ts";
import { withTempo } from "./tempo.ts";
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
  const pages = () => Array.from({ length: tk.getPageCount() }, (_, i) => dropStrokes(tk.renderToSVG(i + 1), plain));
  return {
    load(xml: string, o: LayoutOptions): Rendered | null {
      tk.setOptions(options(o));
      const graces = shortGraces(xml);
      plain = graces.plain;
      if (!tk.loadData(withTempo(startRepeats(markTuplets(graces.xml)), o.bpm)) || tk.getPageCount() < 1) return null;
      const timemap = tk.renderToTimemap({ includeMeasures: true, includeRests: false }) as TimemapEntry[];
      if (!timemap.some((e) => e.measureOn)) return null; // read, but no measure in it (not a score Verovio understood)
      // repeats are played expanded: the timemap and the MIDI have every pass, the SVG the measures once
      let expansion: ExpansionMap = {};
      try {
        const e = tk.renderToExpansionMap() as unknown;
        if (e && typeof e === "object" && !Array.isArray(e)) expansion = e as ExpansionMap;
      } catch { /* no expansion: the rend suffix is cut off instead (drawnId) */ }
      return { pages: pages(), timemap, expansion, midi: base64Bytes(tk.renderToMIDI()) };
    },
    layout(o: LayoutOptions): string[] {
      tk.setOptions(options(o));
      tk.redoLayout();
      return pages();
    },
  };
}
