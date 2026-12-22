// Recordings that must not be cut, replaced or spoiled: the piano's recorder against what the app plays and opens
// (ui/recorder.ts, ui/recscore.ts, ui/scoreview/*), and the app's own recordings until they are kept.
import { fakeEngine, setup as viewSetup, closeAll, top, views, xmlOf, W } from "./_scoreview.ts";
import { pianoPair, tick } from "./_dom.ts";
import { fakeIdb } from "./_idb.ts";
import { staffSmf } from "./fixtures/smf2.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

const { pack7 } = await import("../src/protocol/ngext.ts");
const { ParamStore } = await import("../src/state/store.ts");
const { bindStore } = await import("../src/ui/controls.ts");
const { createContext } = await import("../src/ui/context.ts");
const { musicScreen, _resetMusicForTests } = await import("../src/ui/screens/music.ts");
const { createFullViews } = await import("../src/ui/scoreview/index.ts");
const { _resetRecordForTests } = await import("../src/ui/scoreview/record.ts");
const { _setWriteWorkerForTests, SLOW_NOTES } = await import("../src/ui/scoreview/written.ts");
const { toMusicXml } = await import("../src/score/musicxml.ts");
const { sendToPiano } = await import("../src/ui/scoreview/topiano.ts");
const { saveSheet } = await import("../src/ui/savesheet.ts");
const { builtinPane } = await import("../src/ui/builtin.ts");
const { _resetKwmcoreForTests } = await import("../src/transport/kwmcore.ts");
const { transport } = await import("../src/ui/transport.ts");
const { recordings, setRecordingStore } = await import("../src/state/recordings.ts");
const { idbRecordingStore } = await import("../src/state/recstore.ts");
const { _setEngineLoaderForTests } = await import("../src/score/load.ts");
const i18n = await import("../src/i18n.ts");
type Ctx = ReturnType<typeof createContext>;

const realFetch = globalThis.fetch;
beforeEach(() => {
  globalThis.fetch = (async () => new Response(JSON.stringify({ version: 1, pieces: [] }))) as typeof fetch;
  i18n.setLang("en");
  localStorage.clear();
  localStorage.setItem("ca79ng.scoreRec", JSON.stringify({ metronome: false, countIn: false, bpm: 100, beats: 4, beatType: 4 }));
  setRecordingStore(null);
  _resetRecordForTests();
  _setEngineLoaderForTests(async () => fakeEngine({ load: [], layout: [], xml: [] }));
});
afterEach(async () => {
  await closeAll();
  setRecordingStore(null);
  _resetMusicForTests();
  _resetKwmcoreForTests();
  globalThis.fetch = realFetch;
});

