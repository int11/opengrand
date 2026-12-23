// A stock V2.19 piano with a recorder memory, for the tests of what may be written over (tests/recstock.dom.test.ts):
// it records over the selected song and loads a file over a song without a word, and `lost` keeps what that destroyed.
// Its answers are those of tests/fixtures/stock_songs.json: ACK, 0xEC when the song (or part) is empty, MaxTime always.
import { pianoPair, tick } from "./_dom.ts";

const { ParamStore } = await import("../src/state/store.ts");
const { bindStore } = await import("../src/ui/controls.ts");
const { createContext } = await import("../src/ui/context.ts");
const { fromHex, toHex } = await import("../src/protocol/sysex.ts");
const { musicScreen } = await import("../src/ui/screens.ts");

const h2 = (n: number) => n.toString(16).padStart(2, "0").toUpperCase();
const NODATA = "7E 04 1E 03 00 01 6C";
export const MUSIC = (v: number) => `32 08 02 52 08 7F 0${v}`;
export const SELECT = (n: number) => `10 08 02 52 00 7F 00 00 ${h2(n - 1)}`;

/** Bars of [part 1, part 2] of the ten songs: songs 1 and 2 recorded, the others empty. */
export const LAYOUT = (used = 2): [number, number][] => Array.from({ length: 10 }, (_, n) => (n === 1 ? [2, 5] : n < used ? [3 + n, 0] : [0, 0]) as [number, number]);

