// Nothing played is lost: the recording itself (its SMF) goes into the app's recordings first - every few seconds while
// it is played, and as soon as it ends - and the score follows into the same entry when it is written down. The entry
// says so in `raw` (state/recordings.ts); `raw.live` is on it while somebody records, and is still there when the app
// ended meanwhile: recover() finds those at the next start.
import { type RawRecording, type RecordingInfo, recordings } from "../../state/recordings.ts";

export interface Kept { info: Omit<RecordingInfo, "id">; xml: string; smf: Uint8Array }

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

  get busy(): boolean { return !!this.run; }
  /** has it exactly these contents */
  has(k: Kept): boolean { return !!this.id && this.have === k; }

  /** false = it could not be kept (the last contents that could be are still there), or there is no such store */
  put(k: Kept): Promise<boolean> {
    if (!recordings() || this.dropped) return Promise.resolve(false);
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
      while (!this.dropped && this.want !== this.have) {
        const k = this.want!;
        await this.write(k);
        this.have = k;
      }
      return true;
    } catch (e) {
      console.error("[recordings]", e);
      return false;
    } finally {
      this.run = null;
    }
  }

  private async write(k: Kept): Promise<void> {
    const store = recordings()!;
    this.created ??= k.info.created;
    const r = { info: { ...k.info, created: this.created }, xml: k.xml, smf: k.smf };
    if (this.id) {
      const id = this.id;
      if (!store.update) return store.rename(id, k.info.title); // such a store was given the finished recording
      try {
        return await store.update(id, r);
      } catch (e) {
        if (await store.get(id)) throw e;
        this.id = null; // deleted meanwhile, in another window
      }
    }
    this.id = (await store.add(r)).id;
  }
}

const lockName = (who: string) => `ca79ng.rec.${who}`;
const locks = (): LockManager | undefined => (globalThis as { navigator?: Navigator }).navigator?.locks;
const mine = new Set<string>();

/** A name for the recording now begun, held as long as this page lives or until `end`. */
export function begin(): { who: string; end(): void } {
  const who = `${Date.now().toString(36)}-${Math.floor(Math.random() * 0x7fffffff).toString(36)}`;
  let end = () => {};
  const over = new Promise<void>((res) => { end = res; });
  mine.add(who);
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
    void (l ? l.request(lockName(who), take) : take()).catch((e: unknown) => console.error("[recordings]", e));
  }
}
