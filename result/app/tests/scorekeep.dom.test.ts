// What was played is kept before anything is made of it (ui/scoreview/keep.ts), whatever happens next: a score that
// cannot be written, a worker that never answers, the app closed, the piano gone. And the page itself stays usable.
import { tick } from "./_dom.ts";
import { W, closeAll, fakeEngine, setup, top, views, xmlOf } from "./_scoreview.ts";
import { fakeIdb } from "./_idb.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { staffSmf } from "./fixtures/smf2.ts";

const { _resetRecordForTests } = await import("../src/ui/scoreview/record.ts");
const { _setWriteWorkerForTests, rawTake, storedTake } = await import("../src/ui/scoreview/written.ts");
const { recordingOf } = await import("../src/score/capture.ts");
const { _setSaverForTests } = await import("../src/ui/savefile.ts");
const { _setEngineLoaderForTests } = await import("../src/score/load.ts");
const { recordings, setRecordingStore } = await import("../src/state/recordings.ts");
const { idbRecordingStore } = await import("../src/state/recstore.ts");
const { readSmf } = await import("../src/protocol/kso.ts");
const { recsPane } = await import("../src/ui/musicrecs.ts");
const full = await import("../src/ui/scoreview/index.ts");
const i18n = await import("../src/i18n.ts");
type Setup = Awaited<ReturnType<typeof setup>>;

const RealFloats = globalThis.Float64Array;
beforeEach(() => {
  i18n.setLang("en");
  localStorage.clear();
  localStorage.setItem("ca79ng.scoreRec", JSON.stringify({ metronome: false, countIn: false, bpm: 100, beats: 4, beatType: 4 }));
  setRecordingStore(idbRecordingStore(fakeIdb() as never));
  _resetRecordForTests();
});
afterEach(async () => {
  globalThis.Float64Array = RealFloats;
  setHidden(false);
  await closeAll();
  _setWriteWorkerForTests(null);
  _setSaverForTests(null);
  setRecordingStore(null);
});

const state = () => top().dataset.state;
const toastText = () => document.querySelector(".fv-toast")?.textContent ?? "";
const inert = () => [...document.querySelectorAll("[inert]")].length;
const list = () => recordings()!.list();
const only = async () => {
  const l = await list();
  assert.equal(l.length, 1, `one recording is kept, not ${l.length}`);
  return (await recordings()!.get(l[0]!.id))!;
};
const keysOf = (smf: Uint8Array) => readSmf(smf).events.filter((e) => (e.status & 0xf0) === 0x90 && e.d2 > 0).map((e) => e.d1);
function setHidden(on: boolean) {
  if (on) Object.defineProperty(document, "hidden", { value: true, configurable: true });
  else delete (document as unknown as { hidden?: boolean }).hidden;
}
/** The transcriber throws (it needs these; the recording does not). */
const breakScores = () => { globalThis.Float64Array = class { constructor() { throw new Error("no score"); } } as never; };
async function strike(s: Setup, key: number, ms = 40) {
  s.piano.send(Uint8Array.of(0x90, key, 90));
  await tick(ms);
  s.piano.send(Uint8Array.of(0x80, key, 0));
  await tick(5);
}
async function recording(s: Setup, keys = [67]) {
  s.views.openRecord();
  s.act("rec-shutter");
  for (const k of keys) await strike(s, k);
}
/** The app is hidden: what is played so far is kept without waiting for the next few seconds. */
async function hide() {
  setHidden(true);
  document.dispatchEvent(new W.Event("visibilitychange"));
  await tick(20);
  setHidden(false);
}