Object.defineProperty(document, "hidden", { value: false, configurable: true }); // jsdom says true: a hidden page plays nothing
const HEAD = [0xf0, 0x7d, 0x43, 0x41, 0x37, 0x39];
/** An OpenGrand piano with the record control: op 0x1E status / song list / commands 2, 8. `p.state` as the recorder's. */
function piano() {
  const ls: ((m: Uint8Array) => void)[] = [];
  const p = {
    state: 2, filled: new Set([0, 1]), cmds: [] as number[], midi: [] as number[][],
    reply: (op: number, d: number[]) => queueMicrotask(() => ls.forEach((l) => l(Uint8Array.from([...HEAD, op | 0x40, ...d, 0xf7])))),
    status() {
      const raw = new Array(48).fill(0);
      raw[0] = 1; raw[1] = p.state; raw[3] = 2; raw[6] = 2; raw[8] = raw[10] = 120; raw[16] = 3;
      p.reply(0x1e, [0, 0, ...pack7(raw)]);
    },
    list() {
      const raw = new Array(70).fill(0);
      for (let i = 0; i < 10; i++) { const f = p.filled.has(i); raw.splice(7 * i, 7, f ? 0x80 : 0x74, f ? 1 : 0, 0, 0, f ? 4 : 0, 0, f ? 1 : 0); }
      p.reply(0x1e, [1, 0, ...pack7(raw)]);
    },
  };
  const session = {
    state: "ready",
    onMidi: (fn: (m: Uint8Array) => void) => { ls.push(fn); return () => void ls.splice(ls.indexOf(fn), 1); },
    onFrame: () => () => {}, onState: () => () => {}, sendParam: async () => true,
    sendRawMany: (ms: Uint8Array[]) => ms.forEach((m) => session.sendRaw(m)),
    sendRaw(m: Uint8Array) {
      if (m[0] !== 0xf0) return void p.midi.push([...m]);
      if (m[6] === 0x01) p.reply(0x01, [4, 2, 0x13, 0x3b, 0x77, 0x7f, 0x3f]);
      if (m[6] !== 0x1e) return;
      if (m[7] === 0) p.status();
      if (m[7] === 1) p.list();
      if (m[7] !== 2) return;
      const cmd = m[8]!, rec = p.state >= 3;
      p.cmds.push(cmd);
      if (cmd === 8 && rec) return p.reply(0x1e, [2, 4, cmd]); // the core refuses a standby while it records
      p.reply(0x1e, [2, 0, cmd]);
      if (cmd === 2) p.state = 2;
      if (cmd === 8) p.state = 3;
      p.status();
    },
  };
  return { p, session };
}
const smf = staffSmf([[72, 74, 76], [48]]);
async function world(files: object = {}) {
  const { p, session } = piano();
  const ctx = createContext(new ParamStore(), { session: () => session as never, files: () => ({ list: async () => ["A.MID", "B.KSO"], read: async () => smf, ...files }) as never });
  ctx.usbFiles = ["A.MID", "B.KSO"];
  ctx.views = createFullViews(ctx);
  const el = musicScreen(ctx.store, ctx);
  document.body.append(el);
  await tick(60);
  const q = (s: string) => el.querySelector<HTMLElement>(s)!;
  const to = async (state: number) => { p.state = state; p.status(); await tick(30); };
  return { p, ctx, el, q, to };
}
const act = (name: string) => top().querySelector<HTMLElement>(`[data-act="${name}"]`)!.click();
const esc = async () => {
  document.dispatchEvent(new W.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await tick(40);
};
const toastEl = () => document.querySelector<HTMLElement>(".fv-toast");
const later = () => { let go!: () => void; const p = new Promise<void>((r) => (go = r)); return { p, go }; };

for (const state of [3, 4, 5, 6]) {
  test(`piano recorder state ${state}: 「Stop recording」 stops it - cmd 2 only, never another standby`, async () => {
    const { p, q, to } = await world();
    await to(state);
    assert.match(q(".mu-rec").textContent!, /Stop recording/);
    p.cmds.length = 0;
    q(".mu-rec").click();
    await tick(60);
    assert.deepEqual(p.cmds, [2]);
    assert.equal(p.state, 2);
    assert.equal(views(), 0, "no recording view over it");
  });

  test(`piano recorder state ${state}: no score plays; the message says why`, async () => {
    const { p, ctx, to } = await world();
    ctx.views!.openScore({ kind: "file", name: "x.musicxml", data: new TextEncoder().encode(xmlOf()) });
    await tick(100);
    act("play");
    await tick(300);
    assert.ok(p.midi.length, "the score plays when nothing records");
    act("play");
    await to(state);
    p.cmds.length = p.midi.length = 0;
    act("play");
    await tick(300);
    assert.deepEqual([p.midi, p.cmds], [[], []], "nothing sent");
    assert.equal(top().querySelector('[data-act="play"]')!.getAttribute("aria-label"), "Play");
    assert.match(toastEl()!.textContent!, /the piano is recording/);
  });

  test(`piano recorder state ${state}: no app recording starts; the message says why and stops the piano's`, async () => {
    const { p, ctx, to } = await world();
    await to(state);
    p.cmds.length = p.midi.length = 0;
    ctx.views!.openRecord();
    act("rec-shutter");
    await tick(30);
    assert.equal(top().dataset.state, "setup");
    assert.match(toastEl()!.textContent!, /the piano is recording/);
    assert.deepEqual([p.midi, p.cmds], [[], []], "nothing sent");
    toastEl()!.querySelector("button")!.click();
    await tick(60);
    assert.deepEqual(p.cmds, [2], "the ordinary stop");
    act("rec-shutter");
    await tick(30);
    assert.equal(top().dataset.state, "rec", "stopped: now it records");
  });
}

test("the message that the piano is recording goes when the recording ends", async () => {
  const { ctx, el, to } = await world();
  await to(4);
  ctx.views!.openRecord();
  act("rec-shutter");
  await tick(300);
  assert.match(toastEl()!.textContent!, /the piano is recording/);
  await to(2);
  await tick(300);
  assert.equal(toastEl(), null);
  el.remove();
});

test("the stock: 「Stop recording」 is Music 2, never another Music 3", async () => {
  const pp = await pianoPair();
  const store = new ParamStore();
  bindStore(store);
  store.attach(pp.session);
  const el = musicScreen(store, createContext(store, { session: () => pp.session }));
  document.body.append(el);
  await tick(20);
  for (const state of [3, 4]) {
    pp.notify([0x52, 0x08, 0x7f, state]);
    await tick(20);
    pp.sent.length = 0;
    el.querySelector<HTMLElement>(".mu-rec")!.click();
    await tick(30);
    assert.deepEqual(pp.sent.filter((m) => m.startsWith("F0 40 7F 32 08 02 52 08")), ["F0 40 7F 32 08 02 52 08 7F 02 F7"]);
  }
  el.remove();
});

test("a score that was slow to read does not close the recording view opened meanwhile", async () => {
  setRecordingStore(idbRecordingStore(fakeIdb() as never));
  const gate = later();
  const { ctx, el, q } = await world({ read: async () => (await gate.p, smf) });
  q('[data-file="A.MID"] [data-act="usb-score"]').click();
  await tick(20);
  ctx.views!.openRecord();
  act("rec-shutter");
  await tick(20);
  const root = top();
  const key = (...d: number[]) => ctx.midi.dispatchEvent(new CustomEvent("midi", { detail: Uint8Array.from(d) }));
  key(0x90, 60, 80); await tick(60); key(0x80, 60, 0);
  gate.go();
  await tick(60);
  assert.equal(root.isConnected, true);
  assert.equal(top(), root);
  assert.equal(root.dataset.state, "rec", "still recording");
  assert.match(el.textContent!, /was not opened: you had moved on/);
});

test("a score that was slow to read does not open over another tab", async () => {
  const gate = later();
  const { el, q } = await world({ read: async () => (await gate.p, smf) });
  const row = () => q('[data-file="A.MID"] [data-act="usb-score"]');
  row().click();
  await tick(20);
  el.remove();
  gate.go();
  await tick(60);
  assert.equal(views(), 0, "another tab is shown");
  assert.match(toastEl()!.textContent!, /was not opened/);
  document.body.append(el);
  row().click();
  await tick(60);
  assert.equal(views(), 1, "and when nobody moved on it opens");
});

test("into the piano: a song recorded into meanwhile is not replaced unasked, neither at the tap nor during the write", async () => {
  const log: string[] = [];
  const disk = new Map<string, Uint8Array>();
  let onWrite = () => {};
  const { p, ctx } = await world({
    write: async (n: string, d: Uint8Array) => { log.push("write"); disk.set(n, d); onWrite(); },
    read: async (n: string) => disk.get(n), delete: async (n: string) => { log.push("delete"); disk.delete(n); },
    load: async (_: string, n: number) => { log.push(`load ${n}`); },
  });
  const song = (n: number) => document.querySelector<HTMLButtonElement>(`.fv-songs [data-song="${n}"]`)!;
  const says = () => document.querySelector(".fv-card .fv-hint")!.textContent!;
  sendToPiano(ctx, { title: "T", xml: "", smf });
  await tick(60);
  assert.match(song(2).textContent!, /Empty/);
  p.filled.add(2);
  song(2).click();
  await tick(80);
  assert.deepEqual(log, [], "nothing written or imported");
  assert.match(says(), /Song 3 is no longer empty\. Choose again\./);
  assert.doesNotMatch(song(2).textContent!, /Empty/, "the list is the new one");
  assert.equal(song(3).disabled, false);
  onWrite = () => p.filled.add(3);
  song(3).click();
  await tick(120);
  assert.deepEqual(log, ["write", "delete"], "found out before the import; the file is gone again");
  assert.match(says(), /Song 4 is no longer empty/);
  // agreed to: replaced
  log.length = 0;
  song(3).click();
  await tick(10);
  song(3).click();
  await tick(120);
  assert.deepEqual(log, ["write", "load 3"]);
});

test("「Into the piano」 on OpenGrand: a song that filled up since the list was read is passed over", async () => {
  const log: string[] = [];
  const { p, q } = await world({ load: async (f: string, n: number) => { log.push(`${f} > ${n + 1}`); } });
  p.filled.add(2); // recorded there, its notice lost
  q('[data-file="B.KSO"] [data-act="file-more"]').click();
  q('[data-file="B.KSO"] [data-act="import"]').click();
  await tick(150);
  assert.deepEqual(log, ["B.KSO > 4"]);
});

test("a USB file renamed to a name with a dot in it keeps its ending", async () => {
  const log: string[][] = [];
  const { q } = await world({ rename: async (...a: string[]) => { log.push(a.slice(0, 2)); } });
  for (const [to, is] of [["Nocturne Op.9", "Nocturne Op.9.MID"], ["Plain", "Plain.MID"], ["b.mid", "b.mid"]]) {
    q('[data-file="A.MID"] [data-act="rename"]').click();
    (q(".mu-naming input") as HTMLInputElement).value = to!;
    q('[data-act="rename-save"]').click();
    await tick(60);
    assert.deepEqual(log.pop(), ["A.MID", is]);
  }
});

// ---- a stop that a newer request replaced ----

test("a stop replaced by a newer request: no recording starts under what was asked for", async () => {
  const s = await viewSetup();
  s.ctx.hush = async () => false;
  s.views.openRecord();
  s.act("rec-shutter");
  await tick(20);
  assert.equal(top().dataset.state, "setup");
  s.ctx.hush = async () => true;
  s.act("rec-shutter");
  await tick(20);
  assert.equal(top().dataset.state, "rec");
});

test("a stop replaced by a newer request: no score plays under what was asked for", async () => {
  const t = await viewSetup();
  t.views.openScore({ kind: "file", name: "x.musicxml", data: new TextEncoder().encode(xmlOf()) });
  await tick(100);
  const label = () => top().querySelector('[data-act="play"]')!.getAttribute("aria-label");
  t.ctx.hush = async () => false;
  t.act("play");
  await tick(20);
  assert.equal(label(), "Play");
  t.ctx.hush = async () => true;
  t.act("play");
  await tick(20);
  assert.equal(label(), "Pause");
});

test("the Music tab's stop says that it was replaced", async () => {
  const { p, ctx, to } = await world();
  await to(1);
  const gate = later();
  const first = transport(ctx).request(() => gate.p);
  const quiet = ctx.hush!()!;
  const newer = transport(ctx).request(async () => {});
  gate.go();
  await Promise.all([first, newer]);
  assert.equal(await quiet, false);
  assert.ok(!p.cmds.includes(2));
  assert.equal(await ctx.hush!(), true);
  assert.ok(p.cmds.includes(2));
});

test("another tab is shown: what the piano plays and records is still known, and ended first", async () => {
  const { p, ctx, el, to } = await world();
  await to(1);
  el.remove();
  assert.equal(await ctx.hush!(), true);
  assert.ok(p.cmds.includes(2), "the piano song is stopped");
  await to(2);
  assert.equal(ctx.hush!(), null);
  await to(4); // begun at the piano meanwhile
  assert.ok(ctx.pianoRec!());
  ctx.views!.openScore({ kind: "file", name: "x.musicxml", data: new TextEncoder().encode(xmlOf()) });
  await tick(100);
  p.midi.length = 0;
  act("play");
  await tick(200);
  assert.deepEqual(p.midi, [], "nothing sounds into it");
  await to(2);
  assert.equal(ctx.pianoRec!(), null);
  // the next Music tab takes over
  const mine = ctx.hush;
  document.body.append(musicScreen(ctx.store, ctx));
  assert.notEqual(ctx.hush, mine);
});

test("the save sheet makes no file when its stop was replaced", async () => {
  const pp = await pianoPair();
  const store = new ParamStore();
  store.attach(pp.session);
  const ctx = createContext(store, { session: () => pp.session });
  const sheet = saveSheet(ctx, "save-sheet", { lock: { busy: false }, formats: ["MP3"], quiet: async () => false, refresh: async () => {}, out: document.createElement("p") });
  document.body.append(sheet.el);
  sheet.open(1);
  await tick(20);
  pp.sent.length = 0;
  sheet.el.querySelector<HTMLElement>('[data-format="MP3"]')!.click();
  await tick(60);
  assert.deepEqual(pp.sent, []);
  assert.equal(sheet.el.querySelector("#save-sheet-status")!.textContent, "Cancelled. Nothing was saved.");
  assert.equal(sheet.el.querySelector<HTMLButtonElement>('[data-format="MP3"]')!.disabled, false);
});

test("a built-in piece does not start when its stop was replaced", async () => {
  const g = globalThis as unknown as { kwmcore?: unknown };
  const calls: string[] = [];
  g.kwmcore = { postMessage: (u: string) => void calls.push(u) };
  try {
    let answer = false, asked = 0;
    const ctx: Ctx = createContext(new ParamStore(), { session: () => null });
    const pane = builtinPane(ctx, { running: () => true, quiet: async () => (asked++, answer) });
    document.body.append(pane.el);
    await tick(20);
    const row = () => document.querySelector<HTMLElement>('[data-act="builtin-pick"]')!;
    row().click();
    await tick(40);
    assert.equal(asked, 1);
    assert.deepEqual(calls.filter((c) => /getSmfList|selectSmf|playStartSmf/.test(c)), []);
    answer = true;
    row().click();
    await tick(40);
    assert.equal(asked, 2);
    assert.ok(calls.some((c) => /getSmfList/.test(c)), "not replaced: it goes on");
  } finally {
    delete g.kwmcore;
  }
});

// ---- the app's own recordings until they are kept ----

/** A store in memory whose add waits for `gate` and fails while `full`. */
function memory() {
  const m = { full: false, gate: null as Promise<void> | null, kept: [] as { id: string; title: string }[] };
  setRecordingStore({
    list: async () => m.kept as never, get: async () => null,
    add: async (r) => {
      await m.gate;
      if (m.full) throw new Error("full");
      const i = { ...r.info, id: `r${m.kept.length + 1}` };
      m.kept.push(i);
      return i;
    },
    rename: async (id, title) => { m.kept.find((k) => k.id === id)!.title = title; },
    remove: async () => {}, onChange: () => () => {},
  });
  return m;
}
const playOne = async (s: Awaited<ReturnType<typeof viewSetup>>, key: number) => {
  s.views.openRecord();
  s.act("rec-shutter");
  s.piano.send(Uint8Array.of(0x90, key, 90));
  await tick(80);
  s.piano.send(Uint8Array.of(0x80, key, 0));
  await tick(10);
};

test("a name typed while the recording is being kept is the name it gets", async () => {
  const m = memory();
  const s = await viewSetup();
  await playOne(s, 67);
  s.act("rec-shutter");
  await tick(30);
  const gate = later();
  m.gate = gate.p;
  s.act("rec-save");
  await tick(5);
  const name = top().querySelector<HTMLInputElement>('input[type="text"], input:not([type])')!;
  name.value = "Evening";
  name.dispatchEvent(new W.Event("change", { bubbles: true }));
  await tick(5);
  gate.go();
  await tick(30);
  assert.deepEqual(m.kept.map((k) => k.title), ["Evening"]);
});

test("two recordings that could not be kept - a long one still being written when the next is made - are both there when it works again", async (t) => {
  t.mock.method(console, "error", () => {});
  let answer = () => {};
  _setWriteWorkerForTests(() => {
    const me = { onmessage: null as unknown as (e: object) => void };
    return Object.assign(me, {
      postMessage: (j: { rec: never; opts: never }) => { answer = () => me.onmessage({ data: structuredClone(toMusicXml(j.rec, j.opts)) }); },
      terminate() {},
    }) as unknown as Worker;
  });
  try {
    const m = memory();
    m.full = true;
    const s = await viewSetup();
    s.views.openRecord();
    s.act("rec-shutter");
    for (let i = 0; i < SLOW_NOTES; i++) {
      s.piano.send(Uint8Array.of(0x90, 40 + (i % 40), 90));
      s.piano.send(Uint8Array.of(0x80, 40 + (i % 40), 0));
      if (i % 5 === 4) await tick(1);
    }
    await tick(30);
    await esc();
    await playOne(s, 69);
    await esc();
    answer(); // the long one is written down only now
    await tick(60);
    assert.equal(m.kept.length, 0);
    m.full = false;
    s.views.openRecord();
    await tick(40);
    assert.equal(top().dataset.state, "result", "the last one is shown");
    assert.equal(m.kept.length, 2, "both are kept now, without a tap");
    await esc();
    assert.equal(m.kept.length, 2);
    s.views.openRecord();
    assert.equal(top().dataset.state, "setup", "nothing is left over");
  } finally {
    _setWriteWorkerForTests(null);
  }
});
