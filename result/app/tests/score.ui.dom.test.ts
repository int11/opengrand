// The score view's library browser (ui/scorelib.ts) and record → score (ui/scorerec.ts) with a stand-in engine:
//  - library: the list from score-library/index.json, search, composer filter, ☆ favorites, recent, opening a piece
//    into the score view; one piece and 150 pieces;
//  - record: tempo / meter from the open score (else ♩=100 4/4), count-in and metronome clicks on channel 10, notes
//    from the piano (fake link) written down as a score and shown, MusicXML / SMF saved as files, discard goes back;
//    the app's own clicks coming back from the piano are not recorded; no recording while the score plays.
import { pianoPair, tapTwice, tick } from "./_dom.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { staffSmf } from "./fixtures/smf2.ts";

const { ParamStore } = await import("../src/state/store.ts");
const { createContext } = await import("../src/ui/context.ts");
const { musicScreen, _resetMusicForTests } = await import("../src/ui/screens/music.ts");
const { _resetScoreForTests } = await import("../src/ui/screens/score.ts");
const { _setEngineLoaderForTests } = await import("../src/score/load.ts");
const { _setSaverForTests } = await import("../src/ui/savefile.ts");
const { FAVORITES_KEY, RECENT_KEY } = await import("../src/score/library.ts");
const { readSmf } = await import("../src/protocol/kso.ts");
const { toHex, encodeFrame, decodeFrame } = await import("../src/protocol/sysex.ts");
const i18n = await import("../src/i18n.ts");
type Engine = import("../src/score/load.ts").ScoreEngine;
const W = window as unknown as { Event: typeof Event };

const SVG = '<svg><g class="system"><g id="m1" class="measure"><g class="staff"><g id="n1" class="note"/></g><g class="staff"/></g>'
  + '<g id="m2" class="measure"><g class="staff"/><g class="staff"/></g></g></svg>';
function fakeEngine(loaded: string[]): Engine {
  return {
    load(xml) {
      loaded.push(xml);
      return {
        pages: [SVG],
        timemap: [
          { tstamp: 0, qstamp: 0, measureOn: "m1", on: ["n1"], tempo: 120 },
          { tstamp: 1000, qstamp: 2, measureOn: "m2", off: ["n1"] },
          { tstamp: 2000, qstamp: 4 },
        ],
        midi: staffSmf([[72, 74], [48]]),
      };
    },
    layout: () => [SVG],
  };
}

const xmlFor = (title: string) => `<score-partwise version="4.0"><work><work-title>${title}</work-title></work><part><measure><attributes><time><beats>2</beats><beat-type>4</beat-type></time></attributes></measure></part></score-partwise>`;
const piece = (id: string, composer: string, title: string, collection = "", number = "", difficulty = 0) =>
  ({ id, composer, title, collection, number, difficulty, file: `score-library/${id}.musicxml`, license: "CC0-1.0", source: "test", attribution: "" });
const THREE = [
  piece("bach-772", "Bach, Johann Sebastian", "Invention No. 1 in C major", "Inventions BWV 772–786", "1", 3),
  piece("bach-773", "Bach, Johann Sebastian", "Invention No. 2 in C minor", "Inventions BWV 772–786", "2", 3),
  { ...piece("lvb-elise", "Beethoven, Ludwig van", "Für Elise", "", "WoO 59", 2), license: "CC-BY-SA-4.0", attribution: "Engraved by A. Person (CC BY-SA 4.0)" },
];
let catalog: unknown[] = THREE;
let fetched: string[] = [];
const realFetch = globalThis.fetch;
beforeEach(() => {
  i18n.setLang("en");
  localStorage.clear();
  catalog = THREE;
  fetched = [];
  globalThis.fetch = (async (u: string) => {
    const url = String(u);
    fetched.push(url);
    if (url.endsWith("score-library/index.json")) return new Response(JSON.stringify({ version: 1, pieces: catalog }));
    const id = /score-library\/(.+)\.musicxml$/.exec(url)?.[1];
    const p = (catalog as { id: string; title: string }[]).find((x) => x.id === id);
    return new Response(xmlFor(p ? p.title : "Two staves"));
  }) as typeof fetch;
});
afterEach(() => {
  globalThis.fetch = realFetch;
  _setEngineLoaderForTests(null);
  _setSaverForTests(null);
  _resetScoreForTests();
  _resetMusicForTests();
  document.body.replaceChildren();
});

