// The full views over the tabs (ui/fullviews.ts): the score view and the recording view. main.ts puts
// createFullViews(ctx) into ctx.views.
import { t } from "../../i18n.ts";
import { RECENT_KEY, fetchCatalog, fetchPiece, loadIds, pushRecent, saveIds } from "../../score/library.ts";
import { ScoreFileError, readScoreFile, scoreTitle } from "../../score/mxl.ts";
import { recordings } from "../../state/recordings.ts";
import type { AppContext } from "../context.ts";
import type { FullViews, ScoreOpen } from "../fullviews.ts";
import { songFileScore } from "../recscore.ts";
import type { ScoreSource } from "../scorerec.ts";
import { openRecordView, type RecordView } from "./record.ts";
import { openScoreView, type ScoreDoc, type ScoreView } from "./view.ts";
import { keepTake, writeDown } from "./written.ts";

/** Why it cannot be shown: a text for the reader. */
class Say extends Error {}

function fromSource(src: ScoreSource): ScoreDoc {
  const w = writeDown(src);
  return { xml: w.xml, title: w.title, written: w, keep: recordings() ? async () => !!(await keepTake(w).catch(() => null)) : undefined };
}

async function read(o: ScoreOpen): Promise<ScoreDoc> {
  if (o.kind === "source") {
    if (!o.source.rec.notes.length) throw new Say(t("The file has no notes."));
    return fromSource(o.source);
  }
  if (o.kind === "recording") {
    const r = await recordings()?.get(o.id);
    if (!r) throw new Say(t("This recording is no longer here."));
    return { xml: r.xml, title: r.info.title, written: { title: r.info.title, xml: r.xml, smf: r.smf } };
  }
  if (o.kind === "file") {
    if (/\.(midi?|kso)$/i.test(o.name)) {
      const s = songFileScore(o.name, o.data);
      if (typeof s === "string") throw new Say(s);
      return fromSource(s);
    }
    const xml = await readScoreFile(o.data);
    return { xml, title: scoreTitle(xml) || o.name.replace(/\.[^.]+$/, "") };
  }
  const get = (u: string) => fetch(u);
  const piece = (await fetchCatalog(get)).find((p) => p.id === o.id);
  if (!piece) throw new Say(t("This piece is not in the library."));
  const xml = await fetchPiece(piece, get);
  saveIds(RECENT_KEY, pushRecent(loadIds(RECENT_KEY), piece.id));
  return { xml, title: piece.title, composer: piece.composer, attribution: piece.attribution, piece: piece.id, bar: o.bar };
}

const nameOf = (o: ScoreOpen): string => (o.kind === "source" ? o.source.title : o.kind === "file" ? o.name : t("Sheet music"));

export function createFullViews(ctx: AppContext): FullViews {
  let score: ScoreView | null = null;
  let record: RecordView | null = null;
  const closeAll = () => {
    score?.close();
    record?.close();
  };
  const show = (name: string, closed?: () => void): ScoreView => {
    const v = openScoreView(ctx, name, () => {
      if (score === v) score = null;
      closed?.();
    });
    return (score = v);
  };
  return {
    openScore(o) {
      closeAll();
      const v = show(nameOf(o));
      void read(o).then((doc) => (v.open ? v.show(doc) : undefined)).catch((e) => {
        if (!v.open) return;
        console.warn("[score]", e);
        v.say(e instanceof Say ? e.message : e instanceof ScoreFileError ? t("This file is not a MusicXML score.") : t("This score could not be read."), true);
      });
    },
    openRecord() {
      closeAll();
      const v = openRecordView(ctx, (doc, closed) => void show(doc.title, closed).show(doc), () => { if (record === v) record = null; });
      record = v;
    },
  };
}
