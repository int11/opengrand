// ● by what the piano holds, on an OpenGrand core with the record control (op 0x1E cmd 8: the core refuses a recorded
// part) and on an older one without it (Music 3 records over anything): what goes out, what is asked, nothing lost.
// The stock's half of the table is tests/recstock.dom.test.ts.
import { tick } from "./_dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

const { pack7 } = await import("../src/protocol/ngext.ts");
const { ParamStore } = await import("../src/state/store.ts");
const { bindStore } = await import("../src/ui/controls.ts");
const { createContext } = await import("../src/ui/context.ts");
const { findParam } = await import("../src/protocol/codecs.ts");
const { musicScreen } = await import("../src/ui/screens.ts");
(await import("../src/i18n.ts")).setLang("en");
globalThis.fetch = (async () => new Response(JSON.stringify({ version: 1, pieces: [] }))) as typeof fetch;

type Setup = { ctl: boolean; store?: number; part?: number; parts?: number[]; state?: number; unbound?: number; busy?: number };
const HEAD = [0xf0, 0x7d, 0x43, 0x41, 0x37, 0x39];

/** The core: parts = bit 0 part 1, bit 1 part 2 of each song; `lost` = what a standby would record over unasked. */
async function world(o: Setup) {
  const ls: ((m: Uint8Array) => void)[] = [];
  const p = { state: o.state ?? 2, sel: 0, part: o.part ?? 0, store: o.store ?? 0, parts: o.parts ?? [1, 3, 0, 0, 0, 0, 0, 0, 0, 0], lost: [] as string[], sent: [] as string[], quiet: false };
  const say = (op: number, d: number[]) => queueMicrotask(() => ls.slice().forEach((l) => l(Uint8Array.from([...HEAD, op, ...d, 0xf7]))));
  const status = () => {
    const r = new Array(48).fill(0);
    r[0] = 1; r[1] = p.state; r[3] = p.sel; r[4] = p.part; r[6] = 2; r[8] = r[10] = 120; r[16] = 3; r[19] = p.store; r[31] = 1;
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
      if (m.v2 === 0x01 && m.data[0]! < 2) p.part = m.data[0]!;
      // the stock's Stop does nothing in 5 and 6
      if (m.v2 === 0x08) m.data[0] === 3 ? standby("Music 3", false) : m.data[0] === 2 && p.state < 5 && (p.state = 2);
      if (m.v2 === 0x08 || m.v2 === 0x01) say(0x5e, status());
      return true;
    },
    sendRawMany: (ms: Uint8Array[]) => ms.forEach((m) => session.sendRaw(m)),
    sendRaw(m: Uint8Array) {
      if (m[1] !== 0x7d) return;
      if (m[6] === 1) say(0x41, [o.ctl ? 4 : 1, 2, 0x13, 0x3b, 0x77, 0x7f, o.ctl ? 0x3f : 0x3e]);
      if (m[6] !== 0x1e) return;
      if (m[7] === 0) return say(0x5e, status());
      if (m[7] === 1) return say(0x5e, list());
      const cmd = m[8]!, arg = (m[9]! << 7) | m[10]!;
      const no = (rc: number) => say(0x5e, [2, rc, cmd]);
      p.sent.push(`op ${cmd}`);
      if (cmd === 8 && (o.unbound ?? 0) > 0) return o.unbound!--, no(9);
      if (cmd === 8 && (o.busy ?? 0) > 0) return o.busy!--, no(3);
      if (cmd === 8 && (p.state >= 3 || p.store)) return no(4);
      if (cmd === 8 && p.parts[p.sel]! & (1 << p.part) && !(arg & 0x100)) return no(11);
      no(0);
      if (cmd === 1) p.state = 1;
      if (cmd === 2) p.state = 2;
      if (cmd === 4) p.sel = arg;
      if (cmd === 8) standby("cmd 8", !!(arg & 0x100));
      say(0x5e, status());
      if (cmd === 4) say(0x5e, [3, 0, cmd]);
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

const full = Array(10).fill(1) as number[];
type W = Awaited<ReturnType<typeof world>>;
type Row = { name: string; o?: Partial<Setup>; before?: (w: W) => unknown; ctl: string[]; old: string[]; asked?: string[]; oldAsked?: string[]; song?: number };
const ROWS: Row[] = [
  { name: "an empty song", ctl: ["op 4", "op 8"], old: ["op 4", "8:3"], song: 3 },
  { name: "song 3 recorded at the piano, told", before: async (w) => { w.p.parts[2] = 1; await w.notice(); }, ctl: ["op 4", "op 8"], old: ["op 4", "8:3"], song: 4 },
  { name: "song 3 recorded at the piano, the notice lost", before: (w) => { w.p.parts[2] = 1; }, ctl: ["op 4", "op 8"], old: ["op 4", "op 4", "8:3"] },
  { name: "all ten used", o: { parts: full }, ctl: [], old: [], asked: ["rec-confirm"] },
  { name: "part 2 of an empty song", o: { parts: Array(10).fill(0), part: 1 }, ctl: [], old: [], asked: ["rec-part1", "rec-part2"] },
  { name: "song table broken", o: { store: 2 }, ctl: [], old: [] },
  { name: "song table not read yet", o: { store: 0xff }, ctl: [], old: [] },
  { name: "song table breaks later", before: async (w) => { w.p.store = 2; await w.notice(); }, ctl: [], old: [] },
  { name: "song table breaks, the notice lost", before: (w) => { w.p.store = 2; }, ctl: ["op 4"], old: ["op 4"] },
  { name: "playing", o: { state: 1 }, ctl: ["op 4", "op 8"], old: ["op 4", "8:3"], song: 3 },
  ...[3, 4, 5, 6].map((state): Row => ({ name: `state ${state}: ● stops`, o: { state }, ctl: ["op 2"], old: state === 5 ? ["8:3", "8:2"] : ["8:2"] })),
];
for (const ctl of [true, false]) {
  for (const r of ROWS) {
    test(`${ctl ? "record control" : "no record control"}: ${r.name}`, async () => {
      const w = await world({ ctl, ...r.o });
      await r.before?.(w);
      await w.rec();
      const writes = w.p.sent.filter((s) => !s.startsWith("1d:"));
      assert.deepEqual(writes, ctl ? r.ctl : r.old);
      if (r.asked) assert.deepEqual(w.asked(), r.asked);
      assert.deepEqual(w.p.lost, []);
      if (r.song) assert.equal(w.p.sel, r.song - 1);
      w.el.remove();
      await tick(10);
    });
  }
}

test("all ten used: the red button records over the song that was named, on both", async () => {
  for (const ctl of [true, false]) {
    const w = await world({ ctl, parts: full });
    await w.rec();
    assert.match(w.q("#rec-overwrite").textContent!, /Song 1 already has a recording/);
    w.q('[data-act="rec-confirm"]').click();
    await tick(100);
    assert.equal(w.p.sent.at(-1), ctl ? "op 8" : "8:3");
    assert.equal(w.p.sel, 0);
    w.el.remove();
  }
});

test("both hands go into one song, on both: part 1 then 2, part 2 then 1, the row tapped in between, one song free", async () => {
  for (const ctl of [true, false]) for (const first of [0, 1]) for (const tapped of [false, true]) for (const used of [2, 9]) {
    const w = await world({ ctl, parts: Array.from({ length: 10 }, (_, n) => (n < used ? 3 : 0)) });
    const say = `${ctl} part ${first + 1} first, tapped ${tapped}, ${used} used`;
    const part = async (v: number) => (await w.store.set(findParam("IntSongPart")!, 0x7f, [v]), tick(20));
    await part(first);
    await w.rec();
    if (first) {
      assert.deepEqual(w.asked(), ["rec-part1", "rec-part2"], say);
      w.q('[data-act="rec-part2"]').click();
      await tick(350);
    }
    await w.perform();
    assert.equal(w.p.parts[used], 1 << first, say);
    if (tapped) for (const n of [1, used + 1]) {
      w.q(`[data-song="${n}"] [data-act="song-pick"]`).click();
      await tick(60);
    }
    await part(1 - first);
    await w.rec();
    assert.deepEqual(w.asked(), [], say);
    await w.perform();
    assert.equal(w.p.parts[used], 3, say);
    assert.deepEqual(w.p.lost, []);
    await part(0);
    await w.rec();
    if (used === 2) assert.equal(w.p.sel, 3, say);
    else assert.deepEqual(w.asked(), ["rec-confirm"], say);
    w.el.remove();
    await tick(10);
  }
});

test("the piano let go of this app without a word: ● is asked again once it is bound, and refused where it stays so", async () => {
  const w = await world({ ctl: true, unbound: 1 });
  await w.rec();
  await tick(400);
  assert.deepEqual(w.p.sent.filter((s) => s.startsWith("op 8")), ["op 8", "op 8"]);
  assert.equal(w.p.state, 3, "it stands by");
  assert.equal(w.q("#rec-note").textContent, "");
  w.el.remove();
  const x = await world({ ctl: true, unbound: 99 });
  await x.rec();
  await tick(1400);
  assert.equal(x.p.sent.filter((s) => s === "op 8").length, 4);
  assert.equal(x.q("#rec-note").textContent, "The piano is controlled by another device.");
  x.el.remove();
});

// ---- the tab is drawn again while ● is under way (main.ts: a re-sync ended, field 2026-12-23) ----
test("● with the tab drawn again meanwhile: it stands by or asks, whenever that comes; nothing is recorded over", { timeout: 60_000 }, async () => {
  for (const used of [3, 10]) for (const busy of [0, 2]) for (const ms of [0, 1, 5, 30, 400, 900]) {
    const w = await world({ ctl: true, busy, parts: Array.from({ length: 10 }, (_, n) => (n < used - 1 ? 1 : 0)) });
    w.p.parts[used - 1] = 1; // a take the list does not show: cmd 8 is refused with Exists
    const say = `${used} used, busy ${busy}, drawn again after ${ms} ms`;
    w.q('.mu-head [data-act="rec"]').click();
    await tick(ms);
    w.redraw();
    await tick(busy ? 2200 : 900);
    assert.deepEqual(w.p.lost, [], say);
    if (used === 10) assert.deepEqual([w.asked(), w.p.state], [["rec-confirm"], 2], say);
    else assert.ok(w.p.state === 3 ? w.p.sel === 3 : w.asked().includes("rec-confirm"), say);
    w.el.remove();
    await tick(10);
  }
});

test("a take the list does not show, the tab left alone: the question about that song, not only a refusal", async () => {
  const w = await world({ ctl: true, parts: [1, 1, 1, 1, 1, 1, 1, 1, 1, 0] });
  await w.store.set(findParam("IntSongPart")!, 0x7f, [0x7f]);
  w.p.parts[9] = 1;
  await w.rec();
  assert.deepEqual(w.asked(), ["rec-confirm"]);
  assert.match(w.q("#rec-overwrite").textContent!, /Song 10 already has a recording/);
  assert.deepEqual(w.p.lost, []);
  w.el.remove();
});

test("a refusal that comes after the tab was drawn again is said on the new one", async () => {
  const w = await world({ ctl: true, unbound: 99 });
  w.q('.mu-head [data-act="rec"]').click();
  await tick(300);
  w.redraw();
  await tick(1400);
  assert.equal(w.q("#rec-note").textContent, "The piano is controlled by another device.");
  w.el.remove();
});

test("■ on the new tab, or another tab opened, ends a ● under way: nothing is asked or started later", async () => {
  for (const how of ["stop", "leave"] as const) {
    const w = await world({ ctl: true, busy: 2, parts: Array(9).fill(1).concat(0) });
    w.p.parts[9] = 1;
    w.q('.mu-head [data-act="rec"]').click();
    await tick(300);
    if (how === "stop") {
      w.redraw();
      w.q('#rec-panel [data-act="stop"]').click();
    } else await w.leave(50);
    await tick(2200);
    assert.deepEqual([w.asked(), w.p.state, w.p.lost], [[], 2, []], how);
    w.el.remove();
  }
});

test("the question about a recorded song stays when the tab is drawn again", async () => {
  const w = await world({ ctl: true, parts: full });
  await w.rec();
  w.redraw();
  await tick(200);
  assert.deepEqual(w.asked(), ["rec-confirm"]);
  assert.deepEqual(w.p.sent.filter((s) => s === "op 8"), []);
  w.el.remove();
});

test("the tab left and opened again during a recording: 「Saved」 opens at its end only where Rec was pressed", async () => {
  for (const mine of [true, false]) for (const at of [3, 4]) {
    const w = await world({ ctl: true });
    const open = () => w.q("#save-sheet").hasAttribute("open");
    if (mine) await w.rec();
    else await w.to(3);
    if (at === 4) await w.to(4);
    await w.leave(300);
    await w.to(4);
    assert.equal(open(), false);
    await w.to(2);
    assert.equal(open(), mine, `mine ${mine}, left in state ${at}`);
    // the next one is another device's
    if (mine) w.q('#save-sheet [data-act="save-close"]').click();
    await w.to(4);
    await w.to(2);
    assert.equal(open(), false);
    w.el.remove();
  }
});
