// USB memory file manager - the 「USB 메모리」 list of the Music tab (wired by ui/recorder.ts; features 43, 45, 68 on the
// app side; REMOTE_PROTOCOL.md §9.5): list / play / import / upload / delete / rename / format.
// Delete and rename go by name (24 06 / 24 07), which the stock firmware and OpenGrand both
// answer; the by-id remote parameters 32 51 3B / 3A get no reply from the stock
// On the stock the list holds paths
// relative to the root ("DIR\SONG.MID"), so a rename keeps the file in its directory.
// Play and import follow what the stock V2.19 accepts: play = MusicMode 3 (USB memory) + 24 08 select + Music Play (mode 6 is the
// built-in Piano Music library and ignores Play); import = 24 09 <song> <type> (stock: KSO only). File-list ids are
// never used here.
// The list is shown as soon as the tab opens, from the shared cache (ui/usblist.ts, asked again only when old, empty,
// from another session, or after a stick was inserted; an empty answer right after a plug / connect is asked again
// after 1.5 s and 3 s).
// Play / stop (「USB 재생 정지」 and 「USB 재생 겹침 · 정지」,
// ui/usbplay.ts): the stock's SMF and audio players run independently and Music Reset reaches only the player of
// the type the last 24 08 selected, so a stop selects a file of each type and resets it; ▶ never starts a USB file
// while another USB playback runs (it stops that first). The playing row is marked from the app's own ▶ and the
// piano's word (32 52 1D, 32 52 08, MusicProgress 52 03); the pane's ■ always stops both players.
// Rows (owner 2026-11-23, the player bar): a tap on a row plays the file - it is then what the player bar
// shows; ⋯ opens that file's other buttons (as a score - MID / KSO -, into the piano, rename, delete) under it. What a kind
// of file can do comes from the capability table (ui/songkinds.ts): a KSO is not played by the piano's USB player,
// so its tap - and 「피아노에 넣기」 - is ui/recorder.ts's (opts.intoPiano: into an empty piano song, then played
// there). The rarely used things - sending a file from this device, format - are in the folded 「USB 관리」.
// The play / stop line says only what went wrong: that a file plays is the player bar's to show (field 2026-11-23:
// 「재생: 완료」 stayed under the list while the file was still playing).
import { FileAccessError, resultText } from "../protocol/fileaccess.ts";
import type { PianoSession } from "../protocol/session.ts";
import { SONGS, type SongInfo } from "../protocol/songs.ts";
import type { RecorderSong } from "../protocol/ngext.ts";
import { findParam } from "../protocol/codecs.ts";
import { t, tl } from "../i18n.ts";
import type { AppContext } from "./context.ts";
import { confirmTap } from "./confirm2.ts";
import { h, keepFocus } from "./dom.ts";
import { freeName } from "./audiorec.ts";
import { pianoFileName, usbFilesNow, loadUsbList, usbListGone, usbListStale, usbListState } from "./usblist.ts";
import { iconButton, playingMark } from "./screens/songctl.ts";
import { KINDS, kindOf } from "./songkinds.ts";
import { transport } from "./transport.ts";
import { usbAnyRunning, usbPlay, usbPlayback, usbPlayingName, usbStopAll } from "./usbplay.ts";

/** Last internal song table this app saw, per context: drawn at once when the tab opens again (same session). */
interface SongCache {
  session: PianoSession | null;
  songs: (SongInfo | null)[];
}
const songCaches = new WeakMap<AppContext, SongCache>();
export function songCache(ctx: AppContext): SongCache {
  let c = songCaches.get(ctx);
  const s = ctx.session();
  if (!c || c.session !== s) songCaches.set(ctx, (c = { session: s, songs: Array.from({ length: SONGS }, () => null) }));
  return c;
}

export { MUSIC } from "./usbplay.ts";

/** op 1E 01 entry -> the row model the stock scan fills (n 0-based). */
/** null = not known (a zero-length entry: the piano's song table did not pass its check) - never taken as empty. */
export function songInfoOf(g: RecorderSong, n: number): SongInfo | null {
  if (g.unknown) return null;
  return { n, hasData: !g.empty, bars: g.bars, parts: g.empty ? null : [g.part1, g.part2] };
}

