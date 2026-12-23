// The full views over the tabs (ui/fullviews.ts): the score view and the recording view. main.ts puts
// createFullViews(ctx) into ctx.views.
import { getLang, t } from "../../i18n.ts";
import { RECENT_KEY, fetchCatalog, fetchPiece, loadIds, pushRecent, saveIds } from "../../score/library.ts";
import { ScoreFileError, checkScore, readScoreFile, scoreTitle } from "../../score/mxl.ts";
import { toSmf } from "../../score/capture.ts";
import { ScoreTooLongError } from "../../score/transcribe.ts";
import type { LastScore } from "../../state/lastscore.ts";
import { recordings } from "../../state/recordings.ts";
import type { AppContext } from "../context.ts";
import type { FullViews, ScoreOpen } from "../fullviews.ts";
import { importRead } from "../importpictures.ts";
import { scoreFileProblem } from "../musicimport.strings.ts";
import { songFileScore } from "../recscore.ts";
import type { ScoreSource } from "../scorerec.ts";
import { barCount } from "./exports.ts";
import { recover } from "./keep.ts";
import { dropOldEntries } from "./layers.ts";
import { toast } from "./parts.ts";
import { openRecordView, type RecordView } from "./record.ts";
import { addEditStrings } from "./edit.strings.ts";
import { forgetLate, importCorrected, shownTake, stillToCheck } from "./edited.ts";
import { addRecStrings } from "./strings.ts";
import { addTapStrings } from "./taps.strings.ts";
import { openTapsView, type TapsView } from "./taps.ts";
import { openScoreView, type ScoreDoc, type ScoreView } from "./view.ts";
import { keepTake, rewriteStored, storedSource, writeDownAsync, type Take } from "./written.ts";

/** Why it cannot be shown: a text for the reader. */
class Say extends Error {}

async function fromSource(src: ScoreSource, busy: () => void): Promise<ScoreDoc> {
  const w = await writeDownAsync(src, busy);
  return { xml: checkScore(w.xml), title: w.title, written: w, keep: keeping(async () => w) };
}
/** Into the app's recordings, with what was corrected. */
const keeping = (take: () => Promise<Take>): ScoreDoc["keep"] => (recordings() ? async (c) => {
  try {
    return (await keepTake(await take(), c))?.id ?? null;
  } catch (e) {
    console.error("[recordings]", e);
    return null;
  }
} : undefined);
/** A corrected score of a song file: `of` is what it was written down as at first, which stays the way back. */
function ofSource(src: ScoreSource, of: string): Pick<ScoreDoc, "written" | "keep"> {
  const { title, rec } = src;
  return { written: { title, xml: of, smf: src.smf ?? toSmf(rec) }, keep: keeping(async () => {
    const w = await writeDownAsync(src);
    return { ...w, xml: of, info: { ...w.info, bars: barCount(of) } };
  }) };
}
const SONG = /\.(midi?|kso)$/i;

/** What `e` says to the reader. */
function whyNot(e: unknown): string {
  if (e instanceof Say) return e.message;
  if (e instanceof ScoreTooLongError) return t("This file lasts too long to be written as a score. It may hold a very long silence.");
  if (e instanceof ScoreFileError) return scoreFileProblem(e);
  return t("This score could not be read.");
}

