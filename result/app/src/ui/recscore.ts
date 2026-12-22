// A piano song (the recorder's ten songs) or a MIDI file shown as a score: 「악보로 보기」 on a piano song's or a USB
// file's row (ui/recsongs.ts, ui/files.ts → ui/recorder.ts) and 「파일 열기」 of a .mid / .midi / .kso in the score view
// (ui/scoreview).
//  - a USB MIDI or KSO file is read as it is (24 04);
//  - a piano song is fetched as the piano's own "save as SMF" (24 0A <song> 02) into a temporary file on the USB memory,
//    read (24 04) and deleted (24 06) - the app has no other way to the song's events, so a USB memory must be in;
//  - the song becomes the transcriber's record on its own grid (score/songrec.ts) and is written down
//    (ui/scoreview: export as MusicXML / MIDI). 「MIDI 저장」 saves the song's SMF.
import { t, tl } from "../i18n.ts";
import { findParam } from "../protocol/codecs.ts";
import { FILE_TYPE, FileAccessError, resultText } from "../protocol/fileaccess.ts";
import { KsoError } from "../protocol/kso.ts";
import { songFileToScore, type SongScore } from "../score/songrec.ts";
import { freeName } from "./audiorec.ts";
import type { AppContext } from "./context.ts";
import { toast } from "./scoreview/parts.ts";
import type { FileLock } from "./files.ts";
import { KSO_TEXT } from "./midikso.ts";
import type { ScoreSource } from "./scorerec.ts";
import { usbFilesNow, usbListState } from "./usblist.ts";

/** Strings shown only in states a screen test may not reach (for the translation check). */
export const REC_SCORE_STRINGS = ["View as score", "Recorder song {n}", "Transcribed score", "Put a USB memory into the piano to read the song.", "This MIDI file could not be read."];

/** What the fetch needs of the file channel (protocol/fileaccess.ts FileAccessClient). */
export interface SongFiles {
  saveSong(song: number, name: string, type?: number): Promise<number>;
  read(name: string, progress?: (got: number, length: number) => void): Promise<Uint8Array>;
  delete(name: string): Promise<number>;
}

/** Piano song `n` (0-based) as SMF through a temporary file on the USB memory, which is deleted again. */
export async function fetchPianoSong(fa: SongFiles, n: number, files: readonly string[], progress?: (got: number, length: number) => void): Promise<Uint8Array> {
  const name = freeName(files, `SCORE_${String(n + 1).padStart(2, "0")}`, "MID");
  await fa.saveSong(n, name, FILE_TYPE.MID);
  try {
    return await fa.read(name, progress);
  } finally {
    await fa.delete(name).catch(() => {});
  }
}

/** A converted song as the score view's source. */
export function songSource(s: SongScore, title: string): ScoreSource {
  return { rec: s.rec, opts: s.opts, title: s.name || title, smf: s.smf, label: t("Transcribed score") };
}

/** Piano song `n` (0-based) fetched and converted; throws (KsoError text already translated). */
export async function pianoSongSource(fa: SongFiles, n: number, files: readonly string[], progress?: (got: number, length: number) => void): Promise<ScoreSource> {
  const smf = await fetchPianoSong(fa, n, files, progress);
  let s: SongScore;
  try {
    s = songFileToScore("song.mid", smf);
  } catch (e) {
    throw e instanceof KsoError ? new Error(t(KSO_TEXT[e.code])) : e;
  }
  if (!s.rec.notes.length) throw new Error(t(KSO_TEXT.empty));
  return songSource(s, t("Recorder song {n}", { n: n + 1 }));
}

/** A .mid / .midi / .kso file opened in the score view: the source, or the text saying why not. */
export function songFileScore(name: string, data: Uint8Array): ScoreSource | string {
  try {
    const s = songFileToScore(name, data);
    if (!s.rec.notes.length) return t(KSO_TEXT.empty);
    return { ...songSource(s, ""), title: name.replace(/\.(mid|midi|kso)$/i, "") };
  } catch {
    return t("This MIDI file could not be read.");
  }
}

export interface ViewSongDeps {
  /** one file operation at a time (shared by the piano songs and the USB files) */
  lock: FileLock;
  /** the line that shows progress and errors (the list's status) */
  out: HTMLElement;
  /** true = refused, the reason is shown (a song table that failed its check) */
  refused(): boolean;
  /** show it in the score view */
  open(src: ScoreSource): void;
}

type Progress = (got: number, length: number) => void;

/** Read over the piano's file channel with the percentage in `out`, then hand the result to the score view. */
async function viewAsScore(btn: HTMLButtonElement, d: ViewSongDeps, read: (progress: Progress) => Promise<ScoreSource>): Promise<void> {
  const what = t("View as score");
  d.lock.busy = true;
  btn.disabled = true;
  btn.setAttribute("aria-busy", "true");
  d.out.textContent = t("{op}…", { op: what });
  try {
    // a long song takes a minute or more over Bluetooth: show how far it is
    const src = await read((got, length) => {
      const text = `${t("{op}…", { op: what })} ${Math.floor((got / length) * 100)}%`;
      if (d.out.textContent !== text) d.out.textContent = text;
    });
    // the read may have taken a minute: opening it now would close a view opened meanwhile - with a recording in it, or
    // a score that plays - or put it over another tab
    const left = !d.out.isConnected;
    if (left || document.querySelector("html > .fv")) {
      const text = t("{name} was not opened: you had moved on. Tap “View as score” again.", { name: src.title });
      d.out.textContent = text;
      if (left) toast(text, 5000);
      return;
    }
    d.out.textContent = "";
    btn.disabled = false;
    if (document.activeElement === document.body) btn.focus({ preventScroll: true }); // busy took the focus: closing the score gives it back here
    d.open(src);
  } catch (e) {
    const msg = e instanceof FileAccessError ? tl(resultText(e.code)) : (e as Error).message;
    d.out.textContent = t("{op} failed: {e}", { op: what, e: msg });
  } finally {
    d.lock.busy = false;
    btn.disabled = false;
    btn.removeAttribute("aria-busy");
  }
}

/** 「악보로 보기」 on piano song `n` (0-based): fetch, convert and show. */
export async function viewSongAsScore(ctx: AppContext, n: number, btn: HTMLButtonElement, d: ViewSongDeps): Promise<void> {
  if (d.lock.busy || d.refused()) return;
  const fa = ctx.files();
  if (!fa) {
    d.out.textContent = t("Connect to the piano first.");
    return;
  }
  if (usbListState(ctx).noMedia || ctx.store.get(findParam("USBMemory")!, 0x7f)?.[0] === 0) {
    d.out.textContent = t("Put a USB memory into the piano to read the song.");
    return;
  }
  await viewAsScore(btn, d, async (progress) => pianoSongSource(fa, n, await usbFilesNow(ctx), progress));
}

/** 「악보로 보기」 on a MIDI or KSO file of the USB memory. */
export async function viewUsbAsScore(ctx: AppContext, name: string, btn: HTMLButtonElement, d: ViewSongDeps): Promise<void> {
  if (d.lock.busy || d.refused()) return;
  const fa = ctx.files();
  if (!fa) {
    d.out.textContent = t("Connect to the piano first.");
    return;
  }
  await viewAsScore(btn, d, async (progress) => {
    const src = songFileScore(name.slice(name.lastIndexOf("\\") + 1), await fa.read(name, progress));
    if (typeof src === "string") throw new Error(src);
    return src;
  });
}
