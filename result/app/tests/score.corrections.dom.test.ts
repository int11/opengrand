// The user's corrections of a score are never lost without a word, and what is shown, exported, opened or sent is what
// the entry holds: one test for each way they were lost, and random walks against a model of the entry.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { tapTwice, tick } from "./_dom.ts";
import { fakeIdb } from "./_idb.ts";
import { type Engine, W, closeAll, setup, top, views } from "./_scoreview.ts";
import { staffSmf } from "./fixtures/smf2.ts";
import { ksoToSmf, readSmf } from "../src/protocol/kso.ts";
import { recordingOf } from "../src/score/capture.ts";
import { idbRecordingStore } from "../src/state/recstore.ts";
import { recordings, setRecordingStore } from "../src/state/recordings.ts";
import { idbImportStore, _setImportStoreForTests, importStore } from "../src/state/importstore.ts";
import { songCache } from "../src/ui/files.ts";
import { recsPane } from "../src/ui/musicrecs.ts";
import { _setSaverForTests } from "../src/ui/savefile.ts";
import * as edited from "../src/ui/scoreview/edited.ts";
import { _resetRecordForTests } from "../src/ui/scoreview/record.ts";
import { TAP_LEAD } from "../src/ui/scoreview/taps.ts";
import { keepTake, rawTake, storedSource, writeDown } from "../src/ui/scoreview/written.ts";
import * as i18n from "../src/i18n.ts";

const PREFS = "ca79ng.scoreRec";
const disk: { fail?: string } = {};
const saved: Record<string, Uint8Array> = {};
beforeEach(() => {
  i18n.setLang("en");
  localStorage.clear();
  localStorage.setItem(PREFS, JSON.stringify({ metronome: false, countIn: false, bpm: 100, beats: 4, beatType: 4, auto: true }));
  disk.fail = undefined;
  setRecordingStore(idbRecordingStore(fakeIdb(disk) as never));
  _setImportStoreForTests(idbImportStore(fakeIdb(disk) as never));
  _setSaverForTests(async (name, bytes) => { saved[name.split(".").pop()!] = bytes; return true; });
  _resetRecordForTests();
  edited._resetEditedForTests?.();
  TAP_LEAD.ms = 150;
});
afterEach(async () => {
  await closeAll();
  _setSaverForTests(null);
  _setImportStoreForTests(null);
  setRecordingStore(null);
});

type S = Omit<Awaited<ReturnType<typeof setup>>, "log">;
const until = async (f: () => unknown, ms = 4000) => { for (const end = Date.now() + ms; !(await f()) && Date.now() < end;) await tick(5); assert.ok(await f(), String(f)); };
const toasts = () => [...document.querySelectorAll(".fv-toast")].map((x) => x.textContent).join(" | ");

// ---- a stand-in engine that draws every note with its id and plays what is written ----
const SEMI: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
interface N { id: string; key: number; staff: number }
const notesOf = (xml: string): N[] => [...xml.matchAll(/<note\b([^>]*)>([\s\S]*?)<\/note>/g)].filter((m) => m[2].includes("<pitch>") && !m[2].includes('<tie type="stop"')).map((m) => ({
  id: /\bid="([^"]+)"/.exec(m[1])?.[1] ?? "",
  key: 12 * (Number(/<octave>(\d)/.exec(m[2])![1]) + 1) + SEMI[/<step>(\w)/.exec(m[2])![1]] + Number(/<alter>(-?\d)/.exec(m[2])?.[1] ?? 0),
  staff: /<staff>2/.test(m[2]) ? 2 : 1,
}));
const sorted = (a: number[]) => [...a].sort((x, y) => x - y);
const written = (xml: string) => sorted(notesOf(xml).map((n) => n.key));
const sounding = (smf: Uint8Array) => sorted(readSmf(smf).events.filter((e) => (e.status & 0xf0) === 0x90 && e.d2 > 0).map((e) => e.d1));
function engine(log: string[]): Engine {
  let svg = "";
  return {
    load(xml) {
      log.push(xml);
      const n = log.length;
      const bars = xml.split(/<measure\b/).slice(1).map((m, i) => `<g id="b${n}-${i}" class="measure">${[1, 2].map((k) => `<g class="staff">${"<path></path>".repeat(5)}${
        notesOf(m).filter((x) => x.staff === k && x.id).map((x) => `<g id="${x.id}" class="note"><g class="notehead"></g></g>`).join("")}</g>`).join("")}</g>`);
      svg = `<svg><g class="system">${bars.join("")}</g></svg>`;
      return {
        pages: [svg],
        timemap: bars.map((_, i) => ({ tstamp: i * 1000, qstamp: i * 2, measureOn: `b${n}-${i}`, on: [], tempo: 120 })).concat([{ tstamp: bars.length * 1000, qstamp: bars.length * 2 } as never]),
        midi: staffSmf([1, 2].map((k) => notesOf(xml).filter((x) => x.staff === k).map((x) => x.key))),
      };
    },
    layout: () => [svg],
  };
}