/** `busy`: it takes a while, the score is being written down */
async function read(o: ScoreOpen, busy: () => void, again: () => void): Promise<ScoreDoc> {
  const last = (kind: LastScore["kind"], id: string | undefined) => (id === undefined ? undefined : { kind, id });
  let unread: (() => void) | undefined;
  const fixed = o.kind === "source" || o.kind === "file" ? await importCorrected(o.kept).catch((e) => {
    console.warn("[score]", e);
    toast(t("Your corrections could not be read. This is the score as it was at first."), 8000, { label: t("Open it again"), run: again });
    unread = again;
    return undefined;
  }) : undefined;
  if (fixed && (o.kind === "source" || o.kind === "file")) {
    const file = o.kind === "file" ? o : null;
    const s = o.kind === "source" ? o.source : SONG.test(o.name) ? songFileScore(o.name, o.data) : "";
    return { ...(typeof s !== "string" && ofSource({ ...s, title: file?.title || s.title }, fixed.of)), xml: checkScore(fixed.xml), of: fixed.of, title: nameOf(o), check: stillToCheck(file?.check, fixed), ...file?.from, bar: o.bar, last: last("import", o.kept) };
  }
  if (o.kind === "source") {
    if (!o.source.rec.notes.length) throw new Say(t("The file has no notes."));
    return { ...(await fromSource(o.source, busy)), bar: o.bar, unread, last: last("import", o.kept) };
  }
  if (o.kind === "recording") {
    const w = await shownTake(o.id, busy).catch((e) => { throw new Say((e as Error).message); });
    if (!w) throw new Say(t("This recording is no longer here."));
    const xml = checkScore(w.xml);
    return { xml, title: w.title, written: w, of: w.of, bar: o.bar, last: last("recording", o.id) };
  }
  if (o.kind === "file") {
    const from = { bar: o.bar, unread, last: last("import", o.kept) };
    if (SONG.test(o.name)) {
      const s = songFileScore(o.name, o.data);
      if (typeof s === "string") throw new Say(s);
      return { ...(await fromSource(o.title ? { ...s, title: o.title } : s, busy)), ...from };
    }
    const xml = await readScoreFile(o.data);
    return { xml, title: o.title || scoreTitle(xml) || o.name.replace(/\.[^.]+$/, ""), check: o.check, ...o.from, ...from };
  }
  const get = (u: string) => fetch(u);
  const piece = (await fetchCatalog(get)).find((p) => p.id === o.id);
  if (!piece) throw new Say(t("This piece is not in the library."));
  const xml = await fetchPiece(piece, get);
  saveIds(RECENT_KEY, pushRecent(loadIds(RECENT_KEY), piece.id));
  const ko = getLang() === "ko"; // as in the list of pieces
  return { xml, title: (ko && piece.titleKo) || piece.title, composer: (ko && piece.composerKo) || piece.composer, about: [piece.collection, piece.number].filter(Boolean).join(" · "), attribution: piece.attribution, piece: piece.id, bpm: piece.bpm, estimated: piece.tempo === "estimate", bar: o.bar, last: last("library", piece.id) };
}

const nameOf = (o: ScoreOpen): string => (o.kind === "source" ? o.source.title : o.kind === "file" ? o.title || o.name : t("Sheet music"));

/** Once at the start of the app, after createFullViews: what an earlier run of the page left behind. */
export function resumeFullViews(ctx: AppContext): void {
  dropOldEntries();
  void recover((r) => toast(t("The app closed while you were recording. What you had played is in My recordings: {name}", { name: r.title }), 15000,
    { label: t("Open as score"), run: () => ctx.views?.openScore({ kind: "recording", id: r.id }) })).catch((e) => console.error("[recordings]", e));
}

export function createFullViews(ctx: AppContext): FullViews {
  addRecStrings();
  addTapStrings();
  addEditStrings();
  let score: ScoreView | null = null;
  let record: RecordView | null = null;
  let taps: TapsView | null = null;
  let after: (() => void) | null = null; // where closing the view on the screen leads
  const closeAll = () => {
    after = null;
    score?.close();
    record?.close();
    taps?.close();
  };
  const show = (name: string, closed?: () => void): ScoreView => {
    const v = openScoreView(ctx, name, () => {
      if (score === v) score = null;
      closed?.();
    });
    return (score = v);
  };
  const failed = (v: ScoreView, e: unknown) => {
    if (!v.open) return;
    console.warn("[score]", e);
    v.say(whyNot(e), true);
  };
  return {
    openScore(o) {
      // offered by a message that came up before or during a recording: tapping it does not end what is being played
      if (record?.recording) return toast(t("Stop the recording first."));
      closeAll();
      const v = show(nameOf(o));
      void read(o, () => { if (v.open) v.say(t("Writing the score…")); }, () => ctx.views?.openScore(o)).then((doc) => {
        if (doc.last?.kind === "import" && !doc.unread) importRead(doc.last.id, doc.xml);
        return v.open ? v.show(doc) : undefined;
      }).catch((e) => failed(v, e));
    },
    openRecord() {
      closeAll();
      const v = openRecordView(ctx, (doc, closed) => {
        const s = show(doc.title, closed);
        s.show(doc).catch((e) => failed(s, e));
      }, () => { if (record === v) record = null; });
      record = v;
    },
    openTaps(id, back) {
      if (record?.recording) return void toast(t("Stop the recording first."));
      closeAll();
      void storedSource(id).then((s) => {
        if (!s) return void toast(t("This recording is no longer here."));
        if (!s.src.rec.notes.length) return void toast(t("The file has no notes."));
        closeAll(); // another view may have opened meanwhile
        const v = openTapsView(ctx, { ...s, keep: async (take) => {
          const ok = await rewriteStored(id, take);
          if (ok) forgetLate("recording", id);
          return ok;
        } }, () => {
          if (taps === v) taps = null;
          if (after) setTimeout(after); // not while the layers are being closed
          after = null;
        });
        taps = v;
        if (back) after = () => { if (!score && !record && !taps) ctx.views?.openScore({ kind: "recording", id }); };
      }).catch((e) => {
        console.error("[taps]", e);
        toast(t("The recording is no longer there."));
      });
    },
  };
}
