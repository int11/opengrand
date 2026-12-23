// The way to the engraver (loadEngine()). Verovio holds its thread for seconds on a long score, so it runs in a worker
// and is asked with promises, here one job after another:
//  - `signal` takes a job back: its promise ends at once, waiting jobs never start, a running one stops between pages
//    (a worker still busy reading a score nobody wants is replaced when the next score is waiting);
//  - `more` gets each page as it is ready, so the first can be shown while the rest are drawn;
//  - an engine that threw, crashed or says nothing for STEP_MS cannot be trusted any more: the job fails and the next
//    one gets a new engine. A score the engine lost that way is read again when it is asked for;
//  - an engine that broke on reading a score with D.C., D.S. or Coda (Verovio crashes on some orders of them) is
//    replaced at once, and the new one reads it without those marks.
// There is one engine at a time. Where no worker starts, the engine runs in this thread, with a pause between pages.
import type { FromWorker, ToWorker } from "./engine.ts";
import { type Job, type Step, engrave } from "./engrave.ts";
import type { Head, LayoutOptions, Rendered, ScoreEngine, ScorePage } from "./load.ts";
import { withoutJumps } from "./order.ts";

export interface Watch {
  /** ends the job: the promise is rejected with the signal's reason (an AbortError) */
  signal?: AbortSignal;
  /** page `i` of `count`, in order; `score` is what the promise resolves to. With it `score.pages` stays empty. */
  more?(page: ScorePage, i: number, count: number, score: Rendered): void;
  /** the first page of a score being read, to look at while its sound is worked out; `more` gives the same page again */
  first?(page: ScorePage): void;
  /** a piece of the library: its drawing may be kept on this device (shelf.ts) */
  keep?: boolean;
}

export interface ScoreDesk {
  /** Read a MusicXML score and draw it; null when Verovio cannot read it. */
  load(xml: string, o: LayoutOptions, w?: Watch): Promise<Rendered | null>;
  /** Draw a score load() gave again, for another size or transposition. The result is `of` itself (its element ids
   *  stay), or a new one when the score had to be read again: other ids, times and sound. */
  layout(of: Rendered, o: LayoutOptions, w?: Watch): Promise<Rendered>;
  /** an engine is there; rejected when none could be loaded */
  ready(): Promise<void>;
  /** Start the engine and let it draw something, so that the first score opens sooner. Only a worker does this, and it
   *  ends as soon as a score is asked for. */
  warm(): void;
  /** `score` was made from `xml` elsewhere (shelf.ts): layout() takes it and reads it when it must */
  adopt(score: Rendered, xml: string): void;
}

/** What this needs of a Worker. */
export interface EngineWorker {
  postMessage(m: ToWorker): void;
  terminate(): void;
  onmessage: ((e: MessageEvent<FromWorker>) => void) | null;
  onerror: ((e: ErrorEvent) => void) | null;
}

/** ms without a word from a working engine: it hangs */
export const STEP_MS = 60_000;
/** ms a worker may take to fetch and start its engine before this thread does it */
const START_MS = 180_000;
/** ms a job nobody wants may go on while the next score waits */
const GRACE_MS = 400;

/** An engine that runs jobs: `step` for each step; resolves when the job is over, rejects when the engine broke. */
interface Runner {
  /** it works beside the page */
  beside: boolean;
  run(job: Job, step: (s: Step) => void): Promise<void>;
  /** end the running job at the next step */
  stop(): void;
  /** end the engine now; false when it cannot be */
  kill(why: Error): boolean;
}

function inThread(e: ScoreEngine): Runner {
  let off = false;
  return {
    beside: false,
    async run(job, step) {
      off = false;
      for (const s of engrave(e, job)) {
        step(s);
        await new Promise((r) => setTimeout(r)); // the page draws, and hears a tap on Back
        if (off) return;
      }
    },
    stop() { off = true; },
    kill: () => false,
  };
}

