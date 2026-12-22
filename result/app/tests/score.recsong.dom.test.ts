// 「악보로 보기」 on a piano song (ui/recscore.ts): the Recorder tab's song row fetches the song through the file channel
// (24 0A as SMF into a temporary USB file, 24 04 read, 24 06 delete), and the Music tab opens on 「악보」 with the
// transcription and its result line (save MusicXML / save MIDI / discard). Also 「파일 열기」 of a .mid in the score view.
// A fake file channel and a stand-in engine; the song is synthetic (SMF → smfToKso → the piano-style SMF).
import { tapTwice, tick } from "./_dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { buildSmf, note, sig, tempo } from "./fixtures/kso_cases.ts";
import { staffSmf } from "./fixtures/smf2.ts";

const { ParamStore } = await import("../src/state/store.ts");
const { createContext } = await import("../src/ui/context.ts");
const { musicScreen, _resetMusicForTests } = await import("../src/ui/screens/music.ts");
const { _resetScoreForTests } = await import("../src/ui/screens/score.ts");
/** The piano songs and the USB files are part of the Music tab. */
const recorderScreen = (ctx: Parameters<typeof musicScreen>[1] & object) => musicScreen(ctx.store, ctx);
const { _setEngineLoaderForTests } = await import("../src/score/load.ts");
const { _setSaverForTests } = await import("../src/ui/savefile.ts");
const { smfToKso, ksoToSmf } = await import("../src/protocol/kso.ts");
const { FILE_TYPE, FileAccessError } = await import("../src/protocol/fileaccess.ts");
const i18n = await import("../src/i18n.ts");
type Engine = import("../src/score/load.ts").ScoreEngine;
const W = window as unknown as { Event: typeof Event };

const SVG = '<svg><g class="system"><g id="m1" class="measure"><g class="staff"/><g class="staff"/></g></g></svg>';
function fakeEngine(loaded: string[]): Engine {
  return {
    load(xml) {
      loaded.push(xml);
      return { pages: [SVG], timemap: [{ tstamp: 0, qstamp: 0, measureOn: "m1", tempo: 120 }, { tstamp: 2000, qstamp: 4 }], midi: staffSmf([[72], [48]]) };
    },
    layout: () => [SVG],
  };
}

/** Two bars of 3/4 at ♩=90: C5 quarter, D5 E5 eighths, C5 quarter over a dotted-half C3; the damper down in each bar. */
function songSmf(): Uint8Array {
  const ev: [number, ...number[]][] = [tempo(0, 90), sig(0, 3, 4)];
  for (const s of [0, 288]) {
    ev.push(...note(0, s + 2, 86, 72), ...note(0, s + 97, 40, 74), ...note(0, s + 143, 40, 76), ...note(0, s + 190, 86, 72), ...note(1, s, 270, 48));
    ev.push([s + 6, 0xb1, 64, 127], [s + 280, 0xb1, 64, 0]);
  }
  return buildSmf(0, 96, [ev]);
}

afterEach(() => {
  _setEngineLoaderForTests(null);
  _setSaverForTests(null);
  _resetScoreForTests();
  _resetMusicForTests();
  document.body.replaceChildren();
});

