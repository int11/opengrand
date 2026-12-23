// The piano's recorder and the USB memory in the Music tab (ui/screens/music.ts): one player bar over both, the ten
// piano songs, the USB files, and what ● and a tap do. This was the Recorder tab until 2026-12; the Music tab lays the
// pieces out (its list groups, its dock) and owns the root element, everything the piano is sent is decided here.
//   the player bar    (screens/songctl.ts playerBar) - what is loaded, the position on a progress line, play / pause,
//                     previous / next, stop and options. It shows the chosen piano song, or - while a USB file plays
//                     or after one was chosen in the USB list - that file with its own position (field 2026-11-23:
//                     「USB 재생 중」 stood over 「곡 1 · 199마디」).
//   the lists         the piano's ten recorder songs as rows (ui/recsongs.ts: a tap chooses the song = loads it into
//                     the bar, the playing one is marked, ⋯ opens 「USB로 저장」 and delete), and the USB memory's
//                     files (ui/files.ts usbPane)
//   ● Rec             the Music tab's one record button (rec())
// Three rules (owner 2026-11-23: 「기능이 섞여서 복잡하다」):
//   1. a tap plays, whatever and wherever it is. Piano songs and USB files are rows of one style with a badge (피아노 /
//      MID / MP3 / WAV / KSO). A KSO - which the piano's USB player does not play - is put into an empty piano song
//      (24 09) and played there; only when no song is empty is the song to replace asked about.
//   2. ● Rec records into the piano: into an empty song chosen by this app (asked only when none is empty). There is
//      no target or format to choose first. When the recording stops, one sheet says 「저장됨: 피아노 곡 N」 and
//      offers 「USB에도 저장」.
//   3. 「USB로 저장」 is one sheet (ui/savesheet.ts) with one format list, MID · KSO · MP3 · WAV, in every piano
//      song's ⋯ menu and after a recording.
// What a kind of item supports (parts, bar slider, pause, save formats, into the piano) is read from the capability
// table ui/songkinds.ts.
//
// The bytes are the stock ones: MusicMode 31 52 1D (2 = recorder, sent before Rec / Play / a song choice when the
// piano is in another mode), SongSelect / IntSongPart 10 52 00 / 01, Music 32 52 08 (3 = record standby), and on a
// piano with the playback control (Identify feat2 0x10) op 0x1E select / play / pause / stop / bar seek with its
// refusal text.
// Recording (field incident 2026-11-24: ▶ in standby sent Music 1, which does not start a recording; a raw Music 4
// sent by hand then committed a broken song and the song table failed its check):
//   with the core's record control (Identify feat3 0x01, "recordctl")  ● = op cmd 8 (standby with metronome - what
//            Music 3 was), ▶ in standby / count-in = op cmd 11 (start now), ■ / pause while recording or waiting =
//            op cmd 2 / 3 (the core ends the recording once)
//   without it (the stock, an older payload)  ● = Music 3, ■ = Music 2, pause = Music 0. ▶ in standby sends nothing
//            and says to play a key: the stock's Music 1 in state 3 plays the song instead (stock FUN_4016A050)
//            and the stock's remote start, Music 4, is never sent in MusicMode 2 by this app (the stock takes it
//            in any state, also without a standby; the incident's take was opened with it by hand). With the record
//            control the core judges a Kawai Music 4 like cmd 11 - the app sends the op itself.
// Part 2 of a song with no part 1 (the same incident: the stock's commit of such a take ended without a key leaves the
// song's part-1 slot pointing past the song - firmware R3 mends it): ● asks first - record into part 1 instead (op cmd 8
// with part 0, on the stock IntSongPart 0 before Music 3), into part 2 anyway, or cancel. The part ● records into is the
// piano's (op status byte 4: IntSongPart 7F leaves it as it was), on the stock IntSongPart 0 / 1 as last said; part 1
// is the song list's flag bit 0 (track slot 0 present) - an empty song has none.
// A broken song table (op status byte 19 not 0; the song list then reads all zero) leaves every song's state unknown:
// the list says so, and Rec, the automatic empty-song choice, putting a file into the piano, delete and save are
// refused with that reason.
// What the bar can and cannot do:
//   position   piano songs: the bar the piano reports (op 1E status byte 29, on the stock MusicProgress 32 52 03) of
//              the song's bars (op status MaxTime / the song table / the stock's MaxTime after a select)
//   jump       only op 0x1E cmd 7 (bar seek, MusicMode 2) - the line is a slider there and nowhere else: this app has
//              never sent the stock's MusicProgress set, and USB files have no jump at all. Rewind / fast forward
//              (Music 8 / 7) are in the options, named as what they are
//   ⏮ ⏭       the previous / next song number (SongSelect / op select), or the previous / next USB file
//   USB        ▶ plays the chosen file and ■ stops it (ui/usbplay.ts; there is no USB pause in this app); the time is
//              the piano's MusicProgress, the length only if the piano says one (MaxTime in MusicMode 3)
// Rows play on a tap (owner 2026-11-23): a USB file, or a piano song that holds a recording (an empty one is only
// chosen - it is where Rec records).
// The internal songs come from OpenGrand's read-only song table (op 1E 01) and its 5E 01 notices; on a piano without
// that op they need 「읽기」: the stock way selects each song on the piano (protocol/songs.ts).
// Delete is offered only where the piano's core deletes (5E 00 byte 31 bit 0, firmware recdel.c): the stock's own
// InternalSongDelete re-writes the song from the last take - nothing deleted, and another song overwritten.
// The parts: ui/recmodel.ts (what the piano says, the bar's view - no page), ui/recsend.ts (op 0x1E and the Kawai
// bytes), ui/recsongs.ts (the song rows), ui/recusb.ts (the USB memory as the bar's other source); this file wires them
// to the piano's notices and holds what a tap does.
import { t } from "../i18n.ts";
import { findParam, progress } from "../protocol/codecs.ts";
import {
  NgClient, ngHas, NgOp, NgRecorder, parseNgReply, parseRecorderNotice, REC_PART_NOW, RecorderCmd, RecorderEvent, RecorderRc,
  type RecorderSong, type RecorderStatus,
} from "../protocol/ngext.ts";
import { SONGS } from "../protocol/songs.ts";
import { CONFIRM } from "./confirm2.ts";
import type { AppContext } from "./context.ts";
import { h } from "./dom.ts";
import { type FileLock, songCache, songInfoOf, type UsbPane, usbPane } from "./files.ts";
import { identifyShared } from "./identify.ts";
import { whileShown } from "./screens/common.ts";
import { songSelectData } from "./builtin.ts";
import type { ScoreSource } from "./scorerec.ts";
import { isRecState, MUSIC_CMD, MUSIC_MODE, playerBar, type PlayerView, STATE_TEXT } from "./screens/songctl.ts";
import { KsoError } from "../protocol/kso.ts";
import { KSO_TEXT, midToKsoFile } from "./midikso.ts";
import { type ListId, pianoModel, type PlayerSource, TABLE_TEXT } from "./recmodel.ts";
import { PIANO_RC, type RecPart, recSender } from "./recsend.ts";
import { roomNow, songEmptyNow, songWatch, stockRecords } from "./recguard.ts";
import { viewSongAsScore, viewUsbAsScore } from "./recscore.ts";
import { type SongList, songList } from "./recsongs.ts";
import { usbSource } from "./recusb.ts";
import { saveSheet } from "./savesheet.ts";
import { KINDS, kindOf } from "./songkinds.ts";
import { usbFilesNow } from "./usblist.ts";
import { transport, type TransportTarget } from "./transport.ts";
import { usbAnyRunning, usbPlayback } from "./usbplay.ts";

