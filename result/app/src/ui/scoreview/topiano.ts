// A score made on this device into one of the piano's ten songs. The piano takes only its own KSO, from the USB memory:
// the recording (SMF), from bar 1 on, is converted (protocol/kso.ts), checked (checkKso - a KSO the piano did not write is never
// imported otherwise: a bad one can make it format all ten songs), written to the USB memory (24 05), read back and
// compared, then imported (24 09 <song> 03). A song that holds something, or whose state is not known, is replaced
// only after a second tap. Not while the piano records, and not when its song table check failed.
import { t, tl } from "../../i18n.ts";
import { findParam } from "../../protocol/codecs.ts";
import { FileAccessError, FileTimeoutError, resultText } from "../../protocol/fileaccess.ts";
import { KsoError, checkKso, smfToKso } from "../../protocol/kso.ts";
import { NgClient, NgRecorder, RecorderCmd, ngHas } from "../../protocol/ngext.ts";
import { InternalSongs, SONGS, type SongInfo } from "../../protocol/songs.ts";
import { fromBar1 } from "../../score/capture.ts";
import { freeName } from "../audiorec.ts";
import { confirmTap } from "../confirm2.ts";
import type { AppContext } from "../context.ts";
import { h } from "../dom.ts";
import { songCache, songInfoOf } from "../files.ts";
import { identifyShared } from "../identify.ts";
import { KSO_TEXT } from "../midikso.ts";
import { songEmptyNow, songWatch, stockRecords } from "../recguard.ts";
import { TABLE_TEXT } from "../recmodel.ts";
import { loadUsbList, usbFilesNow, usbListState } from "../usblist.ts";
import { usbAnyRunning, usbPlayback, usbStopAll } from "../usbplay.ts";
import { MUSIC_MODE } from "../screens/songctl.ts";
import type { Written } from "./exports.ts";
import { mountView } from "./layers.ts";
import { iconBtn, setText, toast } from "./parts.ts";

export const canSendToPiano = (ctx: AppContext): boolean => !!ctx.session() && !!ctx.files();
const noUsb = (ctx: AppContext) => usbListState(ctx).noMedia || ctx.store.get(findParam("USBMemory")!, 0x7f)?.[0] === 0;

/** The file's name on the USB memory: what every FAT stick and the piano's list take. */
export const usbBase = (title: string): string =>
  title.normalize("NFKD").replace(/[^A-Za-z0-9]+/g, "_").replace(/^_+|_+$/g, "").slice(0, 24) || "SCORE";

const why = (e: unknown): string =>
  e instanceof KsoError ? t(KSO_TEXT[e.code]) : e instanceof FileAccessError ? tl(resultText(e.code)) : e instanceof FileTimeoutError ? t("The piano did not answer.") : e instanceof Error ? t(e.message) : String(e);

/** The piano's songs and why they may not be written now (null: they may). */
async function look(ctx: AppContext): Promise<{ rec: NgRecorder | null; songs: (SongInfo | null)[]; no: string | null }> {
  const s = ctx.session();
  if (!s) return { rec: null, songs: [], no: t("Not connected to the piano.") };
  const cache = songCache(ctx);
  const id = await identifyShared(s);
  if (!ngHas(id, "recorder")) return { rec: null, songs: cache.songs, no: stockRecords(ctx.store) ? t("Stop the recording first.") : null };
  const rec = new NgRecorder(new NgClient(s));
  const st = await rec.status();
  if (!st) return { rec, songs: cache.songs, no: t("The piano did not answer.") };
  if (st.recording) return { rec, songs: cache.songs, no: t("Stop the recording first.") };
  if (st.store !== 0) return { rec, songs: cache.songs, no: t(st.store === 0xff ? TABLE_TEXT.unread : TABLE_TEXT.bad) };
  const list = await rec.songs();
  list?.forEach((g, n) => { cache.songs[n] = songInfoOf(g, n); });
  if (st.playing) await rec.command(RecorderCmd.Stop);
  return { rec, songs: cache.songs, no: null };
}