/** disk: the USB memory's files; given, the file channel is this fake instead of frames (24 09 still replaces a song) */
export async function stockPiano(layout: [number, number][] = LAYOUT(), disk?: Map<string, Uint8Array>) {
  const p = await pianoPair();
  const store = new ParamStore();
  bindStore(store);
  store.attach(p.session);
  const into = (n: number, name: string) => {
    const s = st.layout[n]!;
    if (Math.max(...s)) st.lost.push(`song ${n + 1}: a file over ${Math.max(...s)} bars`);
    st.layout[n] = [4, 0];
    st.files.push(`${name}${n + 1}`);
  };
  const files = disk && {
    list: async () => [...disk.keys()], read: async (n: string) => disk.get(n)!, delete: async (n: string) => (disk.delete(n), 0),
    write: async (n: string, d: Uint8Array) => (disk.set(n, d), st.onWrite?.(), 0), load: async (n: string, song: number, _type?: number, again?: () => Promise<void>) => {
      // the first time too busy: asked again a moment later, as the file client does
      const f = st.onBusy;
      st.onBusy = null;
      if (f) {
        await f();
        await again?.();
      }
      into(song, `${n} > `);
      return 0;
    },
  };
  const ctx = createContext(store, { session: () => p.session, ...(files ? { files: () => files as never } : {}) });
  if (disk) ctx.usbFiles = [...disk.keys()];
  const st = {
    sel: 0, part: 0x7f, recPart: 0, music: 2, layout: layout.map((x) => [...x] as [number, number]), lost: [] as string[], files: [] as string[],
    /** what the piano leaves out of its answer to a song choice */
    mute: null as null | "all" | "nodata" | "maxtime",
    /** ms the piano takes over each message */
    lag: 0,
    /** runs once, right after the answer to a song choice */
    after: null as null | (() => void),
    /** runs after a file was written to the USB memory (disk) */
    onWrite: null as null | (() => void),
    /** the next import is refused as busy, and this happens before it is asked for again */
    onBusy: null as null | (() => unknown),
  };
  const tx: string[] = [];
  const out = (...f: string[]) => f.forEach((x) => p.piano.send(fromHex(`F0 40 7F ${x} F7`)));
  const say = (s: number) => {
    st.music = s;
    out(`32 04 1E 52 08 7F ${h2(s)}`);
  };
  const maxTime = (b: number) => `10 04 1E 52 18 7F 00 ${h2(b >> 7)} ${h2(b & 127)} 00 00 00`;
  const answer = (b: number) => {
    if (st.mute === "all") return;
    if (!b && st.mute !== "nodata") out(NODATA);
    if (st.mute !== "maxtime") out(maxTime(b));
  };
  p.piano.onMessage((m) => void (st.lag ? setTimeout(() => take(m), st.lag) : take(m)));
  const take = (m: Uint8Array) => {
    if (m[0] !== 0xf0 || m[1] !== 0x40) return;
    const [fn, v1, v2] = [m[3], m[6], m[7]];
    if (fn === 0x10) out(`07 04 1E ${h2(v1!)} ${h2(v2!)} ${h2(m[8]!)}`);
    if (fn !== 0x02 && fn !== 0x07 && !(fn === 0x24 && v1 === 0x7f)) tx.push(toHex(m).slice(9, -3));
    if (fn === 0x31 && v2 === 0x1d) out(`32 04 1E 52 1D 7F ${h2(m[9]!)}`);
    else if (fn === 0x10 && v2 === 0x00) {
      st.sel = m[11]!;
      answer(Math.max(...st.layout[st.sel]!));
      const f = st.after;
      st.after = null;
      f?.();
    } else if (fn === 0x10 && v2 === 0x01) {
      st.part = m[9]!;
      if (st.part !== 0x7f) st.recPart = st.part;
      answer(st.part === 0x7f ? Math.max(...st.layout[st.sel]!) : st.layout[st.sel]![st.part]!);
    } else if (fn === 0x32 && v2 === 0x08) {
      // the stock's Music by its state (FUN_4016A050): Stop is ignored in 5 and 6, the standby refused in 4 and 6
      const v = m[9]!;
      if (!((v === 2 && (st.music === 5 || st.music === 6)) || (v === 3 && (st.music === 4 || st.music === 6)))) say(v);
    }
    else if (fn === 0x24 && v1 !== 0x7f) {
      out("24 04 1E 7F");
      if (v1 === 0x11) out("24 04 1E 1F");
      if (v1 === 0x09) {
        into(m[7]!, "");
        out("32 04 1E 51 7E 7F 00 00");
      }
    }
  };
  /** the player plays `bars` bars into the standing-by piano; false: it was not waiting for a recording */
  const perform = async (bars: number, end = true): Promise<boolean> => {
    if (st.music !== 3) return false;
    say(4);
    await tick(20);
    const s = st.layout[st.sel]!;
    if (s[st.recPart]) st.lost.push(`song ${st.sel + 1} part ${st.recPart + 1}: a take over ${s[st.recPart]} bars`);
    s[st.recPart] = bars;
    if (end) say(2);
    await tick(20);
    return true;
  };
  /** the piano's own panel: song n (1-based) is chosen there */
  const chooseThere = (n: number) => {
    st.sel = n - 1;
    out(`10 04 1E 52 00 7F 00 00 ${h2(n - 1)}`);
  };
  // what the connect dump said: song 1, both parts
  chooseThere(1);
  out("10 04 1E 52 01 7F 7F");
  await tick(5);
  const el = musicScreen(store, ctx) as HTMLElement;
  document.body.append(el);
  await tick(20);
  const q = (s: string) => el.querySelector(s) as HTMLElement | null;
  const click = async (s: string, ms = 60) => {
    q(s)!.click();
    await tick(ms);
  };
  return {
    ...p, ctx, store, st, tx, el, out, say, perform, chooseThere, click, q,
    /** ● of the Music tab */
    rec: () => click('.mu-head [data-act="rec"]', 250),
    /** 「Scan」: the ten songs are read */
    scan: async () => {
      await click('[data-act="songs-scan"]', 400);
      tx.length = 0;
    },
    /** the open question's buttons (without Cancel) */
    asked: () => {
      const o = q("#rec-overwrite")!;
      return o.hidden ? [] : [...o.querySelectorAll("[data-act]")].map((b) => b.getAttribute("data-act")).filter((a) => a !== "rec-cancel");
    },
    row: (n: number) => q(`[data-song="${n}"] .song-info`)?.textContent,
    records: () => tx.filter((f) => f === MUSIC(3)).length,
  };
}