test("a playing that cannot be written down is kept, the view and the page go on, and it becomes a score later", async () => {
  const s = await setup();
  await recording(s, [60, 64]);
  breakScores();
  s.act("rec-shutter");
  await tick(40);
  assert.equal(state(), "result", "not stuck");
  assert.match(s.q(".fv-preview").textContent!, /could not be written down/);
  assert.ok(s.q<HTMLButtonElement>('[data-act="rec-open"]').hidden && s.q<HTMLButtonElement>('[data-act="rec-xml"]').hidden, "nothing to open yet");
  const r = await only();
  assert.deepEqual(keysOf(r.smf), [60, 64]);
  assert.ok(r.info.raw && !r.info.raw.live, "marked as not written down");
  s.act("rec-close");
  await tick(20);
  assert.equal(views(), 0);
  assert.equal(inert(), 0, "the page answers again");
  // the list says so, and opening it writes it down
  const pane = recsPane(s.ctx, { changed() {} });
  await tick(20);
  assert.match(pane.el.querySelector(".mu-sub")!.textContent!, /Not a score yet/);
  s.views.openScore({ kind: "recording", id: r.info.id });
  await tick(40);
  assert.match(top().textContent!, /could not be written down.*MIDI file/s, "still not possible: says why and what is left");
  assert.equal((await list()).length, 1);
  globalThis.Float64Array = RealFloats;
  s.views.openScore({ kind: "recording", id: r.info.id });
  await tick(60);
  assert.match(s.log.xml.at(-1)!, /<step>E<\/step>/);
  const w = await only();
  assert.equal(w.info.raw, undefined);
  assert.equal(w.info.id, r.info.id);
  assert.equal(w.info.created, r.info.created);
  assert.ok(w.info.bars > 0 && w.xml.includes("<step>E</step>"), "and stays a score");
  assert.deepEqual(w.smf, r.smf, "the recording itself is untouched");
});

test("a recording closed while its score cannot be written leaves the page usable", async () => {
  const s = await setup();
  await recording(s);
  breakScores();
  s.act("rec-close");
  await tick(40);
  assert.equal(views(), 0);
  assert.equal(inert(), 0);
  assert.deepEqual(keysOf((await only()).smf), [67]);
  assert.equal(toastText(), "Saved to recordings.");
});

test("the worker never answers: the recording is there all the same", async () => {
  const { SLOW_NOTES } = await import("../src/ui/scoreview/written.ts");
  _setWriteWorkerForTests(() => ({ postMessage() {}, terminate() {} }) as unknown as Worker);
  const s = await setup();
  s.views.openRecord();
  s.act("rec-shutter");
  for (let i = 0; i < SLOW_NOTES; i++) {
    s.piano.send(Uint8Array.of(0x90, 60 + (i % 12), 90));
    s.piano.send(Uint8Array.of(0x80, 60 + (i % 12), 0));
  }
  await tick(10);
  s.act("rec-shutter");
  await tick(40);
  assert.equal(state(), "writing");
  assert.equal(keysOf((await only()).smf).length, SLOW_NOTES);
  s.act("rec-close");
  await tick(40);
  assert.equal(toastText(), "Saved to recordings.");
  const { info } = await only();
  assert.ok(info.raw && !info.raw.live, "in the list, to be written down later");
});

test("while it is played it is kept every few seconds, out of the list; finished it is one entry; discarded it is gone", async (t) => {
  const real = globalThis.setInterval;
  const every: { f: () => void; ms: number }[] = [];
  t.after(() => { globalThis.setInterval = real; });
  globalThis.setInterval = ((f: () => void, ms: number) => { every.push({ f, ms }); return real(f, ms); }) as never;
  const s = await setup();
  const pane = recsPane(s.ctx, { changed() {} });
  await recording(s, [60]);
  for (const e of every) if (e.ms >= 1000 && e.ms <= 15000) e.f();
  await tick(20);
  let r = await only();
  assert.deepEqual(keysOf(r.smf), [60]);
  assert.ok(r.info.raw?.live, "marked as still being played");
  assert.equal(pane.el.querySelectorAll(".mu-row").length, 0);
  await strike(s, 62);
  await hide();
  assert.deepEqual(keysOf((await only()).smf), [60, 62], "the same entry, with what came since");
  s.act("rec-shutter");
  await tick(60);
  assert.equal(state(), "result");
  assert.ok(!s.q<HTMLButtonElement>('[data-act="rec-save"]').disabled);
  r = await only();
  assert.equal(r.info.raw, undefined);
  assert.ok(r.xml.includes("<step>D</step>"));
  s.act("rec-discard");
  assert.equal(views(), 1, "still asks");
  s.act("rec-discard");
  await tick(30);
  assert.equal((await list()).length, 0);
});

