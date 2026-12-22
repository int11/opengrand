// 「악보로 보기」 on a piano song (ui/recscore.ts): the Music tab's song row fetches the song through the file channel
// (24 0A as SMF into a temporary USB file, 24 04 read, 24 06 delete) and the full score view opens on the transcription.
// Also 「가져오기」 of a .mid. A fake file channel and a stand-in engine, the real view; the song is synthetic
// (SMF → smfToKso → the piano-style SMF).
import { tick } from "./_dom.ts";
import { closeAll, type Engine, fakeEngine, type Log, top, views, W } from "./_scoreview.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { buildSmf, note, sig, tempo } from "./fixtures/kso_cases.ts";
import { fakeIdb } from "./_idb.ts";

const { ParamStore } = await import("../src/state/store.ts");
const { createContext } = await import("../src/ui/context.ts");
const { createFullViews } = await import("../src/ui/scoreview/index.ts");
const { musicScreen, _resetMusicForTests } = await import("../src/ui/screens/music.ts");
const { _setEngineLoaderForTests } = await import("../src/score/load.ts");
const { _setSaverForTests } = await import("../src/ui/savefile.ts");
const { smfToKso, ksoToSmf } = await import("../src/protocol/kso.ts");
const { FILE_TYPE, FileAccessError } = await import("../src/protocol/fileaccess.ts");
const { idbImportStore, _setImportStoreForTests } = await import("../src/state/importstore.ts");
const i18n = await import("../src/i18n.ts");
type ScoreOpen = import("../src/ui/fullviews.ts").ScoreOpen;

/** Two bars of 3/4 at ♩=90: C5 quarter, D5 E5 eighths, C5 quarter over a dotted-half C3; the damper down in each bar. */
function songSmf(): Uint8Array {
  const ev: [number, ...number[]][] = [tempo(0, 90), sig(0, 3, 4)];
  for (const s of [0, 288]) {
    ev.push(...note(0, s + 2, 86, 72), ...note(0, s + 97, 40, 74), ...note(0, s + 143, 40, 76), ...note(0, s + 190, 86, 72), ...note(1, s, 270, 48));
    ev.push([s + 6, 0xb1, 64, 127], [s + 280, 0xb1, 64, 0]);
  }
  return buildSmf(0, 96, [ev]);
}

afterEach(async () => {
  await closeAll();
  _setSaverForTests(null);
  _setImportStoreForTests(null);
  _resetMusicForTests();
});

function setup(o: { saveFails?: number } = {}) {
  i18n.setLang("en");
  localStorage.clear();
  const store = new ParamStore();
  const usb = new Map<string, Uint8Array>();
  const log: string[] = [];
  const session = { state: "ready", onMidi: () => () => {}, onFrame: () => () => {}, onState: () => () => {}, sendRaw() {}, sendRawMany() {} } as never;
  const shown: string[] = []; // the status line while the file is read
  // the piano's "save as SMF" of song 3 (one empty lead bar, as the piano writes it)
  const pianoSmf = ksoToSmf(smfToKso(songSmf()).kso);
  const files = {
    list: async () => ["SCORE_03.MID"], // a file of that name exists: the temporary one gets another
    async saveSong(n: number, name: string, type?: number) {
      log.push(`save ${n} ${name} ${type}`);
      if (o.saveFails) throw new FileAccessError(o.saveFails);
      usb.set(name, pianoSmf);
      return 0;
    },
    async read(name: string, progress?: (got: number, length: number) => void) {
      log.push(`read ${name}`);
      progress?.(425, 1000);
      shown.push(rec.querySelector("#songs-status")!.textContent!);
      const d = usb.get(name);
      if (!d) throw new FileAccessError(0xe2);
      return d;
    },
    async delete(name: string) {
      log.push(`delete ${name}`);
      usb.delete(name);
      return 0;
    },
  };
  const ctx = createContext(store, { files: () => files as never, session: () => session });
  const log2: Log = { load: [], layout: [], xml: [] };
  const engine: Engine = fakeEngine(log2);
  _setEngineLoaderForTests(async () => engine);
  const saved: { name: string; bytes: Uint8Array }[] = [];
  _setSaverForTests(async (name, bytes) => (saved.push({ name, bytes }), true));
  const opened: ScoreOpen[] = [];
  const real = createFullViews(ctx);
  ctx.views = { openRecord: real.openRecord, openTaps: real.openTaps, openScore: (o) => (opened.push(o), real.openScore(o)) };
  const rec = musicScreen(store, ctx);
  document.body.append(rec);
  return { ctx, rec, usb, log, shown, loaded: log2.xml, saved, pianoSmf, opened };
}