/** One operation at a time over the file pane and the song list (they share the piano's file channel). */
export interface FileLock { busy: boolean }

export interface UsbPane {
  el: HTMLElement;
  /** Run a file operation and show "…" / "done" / "failed" in `out` (default: the pane's own line); refresh: read the
   *  list again afterwards. */
  run(what: string, op: () => Promise<unknown>, refresh?: boolean, out?: HTMLElement): Promise<boolean>;
  /** Read the list again (after something else wrote a file). */
  reload(): Promise<void>;
  /** Stop both USB players (ui/usbplay.ts usbStopAll) - a transport request (ui/transport.ts). */
  stop(): Promise<void>;
  /** The stop itself, for a transport job (never through the runner again). `quick`: no quiet check - for a piano song
   *  that starts next (no USB select follows that a late Reset could land after, F13b). */
  stopNow(quick?: boolean): Promise<void>;
  /** The file chosen in the list (what the player bar's ▶ plays); null = none. */
  selected(): string | null;
  /** Choose a file and play it, as a tap on its row does; start false: only choose it (unless a USB file plays). */
  pick(name: string, start?: boolean): void;
  /** Play a file (ui/usbplay.ts usbPlay: whatever USB playback runs is stopped first) - a transport request. */
  play(name: string): Promise<void>;
  /** The play itself, for a transport job. */
  playNow(name: string): Promise<void>;
  /** the pane's own line: progress and errors */
  result: HTMLElement;
  /** only the files whose name holds these words; "" = all. How many are shown. */
  filter(q: string): number;
  /** how many files the search leaves now */
  shown(): number;
  /** Mark again the row whose tap is loading (the transport's target) - also done on every transport change. */
  markLoading(): void;
}

export interface UsbPaneOptions {
  /** a file was chosen in the list */
  onPick?: (name: string) => void;
  /** before a USB file plays: stop what else plays (the recorder tab stops a playing piano song - field 2026-11-27:
   *  a piano song kept playing under the USB file); false = do not play (the reason is the caller's to show) */
  beforePlay?: () => Promise<boolean>;
  /** a file the piano takes into a recorder song (KSO): put it into a piano song - and play it there (a row tap) or
   *  only put it there (「피아노에 넣기」). The screen that owns the piano songs does it. */
  intoPiano?: (name: string, play: boolean) => void;
  /** 「악보로 보기」 on a MIDI or KSO file; absent where there is no score view. `btn` is busy meanwhile */
  score?: (name: string, btn: HTMLButtonElement) => void;
}

/** What a row says under the name: a sound file is told from notes, which can become a score. */
const kindText = (audio: boolean, score: boolean): string =>
  audio ? t("Audio, played by the piano") : score ? t("MIDI file, opens as a score") : t("MIDI file");

/** The last path part and its extension: "DIR\SONG.MID" -> ["SONG", "MID"]. */
export function fileParts(name: string): { base: string; ext: string } {
  const leaf = name.slice(name.lastIndexOf("\\") + 1);
  const dot = leaf.lastIndexOf(".");
  return dot > 0 ? { base: leaf.slice(0, dot), ext: leaf.slice(dot + 1).toUpperCase() } : { base: leaf, ext: "" };
}

/** The file last chosen, per context (the tab is rebuilt on every visit and language change). */
const chosenFile = new WeakMap<AppContext, string>();