/** What a run of the app that ended in the middle of a recording left in the store. */
async function cutOff(s: Setup, who: string) {
  await recording(s, [60, 64]);
  await hide();
  const r = await only();
  setRecordingStore(idbRecordingStore(fakeIdb() as never));
  s.act("rec-close");
  await tick(40);
  for (const i of await list()) await recordings()!.remove(i.id);
  await recordings()!.add({ info: { ...r.info, raw: { ...r.info.raw!, live: who } }, xml: r.xml, smf: r.smf });
  document.querySelectorAll(".fv-toast").forEach((x) => x.remove());
}

test("the app ended while recording: the next start brings it back, says so and opens it as a score", async () => {
  const s = await setup();
  await cutOff(s, "an-earlier-run");
  full.resumeFullViews(s.ctx);
  // Node before 24 has no Web Locks: the app then asks the other windows first and waits half a second for an answer
  await tick(navigator.locks ? 40 : 600);
  const r = await only();
  assert.equal(r.info.raw?.live, undefined);
  assert.match(toastText(), /The app closed while you were recording\..*Recording \d{4}/);
  document.querySelector<HTMLButtonElement>('.fv-toast [data-act="toast-act"]')!.click();
  await tick(60);
  assert.match(s.log.xml.at(-1)!, /<step>C<\/step>[\s\S]*<step>E<\/step>/);
  assert.equal((await only()).info.raw, undefined);
});

test("a recording another window is still making is left alone until that window is gone", async (t) => {
  const s = await setup();
  await cutOff(s, "other-window");
  let go = () => {};
  const held = new Promise<void>((r) => { go = r; });
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request: async (n: string, f: () => unknown) => (n.endsWith("other-window") && (await held), f()) } });
  t.after(() => { delete (navigator as unknown as { locks?: unknown }).locks; });
  full.resumeFullViews(s.ctx);
  await tick(40);
  assert.equal((await only()).info.raw?.live, "other-window");
  assert.equal(toastText(), "");
  go();
  await tick(40);
  assert.equal((await only()).info.raw?.live, undefined);
  assert.match(toastText(), /The app closed/);
});

test("the page goes away while recording: kept at once", async () => {
  const s = await setup();
  await recording(s, [60, 64]);
  window.dispatchEvent(new W.Event("pagehide"));
  await tick(1);
  await tick(60);
  assert.deepEqual(keysOf((await only()).smf), [60, 64]);
});

test("no recording starts without the piano; the piano gone in the middle ends it, and what was played is kept", async () => {
  const s = await setup();
  await recording(s, [60]);
  s.session.release(); // as when the link drops: "closed"
  await tick(60);
  assert.equal(state(), "result", "it does not go on recording nothing");
  assert.match(toastText(), /connection to the piano was lost/);
  assert.deepEqual(keysOf((await only()).smf), [60]);
  s.act("rec-again");
  s.act("rec-again");
  assert.equal(state(), "setup");
  s.act("rec-shutter");
  assert.equal(state(), "setup", "nothing to record from");
  assert.equal(toastText(), "Connect to the piano to record.");
});

test("a new name is in the score too: renamed in the view, renamed in the list, exported and opened", async () => {
  const saved: string[] = [];
  _setSaverForTests(async (_n, bytes) => { saved.push(new TextDecoder().decode(bytes)); return true; });
  const s = await setup();
  await recording(s);
  s.act("rec-shutter");
  await tick(60);
  s.act("rec-save");
  await tick(30);
  const name = s.q<HTMLInputElement>('[data-act="rec-name"]');
  name.value = "Evening";
  name.dispatchEvent(new W.Event("change", { bubbles: true }));
  await tick(30);
  assert.match((await only()).xml, /<movement-title>Evening</);
  s.act("rec-close");
  await tick(20);
  const { info } = await only();
  await recordings()!.rename(info.id, "Morning & noon");
  const pane = recsPane(s.ctx, { changed() {} });
  await tick(20);
  pane.el.querySelector<HTMLButtonElement>('[data-act="save-xml"]')!.click();
  await tick(20);
  assert.match(saved[0]!, /<movement-title>Morning &amp; noon</);
  s.views.openScore({ kind: "recording", id: info.id });
  await tick(40);
  assert.match(s.log.xml.at(-1)!, /<movement-title>Morning &amp; noon</);
});

