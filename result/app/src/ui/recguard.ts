// ● or a file into a song without a question (ui/recorder.ts, ui/scoreview/topiano.ts): is there room - as the piano says it now? The song list on the
// screen is no answer to that: the stock never says that a song was recorded (not after this app's own take, not after
// one made at the piano), and Music 3 records over whatever the song holds without a word. So the piano is asked right
// before Music 3 goes out. Not needed with the core's record control (op 0x1E cmd 8): the core refuses a recorded part.
import { t } from "../i18n.ts";
import type { PianoSession } from "../protocol/session.ts";
import { findParam } from "../protocol/codecs.ts";
import type { NgRecorder } from "../protocol/ngext.ts";
import { InternalSongs, songSelectBytes } from "../protocol/songs.ts";
import type { ParamStore } from "../state/store.ts";
import type { PianoModel } from "./recmodel.ts";
import { isRecState } from "./screens/songctl.ts";

/** Song n may be recorded into: true = the piano just said the song, or the part the take goes to, is empty; false = it
 *  holds a recording; null = not known (no answer, half an answer, another song is chosen). Only true may go on without
 *  a question. part: the part the take goes to where the piano was told one (IntSongPart 0 / 1) - without it any
 *  recording in the song counts. */
export async function roomNow(s: PianoSession | null, m: PianoModel, n: number, part: number | null): Promise<boolean | null> {
  try {
    if (!s) return null;
    if (!m.rec) return await new InternalSongs(s).emptyNow(n, part === 0 || part === 1 ? part : undefined);
    // a core without the record control: its song table and what it has chosen
    const st = await m.rec.status();
    const g = (await m.rec.songs())?.[n];
    if (!st || st.song !== n || st.store !== 0 || !g || g.unknown) return null;
    return g.empty || (st.recPart === 0 ? !g.part1 : st.recPart === 1 ? !g.part2 : false);
  } catch {
    return null; // displaced, the link gone
  }
}

/** The stock's last Music report: it records, or waits for the first note of a take. */
export const stockRecords = (store: ParamStore): boolean => isRecState(store.get(findParam("Music", 0x32), 0x7f)?.[0] ?? null);

/** Watches song n while a file is on its way into it: the way over the USB memory and the piano's Busy answers take
 *  seconds, in which somebody may record into it (Busy is what the end of a recording answers). `check` rejects when a
 *  recording runs or the song is not what it was at the start; empty: it must have been empty then. */
export async function songWatch(store: ParamStore, rec: NgRecorder | null, n: number, empty: boolean): Promise<{ check(): Promise<void>; off(): void }> {
  let changed = false;
  const off = store.onMessage((x) => {
    const at = store.get(findParam("SongSelect"), 0x7f);
    if (x.v1 === 0x52 && x.v2 === 0x08 && x.data[0] === 4 && !(at && at[0] === 0 && at.length >= 3 && ((at[1]! << 7) | at[2]!) !== n)) changed = true;
  });
  const entry = async () => (await rec!.songs())?.[n];
  const was = rec ? await entry() : undefined;
  if (rec && empty && !was?.empty) changed = true;
  return {
    off,
    check: async () => {
      if (rec) {
        const st = await rec.status();
        const now = await entry();
        if (!st || !now) throw new Error(t("The piano did not answer."));
        if (st.recording) throw new Error(t("Stop the recording first."));
        if (JSON.stringify(now) !== JSON.stringify(was)) changed = true;
      } else if (stockRecords(store)) throw new Error(t("Stop the recording first."));
      if (changed) throw new Error(t("Song {n} has changed since you chose it. Choose again.", { n: n + 1 }));
    },
  };
}

/** Song n as a whole is empty, as the piano says it now - right before a file is put into it (24 09 replaces the song
 *  without a word, on the stock and on OpenGrand). Same answers as roomNow. rec: the core's recorder op, null on the
 *  stock: that is asked by choosing the song (nothing may play, MusicMode 2), and the song chosen before is chosen
 *  again. */
export async function songEmptyNow(s: PianoSession | null, store: ParamStore, rec: NgRecorder | null, n: number): Promise<boolean | null> {
  try {
    if (!s) return null;
    if (rec) {
      const st = await rec.status();
      const g = (await rec.songs())?.[n];
      return !st || st.store !== 0 || !g || g.unknown ? null : g.empty;
    }
    const was = store.get(findParam("SongSelect"), 0x7f);
    const empty = await new InternalSongs(s).emptyNow(n);
    if (was && was[0] === 0 && was.length >= 3 && ((was[1]! << 7) | was[2]!) !== n) {
      await s.sendParam({ v1: 0x52, v2: 0x00, part: 0x7f, data: songSelectBytes((was[1]! << 7) | was[2]!) });
    }
    return empty;
  } catch {
    return null; // displaced, the link gone
  }
}