/** The fake piano: ACKs the app's commands, records what it sent, and plays the app's channel-10 notes back to it as a
 *  MIDI thru / local echo would (the case where the app's own clicks arrive as incoming MIDI). */
async function setup(o: { sample?: boolean; echo?: boolean } = {}) {
  const p = await pianoPair();
  p.piano.onMessage((m) => {
    p.sent.push(toHex(m));
    const f = decodeFrame(m);
    if (f && f.fn === 0x10) p.piano.send(encodeFrame({ dev: 0, fn: 0x07, group: 4, machine: 0x1e, body: f.body.slice(0, 3) }));
    if (o.echo !== false && !f && (m[0] & 0x0f) === 9) p.piano.send(m);
  });
  const store = new ParamStore();
  store.attach(p.session);
  const ctx = createContext(store, { session: () => p.session });
  p.session.onMidi((m) => ctx.midi.dispatchEvent(new CustomEvent("midi", { detail: m }))); // as main.ts
  const loaded: string[] = [];
  _setEngineLoaderForTests(async () => fakeEngine(loaded));
  const el = musicScreen(store, ctx);
  document.body.append(el);
  el.querySelector<HTMLButtonElement>('.modes button[data-mode="-1"]')!.click();
  await tick(10);
  const q = <T extends Element = HTMLElement>(s: string) => el.querySelector<T>(s)! as T;
  const act = (a: string) => q<HTMLButtonElement>(`[data-act="${a}"]`).click();
  if (o.sample !== false) {
    act("score-sample");
    await tick(30);
  }
  return { ...p, el, q, act, ctx, loaded };
}

const rows = (el: HTMLElement) => [...el.querySelectorAll<HTMLElement>("#score-lib-list .score-lib-item")].map((b) => b.dataset.piece);

