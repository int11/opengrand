// Where a corrected score is kept: beside the original in its own entry (a recording: state/recordings.ts, an imported
// score: state/importstore.ts), so that the way back stays. A score that has no entry yet - a piece of the library, a
// file that could not be kept - gets one among the imported scores.
//
// A correction that could not be stored is not lost with the view it was made in: it waits here (`late`), is shown when
// its score is opened, and is tried again until it is stored or its score is gone.
import { MAX_BARS, firstBars } from "../../score/incipit.ts";
import { openEdit, savedXml } from "../../score/edit.ts";
import { stillOn } from "../../score/samescore.ts";
import { ChangedError } from "../../state/idbkept.ts";
import { importStore } from "../../state/importstore.ts";
import { type Corrected, recordings } from "../../state/recordings.ts";
import type { BarCheck } from "../fullviews.ts";
import { importRead } from "../importpictures.ts";
import type { Written } from "./exports.ts";
import { toast } from "./parts.ts";
import type { ScoreDoc } from "./view.ts";
import { storedTake, titled } from "./written.ts";
import { t } from "../../i18n.ts";
import { checkScore } from "../../score/mxl.ts";

/** A recording as it is shown and exported: with the user's corrections. `of`: the score they were made on. */
export async function shownTake(id: string, busy?: () => void): Promise<(Written & { of?: string }) | null> {
  const wait = await settle(`recording ${id}`);
  const w = await storedTake(id, busy);
  const c = w && (wait ? wait.c : (await recordings()!.get(id))?.corrected);
  return c ? { ...w, xml: titled(c.xml, w.title), of: titled(c.of, w.title) } : w;
}

/** The corrections of an imported score. */
export async function importCorrected(id: string | undefined): Promise<Corrected | undefined> {
  if (id === undefined) return undefined;
  const wait = await settle(`import ${id}`);
  return wait ? wait.c ?? undefined : (await importStore().get(id))?.data.corrected;
}

/** Make `doc` what its entry holds now. */
export async function readAgain(doc: ScoreDoc): Promise<void> {
  const { kind, id } = doc.last!;
  if (kind !== "recording") {
    const c = await importCorrected(id), of = doc.of ?? doc.xml;
    doc.xml = c?.xml ?? of;
    doc.of = c && of;
    return;
  }
  const w = await shownTake(id);
  if (!w) throw new Error(t("This recording is no longer here."));
  doc.xml = checkScore(w.xml);
  doc.of = w.of;
  doc.title = w.title;
  doc.written = w;
}

/** The bars to look at that were not corrected yet. */
export function stillToCheck(check: BarCheck[] | undefined, c: Corrected): BarCheck[] | undefined {
  if (!check?.length) return check;
  const a = openEdit(c.of), b = openEdit(c.xml);
  if (!a || !b) return check;
  const same = (i: number) => a.parts.every((p, k) => savedXml(p.bars[i] ?? "") === savedXml(b.parts[k]?.bars[i] ?? ""));
  return check.filter((x) => same(x.bar));
}

/** The corrections of what is shown. */
export const correctedOf = (doc: Pick<ScoreDoc, "xml" | "of">): Corrected | undefined => (doc.of === undefined ? undefined : { xml: doc.xml, of: doc.of });