export function usbPane(ctx: AppContext, lock: FileLock, opts: UsbPaneOptions = {}): UsbPane {
  const store = ctx.store;
  const status = h("p", { class: "muted", id: "usb-status" });
  const result = h("p", { class: "muted pane-result", id: "usb-result", role: "status" }, "");
  const list = h("div", { class: "list", id: "usb-files" });
  const usb = usbListState(ctx);
  const attached = () => store.get(findParam("USBMemory"), 0x7f)?.[0];
  const showStatus = () => {
    const a = attached();
    status.textContent = a === 1 ? t("USB memory attached") : a === 0 || usb.noMedia ? t("No USB memory") : t("USB memory state unknown");
  };

  const run = async (what: string, op: () => Promise<unknown>, refresh = true, out: HTMLElement = result): Promise<boolean> => {
    const fa = ctx.files();
    if (!fa) {
      out.textContent = t("Connect to the piano first.");
      return false;
    }
    lock.busy = true;
    out.textContent = t("{op}…", { op: what });
    try {
      await op();
      out.textContent = t("{op}: done", { op: what });
      if (refresh) await load(false, true); // the op worked, so the stick is mounted: an empty list is final
      return true;
    } catch (e) {
      const msg = e instanceof FileAccessError ? tl(resultText(e.code)) : (e as Error).message;
      out.textContent = t("{op} failed: {e}", { op: what, e: msg });
      return false;
    } finally {
      lock.busy = false;
    }
  };

  // every play / stop goes through the context's one transport runner (ui/transport.ts): a burst of taps ends with the
  // last one carried out, never two sequences interleaved on the link (field 2026-11-27)
  const tp = transport(ctx);
  // the file whose tap is being carried out (or waits for the one on the wire): its row shows a spinner (styles.css)
  const loadingFile = (): string | null => {
    const g = tp.target();
    return g && g.kind === "usb" ? g.name : null;
  };
  /** The rows' loading marks, changed in place (a row is not replaced under the finger - F13a). */
  const markLoading = () => {
    const at = loadingFile();
    list.querySelectorAll(".file-row").forEach((r) => {
      const on = at !== null && r.getAttribute("data-file") === at;
      if (on !== r.hasAttribute("data-loading")) {
        if (on) r.setAttribute("data-loading", "1");
        else r.removeAttribute("data-loading");
      }
    });
  };
  let seenTp = false;
  const offTp = tp.onChange(() => {
    if (list.isConnected) seenTp = true;
    else if (seenTp) return offTp(); // the tab was replaced
    markLoading();
  });

  // the file whose other buttons are shown (one at a time), and the file chosen for the player bar
  let open: string | null = null;
  let chosen: string | null = chosenFile.get(ctx) ?? null;
  const caps = (name: string) => {
    const k = kindOf(name);
    return k ? KINDS[k] : null;
  };
  // the search words: the rows whose name holds all of them
  let words: string[] = [];
  // the file being renamed; its name is typed in the row (the desktop app has no window.prompt). One form for the pane:
  // what is typed stays when the rows are drawn again
  let naming: string | null = null;
  const nameIn = h("input", { type: "text", "aria-label": t("Name") }) as HTMLInputElement;
  const nameForm = h("form", { class: "mu-naming", onsubmit: (e: Event) => {
    e.preventDefault();
    const name = naming!;
    naming = null;
    render();
    rename(name, nameIn.value.trim());
  } }, nameIn, h("button", { type: "submit", "data-act": "rename-save" }, t("Save")));
  const found = () => ctx.usbFiles.filter((n) => words.every((w) => n.toLowerCase().includes(w)));
  const render = () => keepFocus(list, "data-file", draw);
  const draw = () => {
    const files = ctx.usbFiles;
    shownKey = playKey();
    if (!files.length) {
      list.replaceChildren(h("p", { class: "muted" }, usb.noMedia ? t("No USB memory") : t("No files.")));
      return;
    }
    if (open !== null && !files.includes(open)) open = null;
    const typing = document.activeElement === nameIn;
    if (chosen !== null && !files.includes(chosen)) chosen = null;
    list.replaceChildren(
      ...found().map((name) => {
        const isOpen = open === name;
        const on = chosen === name;
        const plays = usbPlayingName(playing, name);
        const { ext } = fileParts(name);
        const k = kindOf(name);
        const notes = k === "MID" || k === "KSO";
        return h(
          "div",
          { class: "file-row", "data-file": name, "data-kind": notes ? "notes" : k ? "audio" : undefined, "data-on": on ? "1" : undefined, "data-open": isOpen ? "1" : undefined, "data-playing": plays ? "1" : undefined, "data-loading": loadingFile() === name ? "1" : undefined },
          h("div", { class: "file-main" },
            h("button", { class: "file-pick", "data-act": "file-pick", "aria-pressed": String(on), title: name, onclick: () => pick(name) },
              h("span", { class: "file-ext" }, plays ? playingMark() : caps(name)?.badge ?? (ext || "–")),
              // the type is the badge; the name keeps its directory ("DIR\SONG")
              h("span", { class: "file-txt" },
                h("span", { class: "file-name" }, ext ? name.slice(0, name.length - ext.length - 1) : name),
                k ? h("span", { class: "file-sub" }, kindText(!notes, !!opts.score)) : null)),
            iconButton("more", t("More"), { class: "row-more", "data-act": "file-more", "aria-expanded": String(isOpen), onclick: () => { open = isOpen ? null : name; render(); } })),
          h("div", { class: "row-acts", hidden: !isOpen },
            naming === name ? nameForm : null,
            notes && opts.score ? h("button", { "data-act": "usb-score", onclick: (e: Event) => opts.score!(name, e.currentTarget as HTMLButtonElement) }, t("View as score")) : null,
            // the piano takes only its own KSO into a recorder song (24 09: the stock and the OpenGrand cave answer
            // 0xF0 for MID / MP3 / WAV) - no button that can only fail (owner 2026-11-23: 「가져오기 → 곡 1」 on an mp3)
            caps(name)?.intoPiano && opts.intoPiano ? h("button", { "data-act": "import", onclick: () => opts.intoPiano!(name, false) }, t("Into the piano")) : null,
            h("button", { "data-act": "rename", onclick: () => {
              naming = naming === name ? null : name;
              nameIn.value = name;
              render();
              if (naming) nameIn.select();
            } }, t("Rename")),
            h("button", { class: "danger", "data-act": "delete", onclick: (e: Event) => del(name, e.currentTarget) }, t("Delete"))),
        );
      }),
    );
    if (typing) nameIn.focus();
  };

  // report: show "reading…" and then the count (tab open, ↻, stick inserted); false after a file operation,
  // whose own "done" line stays. A request already running is shared (loadUsbList).
  const load = async (report = true, trustEmpty = false) => {
    if (!ctx.files()) return;
    if (report) result.textContent = t("{op}…", { op: t("Read the USB memory") });
    const ok = await loadUsbList(ctx, trustEmpty);
    if (!ok) result.textContent = usb.error ?? t("Connect to the piano first.");
    else if (usb.noMedia) result.textContent = t("No USB memory");
    else if (report) result.textContent = t("{n} files", { n: ctx.usbFiles.length });
    showStatus();
    render();
  };
  /** Tab open / reconnect: the cached list at once; ask the piano only when the cache is old or from another
   *  session, the stick is not known to be out, and the page is visible (else when it becomes visible). */
  const autoLoad = () => {
    if (!ctx.files()) return;
    if (attached() === 0) {
      usbListGone(ctx);
      showStatus();
      render();
      return;
    }
    if (!usbListStale(ctx)) return;
    if (typeof document !== "undefined" && document.visibilityState === "hidden") {
      const onVis = () => {
        if (document.visibilityState === "hidden") return;
        document.removeEventListener("visibilitychange", onVis);
        if (list.isConnected) autoLoad();
      };
      document.addEventListener("visibilitychange", onVis);
      return;
    }
    void load();
  };

  // play: USB memory mode (MusicMode 3), select the file into the USB player, then Play (ui/usbplay.ts) - after
  // stopping whatever USB playback runs; refused (with the panel way to stop) when it does not stop.
  const playing = usbPlayback(ctx);
  // the rows' playing marks as last drawn (onPlay below redraws only when one changes)
  const playKey = () => ctx.usbFiles.map((n) => (usbPlayingName(playing, n) ? "■" : "▶") + n).join("\n");
  let shownKey = "";
  const stillText = () => t("The piano still plays from the USB memory. Stop it on the piano: on the panel's USB memory screen choose the playing file and press Stop; if it still plays, switch the piano off and on.");
  const playNow = async (name: string) => {
    if (lock.busy) return; // a file operation (rename, delete, upload) holds the file channel
    if (opts.beforePlay && !(await opts.beforePlay())) return;
    let refused: string | null = null;
    const ok = await run(t("Play"), async () => {
      const r = await usbPlay(ctx, name, () => (result.textContent = t("Stopping the USB playback that runs first…")));
      if (!r.ok && r.why === "not-stopped") refused = t("{name} was not started: the USB playback that runs did not stop.", { name }) + " " + stillText();
      else if (!r.ok && r.why === "offline") throw new Error(t("Connect to the piano first."));
    }, false);
    // started: the player bar and the row's mark say so - no "done" line that would outlast the playback
    if (refused) result.textContent = refused;
    else if (ok) result.textContent = "";
    render();
  };
  const play = (name: string) => tp.request(() => playNow(name), { kind: "usb", name }).then(() => {});
  // a tap on a row plays that file, as in any media player (owner 2026-11-23: a tap that only chose the file read as
  // 「재생이 안 된다」); the playing file's row does nothing. pick(name, false) only chooses (⏮ ⏭ while stopped).
  const pick = (name: string, start = true) => {
    if (caps(name)?.howPlayed === "via piano song" && opts.intoPiano) {
      // not the USB player's: it becomes a piano song and plays there (the bar then shows that song)
      if (start) opts.intoPiano(name, true);
      return;
    }
    chosen = name;
    chosenFile.set(ctx, name);
    render();
    opts.onPick?.(name);
    if ((start || usbAnyRunning(playing)) && !usbPlayingName(playing, name)) void play(name);
  };
  // stop: both USB players (the selected type's, the audio one, the SMF one), then the piano must stay quiet
  const stopNow = async (quick = false) => {
    if (lock.busy) return;
    if (!ctx.files()) {
      result.textContent = t("Connect to the piano first.");
      return;
    }
    lock.busy = true;
    result.textContent = t("{op}…", { op: t("Stop") });
    try {
      const r = await usbStopAll(ctx, quick);
      result.textContent = r === "stopped" ? "" : r === "still" ? stillText() : t("Connect to the piano first.");
    } finally {
      lock.busy = false;
    }
    render();
  };
  const stop = () => tp.request(() => stopNow(false), { kind: "stop" }).then(() => {});

  const rename = (name: string, to: string) => {
    // typed without its ending, as the list shows it: the piano would no longer know the kind of file
    // ("Nocturne Op.9" has no ending either)
    const end = /\.\w+$/.exec(name)?.[0] ?? "";
    if (to && !(to.includes(".") && kindOf(to)) && !to.toLowerCase().endsWith(end.toLowerCase())) to += end;
    if (!to || to === name) return;
    const at = to.lastIndexOf("\\") + 1;
    const typed = to;
    const leaf = pianoFileName(to.slice(at));
    to = (at ? to.slice(0, at) : name.slice(0, name.lastIndexOf("\\") + 1)) + leaf;
    void run(t("Rename"), async () => {
      const same = (n: string) => n.toUpperCase() === to.toUpperCase();
      // one name for the stick: the piano finds "the other file" in the way and loses this one
      if (same(name)) throw new Error(t("On a USB memory upper and lower case are the same name. Choose another name."));
      // the piano would drop the file that has the name
      if ((await usbFilesNow(ctx)).some(same)) throw new Error(t("There is already a file named {name}. Choose another name.", { name: to }));
      await ctx.files()!.rename(name, to);
    }).then((ok) => {
      if (ok) {
        if (leaf !== typed.slice(at)) result.textContent = asciiNote(to);
        return;
      }
      // refused: the form is back with what was typed
      if (naming !== null || !ctx.usbFiles.includes(name)) return;
      naming = open = name;
      nameIn.value = typed;
      render();
      nameIn.select();
    });
  };
  const del = (name: string, btn: EventTarget | null) => {
    confirmTap(btn, t("Delete {name}?", { name }), () => void run(t("Delete"), () => ctx.files()!.delete(name)));
  };

  const upload = h("input", { type: "file", accept: ".mid,.MID,.smf,audio/midi" }) as HTMLInputElement;
  const readUpload = async (): Promise<{ name: string; data: Uint8Array } | null> => {
    const f = upload.files?.[0];
    if (!f) {
      result.textContent = t("Choose a MIDI file first.");
      return null;
    }
    return { name: f.name, data: new Uint8Array(await f.arrayBuffer()) };
  };
  const asciiNote = (name: string) => t("The piano knows only plain Latin letters in file names. The file is now called {name}.", { name });
  /** Under a name no file has: the piano replaces one of the same name without a word. */
  const uploadNow = async () => {
    const u = await readUpload();
    if (!u) return;
    const plain = pianoFileName(kindOf(u.name) ? u.name : `${u.name.replace(/\.\w*$/, "")}.MID`);
    const dot = plain.lastIndexOf(".");
    let name = plain;
    const ok = await run(t("Upload"), async () => {
      name = freeName(await usbFilesNow(ctx), plain.slice(0, dot), plain.slice(dot + 1));
      await ctx.files()!.write(name, u.data);
    });
    if (ok) result.textContent = plain.slice(0, dot) === u.name.slice(0, dot) ? t("Saved to USB: {name}", { name }) : asciiNote(name);
  };

  // The piano's word on the USB players (ui/usbplay.ts) redraws the rows while this tab is shown - only when a row's
  // ▶/■ changes: the bar notices (52 03) come about twice a second while a song plays, and redrawing on each one
  // replaced the ■ under the finger (field 2026-11-15, F13a: the stop button kept detaching, a tap could be lost).
  const onPlay = () => {
    if (!list.isConnected) {
      if (seenPlay) playing.listeners.delete(onPlay);
      return;
    }
    seenPlay = true;
    if (playKey() === shownKey) return;
    render();
  };
  let seenPlay = false;
  playing.listeners.add(onPlay);
  // The piano's USBMemory notice (51 2E): a stick inserted -> ask (as the stock panel does, kawaipiano.js
  // onUsbStatus -> FileListRequest), removed -> empty. Only a change counts: the connect sync repeats the
  // value, and a reconnect is handled by the new screen (another session -> stale cache).
  let lastAttach = attached();
  let seenUsb = false;
  const offUsb = store.subscribe((k) => {
    if (k !== "USBMemory@127") return;
    if (status.isConnected) seenUsb = true;
    else {
      if (seenUsb) offUsb();
      return;
    }
    const a = attached();
    showStatus();
    if (a === lastAttach) return;
    lastAttach = a;
    if (a === 1 && ctx.session()?.state !== "syncing") void load();
    if (a === 0) {
      usbListGone(ctx);
      showStatus();
      render();
    }
  });
  showStatus();
  render();
  autoLoad();

  const el = h(
    "div",
    { class: "pane", id: "usb-pane" },
    h("div", { class: "pane-head" },
      status,
      h("div", { class: "pane-btns" },
        h("button", { onclick: () => void load(), "data-act": "refresh" }, `↻ ${t("Refresh")}`), // always asks
        // always there: playback the app did not start (panel, piano buttons) or whose notice never came
        h("button", { "data-act": "usb-stop", onclick: () => void stop() }, `■ ${t("Stop")}`))),
    result,
    list,
    h("details", { class: "fold", id: "usb-manage" },
      h("summary", {}, h("span", { class: "fold-title" }, t("Manage the USB memory"), h("span", { class: "fold-note" }, t("Send a file · format")))),
      h("div", { class: "fold-body" },
        h("p", { class: "sub" }, t("Upload from this device")),
        upload,
        h("div", { class: "transport" },
          h("button", { "data-act": "upload", onclick: () => void uploadNow() }, t("Copy to USB memory")),
          h("button", { "data-act": "play-data", onclick: async () => { const u = await readUpload(); if (u) void run(t("Play"), () => ctx.files()!.playData(u.data), false); } }, t("Play without saving"))),
        h("p", { class: "sub" }, t("Format")),
        h("div", { class: "transport" },
          h("button", { class: "danger", "data-act": "format", onclick: (e: Event) => {
            confirmTap(e.currentTarget, t("Format the USB memory? All files will be erased."), () => void run(t("Format"), () => ctx.files()!.format()));
          } }, t("Format the USB memory"))))),
  );
  return {
    el, run, stop, stopNow, pick, play, playNow, markLoading, result,
    filter(q) {
      words = q.toLowerCase().split(/\s+/).filter(Boolean);
      render();
      return found().length;
    },
    shown: () => found().length,
    reload: () => load(false, true),
    selected: () => (chosen !== null && ctx.usbFiles.includes(chosen) ? chosen : null),
  };
}