test("recordings of the same minute are told apart by a number", async () => {
  const s = await setup();
  for (let i = 0; i < 3; i++) {
    await recording(s);
    s.act("rec-close");
    await tick(30);
  }
  const titles = (await list()).map((x) => x.title).reverse();
  const base = titles[0]!;
  // the minute may end between two of them
  const expected = titles.map((x, k) => (x.startsWith(base) ? (k ? `${base} (${k + 1})` : base) : x));
  assert.deepEqual(titles, expected);
  assert.equal(new Set(titles).size, 3);
  assert.match((await recordings()!.get((await list())[0]!.id))!.xml, new RegExp(`<movement-title>${titles[2]!.replace(/[()]/g, "\\$&")}<`));
});

test("the score is drawn once the window over it closes", async () => {
  const s = await setup();
  await recording(s);
  let load = () => {};
  const slow = new Promise<void>((r) => { load = r; });
  _setEngineLoaderForTests(async () => (await slow, fakeEngine(s.log)));
  s.act("rec-shutter");
  await tick(40);
  s.act("rec-to-piano");
  assert.equal(views(), 2);
  load();
  await tick(20);
  s.act("ask-close");
  await tick(20);
  assert.equal(state(), "result");
  assert.ok(top().querySelector(".fv-preview svg"));
});

test("a page reloaded with a view open: the first back is not lost on that view's entry", async () => {
  const s = await setup();
  history.pushState({ ogLayer: 1 }, "");
  assert.equal(history.state.ogLayer, 1);
  (full as Partial<typeof full>).resumeFullViews?.(s.ctx);
  await tick(40);
  assert.equal(history.state?.ogLayer, undefined, "stands on the app's own entry again");
  await s.open();
  s.act("back");
  await tick(30);
  assert.equal(views(), 0);
  assert.equal(history.state?.ogLayer, undefined);
});

for (const closed of [false, true]) {
  test(`the piano goes away while a score plays: it pauses, and what was down is let go when the piano is back${closed ? ", with the view closed" : ""}`, async () => {
    const o: { other?: unknown } = {};
    const s = await setup(o);
    // one long note under the pedal: both down at the break
    _setEngineLoaderForTests(async () => {
      const e = fakeEngine(s.log);
      return { ...e, load: (x, l) => ({ ...e.load(x, l)!, midi: staffSmf([[72], [48]]) }) };
    });
    await s.open();
    s.act("play");
    await tick(30);
    const on = s.notes().filter((m) => m.startsWith("90") && !m.endsWith(" 00"));
    assert.ok(on.length >= 2, "it plays");
    s.session.release();
    await tick(10);
    assert.ok(!top().classList.contains("playing"), "it does not play on into nothing");
    assert.match(toastText(), /connection to the piano was lost/);
    if (closed) {
      s.act("back");
      await tick(20);
    }
    const heard: string[] = [];
    const states: ((x: string) => void)[] = [];
    const next: { state: string; onState: unknown; sendRaw(m: Uint8Array): void; sendRawMany(ms: Uint8Array[]): void } = { state: "connecting", onState: (f: (x: string) => void) => (states.push(f), () => {}), sendRaw: (m) => { heard.push(Buffer.from(m).toString("hex")); }, sendRawMany: (ms) => ms.forEach((m) => next.sendRaw(m)) };
    o.other = next;
    s.ctx.midi.dispatchEvent(new Event("session"));
    assert.equal(heard.length, 0, "not before it listens");
    next.state = "ready";
    for (const f of states) f("ready");
    for (const m of on) assert.ok(heard.some((x) => x.slice(2, 4) === m.slice(3, 5).toLowerCase() && /^(80|90..00)/.test(x)), `${m} is let go: ${heard}`);
    assert.ok(heard.some((x) => /^b04000/.test(x)), "and the pedal");
    const n = heard.length;
    for (const f of states) f("ready");
    assert.equal(heard.length, n, "once");
  });
}

test("the metronome and the count-in follow the time signature of the bar", async () => {
  const s = await setup();
  const xml = xmlOf().replace('<measure number="2">', '<measure number="2"><attributes><time><beats>4</beats><beat-type>8</beat-type></time></attributes>');
  localStorage.setItem("ca79ng.scoreView", JSON.stringify({ metronome: true, countIn: true }));
  await s.open(xml);
  s.act("next");
  s.act("play"); // from bar 2 (1000 ms): one bar of count-in in eighths, 250 ms apart, then clicks 250 ms apart
  await tick(1900);
  s.act("play");
  const clicks = s.notes().filter((m) => m.startsWith("99")).length;
  assert.ok(clicks >= 7 && clicks <= 8, `4 to count in and 4 in the bar, not ${clicks}`);
});