function setup(o: { saveFails?: number } = {}) {
  i18n.setLang("en");
  localStorage.clear();
  const store = new ParamStore();
  const usb = new Map<string, Uint8Array>();
  const log: string[] = [];
  const shown: string[] = []; // the status line while the file is read
  // the piano's "save as SMF" of song 3 (one empty lead bar, as the piano writes it)
  const pianoSmf = ksoToSmf(smfToKso(songSmf()).kso);
  const files = {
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
  const ctx = createContext(store, { files: () => files as never });
  ctx.usbFiles = ["SCORE_03.MID"]; // a file of that name exists: the temporary one gets another
  const loaded: string[] = [];
  _setEngineLoaderForTests(async () => fakeEngine(loaded));
  const saved: { name: string; bytes: Uint8Array }[] = [];
  _setSaverForTests(async (name, bytes) => (saved.push({ name, bytes }), true));
  let music: HTMLElement | null = null;
  ctx.showTab = (id) => {
    assert.equal(id, "music");
    music = musicScreen(store, ctx);
    document.body.replaceChildren(music);
  };
  const rec = recorderScreen(ctx);
  document.body.append(rec);
  return { ctx, rec, usb, log, shown, loaded, saved, pianoSmf, music: () => music! };
}

test("a piano song row's 「View as score」 fetches the song and opens it in the score view as a transcription", async () => {
  const s = setup();
  const row = s.rec.querySelector<HTMLElement>('.song-row[data-song="3"]')!;
  row.querySelector<HTMLButtonElement>('[data-act="song-more"]')!.click();
  const btn = s.rec.querySelector<HTMLButtonElement>('.song-row[data-song="3"] [data-act="rec-song-score"]')!;
  assert.equal(btn.textContent, "View as score");
  btn.click();
  assert.equal(btn.disabled, true, "busy while the song is fetched");
  assert.equal(s.rec.querySelector("#songs-status")!.textContent, "View as score…");
  await tick(40);
  assert.deepEqual(s.log, [`save 2 SCORE_03_2.MID ${FILE_TYPE.MID}`, "read SCORE_03_2.MID", "delete SCORE_03_2.MID"]);
  assert.deepEqual(s.shown, ["View as score… 42%"], "how far the read is");
  assert.equal(s.usb.size, 0, "the temporary file is gone");
  const el = s.music();
  assert.ok(el, "the Music tab is shown");
  await tick(40);
  const q = <T extends HTMLElement = HTMLElement>(sel: string) => el.querySelector<T>(sel)!;
  assert.ok(q('.modes button[data-mode="-1"]').classList.contains("on"), "on 「Sheet music」");
  assert.ok(!q("#score").hidden);
  assert.ok(!q("#score-rec-result").hidden);
  assert.equal(q("#score-rec-result b").textContent, "Transcribed score");
  assert.equal(q("#score-rec-sum").textContent, "10 notes · ♩=90 · 3/4 · C major");
  assert.equal(q("#score-title").textContent, "Recorder song 3");
  const xml = s.loaded[s.loaded.length - 1];
  assert.match(xml, /<beats>3<\/beats><beat-type>4<\/beat-type>/);
  assert.equal((xml.match(/<measure /g) ?? []).length, 2, "two bars: the piano's empty lead bar is not in the score");
  assert.match(xml, /<pedal type="start"/);
  // save MIDI = the song's SMF as fetched; MusicXML = what is shown
  q<HTMLButtonElement>('[data-act="score-rec-save-mid"]').click();
  q<HTMLButtonElement>('[data-act="score-rec-save-xml"]').click();
  await tick(5);
  assert.deepEqual(s.saved.map((f) => f.name), ["Recorder song 3.mid", "Recorder song 3.musicxml"]);
  assert.deepEqual(s.saved[0].bytes, s.pianoSmf);
  // discard: back to nothing open
  tapTwice(q('[data-act="score-rec-discard"]'));
  await tick(20);
  assert.ok(q("#score-rec-result").hidden);
  assert.ok(!q("#score-empty").hidden);
});

test("a failed fetch says why on the song list's status line and stays on the Recorder tab", async () => {
  const s = setup({ saveFails: 0xe1 });
  const btn = s.rec.querySelector<HTMLButtonElement>('.song-row[data-song="1"] [data-act="rec-song-score"]')!;
  btn.click();
  await tick(20);
  assert.match(s.rec.querySelector("#songs-status")!.textContent!, /^View as score failed: /);
  assert.equal(btn.disabled, false);
  assert.equal(s.music(), null);
});

test("「Open file」 takes a .mid and shows it as a transcription", async () => {
  const s = setup();
  s.ctx.showTab!("music");
  const el = s.music();
  el.querySelector<HTMLButtonElement>('.modes button[data-mode="-1"]')!.click();
  await tick(10);
  const input = el.querySelector<HTMLInputElement>("#score-file")!;
  assert.match(input.accept, /\.mid/);
  const file = (name: string, b: Uint8Array) => ({ name, arrayBuffer: async () => b.slice().buffer });
  Object.defineProperty(input, "files", { value: [file("waltz.mid", songSmf())], configurable: true });
  input.dispatchEvent(new W.Event("change"));
  await tick(60);
  assert.ok(!el.querySelector<HTMLElement>("#score-rec-result")!.hidden);
  assert.equal(el.querySelector("#score-title")!.textContent, "waltz");
  assert.equal(el.querySelector("#score-rec-sum")!.textContent, "10 notes · ♩=90 · 3/4 · C major");
  // not a MIDI file: said, nothing shown
  Object.defineProperty(input, "files", { value: [file("x.mid", Uint8Array.of(1, 2, 3))], configurable: true });
  input.dispatchEvent(new W.Event("change"));
  await tick(20);
  assert.equal(el.querySelector("#score-status")!.textContent, "This MIDI file could not be read.");
});