test("a piano song row's 「View as score」 fetches the song and opens it in the score view as a transcription", async () => {
  const s = setup();
  const row = s.rec.querySelector<HTMLElement>('.song-row[data-song="3"]')!;
  row.querySelector<HTMLButtonElement>('[data-act="song-more"]')!.click();
  const btn = s.rec.querySelector<HTMLButtonElement>('.song-row[data-song="3"] [data-act="rec-song-score"]')!;
  assert.equal(btn.textContent, "View as score");
  btn.focus();
  btn.click();
  assert.equal(btn.disabled, true, "busy while the song is fetched");
  assert.equal(s.rec.querySelector("#songs-status")!.textContent, "View as score…");
  await tick(60);
  assert.deepEqual(s.log, [`save 2 SCORE_03_2.MID ${FILE_TYPE.MID}`, "read SCORE_03_2.MID", "delete SCORE_03_2.MID"]);
  assert.deepEqual(s.shown, ["View as score… 42%"], "how far the read is");
  assert.equal(s.usb.size, 0, "the temporary file is gone");
  assert.equal(views(), 1);
  assert.equal(top().querySelector(".fv-tt")!.textContent, "Recorder song 3");
  const o = s.opened[0]!;
  assert.ok(o.kind === "source");
  assert.equal(o.source.rec.notes.length, 10);
  assert.deepEqual(o.source.smf, s.pianoSmf, "「Save MIDI」 is the song as fetched");
  const xml = s.loaded[s.loaded.length - 1]!;
  assert.match(xml, /<beats>3<\/beats><beat-type>4<\/beat-type>/);
  assert.equal((xml.match(/<measure /g) ?? []).length, 2, "two bars: the piano's empty lead bar is not in the score");
  assert.match(xml, /<pedal type="start"/);
  // closed: the tab is as it was, and the button works again
  await closeViews();
  assert.equal(btn.disabled, false);
  assert.equal(document.activeElement, btn, "and the focus is back on it");
  assert.ok(s.rec.isConnected);
});

/** Close the view, the tab stays (closeAll of the helper clears the page too). */
async function closeViews() {
  document.dispatchEvent(new W.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await tick(15);
  assert.equal(views(), 0);
}

test("a failed fetch says why on the song list's status line and opens nothing", async () => {
  const s = setup({ saveFails: 0xe1 });
  const btn = s.rec.querySelector<HTMLButtonElement>('.song-row[data-song="1"] [data-act="rec-song-score"]')!;
  btn.click();
  await tick(20);
  assert.match(s.rec.querySelector("#songs-status")!.textContent!, /^View as score failed: /);
  assert.equal(btn.disabled, false);
  assert.equal(views(), 0);
});

test("「Import」 takes a .mid and shows it as a transcription", async () => {
  const s = setup();
  _setImportStoreForTests(idbImportStore(fakeIdb() as never));
  s.rec.querySelector<HTMLButtonElement>('[data-act="import"]')!.click();
  const input = document.querySelector<HTMLInputElement>("#import-sheet #score-file")!;
  assert.match(input.accept, /\.mid/);
  Object.defineProperty(input, "files", { value: [{ name: "waltz.mid", arrayBuffer: async () => songSmf().slice().buffer }], configurable: true });
  input.dispatchEvent(new W.Event("change"));
  await tick(60);
  assert.equal(s.opened[0]!.kind, "file");
  assert.equal(top().querySelector(".fv-tt")!.textContent, "waltz");
  const xml = s.loaded[s.loaded.length - 1]!;
  assert.match(xml, /<beats>3<\/beats><beat-type>4<\/beat-type>/);
  assert.equal((xml.match(/<measure /g) ?? []).length, 2);
});
