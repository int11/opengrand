// The conversions at work (piano audio, a PDF or photos: ui/musicimport.ts), apart from the sheet they were started in:
// it may be closed meanwhile, and the Music tab shows a line for each (ui/musicimported.ts) until its score is there.

/** What a converter's screen says about itself. `R`: what it hands over. */
export type Work<R> =
  | { state: "run"; title: string; text: string; frac?: number }
  | { state: "done"; title: string; result: R }
  | { state: "failed"; title: string; text: string }
  /** cancelled, or back to picking a file */
  | { state: "idle" };

export interface ImportJob {
  id: string;
  title: string;
  /** what it is doing, or why it failed */
  text: string;
  failed: boolean;
  /** 0-1; not known: undefined */
  frac?: number;
  /** its own screen */
  show(): void;
  /** cancel it, or put the failed one away */
  stop(): void;
}

const jobs = new Map<string, ImportJob>();
const subs = new Set<() => void>();
const tell = () => { for (const f of [...subs]) f(); };

export const importJobs = (): ImportJob[] => [...jobs.values()];
export function putJob(j: ImportJob): void {
  jobs.set(j.id, j);
  tell();
}
export function dropJob(id: string): void {
  if (jobs.delete(id)) tell();
}
/** Called on every change, progress included; returns the unsubscribe. */
export function onJobs(f: () => void): () => void {
  subs.add(f);
  return () => void subs.delete(f);
}
