// Where a corrected score is kept: beside the original in its own entry (a recording: state/recordings.ts, an imported
// score: state/importstore.ts), so that the way back stays. A score that has no entry yet - a piece of the library, a
// file that could not be kept - gets one among the imported scores.
import { MAX_BARS, firstBars } from "../../score/incipit.ts";
import { openEdit, savedXml } from "../../score/edit.ts";
import { importStore } from "../../state/importstore.ts";
import { type Corrected, recordings } from "../../state/recordings.ts";
import type { BarCheck } from "../fullviews.ts";
import { importRead } from "../importpictures.ts";
import type { Written } from "./exports.ts";
import type { ScoreDoc } from "./view.ts";
import { storedTake, titled } from "./written.ts";

/** A recording as it is shown and exported: with the user's corrections. `of`: the score they were made on. */
export async function shownTake(id: string, busy?: () => void): Promise<(Written & { of?: string }) | null> {
  const w = await storedTake(id, busy);
  const c = w && (await recordings()!.get(id))?.corrected;
  return c ? { ...w, xml: titled(c.xml, w.title), of: c.of } : w;
}

/** The corrections of an imported score. */
export const importCorrected = async (id: string | undefined): Promise<Corrected | undefined> => (id === undefined ? undefined : (await importStore().get(id))?.data.corrected);

/** The bars to look at that were not corrected yet. */
export function stillToCheck(check: BarCheck[] | undefined, c: Corrected): BarCheck[] | undefined {
  if (!check?.length) return check;
  const a = openEdit(c.of), b = openEdit(c.xml);
  if (!a || !b) return check;
  const same = (i: number) => a.parts.every((p, k) => savedXml(p.bars[i] ?? "") === savedXml(b.parts[k]?.bars[i] ?? ""));
  return check.filter((x) => same(x.bar));
}

/** Give `doc` an entry of the user's own. */
export async function adopt(doc: ScoreDoc): Promise<void> {
  const id = await doc.keep?.();
  if (typeof id === "string") {
    doc.last = { kind: "recording", id };
  } else {
    const { title, composer, about, attribution, bpm, estimated } = doc;
    const info = await importStore().add({ title, created: Date.now(), from: "MusicXML" }, {
      open: { kind: "file", name: `${title}.musicxml`, data: new TextEncoder().encode(doc.of ?? doc.xml), from: { composer, about, attribution, bpm, estimated } },
    });
    doc.last = { kind: "import", id: info.id };
    doc.piece = undefined;
    doc.written = undefined;
  }
  doc.keep = undefined;
}

export interface Keeper {
  /** Keep this score (null: the original again). One at a time, the newest last. */
  save(xml: string | null): void;
  /** try the last one again */
  again(): void;
  /** the correcting is over */
  end(): void;
}
/** `adopted`: the score has another entry now. */
export function keeper(doc: ScoreDoc, d: { adopted(): void; failed(e: Error): void }): Keeper {
  const of = doc.of ?? doc.xml;
  const first = doc.xml;
  let next: { xml: string | null } | null = null;
  let last = first;
  let busy = false;
  async function run(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      while (next) {
        const now = next;
        next = null;
        try {
          await put(now.xml === null ? null : { xml: now.xml, of });
          last = now.xml ?? of;
        } catch (e) {
          console.error("[score]", e);
          next ??= now;
          return d.failed(e as Error);
        }
      }
    } finally {
      busy = false;
    }
  }
  async function put(c: Corrected | null): Promise<void> {
    if (!doc.last || doc.last.kind === "library") {
      if (!c) return;
      await adopt(doc);
      d.adopted();
    }
    const { kind, id } = doc.last!;
    if (kind !== "recording") return importStore().patch(id, { corrected: c ?? undefined });
    const s = recordings();
    if (!s?.correct) throw new Error("no store");
    return s.correct(id, c);
  }
  let over = false;
  return {
    save(xml) { next = { xml }; void run().then(picture); },
    again() { void run().then(picture); },
    end() { over = true; picture(); },
  };
  /** The first bars in the list of imported scores are drawn again when they are others now. */
  function picture(): void {
    if (!over || busy || next || doc.last?.kind !== "import" || firstBars(last, MAX_BARS) === firstBars(first, MAX_BARS)) return;
    importRead(doc.last.id, last);
    void importStore().note(doc.last.id, { picture: undefined }).catch((e) => console.warn("[imports]", e));
  }
}