/** The stock tells its songs one by one, and only when asked: read them where nobody has yet (as the Music tab's Scan does;
 *  the song chosen before is chosen again at the end). `row`: one more is known. Throws when the piano does not answer. */
async function readStock(ctx: AppContext, row: (n: number) => void): Promise<void> {
  const s = ctx.session();
  if (!s) throw new Error("Not connected to the piano.");
  const { songs } = songCache(ctx);
  const val = (name: string, fn?: number) => ctx.store.get(findParam(name, fn)!, 0x7f);
  // choosing a song would cut a recording off
  if (stockRecords(ctx.store)) throw new Error("Stop the recording first.");
  if (usbAnyRunning(usbPlayback(ctx))) await usbStopAll(ctx);
  const was = val("SongSelect");
  await new InternalSongs(s).scan({ song: was?.[0] === 0 ? (was[1]! << 7) | was[2]! : 0, part: val("IntSongPart")?.[0] }, (i) => {
    songs[i.n] = i;
    row(i.n);
  });
}

/** Convert, write, compare, import. Returns what the converter had to leave out. `last`: asked right before the import -
 *  the way over the USB memory takes a while; when it rejects, nothing is imported and the file is deleted. `again`: the same before
 *  an import the piano was too busy for is sent once more. */
export async function putIntoSong(ctx: AppContext, w: Written, n: number, step: (text: string) => void, last?: () => Promise<void>, again?: () => Promise<void>): Promise<string[]> {
  const fa = ctx.files();
  if (!fa) throw new Error("Not connected to the piano.");
  const r = smfToKso(fromBar1(w.smf), { name: usbBase(w.title) });
  const bad = checkKso(r.kso);
  if (bad) throw new KsoError("kso", bad);
  if (usbAnyRunning(usbPlayback(ctx))) await usbStopAll(ctx);
  step(t("Writing to the USB memory…"));
  const name = freeName(await usbFilesNow(ctx), usbBase(w.title), "KSO");
  await fa.write(name, r.kso);
  // what is imported is the file on the USB memory, not these bytes
  const back = await fa.read(name);
  if (back.length !== r.kso.length || back.some((b, i) => b !== r.kso[i]) || checkKso(back)) {
    await fa.delete(name).catch(() => {});
    throw new KsoError("kso", "the file on the USB memory differs from what was written");
  }
  try {
    await last?.();
  } catch (e) {
    await fa.delete(name).catch(() => {});
    throw e;
  }
  step(t("Putting it into song {n}…", { n: n + 1 }));
  try {
    await fa.load(name, n, undefined, again);
  } catch (e) {
    await fa.delete(name).catch(() => {}); // made for this only: a second try would leave another
    throw e;
  }
  songCache(ctx).songs[n] = { n, hasData: true, bars: r.bars, parts: null };
  void loadUsbList(ctx, true);
  return r.warnings;
}

