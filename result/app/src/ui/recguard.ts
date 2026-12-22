// ● without a question (ui/recorder.ts): is there room in this song - as the piano says it now? The song list on the
// screen is no answer to that: the stock never says that a song was recorded (not after this app's own take, not after
// one made at the piano), and Music 3 records over whatever the song holds without a word. So the piano is asked right
// before Music 3 goes out. Not needed with the core's record control (op 0x1E cmd 8): the core refuses a recorded part.
import type { PianoSession } from "../protocol/session.ts";
import { InternalSongs } from "../protocol/songs.ts";
import type { PianoModel } from "./recmodel.ts";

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
