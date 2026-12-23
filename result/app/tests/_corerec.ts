// An OpenGrand core with its recorder op (0x1E) and song table, with the Music tab on it, for the tests of ● (tests/recstate, recagain).
import { tick } from "./_dom.ts";
import assert from "node:assert/strict";

const { pack7 } = await import("../src/protocol/ngext.ts");
const { ParamStore } = await import("../src/state/store.ts");
const { bindStore } = await import("../src/ui/controls.ts");
const { createContext } = await import("../src/ui/context.ts");
const { findParam } = await import("../src/protocol/codecs.ts");
const { musicScreen } = await import("../src/ui/screens.ts");
(await import("../src/i18n.ts")).setLang("en");
globalThis.fetch = (async () => new Response(JSON.stringify({ version: 1, pieces: [] }))) as typeof fetch;

export type Setup = { ctl: boolean; store?: number; part?: number; parts?: number[]; state?: number; unbound?: number; busy?: number; busyStart?: number; lag?: number };
const HEAD = [0xf0, 0x7d, 0x43, 0x41, 0x37, 0x39];

/** The core: parts = bit 0 part 1, bit 1 part 2 of each song; `lost` = what a standby would record over unasked. */
export async function world(o: Setup) {
  const ls: ((m: Uint8Array) => void)[] = [];
  const p = { state: o.state ?? 2, sel: 0, part: o.part ?? 0, store: o.store ?? 0, parts: o.parts ?? [1, 3, 0, 0, 0, 0, 0, 0, 0, 0], lost: [] as string[], sent: [] as string[], quiet: false, pending: 0,
    /** every message sent for the recorder: status and list reads too */
    msgs: [] as string[],
    /** the next push of this kind (0 = 5E 00, 3 = 5E 03) is lost */
    lose: null as null | number,
    /** runs when a cmd 8 (Music 3) or 11 comes, before it is answered */
    came: null as null | ((cmd: number) => void),
    /** what each cmd 8 that was taken did: the song it armed, and whether a key would (or may) replace what is there */
    armed: [] as { song: number; over: boolean; at: number }[] };
  const say = (op: number, d: number[]) => queueMicrotask(() => ls.slice().forEach((l) => l(Uint8Array.from([...HEAD, op, ...d, 0xf7]))));
  const push = (d: number[]) => (p.lose === d[0] ? void (p.lose = null) : say(0x5e, d));
  const status = () => {
    const r = new Array(48).fill(0);
    r[0] = 1; r[1] = p.state; r[3] = p.sel; r[4] = p.part; r[6] = 2; r[8] = r[10] = 120; r[16] = 3; r[19] = p.store; r[31] = 1; r[32] = p.pending;
    return [0, 0, ...pack7(r)];
  };
  const list = () => [1, 0, ...pack7(p.parts.flatMap((f) => (p.store ? [0, 0, 0, 0, 0, 0, 0] : [f ? 0x80 : 0x74, f ? 1 : 0, 0, 0, f ? 4 : 0, 0, f])))];
  const standby = (how: string, agreed: boolean) => {
    // from the other standby it changes nothing: that one waits over the same song already
    if (p.state < 3 && p.parts[p.sel]! & (1 << p.part) && !agreed) p.lost.push(`${how} over song ${p.sel + 1}`);
    p.state = 3;
  };
  const session = {
    state: "ready",
    onMidi: (f: (m: Uint8Array) => void) => (ls.push(f), () => void ls.splice(ls.indexOf(f), 1)),
    onFrame: () => () => {}, onState: () => () => {}, onParam: () => () => {}, requestData: async () => null, requestDump: async () => {},
    sendParam: async (m: { v2: number; data: number[] }) => {
      p.sent.push(`${m.v2.toString(16)}:${m.data}`);
      p.msgs.push(p.sent.at(-1)!);
      if (m.v2 === 0x01 && m.data[0]! < 2) p.part = m.data[0]!;
      // the stock's Stop does nothing in 5 and 6
      if (m.v2 === 0x08 && m.data[0] === 3) p.came?.(8);
      if (m.v2 === 0x08) m.data[0] === 3 ? standby("Music 3", false) : m.data[0] === 2 && p.state < 5 && (p.state = 2);
      if (m.v2 === 0x08 || m.v2 === 0x01) push(status());
      return true;
    },
    sendRawMany: (ms: Uint8Array[]) => ms.forEach((m) => session.sendRaw(m)),
    sendRaw(m: Uint8Array) {
      if (m[1] !== 0x7d) return;
      if (m[6] === 1) say(0x41, [o.ctl ? 4 : 1, 2, 0x13, 0x3b, 0x77, 0x7f, o.ctl ? 0x3f : 0x3e]);
      if (m[6] !== 0x1e) return;
      p.msgs.push(m[7] === 2 ? `op ${m[8]}` : m[7] ? "list" : "status");
      if (m[7] === 0) return say(0x5e, status());
      if (m[7] === 1) return say(0x5e, list());
      const cmd = m[8]!, arg = (m[9]! << 7) | m[10]!;
      const no = (rc: number) => say(0x5e, [2, rc, cmd]);
      p.sent.push(`op ${cmd}`);
      if (cmd === 8 || cmd === 11) p.came?.(cmd);
      if (cmd === 11 && (o.busyStart ?? 0) > 0) return o.busyStart!--, no(3);
      if (cmd === 8 && (o.unbound ?? 0) > 0) return o.unbound!--, no(9);
      if (cmd === 8 && (o.busy ?? 0) > 0) return o.busy!--, no(3);
      if (cmd === 8 && (p.state >= 3 || p.store)) return no(4);
      if (cmd === 8 && p.parts[p.sel]! & (1 << p.part) && !(arg & 0x100)) return no(11);
      no(0);
      if (cmd === 1) p.state = 1;
      if (cmd === 2) p.state = 2;
      if (cmd === 4) p.sel = arg;
      if (cmd === 11 && p.state >= 3) p.state = 4;
      if (cmd === 8) {
        // Music 3 is handled a moment after the answer, over the song chosen then
        const arm = () => {
          p.pending = 0;
          if (p.state < 3) p.armed.push({ song: p.sel, over: !!(arg & 0x100) || !!(p.parts[p.sel]! & (1 << p.part)), at: Date.now() });
          standby("cmd 8", !!(arg & 0x100));
        };
        // as on the piano (2026-12-23): 5E 02 00 08, 5E 03 01 08, then 5E 00 with the state and the song
        p.pending = 8;
        setTimeout(() => (arm(), push([3, 1, 8]), push(status())), o.lag ?? 0);
        return;
      }
      push([3, 1, cmd]);
      push(status());
    },
  };
  const store = new ParamStore();
  bindStore(store);
  store.attach(session as never);
  const ctx = createContext(store, { session: () => session as never });
  let el = musicScreen(store, ctx) as HTMLElement;
  document.body.append(el);
  await tick(120);
  const q = (s: string) => el.querySelector(s) as HTMLElement;
  p.sent.length = 0;
  return {
    p, q, store,
    get el() { return el; },
    /** main.ts show(): the tab is built again, then takes the old one's place */
    redraw: () => {
      const next = musicScreen(store, ctx) as HTMLElement;
      el.replaceWith(next);
      el = next;
    },
    /** another tab for `ms`, then this one again */
    leave: async (ms: number) => {
      el.remove();
      await tick(ms);
      el = musicScreen(store, ctx) as HTMLElement;
      document.body.append(el);
      await tick(120);
    },
    /** the piano reports this state */
    to: async (state: number) => (p.state = state, say(0x5e, status()), tick(20)),
    /** a take is played into the standing-by piano and ended */
    perform: async () => {
      assert.equal(p.state, 3, "it waits for the first key");
      p.state = 4;
      say(0x5e, status());
      await tick(10);
      p.parts[p.sel]! |= 1 << p.part;
      p.state = 2;
      say(0x5e, list());
      say(0x5e, status());
      await tick(20);
    },
    notice: async () => (say(0x5e, list()), say(0x5e, status()), tick(20)),
    rec: async () => (q('.mu-head [data-act="rec"]').click(), tick(350)),
    asked: () => (q("#rec-overwrite").hidden ? [] : [...q("#rec-overwrite").querySelectorAll("[data-act]")].map((b) => b.getAttribute("data-act")).filter((a) => a !== "rec-cancel")),
  };
}