test("library: the list with search, composer filter, favorites and recent; a piece opens in the score view", async () => {
  const { el, q, act, loaded } = await setup({ sample: false });
  assert.ok(q("#score-lib").hidden);
  act("score-library");
  assert.ok(!q("#score-lib").hidden);
  assert.ok(q('[data-act="score-library"]').classList.contains("on"));
  await tick(20);
  assert.ok(fetched.some((u) => u.endsWith("score-library/index.json")));
  assert.deepEqual(rows(el), ["bach-772", "bach-773", "lvb-elise"], "sorted by composer, collection, number");
  assert.equal(q("#score-lib-count").textContent, "3 pieces");
  assert.equal(q('[data-piece="bach-772"] .score-lib-sub').textContent, "Bach, Johann Sebastian · Inventions BWV 772–786 1 · Level 3");
  assert.equal(q('[data-piece="lvb-elise"] .score-lib-sub').textContent, "Beethoven, Ludwig van · WoO 59 · Level 2 · CC BY-SA 4.0", "a license that asks for credit is named");
  // search: accents and case ignored
  const search = q<HTMLInputElement>("#score-lib-q");
  search.value = "fur elise";
  search.dispatchEvent(new W.Event("input"));
  assert.deepEqual(rows(el), ["lvb-elise"]);
  assert.equal(q("#score-lib-count").textContent, "1 piece");
  search.value = "mozart";
  search.dispatchEvent(new W.Event("input"));
  assert.equal(rows(el).length, 0);
  assert.equal(q("#score-lib-list").textContent, "No piece matches.");
  search.value = "";
  search.dispatchEvent(new W.Event("input"));
  // composer filter (two composers: shown); collections of that composer
  const comp = q<HTMLSelectElement>("#score-lib-composer");
  assert.ok(!comp.hidden);
  assert.deepEqual([...comp.options].map((o) => o.textContent), ["All composers", "Bach, Johann Sebastian (2)", "Beethoven, Ludwig van (1)"]);
  comp.value = "Beethoven, Ludwig van";
  comp.dispatchEvent(new W.Event("change"));
  assert.deepEqual(rows(el), ["lvb-elise"]);
  assert.ok(q("#score-lib-collection").hidden, "no collection to choose for this composer");
  comp.value = "";
  comp.dispatchEvent(new W.Event("change"));
  // favorites
  const tab = (id: string) => q<HTMLButtonElement>(`#score-lib-tabs [data-tab="${id}"]`).click();
  tab("fav");
  assert.equal(q("#score-lib-list").textContent, "No favorites yet. Tap ☆ next to a piece.");
  tab("all");
  q<HTMLButtonElement>('[data-fav="lvb-elise"]').click();
  assert.equal(q('[data-fav="lvb-elise"]').getAttribute("aria-pressed"), "true");
  assert.equal(q('[data-fav="lvb-elise"]').textContent, "★");
  assert.deepEqual(JSON.parse(localStorage.getItem(FAVORITES_KEY)!), ["lvb-elise"]);
  tab("fav");
  assert.deepEqual(rows(el), ["lvb-elise"]);
  // recent: empty, then the opened piece
  tab("recent");
  assert.equal(q("#score-lib-list").textContent, "No pieces opened yet.");
  tab("all");
  q<HTMLButtonElement>('[data-piece="bach-773"]').click();
  await tick(30);
  assert.ok(fetched.some((u) => u.endsWith("score-library/bach-773.musicxml")), "the piece's file");
  assert.ok(q("#score-lib").hidden, "the browser closes");
  assert.ok(!q('[data-act="score-library"]').classList.contains("on"));
  assert.equal(q("#score-title").textContent, "Invention No. 2 in C minor");
  assert.ok(!q("#score-view").hidden && q("#score-pages").querySelector("svg"), "drawn");
  assert.match(loaded[loaded.length - 1], /Invention No\. 2/);
  assert.equal(q("#score-attrib").textContent, "");
  assert.deepEqual(JSON.parse(localStorage.getItem(RECENT_KEY)!), ["bach-773"]);
  // a second piece: to the front of recent; its attribution is shown with the score
  act("score-library");
  q<HTMLButtonElement>('[data-piece="lvb-elise"]').click();
  await tick(30);
  assert.equal(q("#score-title").textContent, "Für Elise");
  assert.equal(q("#score-attrib").textContent, "Engraved by A. Person (CC BY-SA 4.0)");
  act("score-library");
  tab("recent");
  assert.deepEqual(rows(el), ["lvb-elise", "bach-773"]);
  assert.ok(q('[data-piece="lvb-elise"]').classList.contains("on"), "the piece shown is marked");
  // the open-file path is still there and the sample still opens
  assert.ok(q('input#score-file[type="file"]'));
  act("score-sample");
  await tick(30);
  assert.equal(q("#score-title").textContent, "Two staves");
  assert.equal(q("#score-attrib").textContent, "");
});

test("library: one piece shows no filters; 150 pieces list in a scrolling box with the composer filter", async () => {
  catalog = [piece("og-minuet-g", "Petzold, Christian", "Minuet in G major, BWV Anh. 114", "Notebook for Anna Magdalena Bach", "Anh. 114", 1)];
  const a = await setup({ sample: false });
  a.act("score-library");
  await tick(20);
  assert.deepEqual(rows(a.el), ["og-minuet-g"]);
  assert.equal(a.q("#score-lib-count").textContent, "1 piece");
  assert.ok(a.q(".score-lib-filters").hidden, "nothing to choose");
  assert.equal(a.q('[data-piece="og-minuet-g"] .score-lib-sub').textContent, "Petzold, Christian · Notebook for Anna Magdalena Bach Anh. 114 · Level 1");
  a.el.remove();
  _resetMusicForTests();
  catalog = Array.from({ length: 150 }, (_, i) => piece(`p${i}`, `Composer ${String.fromCharCode(65 + (i % 12))}`, `Piece ${i + 1}`, `Book ${i % 5}`, String(i + 1)));
  const b = await setup({ sample: false });
  b.act("score-library");
  await tick(20);
  assert.equal(rows(b.el).length, 150);
  assert.equal(b.q("#score-lib-count").textContent, "150 pieces");
  assert.ok(b.q("#score-lib-list").classList.contains("score-lib-list"), "the scrolling box (styles.css)");
  const comp = b.q<HTMLSelectElement>("#score-lib-composer");
  assert.equal(comp.options.length, 13);
  comp.value = "Composer A";
  comp.dispatchEvent(new W.Event("change"));
  assert.equal(rows(b.el).length, 13);
  const col = b.q<HTMLSelectElement>("#score-lib-collection");
  assert.ok(!col.hidden);
  col.value = col.options[1].value;
  col.dispatchEvent(new W.Event("change"));
  assert.ok(rows(b.el).length > 0 && rows(b.el).length < 13);
  assert.match(b.q("#score-lib-count").textContent!, /^\d+ pieces?$/);
});