async function start() {
  const log: string[] = [];
  const s = await setup({ engine: engine(log) });
  return { ...s, log };
}
type St = Awaited<ReturnType<typeof start>>;

const PLAYED = [60, 64, 67, 72];
async function record(s: S) {
  s.views.openRecord();
  s.act("rec-shutter");
  for (const k of PLAYED) {
    s.piano.send(Uint8Array.of(0x90, k, 90));
    await tick(30);
    s.piano.send(Uint8Array.of(0x80, k, 0));
    await tick(5);
  }
  s.act("rec-shutter");
  await until(() => top().dataset.state === "result" && top().querySelector(".fv-preview svg"));
}
/** In the score view: note number `k` (from the lowest) a semitone up; its key before. */
async function up(s: St, k = 0): Promise<number> {
  await until(() => top().querySelector("svg .measure"));
  await tick(20);
  if (!top().classList.contains("fixing")) s.act("edit");
  await until(() => top().querySelector("svg .note"));
  const all = notesOf(s.log.at(-1)!).sort((a, b) => a.key - b.key);
  const { id, key } = all[k % all.length]!;
  s.act("edit-clear");
  top().querySelector(`#${id} .notehead`)!.dispatchEvent(new W.MouseEvent("click", { bubbles: true }));
  s.act("semitone-up");
  await tick(40);
  s.act("edit-done");
  await tick(15);
  return key;
}
const esc = () => document.dispatchEvent(new W.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
const leave = async () => { const n = views(); esc(); await until(() => views() < n); await tick(20); };
const only = async () => { const l = await recordings()!.list(); assert.equal(l.length, 1); return (await recordings()!.get(l[0]!.id))!; };
function call(s: S, name: string) {
  const i = s.q<HTMLInputElement>('[data-act="rec-name"]');
  i.value = name;
  i.dispatchEvent(new W.Event("change", { bubbles: true }));
}
/** A file made by `act`. */
async function file(s: S, act: string, kind: "mid" | "musicxml"): Promise<Uint8Array> {
  delete saved[kind];
  s.act(act);
  await until(() => saved[kind]);
  return saved[kind]!;
}
const textOf = (b: Uint8Array) => new TextDecoder().decode(b);
const UP = [61, 64, 67, 72];

for (const how of ["renamed", "saved with a new name", "closed with a new name"]) {
  test(`a corrected recording ${how} keeps its corrections`, async () => {
    const s = await start();
    await record(s);
    s.act("rec-open");
    await up(s);
    await leave();
    assert.deepEqual(written((await only()).corrected!.xml), UP);
    if (how === "renamed") call(s, "Evening");
    else {
      s.q<HTMLInputElement>('[data-act="rec-name"]').value = "Evening";
      s.act(how.startsWith("saved") ? "rec-save" : "rec-close");
    }
    await until(async () => (await only()).info.title === "Evening");
    await tick(30);
    const e = await only();
    assert.deepEqual(written(e.corrected!.xml), UP);
    assert.deepEqual(written(e.xml), PLAYED, "the way back stays");
    assert.deepEqual(sounding(e.smf), PLAYED);
  });
}

test("the result view shows, exports and opens the corrected score; a second correction goes on top of the first", async () => {
  const s = await start();
  await record(s);
  assert.deepEqual(sounding(await file(s, "rec-mid", "mid")), PLAYED);
  s.act("rec-open");
  await up(s, 0);
  await leave();
  await until(() => written(s.log.at(-1)!)[0] === 61);
  assert.deepEqual(written(textOf(await file(s, "rec-xml", "musicxml"))), UP);
  assert.deepEqual(sounding(await file(s, "rec-mid", "mid")), UP);
  assert.match(s.q('[data-act="rec-mid"]').textContent!, /corrected/);
  s.act("rec-open");
  await up(s, 1);
  await leave();
  assert.deepEqual(written((await only()).corrected!.xml), [61, 65, 67, 72]);
});

test("a corrected song file: 「Save to recordings」 takes the correction and the original; it can still be exported after the way back", async () => {
  const s = await start();
  const data = staffSmf([[72, 76, 79]]);
  const info = await importStore().add({ title: "Song", created: 1, from: "MIDI" } as never, { open: { kind: "file", name: "song.mid", data } });
  const go = async () => { s.views.openScore({ kind: "file", name: "song.mid", data, kept: info.id }); await until(() => top().querySelector("svg .measure")); await tick(30); };
  const kept = async () => (await importStore().get(info.id))!.data.corrected;
  await go();
  await up(s);
  s.act("export");
  s.act("keep");
  await until(async () => (await recordings()!.list()).length);
  const e = await only();
  assert.deepEqual([written(e.xml), written(e.corrected!.xml)], [[72, 76, 79], [73, 76, 79]]);
  assert.deepEqual(e.smf, data);
  await leave();

  await go();
  assert.deepEqual(written(s.log.at(-1)!), [73, 76, 79]);
  s.act("edit");
  await until(() => top().querySelector("svg .note"));
  s.act("revert");
  await until(async () => !(await kept()));
  s.act("edit-done");
  await tick(20);
  assert.equal(s.q<HTMLButtonElement>('[data-act="export"]').hidden, false);
  s.act("export");
  assert.deepEqual(sounding(await file(s, "export-mid", "mid")), [72, 76, 79]);
});

test("the metronome an older build stored by itself is not taken for a choice, and opening the view stores nothing", async () => {
  const old = JSON.stringify({ metronome: true, countIn: true, bpm: 90, beats: 3, beatType: 4 });
  localStorage.setItem(PREFS, old);
  const s = await start();
  const on = () => ["rec-metronome", "rec-countin"].map((a) => s.q(`[data-act="${a}"]`).getAttribute("aria-pressed"));
  s.views.openRecord();
  assert.deepEqual(on(), ["false", "false"]);
  await leave();
  assert.equal(localStorage.getItem(PREFS), old);
  s.views.openRecord();
  s.act("rec-metronome");
  await leave();
  s.views.openRecord();
  assert.deepEqual(on(), ["true", "false"], "chosen now");
});

test("a correction that could not be stored: shown when the score is opened again, the page asks before it closes, stored as soon as it can be", async () => {
  const s = await start();
  const id = (await keepTake(writeDown(source())))!.id;
  const go = async () => { s.views.openScore({ kind: "recording", id }); await until(() => top().querySelector("svg .measure")); await tick(30); };
  await go();
  const before = written(s.log.at(-1)!);
  disk.fail = "QuotaExceededError";
  const key = await up(s);
  const after = sorted([...before.filter((_, i) => i !== before.indexOf(key)), key + 1]);
  await leave();
  assert.equal((await only()).corrected, undefined);
  assert.match(toasts(), /not saved yet/);
  const e = new W.Event("beforeunload", { cancelable: true });
  window.dispatchEvent(e as never);
  assert.ok(e.defaultPrevented);
  await go();
  assert.deepEqual(written(s.log.at(-1)!), after);
  await leave();
  disk.fail = undefined;
  await go();
  await until(async () => (await only()).corrected);
  assert.deepEqual(written((await only()).corrected!.xml), after);
  const f = new W.Event("beforeunload", { cancelable: true });
  window.dispatchEvent(f as never);
  assert.ok(!f.defaultPrevented);
});

test("an import whose corrections cannot be read is not corrected over them", async () => {
  const s = await start();
  const data = staffSmf([[72, 76, 79]]);
  const info = await importStore().add({ title: "Song", created: 1, from: "MIDI" } as never, { open: { kind: "file", name: "song.mid", data } });
  const go = async () => { s.views.openScore({ kind: "file", name: "song.mid", data, kept: info.id }); await until(() => top().querySelector("svg .measure")); await tick(30); };
  await go();
  await up(s);
  await leave();
  const store = importStore();
  _setImportStoreForTests({ ...store, get: async () => { throw new Error("busy"); } });
  await go();
  _setImportStoreForTests(store);
  s.act("edit");
  await tick(20);
  assert.ok(!top().classList.contains("fixing"));
  assert.match(toasts(), /nothing can be corrected/);
  assert.deepEqual(written((await store.get(info.id))!.data.corrected!.xml), [73, 76, 79]);
  [...document.querySelectorAll<HTMLButtonElement>(".fv-toast button")].find((b) => b.textContent === "Open it again")!.click();
  await until(() => written(s.log.at(-1)!)[0] === 73);
  await tick(30);
  s.act("edit");
  await tick(20);
  assert.ok(top().classList.contains("fixing"));
});

test("the list says that its MIDI is the playing, the score that its MIDI is the corrected one", async () => {
  const s = await start();
  const id = (await keepTake(writeDown(source())))!.id;
  s.views.openScore({ kind: "recording", id });
  await up(s);
  s.act("export");
  assert.equal(s.q('[data-act="export-mid"]').textContent, "MIDI of the corrected score");
  const pane = recsPane(s.ctx, { changed() {} });
  await tick(30);
  assert.equal(pane.el.querySelector('[data-act="save-mid"]')!.textContent, "Save MIDI as played");
});

/** Twenty notes `at` these times. */
function source(at: (i: number) => number = (i) => 400 + i * 331 + ((i * 7919) % 97), o: { countIn?: number; meter?: [number, number] } = {}, n = 20) {
  const events = Array.from({ length: n }, (_, i) => [{ t: at(i), msg: Uint8Array.of(0x90, 60 + (i % 12), 80) }, { t: at(i) + 200, msg: Uint8Array.of(0x80, 60 + (i % 12), 0) }]).flat();
  const [beats, beatType] = o.meter ?? [4, 4];
  const rec = recordingOf(events, { countIn: o.countIn ?? 0, meter: { bpm: 100, beats, beatType }, length: at(n - 1) + 600 });
  return { rec, title: "Old", opts: { follow: true, meter: rec.meter, origin: at(0), free: true } };
}

test("recordings of older builds: a chosen time signature is kept, and one played to a metronome is not taken for free playing", async () => {
  for (const [meter, want] of [[[3, 4], 3], [[4, 4], undefined]] as [[number, number], number | undefined][]) {
    const w = rawTake(source(undefined, { meter }));
    const { auto: _, ...raw } = w.info.raw as never as { auto?: boolean };
    const id = (await recordings()!.add({ info: { ...w.info, title: "Old", raw: raw as never }, xml: "", smf: w.smf })).id;
    assert.equal((await storedSource(id))!.src.opts.meter?.beats, want, meter.join("/"));
  }
  for (const [at, free] of [[(i: number) => 600 * i + ((i * 37) % 60), false], [undefined, true]] as const) {
    const w = writeDown(source(at));
    const { made: _m, raw: _r, ...info } = w.info;
    const id = (await recordings()!.add({ info: { ...info, title: "Old" }, xml: w.xml, smf: w.smf })).id;
    const { opts } = (await storedSource(id))!.src;
    assert.equal(!!opts.free, free);
    assert.equal(opts.meter?.beats, free ? undefined : 4);
  }
});

test("written anew in another window while it is corrected here: said, nothing is stored over it, and the new score is shown", async () => {
  const s = await start();
  const id = (await keepTake(writeDown(source())))!.id;
  s.views.openScore({ kind: "recording", id });
  await until(() => top().querySelector("svg .measure"));
  await tick(30);
  const e = await only();
  const xml = e.xml.replace(/<step>\w<\/step>/, "<step>B</step>");
  assert.notEqual(xml, e.xml);
  await recordings()!.update!(id, { ...e, xml });
  await up(s).catch(() => {});
  await until(() => /another window/.test(toasts()));
  await tick(40);
  const now = await only();
  assert.equal(now.xml, xml);
  assert.equal(now.corrected, undefined);
  assert.deepEqual(written(s.log.at(-1)!), written(xml));
});

for (const by of ["button", "Esc", "back"]) {
  test(`leaving the taps by ${by}: at once after a few, a second time after more`, async () => {
    const s = await start();
    const id = (await keepTake(writeDown(source((i) => 300 + 150 * i))))!.id;
    const go = async (taps: number) => {
      s.views.openTaps(id);
      await until(() => views() > 0);
      s.act("tap-start");
      const heard = s.sent.length;
      await until(() => s.notes(heard).length > 2 || s.notes().some((m) => /^9/.test(m)));
      for (let i = 0; i < taps; i++) {
        const e = new W.Event("pointerdown", { bubbles: true, cancelable: true });
        Object.defineProperty(e, "timeStamp", { value: performance.now() });
        s.q('[data-act="tap"]').dispatchEvent(e);
        await tick(160);
      }
    };
    const out = async () => { if (by === "button") s.act("tap-close"); else if (by === "Esc") esc(); else history.back(); await tick(60); };
    await go(2);
    await out();
    assert.equal(views(), 0, "nothing much to lose");
    await go(7);
    await out();
    assert.equal(views(), 1);
    assert.match(s.q('[data-out="tap-ask"]').textContent!, /[67] taps/);
    assert.equal(s.q('[data-out="tap-ask"]').hidden, false);
    await out();
    assert.equal(views(), 0);
  });
}

// ---- random walks ----
/** What the entry must hold: the notes of the score as written down, of the one shown, and the name. */
interface Model { base: number[]; shown: number[]; title: string }

for (const seed of [1, 2, 3, 4, 5, 6]) {
  test(`a random walk over record, correct, rename, tap, back to the original, export, into the piano and reopen (${seed})`, async () => {
    let x = seed * 7919;
    const rnd = (n: number) => { x = (Math.imul(x, 1103515245) + 12345) & 0x7fffffff; return (x >> 8) % n; };
    const s = await start();
    // a piano without the recorder of ours, its songs known, a USB memory in it
    let kso: Uint8Array | null = null;
    s.ctx.files = () => ({ list: async () => ["A.KSO"], write: async (_: string, d: Uint8Array) => { kso = d; return 0; }, read: async () => kso!, delete: async () => 0, load: async () => 0 }) as never;
    s.ctx.usbFiles = ["A.KSO"];
    songCache(s.ctx).songs = Array.from({ length: 10 }, (_, n) => ({ n, hasData: true, bars: 3, parts: null }));

    await record(s);
    const m: Model = { base: PLAYED, shown: PLAYED, title: (await only()).info.title };
    const id = (await only()).info.id;
    const did: string[] = [];
    const isCorrected = () => m.shown !== m.base;
    const inResult = () => views() === 1 && top().dataset.state === "result";
    const openScore = async () => {
      if (inResult()) s.act("rec-open");
      else s.views.openScore({ kind: "recording", id });
      await until(() => top().querySelector("svg .measure"));
      await tick(40);
      assert.deepEqual(written(s.log.at(-1)!), m.shown, "opened");
    };
    const exports = async (xml: string, mid: string, menu = () => {}) => {
      menu();
      const t = textOf(await file(s, xml, "musicxml"));
      assert.deepEqual(written(t), m.shown, "MusicXML");
      assert.ok(t.includes(`<movement-title>${m.title}<`), "its name");
      menu();
      assert.deepEqual(sounding(await file(s, mid, "mid")), isCorrected() ? m.shown : PLAYED, "MIDI");
    };
    const piano = async (act: string) => {
      kso = null;
      const n = views();
      s.act(act);
      await until(() => top().querySelector('[data-song="4"]:not([disabled])'), 8000);
      tapTwice(top().querySelector('[data-song="4"]'));
      await until(() => kso && views() === n);
      assert.deepEqual(sounding(ksoToSmf(kso!)), isCorrected() ? m.shown : PLAYED, "into the piano");
      await tick(20);
    };
    const steps: Record<string, () => Promise<void>> = {
      async correct() {
        await openScore();
        const key = await up(s, rnd(4));
        const i = m.shown.indexOf(key);
        m.shown = sorted([...m.shown.slice(0, i), key + 1, ...m.shown.slice(i + 1)]);
        await leave();
      },
      async original() {
        if (!isCorrected()) return;
        await openScore();
        s.act("edit");
        await until(() => top().querySelector("svg .note"));
        s.act("revert");
        await tick(40);
        s.act("edit-done");
        await tick(20);
        m.shown = m.base;
        await leave();
      },
      async rename() {
        m.title = `Name ${did.length}`;
        if (inResult()) call(s, m.title);
        else await recordings()!.rename(id, m.title);
      },
      async taps() { // another time signature, written anew from the playing
        const result = inResult();
        if (result) s.act("rec-taps");
        else s.views.openTaps(id);
        await until(() => views() && top().dataset.view === "taps");
        const only = top().querySelector<HTMLButtonElement>('[data-act="tap-only"]')!;
        const pick = top().querySelector<HTMLSelectElement>('[data-act="tap-meter"]')!;
        for (const v of ["3/4", "4/4"]) {
          pick.value = v;
          pick.dispatchEvent(new W.Event("change", { bubbles: true }));
          if (!only.disabled) break;
        }
        only.click();
        await until(() => top().dataset.state === "done");
        s.act("tap-keep");
        await until(() => !views() || top().dataset.view !== "taps");
        m.shown = m.base;
      },
      async export() {
        if (inResult()) return exports("rec-xml", "rec-mid");
        await openScore();
        await exports("export-xml", "export-mid", () => s.act("export"));
        await leave();
      },
      async piano() {
        if (inResult()) return piano("rec-to-piano");
        await openScore();
        s.act("export");
        await piano("to-piano");
        await leave();
      },
      async save() { if (inResult()) s.act("rec-save"); },
      async reopen() {
        if (views()) await leave();
        await tick(30);
        _resetRecordForTests();
        edited._resetEditedForTests?.();
      },
    };
    const names = ["correct", "correct", "correct", "rename", "rename", "taps", "original", "export", "export", "save", ...(seed % 3 ? [] : ["piano"])];
    const left = seed % 2 ? 9 : 5; // the result view closes for good here
    for (let i = 0; i < 14; i++) {
      const name = i === left ? "reopen" : i === 3 && seed % 3 === 0 ? "piano" : names[rnd(names.length)]!;
      did.push(name);
      try {
        await steps[name]!();
        await tick(40);
        const e = await only();
        assert.equal(e.info.title, m.title, "title");
        assert.deepEqual(sounding(e.smf), PLAYED, "the playing");
        assert.deepEqual(written(e.xml), m.base, "the original");
        assert.deepEqual(e.corrected && written(e.corrected.xml), isCorrected() ? m.shown : undefined, "the corrections");
        if (inResult()) assert.deepEqual(written(s.log.at(-1)!), m.shown, "the preview");
      } catch (e) {
        (e as Error).message = `${did.join(", ")}: ${(e as Error).message}`;
        throw e;
      }
    }
  });
}