/** `died`: the started engine is gone, whether it had a job or not */
function inWorker(make: () => EngineWorker, died: () => void): Promise<Runner> {
  return new Promise((started, failed) => {
    const w = make();
    let n = 0;
    let up = false;
    let job: { step(s: Step): void; end(why?: Error): void } | null = null;
    let timer: ReturnType<typeof setTimeout>;
    const kill = (why: Error) => {
      clearTimeout(timer);
      w.onmessage = w.onerror = null;
      w.terminate();
      if (up) died();
      else failed(why);
      const j = job;
      job = null;
      j?.end(why);
      return true;
    };
    const wait = (ms: number) => {
      clearTimeout(timer);
      timer = setTimeout(() => kill(new Error("the score engine does not answer")), ms);
    };
    w.onerror = (e) => {
      e.preventDefault?.();
      kill(new Error(e.message || "the score engine's worker failed"));
    };
    w.onmessage = ({ data: m }) => {
      if ("ready" in m) {
        clearTimeout(timer);
        up = true;
        return started({
          beside: true,
          run: (j, step) => new Promise<void>((ok, no) => {
            job = { step, end: (why) => (why ? no(why) : ok()) };
            w.postMessage({ n: ++n, job: j });
            wait(STEP_MS);
          }),
          stop: () => w.postMessage({ stop: n }),
          kill,
        });
      }
      if (m.n !== n || !job) return;
      if ("error" in m) return void kill(new Error(m.error));
      if ("over" in m) {
        clearTimeout(timer);
        const j = job;
        job = null;
        return j.end();
      }
      wait(STEP_MS);
      job.step(m.step);
    };
    wait(START_MS);
  });
}

interface Task {
  xml: string;
  o: LayoutOptions;
  w: Watch;
  /** the score to draw again */
  of: Rendered | null;
  /** its promise has ended */
  over: boolean;
  /** nobody waits for it: a warm-up */
  warm?: boolean;
  /** when it was taken back (0: it was not) */
  leftAt: number;
  ok(r: Rendered | null): void;
  no(why: unknown): void;
}

/** The jump marks and repeats of a score: with the same ones it crashes the engine again, whatever its notes. "" = no jumps. */
const jumpsOf = (xml: string) => (withoutJumps(xml) === xml ? "" : (xml.match(/<(?:sound\s|repeat\s|ending\s|measure\b)[^>]*/g) ?? []).join());