test("record: tempo and meter from the score, count-in and metronome clicks, notes written down and shown; clicks are not recorded; save and discard", async () => {
  const saved: { name: string; bytes: Uint8Array; mime: string }[] = [];
  _setSaverForTests(async (name, bytes, mime) => { saved.push({ name, bytes, mime }); return true; });
  const { q, act, piano, sent, loaded } = await setup();
  assert.ok(q("#score-rec").hidden);
  act("score-record");
  assert.ok(!q("#score-rec").hidden);
  assert.equal(q<HTMLInputElement>("#score-rec-bpm").value, "120", "the score's tempo");
  assert.equal(q<HTMLSelectElement>("#score-rec-meter").value, "2/4", "the score's meter");
  assert.equal(q('[data-act="score-rec-metronome"]').getAttribute("aria-pressed"), "true", "metronome on by default");
  assert.equal(q('[data-act="score-rec-countin"]').getAttribute("aria-pressed"), "true", "count-in on by default");
  // ♩=240 in 2/4: a beat is 250 ms, the count-in bar 500 ms
  q<HTMLInputElement>("#score-rec-bpm").value = "240";
  const k = sent.length;
  act("score-rec-start");
  assert.ok(q('[data-act="score-rec-start"]').hidden && !q('[data-act="score-rec-stop"]').hidden);
  assert.ok(q<HTMLButtonElement>('[data-act="score-play"]').disabled, "the score does not play while recording");
  assert.ok(q<HTMLButtonElement>('[data-act="score-library"]').disabled && q<HTMLButtonElement>('[data-act="score-open"]').disabled);
  await tick(10);
  assert.equal(q("#score-rec-live").textContent, "Count-in…");
  // C4 E4 G4 C5 as quarters (250 ms) from bar 1 (500 ms), each held 200 ms; the damper down over the last two.
  // Times against the start, not one wait after another (timers run late; late waits would add up)
  const t0 = performance.now() - 10;
  const until = async (ms: number) => { while (performance.now() - t0 < ms) await tick(2); };
  const play = async (key: number, at: number) => {
    await until(at);
    piano.send(Uint8Array.of(0x90, key, 80));
    await until(at + 200);
    piano.send(Uint8Array.of(0x80, key, 0));
  };
  await play(60, 500);
  await play(64, 750);
  piano.send(Uint8Array.of(0xb0, 64, 127));
  await play(67, 1000);
  await play(72, 1250);
  piano.send(Uint8Array.of(0xb0, 64, 0));
  await until(1520);
  assert.match(q("#score-rec-live").textContent!, /^Recording · 0:01 · 4 notes$/);
  const clicks = sent.slice(k).filter((m) => /^[89]9 /.test(m));
  assert.deepEqual(clicks.filter((m) => m.startsWith("99")).slice(0, 3), ["99 4B 64", "99 4B 64", "99 22 64"], "two count-in claves, then the metronome's accent");
  assert.ok(clicks.includes("99 21 64"), "the metronome's second beat");
  act("score-rec-stop");
  await tick(30);
  assert.ok(!q<HTMLButtonElement>('[data-act="score-play"]').disabled);
  assert.ok(!q<HTMLButtonElement>('[data-act="score-library"]').disabled);
  // the transcription is shown in the score view
  assert.ok(q("#score-rec").hidden);
  assert.ok(!q("#score-rec-result").hidden);
  assert.match(q("#score-rec-sum").textContent!, /^4 notes · ♩=240 · 2\/4 · C major$/);
  assert.match(q("#score-title").textContent!, /^Recording \d{4}-\d\d-\d\d \d\d:\d\d$/);
  const xml = loaded[loaded.length - 1];
  assert.match(xml, /<score-partwise/);
  assert.match(xml, /<beats>2<\/beats><beat-type>4<\/beat-type>/);
  // struck notes (a value tied on from a previous one is the same key held)
  const pitches = [...xml.matchAll(/<note>(?:(?!<\/note>).)*?<step>([A-G])<\/step>(?:<alter>-?\d<\/alter>)?<octave>(\d)<\/octave>((?:(?!<\/note>).)*)<\/note>/g)]
    .filter((m) => !m[0].includes('<tie type="stop"/>')).map((m) => m[1] + m[2]);
  assert.deepEqual(pitches, ["C4", "E4", "G4", "C5"], "the four notes only - no click (A1, A#1, D#5) recorded");
  assert.match(xml, /<pedal type="start"/);
  // save: MusicXML and SMF as files
  act("score-rec-save-xml");
  await tick(5);
  act("score-rec-save-mid");
  await tick(5);
  assert.equal(saved.length, 2);
  assert.match(saved[0].name, /^Recording \d{4}-\d\d-\d\d \d\d \d\d\.musicxml$/, "no ':' in the file name");
  assert.equal(saved[0].mime, "application/vnd.recordare.musicxml+xml");
  assert.equal(new TextDecoder().decode(saved[0].bytes), xml);
  assert.match(saved[1].name, /\.mid$/);
  assert.equal(saved[1].mime, "audio/midi");
  const smf = readSmf(saved[1].bytes);
  const ons = smf.events.filter((e) => (e.status & 0xf0) === 0x90 && e.d2 > 0);
  assert.deepEqual(ons.map((e) => e.d1), [60, 64, 67, 72]);
  assert.ok(ons.every((e) => (e.status & 0x0f) === 0), "channel 1 only - nothing of channel 10");
  assert.ok(smf.events.some((e) => e.status === 0xb0 && e.d1 === 64 && e.d2 === 127), "the damper pedal is kept");
  assert.match(q("#score-rec-msg").textContent!, /^Saved Recording .*\.mid\.$/);
  // discard (two taps): back to the score that was open before
  tapTwice(q('[data-act="score-rec-discard"]'));
  await tick(30);
  assert.ok(q("#score-rec-result").hidden);
  assert.equal(q("#score-title").textContent, "Two staves");
});