/** Give `doc` an entry of the user's own. */
export async function adopt(doc: ScoreDoc): Promise<void> {
  const id = await doc.keep?.(correctedOf(doc));
  if (typeof id === "string") {
    doc.last = { kind: "recording", id };
  } else {
    if (doc.ownKept) throw new Error(t("The recording could not be saved."));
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

/** Store `c` (null: the original again) for `doc`, whose entry held `on`. */
async function put(doc: ScoreDoc, c: Corrected | null, on: Corrected): Promise<void> {
  if (!doc.last || doc.last.kind === "library") {
    if (!c) return;
    await adopt(doc);
  }
  const { kind, id } = doc.last!;
  if (kind !== "recording") return importStore().patch(id, { corrected: c ?? undefined }, (now) => stillOn({ corrected: now.corrected }, c, on));
  const s = recordings();
  if (!s?.correct) throw new Error("no store");
  return s.correct(id, c, on);
}

interface Late { doc: ScoreDoc; c: Corrected | null; on: Corrected; run?: Promise<void> }
const late = new Map<string | ScoreDoc, Late>();
/** This often what waits is tried again. */
export const LATE = { ms: 15_000 };
const keyOf = (doc: ScoreDoc) => (doc.last && doc.last.kind !== "library" ? `${doc.last.kind} ${doc.last.id}` : doc);
let timer: ReturnType<typeof setTimeout> | null = null;
let unstored: () => boolean = () => false; // of the score being corrected
export function _resetEditedForTests(): void {
  late.clear();
  unstored = () => false;
}

function wait(l: Late): void {
  late.set(keyOf(l.doc), l);
  again();
  toast(t("Your last corrections are not saved yet. They are kept until the app closes, and saving is tried again."), 10000,
    { label: t("Try again"), run: () => void settle(keyOf(l.doc)).then((still) => { if (still) wait(still); }) });
}
function again(): void {
  if (timer || !late.size) return;
  timer = setTimeout(() => {
    timer = null;
    void Promise.all([...late.keys()].map(settle)).then(again);
  }, LATE.ms);
  (timer as { unref?(): void }).unref?.(); // Node (the tests)
}
/** Try to store what waits for this score; what still waits then. */
async function settle(key: string | ScoreDoc): Promise<Late | undefined> {
  const l = late.get(key);
  if (!l) return undefined;
  await (l.run ??= (async () => {
    try {
      await put(l.doc, l.c, l.on);
      toast(t("Your corrections are saved now."));
      picture(l.doc, l.c?.xml ?? l.on.of);
    } catch (e) {
      console.error("[score]", e);
      if (e instanceof ChangedError) toast(changedText(), 10000);
      else if (!(await deleted(l.doc))) return;
    } finally {
      l.run = undefined;
    }
    if (late.get(key) === l) late.delete(key);
  })());
  return late.get(key);
}
async function deleted({ last }: ScoreDoc): Promise<boolean> {
  if (!last || last.kind === "library") return false;
  return (last.kind === "recording" ? recordings()!.get(last.id) : importStore().get(last.id)).then((x) => !x, () => false);
}
/** Its score is written anew: what waits was made on the old one. */
export const forgetLate = (kind: "recording" | "import", id: string): void => void late.delete(`${kind} ${id}`);
const changedText = () => t("This score was changed in another window, so your last corrections were not saved over it.");

function onUnload(e: BeforeUnloadEvent): void {
  if (!late.size && !unstored()) return;
  e.preventDefault(); // the browser asks before it closes the page
  e.returnValue = "";
}

/** The first bars in the list of imported scores are drawn again. */
function picture({ last }: ScoreDoc, xml: string): void {
  if (last?.kind !== "import") return;
  importRead(last.id, xml);
  void importStore().note(last.id, { picture: undefined }).catch((e) => console.warn("[imports]", e));
}

export interface Keeper {
  /** Keep this score (null: the original again). One at a time, the newest last. */
  save(xml: string | null): void;
  /** try the last one again */
  again(): void;
  /** the correcting is over */
  end(): void;
}
/** `adopted`: the score has another entry now. `changed`: its entry holds something else by now, and keeps it. */
export function keeper(doc: ScoreDoc, d: { adopted(): void; failed(e: Error): void; changed(): void }): Keeper {
  const of = doc.of ?? doc.xml;
  const first = doc.xml;
  let on: Corrected = { xml: first, of }; // what its entry holds
  let next: { xml: string | null } | null = null;
  let busy = false;
  let over = false;
  const was = late.get(keyOf(doc));
  if (was) { // from here on it is this one's to store
    late.delete(keyOf(doc));
    on = was.on;
    next = { xml: was.c?.xml ?? null };
  }
  const mine = () => !!next || busy;
  unstored = mine;
  window.addEventListener("beforeunload", onUnload); // once; not at load, the panel's bundle would carry it
  async function run(): Promise<void> {
    if (busy) return;
    busy = true;
    try {
      while (next) {
        const now = next;
        next = null;
        const c = now.xml === null ? null : { xml: now.xml, of };
        try {
          const key = keyOf(doc);
          await put(doc, c, on);
          on = { xml: now.xml ?? of, of };
          if (keyOf(doc) !== key) d.adopted();
        } catch (e) {
          console.error("[score]", e);
          if (e instanceof ChangedError) {
            next = null;
            toast(changedText(), 10000);
            return over ? undefined : d.changed();
          }
          next ??= now;
          return over ? undefined : d.failed(e as Error);
        }
      }
    } finally {
      busy = false;
      if (over) done();
    }
  }
  function done(): void {
    if (unstored === mine) unstored = () => false;
    // whoever opened this score may keep it (record.ts): then nothing waits here
    if (next && !doc.ownKept) wait({ doc, c: next.xml === null ? null : { xml: next.xml, of }, on });
    next = null;
    if (firstBars(on.xml, MAX_BARS) !== firstBars(first, MAX_BARS)) picture(doc, on.xml);
  }
  return {
    save(xml) { next = { xml }; void run(); },
    again() { void run(); },
    end() { over = true; if (!busy) done(); },
  };
}
