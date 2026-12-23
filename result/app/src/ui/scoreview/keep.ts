// Nothing played is lost: the recording itself (its SMF) goes into the app's recordings first - every few seconds while
// it is played, and as soon as it ends - and the score follows into the same entry when it is written down. The entry
// says so in `raw` (state/recordings.ts); `raw.live` is on it while somebody records, and is still there when the app
// ended meanwhile: recover() finds those at the next start.
import { sameScore } from "../../score/samescore.ts";
import { type Corrected, type RawRecording, type RecordingInfo, recordings } from "../../state/recordings.ts";

/** `corrected`: the user's corrections of `xml`, kept with it. */
export interface Kept { info: Omit<RecordingInfo, "id">; xml: string; smf: Uint8Array; corrected?: Corrected }

type Scores = Pick<Kept, "xml" | "corrected">;
/** The same score, whatever its title. */
const holds = (a: Scores, b: Scores): boolean => !!a.xml === !!b.xml && sameScore(a.xml, b.xml)
  && !a.corrected === !b.corrected && (!a.corrected || sameScore(a.corrected.xml, b.corrected!.xml));
/** Only the title differs. */
const renamed = (a: Kept, b: Kept): boolean => a.smf === b.smf && a.info.raw === b.info.raw && holds(a, b);

/** Can this store take the recording before its score is there? */
export const keepsRaw = (): boolean => !!recordings()?.update;

/** The one entry of one recording. Writes go one after the other, and only the newest contents matter. */
export class Slot {
  /** its id in the app's recordings once it is there */
  id: string | null = null;
  private have: Kept | null = null;
  private want: Kept | null = null;
  private created: number | null = null;
  private run: Promise<boolean> | null = null;
  private dropped = false;
  private deleted = false;
  /** why the newest contents are not kept, for the user; "" = they are, or are on their way */
  why = "";

  get busy(): boolean { return !!this.run; }
  /** the user threw it away, here or in the list: there is nothing to keep and nothing to say */
  get gone(): boolean { return this.dropped || this.deleted; }
  /** has it exactly these contents */
  has(k: Kept): boolean { return !!this.id && this.have === k; }
  /** these were read from it */
  read(k: Kept): void { this.have = this.want = k; }

  /** false = it could not be kept (`why`; the last contents that could be are still there), it is `gone`, or there is
   *  no such store. `asked`: the user saves it now, so it is kept again even if it was deleted from the list. */
  put(k: Kept, asked = false): Promise<boolean> {
    if (asked) this.deleted = false;
    if (!recordings() || this.gone) return Promise.resolve(false);
    this.want = k;
    if (!this.run && this.have === k) return Promise.resolve(true);
    return (this.run ??= this.work());
  }

  /** The user threw it away. */
  async drop(): Promise<void> {
    this.dropped = true;
    await this.run;
    if (this.id) await recordings()?.remove(this.id).catch((e) => console.error("[recordings]", e));
    this.id = null;
  }

  private async work(): Promise<boolean> {
    try {
      while (!this.gone && this.want !== this.have) {
        const k = this.want!;
        await this.write(k);
        if (!this.gone) this.have = k;
      }
      this.why = "";
      return !this.gone;
    } catch (e) {
      console.error("[recordings]", e);
      this.why = (e as Error).message || String(e);
      await this.finish();
      return false;
    } finally {
      this.run = null;
    }
  }

  /** The finished recording did not fit: what is there of it is at least no longer marked as being played, which would
   *  keep it out of the list until the next start. */
  private async finish(): Promise<void> {
    const h = this.have, raw = h?.info.raw;
    if (!h || !raw?.live || this.want?.info.raw?.live) return;
    const { live: _, ...still } = raw;
    try {
      const k = { ...h, info: { ...h.info, raw: still } };
      await this.write(k);
      if (!this.gone) this.have = k;
    } catch { /* recover() does it at the next start */ }
  }

  private async write(k: Kept): Promise<void> {
    const store = recordings()!;
    this.created ??= k.info.created;
    const r = { info: { ...k.info, created: this.created }, xml: k.xml, smf: k.smf, corrected: k.corrected };
    if (this.id) {
      const id = this.id;
      if (!store.update) return store.rename(id, k.info.title); // such a store was given the finished recording
      try {
        // a name alone goes over nothing another window put there
        if (this.have && renamed(this.have, k)) {
          const now = await store.get(id);
          if (now && !holds(now, this.have)) return await store.rename(id, k.info.title);
        }
        return await store.update(id, r);
      } catch (e) {
        if (await store.get(id)) throw e;
        this.id = null; // deleted meanwhile, in the list or in another window
        this.have = null;
        // what is still being played is kept all the same; what had ended stays deleted
        if (!k.info.raw?.live) return void (this.deleted = true);
      }
    }
    this.id = (await store.add(r)).id;
  }
}

const lockName = (who: string) => `ca79ng.rec.${who}`;
const locks = (): LockManager | undefined => (globalThis as { navigator?: Navigator }).navigator?.locks;
const mine = new Set<string>();

// Without Web Locks (a page not served over https) the windows ask each other who is recording.
const CHANNEL = "ca79ng.rec";
const ANSWER_MS = 500;
let answering: BroadcastChannel | null = null;
const channel = (): BroadcastChannel | null => {
  try {
    const c = new BroadcastChannel(CHANNEL);
    (c as { unref?(): void }).unref?.(); // Node (the tests): it does not keep the process running
    return c;
  } catch {
    return null; // none, or a page that may store nothing
  }
};
function answer(): void {
  if (answering || locks()) return;
  answering = channel();
  if (answering) answering.onmessage = (e) => { if (mine.has(e.data?.ask)) answering!.postMessage({ here: e.data.ask }); };
}
/** Is `who` recording in another window? */
function elsewhere(who: string): Promise<boolean> {
  const c = channel();
  if (!c) return Promise.resolve(false);
  return new Promise<boolean>((res) => {
    c.onmessage = (e) => { if (e.data?.here === who) res(true); };
    setTimeout(() => res(false), ANSWER_MS);
    c.postMessage({ ask: who });
  }).finally(() => c.close());
}

/** A name for the recording now begun, held as long as this page lives or until `end`. */
export function begin(): { who: string; end(): void } {
  const who = `${Date.now().toString(36)}-${Math.floor(Math.random() * 0x7fffffff).toString(36)}`;
  let end = () => {};
  const over = new Promise<void>((res) => { end = res; });
  mine.add(who);
  answer();
  void locks()?.request(lockName(who), () => over).catch(() => {}); // an opaque origin has none
  return { who, end: () => { mine.delete(who); end(); } };
}

/** At the start of the app: recordings somebody was still playing when the app ended become ordinary ones; `found` for
 *  each. One that another window is recording now is left until that window lets go of it. */
export async function recover(found: (r: RecordingInfo) => void): Promise<void> {
  const store = recordings();
  if (!store?.update) return;
  for (const { id, raw } of await store.list()) {
    const who = raw?.live;
    if (!who || mine.has(who)) continue;
    const take = async () => {
      const r = await store.get(id);
      if (r?.info.raw?.live !== who) return; // finished, or thrown away
      const { live: _, ...still } = r.info.raw;
      const info: RecordingInfo = { ...r.info, raw: still satisfies RawRecording };
      await store.update!(id, { info, xml: r.xml, smf: r.smf });
      found(info);
    };
    const l = locks();
    void (l ? l.request(lockName(who), take) : elsewhere(who).then((there) => (there ? undefined : take()))).catch((e: unknown) => console.error("[recordings]", e));
  }
}
