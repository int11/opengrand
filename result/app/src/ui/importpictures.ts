// The first bars of the imported scores, drawn once by the app's own engraver and kept with them (state/importstore.ts),
// as the library's pieces have theirs from scripts/incipits.ts. One score after the other, and only while no score or
// recording view is open: the engraver (desk.ts) does one job at a time and holds one score, so a picture in between
// would make the open score wait and be read again at its next zoom.
import { MAX_BARS, firstBars, firstLine } from "../score/incipit.ts";
import { loadEngine } from "../score/load.ts";
import { checkScore, readScoreFile } from "../score/mxl.ts";
import { type ImportData, type ImportInfo, importStore } from "../state/importstore.ts";
import { h } from "./dom.ts";
import { songFileScore } from "./recscore.ts";
import { writeDownAsync } from "./scoreview/written.ts";

/** a score just opened: its first bars need not be read or written down a second time */
const read = new Map<string, string>();
export function importRead(id: string, xml: string): void {
  read.set(id, firstBars(xml, MAX_BARS));
}

async function xmlOf({ open }: ImportData): Promise<string> {
  if (open.kind === "source") return (await writeDownAsync(open.source)).xml;
  if (/\.(midi?|kso)$/i.test(open.name)) {
    const s = songFileScore(open.name, open.data);
    if (typeof s === "string") throw new Error(s);
    return (await writeDownAsync(s)).xml;
  }
  const xml = await readScoreFile(open.data);
  checkScore(xml);
  return xml;
}

/** a view is open, or a name is being typed in the list (every picture draws it again) */
const busy = () => !!document.querySelector("html > .fv, #imports-list .mu-naming:not([hidden])");
let running = false;

/** Draw what is missing; stops when the user is busy() (musicimported.ts asks again after that). */
export async function drawPictures(infos: readonly ImportInfo[]): Promise<void> {
  const todo = infos.filter((i) => i.picture === undefined);
  if (running || !todo.length || busy()) return;
  running = true;
  const store = importStore();
  try {
    for (const i of todo) {
      let picture = "";
      let left = false;
      try {
        let xml = read.get(i.id);
        if (!xml) {
          const got = await store.get(i.id);
          if (!got) continue; // deleted meanwhile
          xml = await xmlOf(got.data);
        }
        const engine = await loadEngine().catch(() => null);
        if (!engine) return; // no engine now (offline before it was ever loaded): another time
        const pic = await firstLine(xml, async (cut) => {
          await new Promise((r) => setTimeout(r)); // the page draws and hears a tap between two attempts
          if (busy()) left = true;
          return left ? null : (await engine.load(cut, { width: 0, scale: 40, strip: true }))?.pages[0];
        });
        picture = pic?.svg ?? "";
      } catch (e) {
        console.warn("[imports] no picture:", e);
      }
      if (left) return;
      read.delete(i.id);
      await store.note(i.id, { picture });
    }
  } catch (e) {
    console.warn("[imports]", e); // the store: the list shows the kind instead
  } finally {
    running = false;
  }
}

/** The picture for its row; null while there is none. */
export function firstBarsOf(i: ImportInfo): HTMLElement | null {
  if (!i.picture) return null;
  return h("span", { class: "mu-inc" }, h("img", { src: `data:image/svg+xml,${encodeURIComponent(i.picture)}`, alt: "", decoding: "async", draggable: "false" }));
}
