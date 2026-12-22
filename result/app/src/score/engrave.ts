// One job for the engraver, in steps: what the score is, then its pages one at a time. The worker (engine.ts) and the
// page itself, where no worker runs (desk.ts), both work through these steps and look between two of them whether the
// job is still wanted.
import type { Head, LayoutOptions, ScoreEngine, ScorePage } from "./load.ts";
import { places } from "./places.ts";

/** `load` reads the score, `layout` draws the one read last again. */
export type Job = { do: "load"; xml: string; o: LayoutOptions } | { do: "layout"; o: LayoutOptions };
/** `head`: a score was read (null: it could not be). */
export type Step = { head: Head | null } | { page: ScorePage; i: number; count: number };

export function* engrave(e: ScoreEngine, job: Job): Generator<Step, void> {
  let pages: string[] | null = null; // an engine that draws all pages at once
  if (job.do === "load") {
    const r = e.steps ? e.steps.load(job.xml, job.o) : e.load(job.xml, job.o);
    if (!r) return void (yield { head: null });
    if ("pages" in r) pages = (r as { pages: string[] }).pages;
    yield { head: { timemap: r.timemap, expansion: r.expansion, midi: r.midi } };
  } else if (e.steps) e.steps.layout(job.o);
  else pages = e.layout(job.o);
  const count = pages ? pages.length : e.steps!.count();
  for (let i = 0; i < count; i++) {
    const svg = pages ? pages[i] : e.steps!.page(i);
    yield { page: { svg, at: places(svg) }, i, count };
  }
}