declare const __NO_SCORE__: boolean | undefined;

/** ● would record part 2 of a song that has no part 1 */
const PART2_TEXT = "Song {n} has no part 1, and this take goes into part 2. Record into part 1 instead?";

/** ■ in the stock's count-in */
const COUNT_IN_TEXT = "The piano cannot stop during the count-in. Stop when the recording has begun.";

/** Strings shown only in a state a screen test does not reach (for the translation check). */
export const RECORDER_STRINGS = [
  ...Object.values(PIANO_RC), ...STATE_TEXT, "Bar {bar}", "{a} / {n} bars", "The piano did not confirm the command.", "No answer from the piano.",
  "The piano rejected this value.", "{n} bars", "Empty", "Part 1", "Part 2", "USB playing", "Choose a song first.",
  "Stop the recording before choosing another song.", "Song {n} already has a recording. Recording again replaces it.",
  "Song {n} may already have a recording. Recording replaces it.", "Record over it", "Cancel",
  "Delete part 1", "Delete part 2", "Delete", "Delete song {n} on the piano?", "Delete part {p} of song {n} on the piano?", "Save to USB",
  "All 10 piano songs are used. Choose the song to record over, then press Rec.", "Replace song {n}",
  "No piano song is empty.", "The piano's songs have not been read yet (Scan reads them).",
  "Playing {name} puts it into song {n} and replaces what is there.", "{name} goes into song {n} and replaces what is there.",
  "{name} is now piano song {n}.", "Playing {name} from piano song {n}.", "Stop the recording first.", "Import", "Piano",
  ...Object.values(KSO_TEXT), "Convert to a piano song", "{n} details a piano song cannot hold were left out or rounded.",
  "Needs OpenGrand song delete: the piano's own delete does not remove the song.", "Play a key or press Play to start recording.",
  "Play a key to start recording.", ...Object.values(TABLE_TEXT), "Unknown",
  "Previous song", "Next song", "Go to bar", "More", "Pause", "Stop", "Close", "Choose a song",
  PART2_TEXT, COUNT_IN_TEXT, "Record into part 1", "Record into part 2",
];

/** How long the piano may take to report what a Music command did. */
const ANSWER_MS = 4000;

/** What the bar last held, per context (the tab is rebuilt on every visit and language change). */
const shownSource = new WeakMap<AppContext, ListId>();
/** The piano song a USB file was put into (a KSO tap), per context and session: the next tap plays that song again
 *  instead of filling another one. */
const putInto = new WeakMap<AppContext, { session: unknown; at: Map<string, number> }>();

/** The recording this device's user asked for (● or ▶ in standby), per context: the tab may be left and opened again, or
 *  drawn again, before it ends. at: when it was asked for (a standby that never became a recording stops counting);
 *  turn: counts the presses of ● and ■. */
const askedRec = new WeakMap<AppContext, { mine: boolean; at: number; turn: number }>();
/** The tab built last, per context. Built again while it is on the page (a re-sync ended, another language) the new tab
 *  takes over what ● was doing; a tab that was left drops it. */
interface Heir {
  /** ● once more: the press came to nothing, or its question went with the old tab */
  again(): void;
  /** the line under the bar */
  say(text: string): void;
  /** on the page, and no ● or ■ pressed there */
  calm(): boolean;
}
const lastTab = new WeakMap<AppContext, { session: unknown; shown(): boolean; hand(to: Heir): void }>();

/** What the Music tab gives: the screen the pieces go into, and its word on what else plays there. */
export interface RecorderHost {
  /** the screen's root, made first: whatever listens here stops when it has left the page */
  root: HTMLElement;
  /** something the bar shows may have changed */
  changed?(): void;
  /** the screen has left the page, but its word on what the piano plays or records is still asked for */
  needed?(): boolean;
  /** the panel's built-in player (ui/builtin.ts) stops before the piano plays or records */
  stopOthers?(): void;
}

export interface RecorderCore {
  /** the player bar */
  bar: HTMLElement;
  /** 「USB로 저장」: a dialog, to be put anywhere in the screen that is never hidden */
  sheet: HTMLElement;
  songs: SongList;
  usb: UsbPane;
  /** ● into the piano's recorder: standby, or the question that must be answered first */
  rec(): void;
  /** stop what plays (a USB file, a piano song) as one transport job; never while recording. false: a newer request
   *  replaced it, so something else may play or record now - the caller starts nothing */
  quiet(): Promise<boolean>;
  /** end the piano's recording, or its wait for one: the same as the bar's ■ */
  stop(): void;
  /** a piano song plays or is paused, or a USB file plays */
  running(): boolean;
  /** a recording runs or waits for its first key */
  recording(): boolean;
  /** read the piano's songs again: something else may have written one (「Put into the piano」 of a score) */
  refresh(): void;
  /** put an open question away: what it was about is no longer on the screen */
  dropAsk(): void;
  /** the bar has something to say: it plays, records, loads, asks, or gives a reason */
  lively(): boolean;
}