/** Ask for the song and do it, in a small window over the view; `closed` when that is gone again. */
export function sendToPiano(ctx: AppContext, w: Written, closed?: () => void): void {
  let busy = false;
  let dead = false;
  const status = h("p", { class: "fv-hint", role: "status" }, t("Reading the piano's songs…"));
  const list = h("div", { class: "fv-songs" });
  const root = h("div", { class: "fv-ask", role: "dialog", "aria-label": t("Put into the piano") },
    h("div", { class: "fv-scrim", onclick: () => { if (!busy) me.close(); } }),
    h("section", { class: "fv-card" },
      h("div", { class: "fv-ph" }, h("h2", {}, t("Put into the piano")), iconBtn("close", t("Close"), "ask-close", () => me.close())),
      status, list));
  const me = mountView(root, () => { dead = true; closed?.(); });
  /** Read the piano's songs again; throws when song n may not be written - also when it is not known to be empty and the
   *  user has not agreed to replace it (somebody may have recorded into it since the list was drawn). */
  const check = async (n: number, agreed: boolean): Promise<NgRecorder | null> => {
    const l = await look(ctx);
    if (l.no) throw new Error(l.no);
    if (agreed) return l.rec;
    let empty: boolean | null;
    if (l.rec) empty = l.songs[n] ? !l.songs[n]!.hasData : null; // read just now
    else {
      // the stock tells it only of the song chosen, in the recorder mode, with nothing playing (a choice restarts it)
      const s = new InternalSongs(ctx.session()!);
      if (usbAnyRunning(usbPlayback(ctx))) await usbStopAll(ctx);
      const music = ctx.store.get(findParam("Music", 0x32), 0x7f)?.[0];
      if (music === 0 || music === 1) await s.stop();
      if (usbPlayback(ctx).mode !== MUSIC_MODE.Recorder) await s.recorderMode();
      empty = await songEmptyNow(ctx.session(), ctx.store, null, n);
      if (stockRecords(ctx.store)) throw new Error(t("Stop the recording first."));
      if (!empty) l.songs[n] = empty === false ? { n, hasData: true, bars: null, parts: null } : null;
    }
    if (empty) return l.rec;
    draw(l.songs);
    throw new Error(t(empty === false ? "Song {n} is no longer empty. Choose again." : "The piano did not say whether song {n} is empty. Choose it again to replace it.", { n: n + 1 }));
  };
  const go = async (n: number, agreed: boolean) => {
    if (busy) return;
    busy = true;
    for (const b of list.querySelectorAll("button")) b.disabled = true;
    let watch: Awaited<ReturnType<typeof songWatch>> | undefined;
    try {
      const song = watch = await songWatch(ctx.store, await check(n, agreed), n, !agreed);
      const left = await putIntoSong(ctx, w, n, (s) => setText(status, s), async () => {
        await check(n, agreed);
        await song.check();
      }, song.check);
      const done = t("{name} is now piano song {n}.", { name: w.title, n: n + 1 });
      toast(left.length ? `${done} ${t("{n} details a piano song cannot hold were left out or rounded.", { n: left.length })}` : done, 6000);
      if (!dead) me.close();
    } catch (e) {
      if (dead) toast(why(e), 6000);
      setText(status, why(e));
      for (const b of list.querySelectorAll("button")) b.disabled = false;
    }
    watch?.off();
    busy = false;
  };
  /** `reading`: the song that is asked for now; nothing can be chosen until all are known */
  const draw = (songs: (SongInfo | null)[], reading = SONGS) => list.replaceChildren(...Array.from({ length: SONGS }, (_, n) => {
    const i = songs[n];
    const state = !i ? (reading === SONGS ? t("Unknown") : n === reading ? t("Reading…") : "…") : i.hasData ? (i.bars ? t("{n} bars", { n: i.bars }) : t("Recorded")) : t("Empty");
    const b = h("button", { type: "button", "data-song": String(n), disabled: reading < SONGS, onclick: () => {
      if (i && !i.hasData) void go(n, false);
      else confirmTap(b, t("Song {n} is replaced.", { n: n + 1 }), () => void go(n, true));
    } }, `${n + 1}. ${state}`);
    return h("div", {}, b);
  }));
  void look(ctx).then(async (l) => {
    if (dead) return;
    if (l.no) return setText(status, l.no);
    if (noUsb(ctx)) return setText(status, t("This needs a USB memory in the piano: the song goes through it."));
    const choose = t("Choose a piano song. It goes through the USB memory in the piano.");
    let unread = "";
    if (!l.rec && !l.songs.some((i) => i)) {
      draw(l.songs, 0);
      try {
        await readStock(ctx, (n) => { if (!dead && n + 1 < SONGS) draw(l.songs, n + 1); });
      } catch (e) {
        unread = `${t("The piano's songs could not be read: {e}.", { e: why(e).replace(/\.$/, "") })} `;
      }
      if (dead) return;
    }
    setText(status, unread + choose);
    draw(l.songs);
  }, (e) => { if (!dead) setText(status, why(e)); });
}