test("record: no score open = ♩=100 4/4; not while the score plays; nothing played = nothing shown; leaving the view finishes the recording", async () => {
  const a = await setup({ sample: false });
  a.act("score-record");
  assert.equal(a.q<HTMLInputElement>("#score-rec-bpm").value, "100");
  assert.equal(a.q<HTMLSelectElement>("#score-rec-meter").value, "4/4");
  // nothing played, no clicks
  a.act("score-rec-metronome");
  a.act("score-rec-countin");
  assert.equal(JSON.parse(localStorage.getItem("ca79ng.scoreRec")!).metronome, false);
  const k = a.sent.length;
  a.act("score-rec-start");
  await tick(300);
  a.act("score-rec-stop");
  await tick(10);
  assert.equal(a.sent.slice(k).filter((m) => /^[89]9 /.test(m)).length, 0, "no clicks when both are off");
  assert.equal(a.q("#score-rec-live").textContent, "Nothing was recorded.");
  assert.ok(a.q("#score-rec-result").hidden);
  a.el.remove();
  _resetMusicForTests();
  _resetScoreForTests();
  // the score plays: no recording; recording: no playing
  const b = await setup();
  b.act("score-play");
  await tick(10);
  assert.ok(b.q<HTMLButtonElement>('[data-act="score-record"]').disabled, "Record off while the score plays");
  b.act("score-stop");
  assert.ok(!b.q<HTMLButtonElement>('[data-act="score-record"]').disabled);
  b.act("score-record");
  b.act("score-rec-start");
  b.act("score-play");
  await tick(10);
  assert.equal(b.q('[data-act="score-play"]').getAttribute("aria-label"), "Play", "did not start");
  // without a count-in, bar 1 starts at the first note
  b.piano.send(Uint8Array.of(0x90, 67, 90));
  await tick(120);
  b.piano.send(Uint8Array.of(0x80, 67, 0));
  await tick(10);
  // leaving the view (another mode) writes the recording down
  b.el.querySelector<HTMLButtonElement>('.modes button:not([data-mode="-1"])')!.click();
  await tick(30);
  assert.ok(!b.q("#score-rec-result").hidden, "finished, not lost");
  const xml = b.loaded[b.loaded.length - 1];
  assert.match(xml, /<step>G<\/step><octave>4<\/octave>/);
  assert.doesNotMatch(xml, /<measure number="2"/, "the note is in bar 1: no empty bar before it");
});
