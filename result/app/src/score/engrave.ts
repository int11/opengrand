// One job for the engraver, in steps: what the score is, then its pages one at a time. The worker (engine.ts) and the
// page itself, where no worker runs (desk.ts), both work through these steps and look between two of them whether the
// job is still wanted.
import type { Head, LayoutOptions, ScoreEngine, ScorePage } from "./load.ts";
import { places } from "./places.ts";
import { warmupScore } from "./warmup.ts";

/** `load` reads the score, `layout` draws the one read last again. `warm`: nobody waits for it; WebAssembly runs several
 *  times slower until the browser has compiled the parts in use, so an engine that has drawn something opens the next
 *  score sooner. `bare`: without the jump marks (ScoreEngine.steps.read). */
export type Job = { do: "load"; xml: string; o: LayoutOptions; bare?: boolean } | { do: "layout"; o: LayoutOptions } | { do: "warm" };
/** `first`: the first page of the score being read, before the work on its sound; the same comes again as page 0.
 *  `head`: a score was read (null: it could not be). */
export type Step = { first: ScorePage } | { head: Head | null } | { page: ScorePage; i: number; count: number } | { warm: number };

export function* engrave(e: ScoreEngine, job: Job): Generator<Step, void> {
  let pages: string[] | null = null; // an engine that draws all pages at once
  let first: ScorePage | null = null;
  if (job.do === "warm") {
    for (let i = 0; i < 4 && e.steps; i++) { // short ones: a score to open waits for one of them at most
      if (e.steps.read(warmupScore(), { width: 1000, scale: 45, chunkHeight: 700, noHeader: true })) e.steps.page(0);
      e.steps.sound();
      yield { warm: i };
    }
    return;
  }
  if (job.do === "load") {
    if (e.steps) {
      if (!e.steps.read(job.xml, job.o, job.bare)) return void (yield { head: null });
      const svg = e.steps.page(0), at = places(svg);
      if (at.systems.some((s) => s.bars.length)) yield { first: (first = { svg, at }) };
    }
    const r = e.steps ? e.steps.sound() : e.load(job.xml, job.o);
    if (!r) return void (yield { head: null });
    if ("pages" in r) pages = (r as { pages: string[] }).pages;
    yield { head: { timemap: r.timemap, expansion: r.expansion, written: r.written, midi: r.midi } };
  } else if (e.steps) e.steps.layout(job.o);
  else pages = e.layout(job.o);
  const count = pages ? pages.length : e.steps!.count();
  for (let i = 0; i < count; i++) {
    if (!i && first) {
      yield { page: first, i, count };
      continue;
    }
    const svg = pages ? pages[i] : e.steps!.page(i);
    yield { page: { svg, at: places(svg) }, i, count };
  }
}