/** `load` makes an engine for this thread, `worker` starts one with its own (null: there are none). */
export function scoreDesk(load: () => Promise<ScoreEngine>, worker: (() => EngineWorker) | null): ScoreDesk {
  const texts = new WeakMap<Rendered, string>();
  let engine: Promise<Runner> | null = null;
  let held: { score: Rendered; transpose: number } | null = null; // what the engine has read
  let running: { task: Task; runner: Runner | null; reads: boolean } | null = null;
  const queue: Task[] = [];
  let fatal: string | null = null; // the jumpsOf() the last crash came from

  function start(): Promise<Runner> {
    if (engine) return engine;
    held = null;
    const made: Promise<Runner> = (async () => {
      if (worker) {
        try {
          return await inWorker(worker, () => { if (engine === made) drop(); });
        } catch (e) {
          console.warn("[score] no engine worker:", e);
        }
      }
      return inThread(await load());
    })();
    made.catch(() => { if (engine === made) engine = null; });
    return (engine = made);
  }
  /** The engine is not used again. */
  function drop() {
    engine = null;
    held = null;
  }

  const reads = (t: Task) => !t.of || held?.score !== t.of || held.transpose !== (t.o.transpose ?? 0);

  async function work(t: Task): Promise<void> {
    const now: NonNullable<typeof running> = (running = { task: t, runner: null, reads: true });
    const from = start();
    let runner: Runner;
    try {
      runner = await from;
    } catch (e) {
      return t.no(e);
    }
    if (t.over) return;
    now.runner = runner;
    if (t.warm) {
      if (!runner.beside) return;
      now.reads = false;
      await runner.run({ do: "warm" }, () => {}).catch(() => { if (engine === from) drop(); });
      return;
    }
    now.reads = reads(t);
    let score = now.reads ? null : t.of;
    const pages: string[] = [];
    let unread = false, looked = false;
    if (now.reads) held = null;
    const bare = now.reads && fatal !== null && jumpsOf(t.xml) === fatal;
    try {
      await runner.run(now.reads ? { do: "load", xml: t.xml, o: t.o, ...(bare && { bare }) } : { do: "layout", o: t.o }, (s) => {
        if (t.over || "warm" in s) return;
        if ("first" in s) {
          looked = true;
          try {
            t.w.first?.(s.first);
          } catch (e) {
            t.no(e);
            runner.stop();
          }
          return;
        }
        if ("page" in s) {
          if (!t.w.more) return void pages.push(s.page.svg);
          try {
            t.w.more(s.page, s.i, s.count, score!);
          } catch (e) {
            t.no(e); // not the engine's fault
            runner.stop();
          }
          return;
        }
        now.reads = false; // the long part is over
        if (!s.head) return void (unread = true);
        score = { ...s.head, pages: [] };
        texts.set(score, t.xml);
        held = { score, transpose: t.o.transpose ?? 0 };
      });
    } catch (e) {
      if (engine === from) drop();
      const jumps = now.reads && !bare && !t.over && jumpsOf(t.xml);
      if (!jumps) return t.no(e);
      console.warn("[score] read again without its jump marks:", e);
      fatal = jumps;
      if (looked) t.w = { ...t.w, first: undefined };
      return work(t);
    }
    if (t.over) return;
    if (!score || unread) return t.of ? t.no(new Error("the score could not be read again")) : t.ok(null);
    if (!t.w.more) score.pages = pages;
    t.ok(score);
  }

  async function pump(): Promise<void> {
    if (running) return hurry();
    let t = queue.shift();
    while (t?.over) t = queue.shift();
    if (!t) return;
    try {
      await work(t);
    } finally {
      running = null;
    }
    void pump();
  }
  /** A score to be read waits behind work nobody wants: a new engine is there sooner. */
  function hurry(): void {
    const r = running;
    if (!r?.task.leftAt || !r.runner || r.task.warm) return; // (one that has just ended by itself: pump() goes on)
    const next = queue.find((t) => !t.over);
    if (!next || !(r.reads || reads(next))) return;
    const left = r.task.leftAt + GRACE_MS - performance.now();
    if (left > 0) return void setTimeout(() => { if (running === r) hurry(); }, left + 1);
    r.runner.kill(new Error("replaced"));
  }

  function ask(xml: string, o: LayoutOptions, w: Watch, of: Rendered | null): Promise<Rendered | null> {
    return new Promise((ok, no) => {
      const { signal } = w;
      if (signal?.aborted) return no(signal.reason);
      const end = <T>(f: (v: T) => void) => (v: T) => {
        if (t.over) return;
        t.over = true;
        signal?.removeEventListener("abort", leave);
        f(v);
      };
      const t: Task = { xml, o: { ...o }, w, of, over: false, leftAt: 0, ok: end(ok), no: end(no) };
      const leave = () => {
        t.no(signal!.reason);
        t.leftAt = performance.now();
        if (running?.task !== t) return;
        running.runner?.stop();
        hurry();
      };
      signal?.addEventListener("abort", leave);
      queue.push(t);
      if (running?.task.warm) {
        running.task.over = true;
        running.runner?.stop();
      }
      void pump();
    });
  }

  return {
    load: (xml, o, w = {}) => ask(xml, o, w, null),
    layout: (of, o, w = {}) => ask(texts.get(of) ?? "", o, w, of) as Promise<Rendered>,
    ready: async () => void (await start()),
    warm() {
      if (!worker || engine || running) return;
      queue.push({ xml: "", o: { width: 0, scale: 0 }, w: {}, of: null, over: false, warm: true, leftAt: 0, ok() {}, no() {} });
      void pump();
    },
    adopt: (score, xml) => void texts.set(score, xml),
  };
}