export function recorderCore(ctx: AppContext, host: RecorderHost): RecorderCore {
  const el = host.root;
  const store = ctx.store;
  const partP = findParam("IntSongPart")!;
  const songP = findParam("SongSelect")!;
  const lock: FileLock = { busy: false };
  const cache = songCache(ctx);
  const songs = cache.songs;
  // the piano's MusicMode as it last said or this app set (ui/usbplay.ts), and the USB players
  const pb = usbPlayback(ctx);

  // ---- model: what the piano says (ui/recmodel.ts) ----
  const stockSel = () => {
    const d = store.get(songP, 0x7f);
    return d && d[0] === 0 && d.length >= 3 ? (d[1] << 7) | d[2] : -1;
  };
  const m = pianoModel(songs, () => store.get(partP, 0x7f)?.[0], stockSel());
  // the tab opened (again) while the piano records or waits for it: its last Music report says so
  if (stockRecords(store) && (pb.mode === undefined || pb.mode === MUSIC_MODE.Recorder)) m.state = store.get(findParam("Music", 0x32), 0x7f)![0]!;
  // what the bar holds when no USB file plays: the piano song, or the file chosen in the USB list
  let src: ListId = shownSource.get(ctx) ?? "internal";
  const setSrc = (v: ListId) => {
    src = v;
    shownSource.set(ctx, v);
  };

  // every play / record / stop goes through the context's one transport runner (ui/transport.ts), shared with the USB
  // pane: a burst of taps ends with the last one carried out, never two sequences interleaved (field 2026-11-27). A
  // job calls the steps (playNow, usb.stopNow, pick ...) directly, never a request.
  const tp = transport(ctx);
  // where a song written down as a score is shown: the full-screen view. Not in the panel's bundle: __NO_SCORE__ is tested at each use, so esbuild drops ui/recscore.ts.
  const openScore: ((src: ScoreSource) => void) | undefined = typeof __NO_SCORE__ !== "undefined" ? undefined
    : ctx.views ? (source) => ctx.views!.openScore({ kind: "source", source }) : undefined;
  const usb = usbPane(ctx, lock, {
    intoPiano: (name, andPlay) => void intoPiano(name, andPlay),
    // a USB file never plays over a piano song: the song is stopped first (field 2026-11-27 on the panel: a piano song
    // played on under the USB file - MusicMode 3 does not stop the recorder's playback). The stock panel never has
    // both: leaving its player sends Music Reset (stock UI app.js exitPlayer).
    beforePlay: async () => {
      if (isRecState(m.state)) {
        note.textContent = t("Stop the recording first.");
        return false;
      }
      host.stopOthers?.();
      if (m.state === 0 || m.state === 1) {
        if (m.rec) await op(RecorderCmd.Stop);
        else {
          await ensureMode();
          await store.command(findParam("Music", 0x32)!, 0x7f, [MUSIC_CMD.Stop]);
        }
        m.state = 2;
        m.bar = 0;
      }
      return true;
    },
    score: typeof __NO_SCORE__ === "undefined" && openScore ? (name, btn) => void viewUsbAsScore(ctx, name, btn, { lock, out: usb.result, refused: () => false, open: openScore }) : undefined,
    onPick: () => {
      setSrc("usb");
      note.textContent = "";
      renderNow();
    },
  });
  const usbSrc = usbSource(ctx, pb, usb, () => m.state, () => src);
  const usbView = () => usbSrc.active();

  // ---- the player bar ----
  const hintText = () => t(m.recCtl ? "Play a key or press Play to start recording." : "Play a key to start recording.");
  const hint = h("p", { class: "muted", id: "rec-hint", hidden: true }, hintText());
  const note = h("p", { class: "muted", id: "rec-note", role: "status" });
  const over = h("div", { class: "confirm-ask", id: "rec-overwrite", role: "alert", hidden: true });
  let overTimer: ReturnType<typeof setTimeout> | undefined;
  const hideOver = () => {
    clearTimeout(overTimer);
    over.hidden = true;
    host.changed?.();
  };
  // the Kawai Music commands have no answer of their own (op 0x1E has): the piano reports what it does, or it did nothing
  let answerTimer: ReturnType<typeof setTimeout> | undefined;
  const answered = () => clearTimeout(answerTimer);
  const expectAnswer = () => {
    answered();
    if (note.textContent === t("No answer from the piano.")) note.textContent = "";
    answerTimer = setTimeout(() => {
      if (!el.isConnected) return;
      if (m.state === 1) m.state = 2; // it was only taken as playing
      note.textContent = t("No answer from the piano.");
      renderSongs();
      renderNow();
    }, ANSWER_MS);
  };
  // the tab drawn in this one's place, if any
  let heir: Heir | null = null;
  const say = (text: string): void => (heir ? heir.say(text) : void (note.textContent = text));
  const send = recSender(store, pb, m, say);
  const { kawai, ensureMode, op, standby } = send;
  // the bar's two sources: the piano song (⏮ ⏭ = the neighbouring song number) and the USB file
  const piano: PlayerSource = {
    view: () => m.view(),
    step: (d) => {
      const n = m.sel < 0 ? 0 : m.sel + d;
      if (n >= 0 && n < SONGS) void tp.request(() => pick(n), { kind: "piano", n });
    },
  };
  const source = (): PlayerSource => (usbView() ? usbSrc : piano);
  const view = (): PlayerView => source().view();
  // a recording that ran in a song (-1: none): when it stops, the sheet says where it is and offers the USB memory - on
  // the device whose user pressed Rec only (field 2026-11-27: recorded from the desktop, the sheet also opened on the
  // panel, which every controller's song notices reach)
  let recSong = -1;
  const asked = askedRec.get(ctx) ?? { mine: false, at: 0, turn: 0 };
  askedRec.set(ctx, asked);
  const askedNow = () => {
    asked.mine = true;
    asked.at = Date.now();
  };
  let stock = false; // no recorder op: a state not reported is no recording
  /** What the bar says loads while a tap is carried out (null: nothing loads). */
  const loadingText = (): string | null => {
    const g = tp.target();
    if (!g) return null;
    if (g.kind === "usb") return g.name.slice(g.name.lastIndexOf("\\") + 1);
    return g.kind === "piano" ? t("Song {n}", { n: g.n + 1 }) : "";
  };
  const renderNow = () => {
    hint.hidden = m.state !== 3 && m.state !== 5;
    const ht = hintText();
    if (hint.textContent !== ht) hint.textContent = ht;
    player.set(view());
    player.loading(loadingText());
    if (lastTab.get(ctx) !== me) { /* a newer tab follows the recording */ }
    else if (m.state === 4) recSong = m.sel;
    else if (recSong >= 0 && !isRecState(m.state)) {
      const n = recSong;
      const mine = asked.mine;
      recSong = -1;
      asked.mine = false;
      if (mine && m.state === 2 && typeof document !== "undefined" && el.isConnected) openSave(n, true);
    } else if (asked.mine && (m.state !== null || stock) && !isRecState(m.state) && Date.now() - asked.at > 10_000) asked.mine = false; // a standby that never became a recording
    host.changed?.();
  };
  /** true = refused (the reason is under the bar) */
  const refuseTable = (): boolean => {
    const why = m.tableReason();
    if (why) {
      hideOver();
      note.textContent = why;
      // ask again (a lost answer, a check not run yet, a recovery): a good status lifts the refusal
      void m.rec?.status().then((st) => st && onStatusRef?.(st));
    }
    return !!why;
  };
  /** 「USB로 저장」 - not while the song table is broken (what would be read is not known) */
  const openSave = (n: number, recorded = false) => {
    if (refuseTable()) return;
    saved.open(n, recorded);
  };

  // Play / pause / stop: op 0x1E where the piano has it (it answers why not); while a recording runs or waits the op only
  // with the record control (feat3 0x01), else - and on the stock - the Kawai Music bytes. A USB playback is stopped
  // first.
  // piano: the piano song whatever the bar showed (a song row's tap - also while a USB stop is still being confirmed)
  const playNow = async (piano = false) => {
    hideOver();
    note.textContent = "";
    if (isRecState(m.state)) {
      if (m.state === 4) return; // records already
      // standby / count-in: the core starts the recording (cmd 11). Never Music 4 (see the head of this file); Music 1
      // would play the song on the stock - there the first key starts the recording
      askedNow();
      if (m.recCtl) {
        const tries = recTry;
        const n = m.sel;
        const ready = (c: Chosen) => c.song === n && isRecState(c.state) && c.state !== 4;
        const wanted = async () => {
          const c = calmSince(tries) ? await chosenNow(ready) : null;
          if (!calmSince(tries)) return false;
          if (!c) say(t("No answer from the piano."));
          else if (c.song !== n) say(t("The piano has another song chosen now. Nothing was started."));
          return !!c && ready(c);
        };
        if (await wanted()) await op(RecorderCmd.RecStart, 0, wanted);
      } else note.textContent = t("Play a key to start recording.");
      return;
    }
    if (!piano && usbView()) {
      // the USB file chosen in the list (MusicMode 3, 24 08, Play - ui/usbplay.ts)
      const name = usb.selected();
      if (name === null) note.textContent = t("Choose a song first.");
      else await usb.playNow(name);
      return;
    }
    host.stopOthers?.();
    if (usbAnyRunning(pb)) await usb.stopNow(true);
    await ensureMode();
    if (m.rec) {
      if (!(await op(RecorderCmd.Play))) return;
    } else {
      kawai(MUSIC_CMD.Play);
      expectAnswer();
    }
    // taken as playing until the piano says otherwise (its Music report or song notice follows): the next request's
    // stop must not miss a song whose report is still on the way (field 2026-11-27 fast taps: piano song, then a USB
    // file at once - the song played on under the file)
    m.state = 1;
    renderSongs();
    renderNow();
  };
  /** What ▶ loads: the USB file in the bar or the chosen piano song (nothing named during a recording). */
  const playTarget = (piano: boolean): TransportTarget | undefined => {
    if (isRecState(m.state)) return undefined;
    if (!piano && usbView()) {
      const name = usb.selected();
      return name === null ? undefined : { kind: "usb", name };
    }
    return m.sel >= 0 ? { kind: "piano", n: m.sel } : undefined;
  };
  const play = (piano = false) => tp.request(() => playNow(piano), playTarget(piano));
  // the op also while a recording runs or waits where the core controls recording (cmd 3 ends it, like the panel)
  const opNow = () => !!m.rec && (!isRecState(m.state) || m.recCtl);
  const pause = () => {
    hideOver();
    answered();
    void tp.request(async () => {
      if (opNow()) await op(RecorderCmd.Pause);
      else kawai(MUSIC_CMD.Pause);
    });
  };
  // ● asks the piano before it records: ■, a newer ● or another tab meanwhile, and what it was about to do is dropped
  let recTry = 0;
  let pending = 0; // the press that has neither been taken by the piano nor refused with a reason
  const attempt = () => {
    const n = pending = ++recTry;
    asked.turn++;
    return () => n === recTry && panel.isConnected && ctx.session() === s;
  };
  /** Neither ● nor ■ since recTry was n, and the tab - this one or the one drawn in its place - is on the page. */
  const calmSince = (n: number) => n === recTry && (heir ? heir.calm() : panel.isConnected);
  // The piano pushes 5E 00 on every change; it is not asked again and again: status reads in a row hold up the BLE link and
  // with it the keys (up to 1 s, field 2026-11-16) - just when the player begins
  type Chosen = { state: number | null; song: number; part: number | null; arming: boolean };
  const chosenIn = (st: RecorderStatus): Chosen => ({ state: st.state, song: st.song, part: st.recPart, arming: !m.recCtl || st.pending === RecorderCmd.RecStandby });
  let told: { st: RecorderStatus; at: number } | null = null; // the last 5E 00
  /** What the piano has chosen and does now (null = no answer, or it is another session). With the recorder op one status
   *  read, and none when it said within the last 0.3 s what `ok` asks for (that is never a reason to refuse: the push of
   *  this app's own song choice may still be on its way). Without the op: as the piano last said. */
  const chosenNow = async (ok: (c: Chosen) => boolean = () => false): Promise<Chosen | null> => {
    if (ctx.session() !== s) return null;
    if (!m.rec) {
      const n = stockSel();
      return { state: store.get(findParam("Music", 0x32), 0x7f)?.[0] ?? m.state, song: n < 0 ? m.sel : n, part: m.recPartNow(), arming: true };
    }
    if (told && Date.now() - told.at < 300 && ok(chosenIn(told.st))) return chosenIn(told.st);
    const st = await m.rec.status();
    if (!st || ctx.session() !== s) return null;
    onStatusRef?.(st);
    return chosenIn(st);
  };
  /** Set up before a standby goes out: ops 0x1E cmd 8 and Music 3 do not name the song, they take the one chosen when the
   *  piano gets to them. One that waits over a song (or part) nobody agreed to is ended before a key is pressed.
   *  ended: true = it was so. over: that is what was agreed to; go: false = no longer ours to follow. */
  const strayWatch = (over: (c: Chosen) => boolean) => {
    // own listener: the tab may be left meanwhile
    let c: Chosen | null = null, sure = false, done = 0;
    const off = s && m.rec ? s.onMidi((msg) => {
      if (ctx.session() !== s) return;
      const r = parseNgReply(msg);
      // the answer to cmd 8: what was said before it does not count
      if (r?.op === NgOp.Recorder && r.data[0] === 2 && r.data[2] === RecorderCmd.RecStandby) c = null, sure = true, done = 0;
      const x = parseRecorderNotice(msg);
      if (x?.event?.cmd === RecorderCmd.RecStandby) done = Date.now();
      if (x?.status) c = chosenIn(x.status);
    }) : () => {};
    const ended = async (go: () => boolean): Promise<boolean> => {
      const from = Date.now();
      // reads left: one when 5E 03 came without its 5E 00, one after half a second without any word
      let atDone = true, atHalf = true;
      for (; go() && ctx.session() === s && Date.now() - from < 3200; await new Promise((r) => setTimeout(r, 20))) {
        if (!m.rec) c = await chosenNow();
        else if (!isRecState(c?.state ?? null)) {
          if (atDone && done && Date.now() - done >= 80) atDone = false, await m.rec.status();
          else if (atHalf && Date.now() - from >= 500) atHalf = atDone = false, await m.rec.status();
        }
        const now = c as Chosen | null;
        if (!now || !go()) continue;
        if (now.state === 4) return false; // a key was faster: ending the take now would only write it
        if (isRecState(now.state)) {
          if (over(now)) return false;
          const stray = async () => {
            const x = await chosenNow();
            return !!x && isRecState(x.state) && x.state !== 4 && !over(x);
          };
          if (opNow()) await op(RecorderCmd.Stop, 0, stray);
          else kawai(MUSIC_CMD.Stop);
          return true;
        }
        if (sure && !now.arming) return false; // ended again already, or refused after all
      }
      return false;
    };
    return { off, ended };
  };
  /** The end of a press: cut off by the tab being drawn again (a re-sync), the new tab goes on with it. */
  const carryOn = () => {
    if (!heir || !pending || pending !== recTry) return;
    pending = 0;
    heir.again();
  };
  /** ■ in a state the stock's Stop does nothing in (FUN_4016A050): 5, the standby without the metronome, ends by way of
   *  the other standby - Music 3, then Stop, as the core does it; for 6, the count-in, it has no command. */
  const stopStock = async () => {
    if (m.state === 5) {
      kawai(MUSIC_CMD.Rec);
      for (const end = Date.now() + 1500; m.state === 5 && Date.now() < end;) await new Promise((r) => setTimeout(r, 20));
      if (!isRecState(m.state)) return;
    } else if (m.state === 6) note.textContent = t(COUNT_IN_TEXT);
    kawai(MUSIC_CMD.Stop);
  };
  const stop = () => {
    recTry++;
    asked.turn++;
    hideOver();
    answered();
    // the USB players: whatever runs, and - with a USB file in the bar - also what this app does not know of
    void tp.request(async () => {
      if (usbView()) return usb.stopNow();
      if (opNow()) await op(RecorderCmd.Stop);
      else await stopStock();
    }, { kind: "stop" });
  };
  // the progress line's dot let go on a bar: op 0x1E cmd 7 (the only jump - see the head of this file)
  const seek = async (to: number) => {
    if (!m.rec || isRecState(m.state)) return;
    note.textContent = "";
    const was = m.bar;
    m.bar = to; // shown until the piano's next position notice
    renderNow();
    await ensureMode();
    if (await op(RecorderCmd.Seek, to)) return;
    m.bar = was; // refused: the dot goes back, the reason is under the buttons
    renderNow();
  };
  // ⏮ ⏭: the neighbouring song number, or the neighbouring USB file
  const step = (d: -1 | 1) => source().step(d);
  /** A question under the bar: its buttons, then Cancel. */
  const ask = (text: string, btns: { label: string; act: string; cls?: string; run: () => void }[]) => {
    over.replaceChildren(
      h("p", {}, text),
      h("div", { class: "tp-row" },
        ...btns.map((b) => h("button", { class: b.cls, "data-act": b.act, onclick: () => { hideOver(); b.run(); } }, b.label)),
        h("button", { "data-act": "rec-cancel", onclick: hideOver }, t("Cancel"))));
    over.hidden = false;
    host.changed?.();
    clearTimeout(overTimer);
    overTimer = setTimeout(hideOver, CONFIRM.ms);
  };
  /** A question under the bar with one red button (record over a song, replace a song with a file). */
  const askOver = (text: string, label: string, act: string, run: () => void) => ask(text, [{ label, act, cls: "danger", run }]);
  /** The piano's word that a song choice (op 0x1E select) is finished - or 1.5 s. */
  const selectWaiters = new Set<() => void>();
  const selectDone = () => new Promise<void>((res) => {
    const w = () => {
      clearTimeout(timer);
      selectWaiters.delete(w);
      res();
    };
    const timer = setTimeout(w, 1500);
    selectWaiters.add(w);
  });
  // Rec: record standby (op cmd 8 with the record control, else Music 3) - in an empty song this app chooses (rule 2);
  // only when none is empty, or the song table is not known (stock, not scanned), the chosen song is asked about first.
  // overwrite: the user agreed to record over what the song may hold (cmd 8 refuses a recorded part without it)
  // part: the part the piano records now (REC_PART_NOW), or part 1 chosen in the part question
  // Without the core's record control nobody but this app stands between ● and a recording: the piano is asked about the
  // song right before Music 3 (ui/recguard.ts). false = it holds a recording, null = not known, nothing was started
  // live: false once ■, a newer ● or another tab came in between - nothing more is sent, asked or said
  // n, agreed: the song, and with overwrite the part (null: not known), the user's word is about. The piano is asked
  // whether it still has them chosen before each time a standby goes out, and once more when it stands by. Without
  // overwrite only the song: into a recorded part nothing goes then
  const startRecNow = async (live: () => boolean, n: number, overwrite = false, part: RecPart = REC_PART_NOW, agreed: number | null = null): Promise<boolean | null> => {
    if (!live() || isRecState(m.state)) return true;
    hideOver();
    if (refuseTable()) return true; // said why
    host.stopOthers?.();
    if (usbAnyRunning(pb)) await usb.stopNow(true);
    await ensureMode();
    if (!live()) return true;
    if (refuseTable()) return true; // said why
    // the stock (and a core without the record control): IntSongPart 0 sets the part Music 3 records into
    if (part === 0 && !m.recCtl) await send.partOne();
    if (!live()) return true;
    if (busyNow()) return true; // agreed to or not: the song chosen now may be a scan's
    const over = (c: Chosen) => c.song === n && (!overwrite || agreed === null || c.part === null || c.part === agreed);
    let moved = false;
    const wanted = async (): Promise<boolean> => {
      // cmd 8 names part 1 itself
      const to = (c: Chosen) => over(m.recCtl && part === 0 ? { ...c, part: 0 } : c);
      const c = live() ? await chosenNow((c) => !isRecState(c.state) && to(c)) : null;
      if (!live()) return false;
      if (!c) {
        pending = 0;
        say(t("No answer from the piano."));
        return false;
      }
      if (isRecState(c.state) || refuseTable()) return false;
      moved = !to(c);
      return !moved;
    };
    if (!(await wanted())) return moved ? null : true;
    if (!overwrite && !m.recCtl) {
      const room = await askRoom(n);
      if (!live() || isRecState(m.state)) return true; // begun at the piano meanwhile
      if (m.sel !== n) return null;
      if (!room) {
        renderSongs();
        return room;
      }
    }
    askedNow();
    const watch = strayWatch(over);
    const sent = standby(overwrite, part, wanted);
    if (!m.recCtl) {
      pending = 0;
      expectAnswer();
      const turn = asked.turn;
      void watch.ended(() => turn === asked.turn).finally(watch.off).then((ended) => {
        if (!ended) return;
        asked.mine = false;
        if (live() && m.sel >= 0) askReplace(m.sel);
      });
      return true;
    }
    const rc = await sent;
    // (Nop: it stood by already - somebody's own standby at the piano)
    const ended = (rc === null || rc === RecorderRc.Ok) && (await watch.ended(() => true));
    watch.off();
    if (rc === undefined || (rc !== null && rc > RecorderRc.Nop)) asked.mine = false;
    if (rc === undefined) return moved ? null : true;
    if (ended) {
      asked.mine = false;
      note.textContent = "";
      return null;
    }
    if (rc !== RecorderRc.Exists) {
      pending = 0;
      return true;
    }
    // a take the list did not show: the question - about the song the piano has chosen, which is the one it refused
    if (!live()) return true;
    const st = await m.rec!.status();
    if (!live()) return true;
    if (!st) {
      say(t("No answer from the piano."));
      return true;
    }
    onStatusRef?.(st);
    if (isRecState(m.state) || refuseTable()) return true;
    note.textContent = "";
    if (m.sel === n) songs[n] = { n, hasData: true, bars: songs[n]?.hasData ? songs[n]!.bars : null, parts: null };
    renderSongs();
    void readNg();
    return null;
  };
  /** A scan chooses song after song, a file goes into one: no recording then. true = said so */
  const busyNow = (): boolean => {
    if (!m.recCtl && lock.busy) note.textContent = t("The piano is busy, try again in a moment.");
    return !m.recCtl && lock.busy;
  };
  /** roomNow of the chosen song n, for the part chosen where it holds something (the second hand); what the piano says
   *  is noted in the list: a song that holds something with one part free has the other one. */
  const askRoom = async (n: number): Promise<boolean | null> => {
    // a choice made while the stock plays starts the playback again
    if (!m.rec && (m.state === 0 || m.state === 1)) kawai(MUSIC_CMD.Stop);
    const i = songs[n];
    const part = i?.hasData ? store.get(partP, 0x7f)?.[0] ?? null : null;
    const room = await roomNow(ctx.session(), m, n, part);
    if (m.sel !== n) return room;
    if (room === false) songs[n] = { n, hasData: true, bars: i?.hasData ? i.bars : null, parts: null };
    else if (room && i?.hasData && !i.parts && (part === 0 || part === 1)) songs[n] = { ...i, parts: [part === 1, part === 0] };
    return room;
  };
  const startRec = (n: number, overwrite: boolean, part: RecPart, agreed: number | null = null) => {
    const live = attempt();
    return tp.request(async () => {
      if (isRecState(m.state)) return; // the answer was about starting, and about song n
      if ((m.sel !== n || (await startRecNow(live, n, overwrite, part, agreed)) !== true) && live() && m.sel >= 0) askReplace(m.sel);
    }, { kind: "piano", n }).then((ran) => { if (ran) carryOn(); });
  };
  /** Song n holds a recording, or may: only the user's word records over it. */
  const askReplace = (n: number) => askOver(
    overText(n), `● ${t("Record over it")}`, "rec-confirm", recordOver(n));
  const overText = (n: number) => t(songs[n]?.hasData ? "Song {n} already has a recording. Recording again replaces it." : "Song {n} may already have a recording. Recording replaces it.", { n: n + 1 });
  /** What 「Record over it」 does; the part it is said about is the one the piano has when the question is put. */
  const recordOver = (n: number) => {
    const at = m.recPartNow();
    return () => partGuard(n, (p, agreed: number | null = at) => void startRec(n, true, p, agreed));
  };
  /** ● into song n: part 2 of a song with no part 1 is asked about first (see the head of this file), before anything
   *  is sent - go gets the part to record into, and which one that is where the user chose. */
  const partGuard = (n: number, go: (part: RecPart, agreed?: number) => void) => {
    if (m.recPartNow() !== 1 || !m.noPart1(n)) return go(REC_PART_NOW);
    ask(t(PART2_TEXT, { n: n + 1 }), [
      { label: `● ${t("Record into part 1")}`, act: "rec-part1", cls: "primary", run: () => go(0, 0) },
      { label: t("Record into part 2"), act: "rec-part2", run: () => go(REC_PART_NOW, 1) },
    ]);
  };
  let reading = false;
  /** `read`: the piano's songs were just asked for - what is still unknown is asked about, not read once more;
   *  `parts`: so was the chosen song's part. */
  const recTap = (read = false, parts = false) => {
    note.textContent = "";
    if (isRecState(m.state)) return stop(); // the button says 「Stop recording」 (ui/screens/music.ts)
    if (refuseTable()) return;
    if (busyNow()) return;
    // a recording goes to the piano song: the bar shows it from here on
    setSrc("internal");
    renderNow();
    const sel = m.sel;
    const i = sel < 0 ? null : songs[sel];
    const part = store.get(partP, 0x7f)?.[0];
    // one part alone was chosen in the options and the chosen song has room in it: the second hand of that song
    if (i?.hasData && i.parts && (part === 0 || part === 1) && !i.parts[part]) return partGuard(sel, (p) => void startRec(sel, false, p));
    // whether it has is not known (a take of a part this app was not told, one made at the piano): the piano says
    if (i?.hasData && !i.parts && (part === 0 || part === 1) && !parts && !m.rec) {
      const live = attempt();
      let room: boolean | null = null;
      return void tp.request(async () => {
        if (usbAnyRunning(pb)) await usb.stopNow(true);
        await ensureMode();
        if (live() && !lock.busy && !isRecState(m.state) && m.sel === sel) room = await askRoom(sel);
      }, { kind: "piano", n: sel }).then(() => {
        if (!live()) return carryOn();
        if (isRecState(m.state)) return;
        if (room === null && m.sel === sel) askReplace(sel);
        else recTap(read, true);
      });
    }
    const to = m.emptySong();
    if (to >= 0) return partGuard(to, (p) => {
      const live = attempt();
      void tp.request(async () => {
        // the list may be old: a song the piano says holds something is passed over for the next one listed as empty
        for (let n = to; n >= 0; n = m.emptySong()) {
          if (n !== m.sel) {
            // OpenGrand: the piano confirms one command at a time - Rec goes out when the song choice is done (panelsim
            // 2026-11-23: a Music 3 right behind the op select was dropped)
            const done = m.rec ? selectDone() : null;
            if (!(await pick(n))) return;
            await done;
          }
          if (m.sel !== n || !live()) return;
          const went = await startRecNow(live, n, false, p);
          if (went) return;
          if (went === null) break;
        }
        if (live() && m.sel >= 0) askReplace(m.sel);
      }, { kind: "piano", n: to }).then((ran) => { if (ran) carryOn(); });
    });
    // which songs are empty is not known: they are read, and Rec goes on by itself. Only when they cannot be read is
    // there a question: recording over the chosen one stays possible
    if (!songs.some((s) => s) && !read && !lock.busy) {
      if (reading) return;
      reading = true;
      const live = attempt();
      note.textContent = t("Reading the piano's songs…");
      // the stock chooses song after song for it: nothing may play then
      void quiet().then(async (ours) => {
        if (ours) await list.scan();
        note.textContent = "";
        if (ours && live() && !isRecState(m.state)) recTap(true);
        else if (ours) carryOn();
      }).finally(() => { reading = false; });
      return;
    }
    if (!songs.some((s) => s)) {
      ask([t("The piano's songs have not been read yet (Scan reads them)."), sel < 0 ? "" : t("Song {n} may already have a recording. Recording replaces it.", { n: sel + 1 })].filter(Boolean).join(" "), [
        { label: t("Read the piano's songs"), act: "rec-read", cls: "primary", run: () => void list.scan() },
        ...(sel < 0 ? [] : [{ label: `● ${t("Record over it")}`, act: "rec-confirm", cls: "danger", run: recordOver(sel) }]),
      ]);
      return;
    }
    if (sel < 0) {
      note.textContent = t("All 10 piano songs are used. Choose the song to record over, then press Rec.");
      return;
    }
    askReplace(sel);
  };

  const player = playerBar(store, "rec-panel", {
    play: () => void play(), pause, stop, prev: () => step(-1), next: () => step(1), seek: (to) => void seek(to),
    partPill: false, // the part is in the options sheet only (owner 2026-11-23)
  });
  player.foot.append(over, hint, note);
  const panel = player.el;
  // 「USB로 저장」 (rule 3) - also what opens when a recording stops (rule 2)
  const quiet = () => tp.request(async () => {
    if (usbAnyRunning(pb)) await usb.stopNow();
    if (m.state === 0 || m.state === 1) {
      if (m.rec) await op(RecorderCmd.Stop);
      else kawai(MUSIC_CMD.Stop);
    }
  }, { kind: "stop" });
  const saved = saveSheet(ctx, "save-sheet", {
    lock, formats: KINDS.piano.saveTo, quiet,
    refresh: () => usb.reload(),
    get out() { return list.status; },
  });

  let attached = false;
  const timer = setInterval(() => {
    // stop polling once the screen has been replaced
    if (panel.isConnected) attached = true;
    else if (attached) return clearInterval(timer);
    // a session gone without a word from the runner: the loading marks go too
    usb.markLoading();
    renderSongs();
    renderNow();
  }, 250);

  // ---- the piano's ten songs (ui/recsongs.ts) ----
  const list = songList(ctx, lock, m, pb, {
    tap: (n) => void tapSong(n),
    save: (n) => openSave(n),
    score: typeof __NO_SCORE__ === "undefined" && openScore ? (n, btn) => void viewSongAsScore(ctx, n, btn, { lock, out: list.status, refused: refuseTable, open: openScore }) : undefined,
    refuseTable,
    readNg: () => readNg(),
    restoreOf: () => ({ song: Math.max(0, stockSel()), part: store.get(partP, 0x7f)?.[0] }),
    loading: () => {
      const g = tp.target();
      return g && g.kind === "piano" ? g.n : -1;
    },
  });
  const renderSongs = list.render;
  // a tap being carried out (ui/transport.ts): its row's spinner and the bar's 「Loading…」 come and go with the job
  let seenTp = false;
  const offTp = tp.onChange(() => {
    if (el.isConnected) seenTp = true;
    else if (seenTp) return offTp(); // the screen was replaced
    renderSongs();
    usb.markLoading();
    renderNow();
  });
  const fillFromNg = (rows: RecorderSong[]) => {
    // a zero-length entry is not known (songInfoOf -> null); with a bad table nothing is
    const bad = !!m.tableReason();
    listStale = bad;
    rows.slice(0, SONGS).forEach((g, n) => (songs[n] = bad ? null : songInfoOf(g, n)));
    list.status.textContent = list.recordedText();
    renderSongs();
    // entries that say nothing: ask the piano how its table is (the 5E 00 says why)
    if (!bad && rows.some((g) => g.unknown)) void m.rec?.status().then((st) => st && onStatusRef?.(st));
  };
  let onStatusRef: ((st: RecorderStatus) => void) | null = null;
  // the list was taken while the table was not known to be good (rows blank): read it again once it is
  let listStale = false;
  const readNg = async (): Promise<boolean> => {
    const rows = await m.rec?.songs();
    if (!rows) return false;
    fillFromNg(rows);
    return true;
  };
  // the stock tells a selected song's length with MaxTime (10 52 18) right after the SongSelect: this app's own choice
  // is noted here so that answer fills the row (a scan's answers are not this)
  let expectMax = -1;
  let expectTimer: ReturnType<typeof setTimeout> | undefined;
  // a tap on a row (or ⏮ ⏭): that song is the piano's selected song and what the bar holds
  const pick = async (n: number, again = false) => {
    if (n === m.sel && !again) {
      if (src !== "internal") {
        setSrc("internal");
        renderNow();
      }
      return;
    }
    if (isRecState(m.state)) {
      note.textContent = t("Stop the recording before choosing another song.");
      return;
    }
    hideOver();
    note.textContent = "";
    const before = m.sel;
    m.sel = n;
    m.bar = 0;
    setSrc("internal");
    renderSongs();
    renderNow();
    await ensureMode();
    if (m.rec) {
      if ((await op(RecorderCmd.Select, n)) || m.sel !== n) return true;
      m.sel = before; // refused: the piano's song did not change
      renderSongs();
      renderNow();
    } else {
      expectMax = n;
      clearTimeout(expectTimer);
      expectTimer = setTimeout(() => (expectMax = -1), 2000);
      void store.set(songP, 0x7f, songSelectData(n));
    }
    return m.sel === n;
  };
  // A file the piano takes into a recorder song (a KSO; rule 1): into an empty piano song - asked only when none is
  // empty - with 24 09 <song> 03, and for a row's tap played there: the bar then shows that piano song.
  const intoPianoNow = async (name: string, andPlay: boolean) => {
    hideOver();
    note.textContent = "";
    if (isRecState(m.state)) {
      note.textContent = t("Stop the recording first.");
      return;
    }
    if (refuseTable()) return;
    const leaf = name.slice(name.lastIndexOf("\\") + 1);
    const put = () => {
      let c = putInto.get(ctx);
      if (!c || c.session !== ctx.session()) putInto.set(ctx, (c = { session: ctx.session(), at: new Map() }));
      return c.at;
    };
    let watch: Awaited<ReturnType<typeof songWatch>> | undefined;
    // agreed: the user said that song n is replaced. Else only a song the piano itself says is empty, right before the
    // import, takes the file: 24 09 replaces a song without a word, and the list may be old
    const goNow = async (n: number, agreed: boolean) => {
      if (refuseTable()) return; // asked again: the table may have failed while the question was shown
      if (agreed) watch = await songWatch(store, m.rec, n, false);
      if (usbAnyRunning(pb)) await usb.stopNow();
      if (m.state === 0 || m.state === 1) {
        if (m.rec) await op(RecorderCmd.Stop);
        else kawai(MUSIC_CMD.Stop);
      }
      // a MID becomes a KSO file next to it first (ui/midikso.ts); what the converter had to leave out is counted
      let file = name;
      let left: string[] = [];
      if (kindOf(name) === "MID") {
        const made: { v: { name: string; warnings: string[] } | null } = { v: null };
        const ok = await usb.run(t("Convert to a piano song"), async () => {
          try {
            made.v = await midToKsoFile(ctx.files()!, name, await usbFilesNow(ctx));
          } catch (e) {
            throw e instanceof KsoError ? new Error(t(KSO_TEXT[e.code])) : e;
          }
        }, true);
        if (!ok || !made.v) return;
        file = made.v.name;
        left = made.v.warnings;
      }
      const lossy = left.length ? ` ${t("{n} details a piano song cannot hold were left out or rounded.", { n: left.length })}` : "";
      note.title = left.join("; ");
      if (refuseTable()) return;
      if (!agreed && !m.rec) await ensureMode();
      let room: boolean | null = true;
      const went = await usb.run(t("Import"), async () => {
        while (!agreed && !(room = await songEmptyNow(ctx.session(), store, m.rec, n))) {
          if (room === false) songs[n] = { n, hasData: true, bars: null, parts: null };
          const next = room === false ? m.emptySong() : -1;
          if (next < 0) break;
          n = next; // that song holds something after all: the next one listed as empty
        }
        if (isRecState(m.state)) throw new Error(t("Stop the recording first.")); // begun at the piano meanwhile
        if (!room) return;
        const song = watch ??= await songWatch(store, m.rec, n, true);
        await song.check();
        await ctx.files()!.load(file, n, undefined, song.check);
      }, false);
      if (!went || !room) {
        if (file !== name) await ctx.files()?.delete(file).catch(() => {}); // the KSO made for this
        if (!went) return;
        usb.result.textContent = "";
        renderSongs();
        return askInto(room === null ? n : m.sel >= 0 ? m.sel : SONGS - 1, room === null ? "" : t("No piano song is empty."));
      }
      put().set(name, n);
      // the song now holds the file: the song table says so on OpenGrand; on the stock it is noted here (its length
      // comes with the select)
      if (!(m.rec && (await readNg()))) {
        songs[n] = { n, hasData: true, bars: null, parts: null };
        renderSongs();
      }
      if (!andPlay) {
        note.textContent = t("{name} is now piano song {n}.", { name: leaf, n: n + 1 }) + lossy;
        return;
      }
      // chosen again even if it was: the piano loads what the file put there
      if (!(await pick(n, true))) return;
      await playNow(true);
      note.textContent = t("Playing {name} from piano song {n}.", { name: leaf, n: n + 1 }) + lossy;
    };
    // tapped before in this session and the song still holds something: that song again, no second copy
    const was = put().get(name);
    if (andPlay && was !== undefined && songs[was]?.hasData) {
      if (usbAnyRunning(pb)) await usb.stopNow(true);
      if (!(await pick(was, true))) return;
      await playNow(true);
      note.textContent = t("Playing {name} from piano song {n}.", { name: leaf, n: was + 1 });
      return;
    }
    const askInto = (n: number, why: string) => {
      const q = andPlay ? "Playing {name} puts it into song {n} and replaces what is there." : "{name} goes into song {n} and replaces what is there.";
      askOver(`${why} ${t(q, { name: leaf, n: n + 1 })}`.trim(), t("Replace song {n}", { n: n + 1 }), "into-confirm", () => void tp.request(() => goNow(n, true).finally(() => watch?.off()), { kind: "usb", name }));
    };
    const to = m.emptySong();
    if (to >= 0) return goNow(to, false).finally(() => watch?.off());
    // the stock before a scan: the songs are not known - say that, not that none is empty
    askInto(m.sel >= 0 ? m.sel : SONGS - 1, songs.some((i) => i) ? t("No piano song is empty.") : t("The piano's songs have not been read yet (Scan reads them)."));
  };
  const intoPiano = (name: string, andPlay: boolean) => tp.request(() => intoPianoNow(name, andPlay), { kind: "usb", name });
  // a tap on a song row: choose it and - when it holds a recording - play it, as a media player does (owner 2026-11-23:
  // a tap that only chose read as 「재생이 안 된다」). An empty song is only chosen: it is where Rec records. The
  // playing song's row does nothing; during a recording the choice is refused (pick says why).
  const tapSongNow = async (n: number) => {
    if (n === m.sel && (m.state === 1 || isRecState(m.state)) && !usbAnyRunning(pb)) return;
    const before = m.sel;
    await pick(n);
    if (m.sel !== n || isRecState(m.state)) return; // refused
    if (!songs[n]?.hasData) return;
    if (n === before && m.state === 1 && !usbAnyRunning(pb)) return;
    await playNow(true);
  };
  const tapSong = (n: number) => tp.request(() => tapSongNow(n), { kind: "piano", n });

  // ---- the piano's word: the parameter mirror, the Music state report, the song length after a select ----
  whileShown(el, store, (k) => {
    if (k === "IntSongPart@127") player.syncPart();
    else if (k === "SongSelect@127" && !m.rec) {
      const n = stockSel();
      if (n < 0 || n === m.sel) return;
      hideOver(); // the question was about the song before
      m.sel = n;
      m.bar = 0;
      renderSongs();
      renderNow();
    }
  });
  const recorderMode = () => pb.mode === undefined || pb.mode === MUSIC_MODE.Recorder;
  let seen = false;
  const offMsg = store.onMessage((msg) => {
    if (el.isConnected) seen = true;
    else if (seen && !host.needed?.()) return void offMsg(); // the screen was replaced
    if (msg.v1 !== 0x52) return;
    if (msg.v2 === 0x08 || msg.v2 === 0x03) answered(); // Music, MusicProgress
    // field 2026-11-23: right after a USB stop the bar said 「재생 중 · 곡 2 · 13/13마디」 for a second or two - the USB
    // player's last words taken as the piano song's. While MusicMode is 3 or a USB stop runs they are not ours.
    if (pb.stopping || pb.recording) return;
    if (msg.v2 === 0x08 && (msg.fn === 0x10 || msg.fn === 0x32) && msg.data[0] !== undefined && msg.data[0] <= 6 && !m.rec && recorderMode()) {
      // the Music report is the recorder's only in the recorder mode (MusicMode 3: a USB player's - ui/usbplay.ts)
      const was = m.state;
      m.state = msg.data[0];
      if (m.state === 2) m.bar = 0;
      // the stock says no more than this of a take: the song is not empty from here on. Its parts are known where the
      // part chosen and what the song held before are
      if (m.state === 4 && was !== 4 && m.sel >= 0) {
        const old = songs[m.sel];
        const into = m.recPartNow();
        const had = old ? (old.hasData ? old.parts : [false, false]) : null;
        songs[m.sel] = { n: m.sel, hasData: true, bars: null, parts: had && into !== null ? [had[0]! || into === 0, had[1]! || into === 1] : null };
      }
      renderSongs();
      renderNow();
    } else if (msg.v2 === 0x03 && (msg.fn === 0x10 || msg.fn === 0x32) && msg.data.length >= 4 && !m.rec && pb.mode === MUSIC_MODE.Recorder) {
      // MusicProgress in the recorder mode, bar form: where the piano song is (the op's status says it on OpenGrand)
      const at = progress.decode(msg.data);
      if ("bar" in at) m.bar = at.bar;
    } else if (msg.v2 === 0x18 && msg.fn === 0x10 && msg.data.length >= 3 && expectMax >= 0 && expectMax === m.sel && !lock.busy && store.get(partP, 0x7f)?.[0] === 0x7f) {
      // MaxTime after this app's SongSelect with both parts on = bars of that song (0: empty) - protocol/songs.ts
      const bars = (msg.data[1] << 7) | msg.data[2];
      const old = songs[m.sel];
      songs[m.sel] = { n: m.sel, hasData: bars !== 0, bars, parts: old && old.hasData && bars !== 0 ? old.parts : null };
      expectMax = -1;
      renderSongs();
      renderNow();
    }
  });
  // the USB players' word (ui/usbplay.ts): the bar is the USB file's while one runs
  let seenPlay = false;
  const onUsbPlay = () => {
    if (!el.isConnected) {
      if (seenPlay) pb.listeners.delete(onUsbPlay);
      return;
    }
    seenPlay = true;
    renderSongs();
    renderNow();
  };
  pb.listeners.add(onUsbPlay);

  // ---- OpenGrand playback control: the song table, the selected song and the state come as notices ----
  const s = ctx.session();
  let booted: Promise<void> = Promise.resolve(); // what the piano says of itself is known
  if (s && s.state === "ready") { // main.ts draws the tab again when the session becomes ready
    const onStatus = (st: RecorderStatus) => {
      told = { st, at: Date.now() };
      m.ngMode = st.musicMode;
      // the op status says the piano's MusicMode: the USB players' tracker (ui/usbplay.ts) takes it too - field
      // 2026-11-24: right after the app started the mode was not known, a piano song played by op 0x1E sends no
      // MusicMode, its bars were taken for the SMF player and the bar said 「USB 재생 중」 (■ only tried USB stops)
      if (st.musicMode !== undefined && pb.mode !== st.musicMode) pb.mode = st.musicMode;
      m.canDelete = st.deletes;
      m.tempoOrig = st.tempoOrig;
      m.recPart = st.recPart;
      // the song table check: anything but 0 = no song's state is known (the list reads zero then); back to 0 = read
      // the list again
      m.tableStore = st.store;
      if (st.store !== 0) {
        songs.fill(null);
        listStale = true;
      } else if (listStale) {
        listStale = false;
        void readNg();
      }
      list.status.textContent = songs.some((i) => i) || m.tableReason() ? list.recordedText() : list.status.textContent;
      // in MusicMode 3, and while a USB stop runs, the state and the position are a USB player's (or the audio
      // recorder's), not the piano song's (field 2026-11-23, see the Kawai path above): the song is at rest
      const usbs = st.musicMode === MUSIC_MODE.UsbMemory || pb.stopping || pb.recording;
      if (usbs) {
        if (!isRecState(m.state) || st.musicMode === MUSIC_MODE.UsbMemory) m.state = 2;
        m.bar = 0;
      } else {
        if (st.state <= 6) m.state = st.state;
        m.bar = st.bar;
        m.maxBars = st.maxBars;
      }
      if (st.song < SONGS && st.song !== m.sel) {
        hideOver();
        m.sel = st.song;
      }
    };
    onStatusRef = (st) => {
      onStatus(st);
      renderSongs();
      renderNow();
    };
    let on = false;
    const off = s.onMidi((msg) => {
      if (el.isConnected) on = true;
      else if (on && !host.needed?.()) return void off(); // the screen was replaced
      const n = parseRecorderNotice(msg);
      if (!n || !m.rec) return;
      answered();
      if (n.status) onStatus(n.status);
      if (n.songs) fillFromNg(n.songs);
      if (n.event && n.event.cmd === RecorderCmd.Select) for (const w of [...selectWaiters]) w();
      if (n.event && n.event.event === RecorderEvent.Timeout) note.textContent = t("The piano did not confirm the command.");
      renderSongs();
      renderNow();
    });
    booted = (async () => {
      const id = await identifyShared(s);
      stock = !ngHas(id, "recorder");
      if (!ngHas(id, "recorder") || ctx.session() !== s) return void off(); // stock or a payload without the feature
      const rec = new NgRecorder(new NgClient(s));
      m.rec = rec;
      m.recCtl = ngHas(id, "recordctl");
      if (!songs.some((i) => i)) list.status.textContent = t("{op}…", { op: t("Scan") });
      // the status first: its table check (byte 19) says whether the list can be trusted at all. A 1E request also
      // subscribes this controller to 5E 00 / 01 while it stays bound
      const st = await rec.status();
      if (st && ctx.session() === s) onStatus(st);
      if (!(await readNg()) && !songs.some((i) => i) && !m.tableReason()) list.status.textContent = t("Not scanned yet.");
      renderSongs();
      renderNow();
    })();
  }

  const again = () => {
    const go = () => {
      if (recTry) return; // ● or ■ was pressed here meanwhile
      if (heir) heir.again();
      else if (el.isConnected && !isRecState(m.state)) recTap();
    };
    void booted.then(go, go);
  };
  const me = {
    session: s,
    shown: () => panel.isConnected,
    hand: (to: Heir) => {
      heir = to;
      // ●'s question goes with this tab: asked again there (not the one about a file that replaces a song)
      if (over.hidden || over.querySelector('[data-act="into-confirm"]')) return;
      pending = 0;
      hideOver();
      to.again();
    },
  };
  const before = lastTab.get(ctx);
  lastTab.set(ctx, me);
  if (before && before.session === s && before.shown()) before.hand({ again, say, calm: () => calmSince(0) });
  renderSongs();
  renderNow();
  const running = () => m.state === 0 || m.state === 1 || usbAnyRunning(pb);
  return {
    bar: panel, sheet: saved.el, songs: list, usb, rec: () => recTap(), quiet, stop, running, dropAsk: () => { if (!over.hidden) hideOver(); },
    recording: () => isRecState(m.state),
    refresh: () => {
      renderSongs(); // what was written is noted in the shared list
      if (m.rec && !lock.busy) void readNg();
    },
    lively: () => running() || isRecState(m.state) || !over.hidden || !!note.textContent || loadingText() !== null,
  };
}