test("the texts of a kept recording are in every language", async () => {
  (await import("../src/ui/ux.strings.ts")).addUxStrings(); // as main.ts does
  await setup();
  for (const lang of ["ja", "ko"] as const) {
    i18n.setLang(lang);
    for (const en of ["Not a score yet", "The connection to the piano was lost: the score is paused.", "The connection to the piano was lost, so the recording ended there."])
      assert.notEqual(i18n.t(en), en);
    const s = i18n.t("The app closed while you were recording. What you had played is in My recordings: {name}", { name: "A1" });
    assert.ok(s.includes("A1") && !s.includes("{name}") && !s.startsWith("The app"));
    assert.deepEqual(i18n.untranslated(lang), []);
  }
});

test("a kept playing is the user's own when it is written down later: however long, and not for ever", async () => {
  const { WRITE_LIMIT, rawTake, storedTake, SLOW_NOTES } = await import("../src/ui/scoreview/written.ts");
  const { recordingOf } = await import("../src/score/capture.ts");
  await setup();
  const meter = { bpm: 120, beats: 4, beatType: 4 };
  const note = (t: number, k: number) => [{ t, msg: Uint8Array.of(0x90, k, 80) }, { t: t + 400, msg: Uint8Array.of(0x80, k, 0) }];
  const keep = async (events: { t: number; msg: Uint8Array }[], length: number) => {
    const w = rawTake({ rec: recordingOf(events, { countIn: 0, meter, length }), title: "Long", opts: { meter, origin: 0 } });
    return (await recordings()!.add({ info: w.info, xml: w.xml, smf: w.smf })).id;
  };
  const DAY = 24 * 3600_000;
  const id = await keep([...note(0, 60), ...note(DAY, 64)], DAY + 1000); // left alone with the recording running
  assert.match((await storedTake(id))!.xml, /<step>C<[\s\S]*<step>E</);
  const ms = WRITE_LIMIT.ms;
  try {
    WRITE_LIMIT.ms = 20;
    _setWriteWorkerForTests(() => ({ postMessage() {}, terminate() {} }) as unknown as Worker);
    const many = await keep(Array.from({ length: SLOW_NOTES }, (_, i) => note(i * 500, 60 + (i % 12))).flat(), SLOW_NOTES * 500);
    await assert.rejects(storedTake(many), /The playing itself is safe/);
    assert.ok((await recordings()!.get(many))!.info.raw, "still there to try again");
  } finally {
    WRITE_LIMIT.ms = ms;
  }
});

test("played freely with no time signature chosen a waltz gets its 3/4, also when it is written down later; a meter that was chosen stays", async () => {
  const events = Array.from({ length: 48 }, (_, q) => (q % 3 ? [64, 67 + (q % 2)] : [[48, 43, 45, 41][(q / 3) % 4], [76, 74, 72, 79][(q / 3) % 4]])
    .flatMap((p) => [{ t: 500 + q * 500, msg: Uint8Array.of(0x90, p, q % 3 ? 60 : 90) }, { t: 960 + q * 500, msg: Uint8Array.of(0x80, p, 0) }])).flat().sort((a, b) => a.t - b.t);
  const later = async (beats: number, beatType: number, free: boolean, auto = false) => {
    const meter = { bpm: 120, beats, beatType };
    const info = await recordings()!.add(rawTake({ rec: recordingOf(events, { meter }), title: "x", opts: { follow: true, meter: auto ? undefined : meter, origin: 500, free } }));
    return /<beats>(\d+)<\/beats><beat-type>(\d+)</.exec((await storedTake(info!.id))!.xml)!.slice(1).join("/");
  };
  assert.equal(await later(4, 4, true, true), "3/4");
  assert.equal(await later(4, 4, true), "4/4", "chosen");
  assert.equal(await later(2, 4, true), "2/4");
  assert.equal(await later(4, 4, false), "4/4", "the metronome ran in 4/4");
});
