// The Music tab where there is a full score view (ctx.views): sheet music, this app's recordings, the one search, the one
// record button, and what changes in the views coming back into the lists. The real views on a stand-in engine; the
// recordings are a small in-memory store.
import { byText, tapTwice, tick } from "./_dom.ts";
import { closeAll, setup, top, views, W, xmlOf } from "./_scoreview.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { staffSmf } from "./fixtures/smf2.ts";

(globalThis as unknown as Record<string, unknown>).MutationObserver ??= (window as unknown as { MutationObserver: unknown }).MutationObserver;
const { musicScreen, _resetMusicForTests } = await import("../src/ui/screens/music.ts");
const { _resetMusicScoresForTests } = await import("../src/ui/musicscores.ts");
const { notesPath } = await import("../src/ui/musicrecs.ts");
const { FAVORITES_KEY, RECENT_KEY } = await import("../src/score/library.ts");
const { setRecordingStore } = await import("../src/state/recordings.ts");
const { _setSaverForTests } = await import("../src/ui/savefile.ts");
const { createScope, inScope } = await import("../src/ui/scope.ts");
const i18n = await import("../src/i18n.ts");
type RecordingData = import("../src/state/recordings.ts").RecordingData;
type RecordingStore = import("../src/state/recordings.ts").RecordingStore;

const piece = (id: string, composer: string, title: string, collection = "", number = "", difficulty = 0) =>
  ({ id, composer, title, collection, number, difficulty, file: `score-library/${id}.musicxml`, license: "CC0-1.0", source: "test", attribution: "" });
const THREE = [
  piece("bach-772", "Bach, Johann Sebastian", "Invention No. 1 in C major", "Inventions BWV 772–786", "1", 3),
  piece("bach-773", "Bach, Johann Sebastian", "Invention No. 2 in C minor", "Inventions BWV 772–786", "2", 3),
  { ...piece("lvb-elise", "Beethoven, Ludwig van", "Für Elise", "", "WoO 59", 2), license: "CC-BY-SA-4.0", attribution: "Engraved by A. Person (CC BY-SA 4.0)" },
];
let catalog: unknown[] = THREE;
let broken = false;
const realFetch = globalThis.fetch;
beforeEach(() => {
  i18n.setLang("en");
  localStorage.clear();
  catalog = THREE;
  broken = false;
  globalThis.fetch = (async (u: string) => {
    const url = String(u);
    if (broken) throw new Error("no file");
    if (url.endsWith("score-library/index.json")) return new Response(JSON.stringify({ version: 1, pieces: catalog }));
    const id = /score-library\/(.+)\.musicxml$/.exec(url)?.[1];
    return new Response(xmlOf((catalog as { id: string; title: string }[]).find((x) => x.id === id)?.title));
  }) as typeof fetch;
});
afterEach(async () => {
  await closeAll();
  globalThis.fetch = realFetch;
  setRecordingStore(null);
  _setSaverForTests(null);
  _resetMusicForTests();
  _resetMusicScoresForTests();
});

const recording = (id: string, title: string, created: number, key = "C major"): RecordingData =>
  ({ info: { id, title, created, bars: 3, key, bpm: 120, notes: 3, durationMs: 65_000 }, xml: xmlOf(title), smf: staffSmf([[72, 74], [48]]) });
function memory(...all: RecordingData[]): RecordingStore & { all: RecordingData[] } {
  const subs = new Set<() => void>();
  const tell = () => subs.forEach((f) => f());
  return {
    all,
    list: async () => all.map((r) => ({ ...r.info })).sort((a, b) => b.created - a.created),
    get: async (id) => all.find((r) => r.info.id === id) ?? null,
    add: async (r) => {
      const info = { ...r.info, id: `r${all.length + 1}` };
      all.push({ ...r, info });
      tell();
      return info;
    },
    rename: async (id, title) => {
      all.find((r) => r.info.id === id)!.info.title = title;
      tell();
    },
    remove: async (id) => {
      all.splice(all.findIndex((r) => r.info.id === id), 1);
      tell();
    },
    onChange: (f) => (subs.add(f), () => void subs.delete(f)),
  };
}

async function music(o: Parameters<typeof setup>[0] = {}) {
  const s = await setup(o);
  const scope = createScope();
  const el = inScope(scope, () => musicScreen(s.ctx.store, s.ctx));
  document.querySelector("main")!.append(el);
  await tick(15);
  const q = <T extends Element = HTMLElement>(sel: string) => el.querySelector<T>(sel)! as T;
  const press = (sel: string) => q<HTMLButtonElement>(sel).click();
  const view = (v: string) => press(`.mu-chips [data-view="${v}"]`);
  const pieces = () => [...el.querySelectorAll<HTMLElement>("#scores-list .mu-row")].map((r) => r.dataset.piece);
  const shown = () => [...el.querySelectorAll<HTMLElement>(".mu-group")].filter((g) => !g.hidden).map((g) => g.dataset.group);
  const search = async (text: string) => {
    q<HTMLInputElement>("#music-q").value = text;
    q("#music-q").dispatchEvent(new W.Event("input"));
    await tick(100);
  };
  const choose = (sel: string, value: string) => {
    q<HTMLSelectElement>(sel).value = value;
    q(sel).dispatchEvent(new W.Event("change"));
  };
  const back = async () => {
    document.dispatchEvent(new W.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await tick(20);
  };
  return { ...s, el, scope, q, press, view, pieces, shown, search, choose, back };
}

test("Korean: composers in the order of their Korean names, found with and without spaces, narrowed by level", async () => {
  i18n.setLang("ko");
  catalog = [
    { ...THREE[0], titleKo: "인벤션 1번", composerKo: "바흐", seconds: 95 },
    { ...THREE[2], titleKo: "엘리제를 위하여", composerKo: "베토벤" },
    { ...piece("mozart", "Mozart, Wolfgang Amadeus", "Sonata", "Sonatas", "1", 4), composerKo: "모차르트" },
  ];
  const m = await music();
  assert.deepEqual(m.pieces(), ["mozart", "bach-772", "lvb-elise"], "ㅁ before ㅂ");
  assert.match(m.q('[data-piece="bach-772"] .mu-sub').textContent!, /바흐.* · 1:35$/);
  assert.equal(m.q('[data-fav="lvb-elise"]').getAttribute("aria-label")!.split(": ")[1], "엘리제를 위하여");
  for (const [q, id] of [["엘리제", "lvb-elise"], ["엘리제를위하여", "lvb-elise"], ["베토벤 엘리제", "lvb-elise"], ["모차르트", "mozart"]]) {
    await m.search(q);
    assert.deepEqual(m.pieces(), [id], q);
  }
  await m.search("");
  m.view("scores");
  assert.deepEqual([...m.q("#scores-composer").querySelectorAll("option")].slice(1).map((o) => o.textContent), ["모차르트 (1)", "바흐 (1)", "베토벤 (1)"]);
  assert.deepEqual([...m.q("#scores-collection").querySelectorAll("optgroup")].map((o) => o.label), ["모차르트", "바흐"]);
  m.choose("#scores-level", "3");
  assert.deepEqual(m.pieces(), ["bach-772"]);
  m.choose("#scores-level", "");
  assert.equal(m.pieces().length, 3);
});

test("Everything: the last pieces, the favorites, then well-known easy ones; two pieces of one name show their numbers; collection, number and credit are with the score", async () => {
  catalog = [
    ...Array.from({ length: 12 }, (_, i) => piece(`a${i}`, "Anonymous", `Exercise ${i}`, "Exercises", String(i), 1)),
    piece("h1", "Handel", "Menuet", "Aylesford Pieces", "9", 2), piece("h2", "Handel", "Menuet", "Aylesford Pieces", "14", 2),
    { ...piece("mutopia-beethoven-woo59", "Beethoven", "Für Elise", "Bagatelles", "WoO 59", 3), license: "CC-BY-SA-4.0", attribution: "Engraved by A. Person (CC BY-SA 4.0)" },
    piece("og-minuet-g", "Petzold", "Minuet", "", "", 1),
  ];
  localStorage.setItem("ca79ng.scoreRecent", JSON.stringify(["a7"]));
  localStorage.setItem("ca79ng.scoreFavorites", JSON.stringify(["h2", "og-minuet-g"]));
  const m = await music();
  assert.deepEqual(m.pieces(), ["a7", "h2", "og-minuet-g", "mutopia-beethoven-woo59", "a0", "a1", "a2", "a3"]);
  assert.equal(m.q('[data-piece="h2"] .mu-sub').textContent, "Handel · 14 · Level 2");
  m.q<HTMLButtonElement>('[data-piece="mutopia-beethoven-woo59"] .mu-open').click();
  await tick(60);
  const end = document.querySelector(".fv")!.textContent!;
  assert.match(end, /Bagatelles · WoO 59/);
  assert.match(end, /Engraved by A\. Person \(CC BY-SA 4\.0\)/);
});

test("the library: order, one line per piece with composer, level and time, filters by composer and collection, favorites", async () => {
  const m = await music();
  assert.deepEqual(m.pieces(), ["bach-772", "bach-773", "lvb-elise"], "sorted by composer, collection, number");
  assert.ok(m.q(".mu-filters").hidden, "no filters in Everything");
  m.view("scores");
  assert.deepEqual(m.shown(), ["scores"]);
  assert.equal(m.q('[data-piece="bach-772"] .mu-sub').textContent, "Bach, Johann Sebastian · Level 3");
  assert.equal(m.q('[data-piece="lvb-elise"] .mu-sub').textContent, "Beethoven, Ludwig van · Level 2", "number and license are with the score");
  assert.equal(m.q('[data-piece="lvb-elise"] img').getAttribute("src"), "score-library/incipits/lvb-elise.svg");
  assert.equal(m.q('[data-piece="lvb-elise"] img').getAttribute("loading"), "lazy");
  // a piece without a picture: the row stays, no broken image
  m.q('[data-piece="lvb-elise"] img').dispatchEvent(new W.Event("error"));
  assert.equal(m.q('[data-piece="lvb-elise"] .mu-inc img'), null);
  // composer and collection
  assert.deepEqual([...m.q<HTMLSelectElement>("#scores-composer").options].map((o) => o.textContent), ["All composers", "Bach, Johann Sebastian (2)", "Beethoven, Ludwig van (1)"]);
  m.choose("#scores-composer", "Beethoven, Ludwig van");
  assert.deepEqual(m.pieces(), ["lvb-elise"]);
  assert.ok(m.q("#scores-collection").hidden, "no collection to choose for this composer");
  m.choose("#scores-composer", "");
  assert.ok(!m.q("#scores-collection").hidden);
  m.choose("#scores-collection", "Inventions BWV 772–786");
  assert.deepEqual(m.pieces(), ["bach-772", "bach-773"]);
  m.choose("#scores-collection", "");
  // favorites
  m.press('[data-act="scores-fav"]');
  assert.equal(m.q("#scores-status").textContent, "No favorites yet. Tap ☆ next to a piece.");
  m.press('[data-act="scores-fav"]');
  m.press('[data-fav="lvb-elise"]');
  assert.equal(m.q('[data-fav="lvb-elise"]').getAttribute("aria-pressed"), "true");
  assert.equal(m.q('[data-fav="lvb-elise"]').textContent, "★");
  assert.deepEqual(JSON.parse(localStorage.getItem(FAVORITES_KEY)!), ["lvb-elise"]);
  m.press('[data-act="scores-fav"]');
  assert.deepEqual(m.pieces(), ["lvb-elise"]);
});

test("one piece has nothing to filter by; of 150 pieces Everything shows a few and the way to all of them", async () => {
  catalog = [piece("og-minuet-g", "Petzold, Christian", "Minuet in G major", "Notebook for Anna Magdalena Bach", "Anh. 114", 1)];
  const a = await music();
  a.view("scores");
  assert.deepEqual(a.pieces(), ["og-minuet-g"]);
  assert.ok(a.q("#scores-composer").hidden && a.q("#scores-collection").hidden);
  a.el.remove();
  _resetMusicScoresForTests();
  catalog = Array.from({ length: 150 }, (_, i) => piece(`p${i}`, `Composer ${String.fromCharCode(65 + (i % 12))}`, `Piece ${i + 1}`, `Book ${i % 5}`, String(i + 1)));
  const b = await music();
  assert.equal(b.pieces().length, 8);
  assert.equal(b.q('[data-act="scores-all"]').textContent, "All 150 pieces of sheet music");
  b.press('[data-act="scores-all"]');
  assert.equal(b.el.dataset.view, "scores");
  assert.equal(b.pieces().length, 150);
  b.choose("#scores-composer", "Composer A");
  assert.equal(b.pieces().length, 13);
  const col = b.q<HTMLSelectElement>("#scores-collection");
  b.choose("#scores-collection", col.options[1]!.value);
  assert.ok(b.pieces().length > 0 && b.pieces().length < 13);
});

test("a library that cannot be read says so and can be tried again", async () => {
  broken = true;
  const m = await music();
  assert.match(m.q("#scores-status").textContent!, /^The library could not be loaded\./);
  broken = false;
  m.press('[data-act="scores-retry"]');
  await tick(15);
  assert.equal(m.pieces().length, 3);
  assert.ok(m.q("#scores-status").hidden);
});

test("a piece opens full screen; back in the tab the card, the star and the rows follow what changed there", async () => {
  const m = await music();
  assert.ok(m.q(".mu-last").hidden, "nothing played yet: no card");
  m.press('[data-piece="bach-773"] [data-act="score-open"]');
  await tick(40);
  assert.equal(top().querySelector(".fv-tt")!.textContent, "Invention No. 2 in C minor");
  localStorage.setItem(FAVORITES_KEY, JSON.stringify(["bach-773"])); // what the view's own star writes
  await m.back();
  assert.equal(views(), 0);
  assert.deepEqual(JSON.parse(localStorage.getItem(RECENT_KEY)!), ["bach-773"]);
  assert.ok(!m.q(".mu-last").hidden);
  assert.equal(m.q(".mu-cap-name").textContent, "Invention No. 2 in C minor");
  assert.equal(m.pieces()[0], "bach-773", "the one played last is first in Everything");
  assert.equal(m.q('[data-fav="bach-773"]').textContent, "★");
  // a star taken away in the view while the order of the rows stays the same
  m.press('[data-act="score-last"]');
  await tick(40);
  assert.equal(views(), 1, "the card opens it again");
  localStorage.setItem(FAVORITES_KEY, "[]");
  await m.back();
  assert.equal(m.q('[data-fav="bach-773"]').textContent, "☆");
  // another tab: nothing here listens any more
  m.scope.dispose();
  m.ctx.views!.openScore({ kind: "library", id: "lvb-elise" });
  await tick(40);
  await m.back();
  assert.equal(m.q(".mu-cap-name").textContent, "Invention No. 2 in C minor");
});

test("one search over every group: accents and case ignored, groups without a hit go, nothing at all is said", async () => {
  setRecordingStore(memory(recording("r1", "Evening tune", 1000, "A minor")));
  const m = await music();
  assert.deepEqual(m.shown(), ["scores", "recs", "piano", "usb"], "built-in songs play only on the panel: their own class");
  await m.search("fur elise");
  assert.deepEqual(m.pieces(), ["lvb-elise"]);
  assert.deepEqual(m.shown(), ["scores", "builtin"], "a search finds the built-in songs too");
  await m.search("evening");
  assert.deepEqual(m.shown(), ["recs"]);
  await m.search("zzzz");
  assert.deepEqual(m.shown(), []);
  assert.equal(m.q("#music-none").textContent, "Nothing matches. Try another word.");
  await m.search("");
  assert.deepEqual(m.shown(), ["scores", "recs", "piano", "usb"]);
  m.view("recs");
  assert.deepEqual(m.shown(), ["recs", "piano"], "my recordings: this app's and the piano's");
  m.view("usb");
  assert.deepEqual(m.shown(), ["usb"]);
  m.view("builtin");
  assert.deepEqual(m.shown(), ["builtin"]);
});

test("app recordings: newest first, opened as a score, renamed in the row, exported, deleted with two taps; one made in the view appears", async () => {
  const store = memory(recording("r1", "First", 1000), recording("r2", "Second", 2000, "A minor"));
  setRecordingStore(store);
  const saved: string[] = [];
  _setSaverForTests(async (name) => (saved.push(name), true));
  const m = await music();
  const ids = () => [...m.el.querySelectorAll<HTMLElement>("#recs-list .mu-row")].map((r) => r.dataset.rec);
  assert.deepEqual(ids(), ["r2", "r1"]);
  assert.match(m.q('[data-rec="r2"] .mu-sub').textContent!, /3 bars · A minor · 1:05$/);
  assert.ok(m.q('[data-rec="r2"] .mu-notes path').getAttribute("d"), "its own notes as the picture");
  m.press('[data-rec="r1"] [data-act="rec-open"]');
  await tick(40);
  assert.equal(top().querySelector(".fv-tt")!.textContent, "First");
  await m.back();
  // rename
  m.press('[data-rec="r1"] [data-act="rec-more"]');
  assert.ok(!m.q('[data-rec="r1"] .row-acts').hidden);
  m.press('[data-rec="r1"] [data-act="rename"]');
  m.q<HTMLInputElement>('[data-rec="r1"] .mu-naming input').value = "Waltz";
  m.q('[data-rec="r1"] .mu-naming').dispatchEvent(new W.Event("submit", { cancelable: true }));
  await tick(10);
  assert.equal(m.q('[data-rec="r1"] .mu-name').textContent, "Waltz");
  assert.ok(!m.q('[data-rec="r1"] .row-acts').hidden, "the row stays open");
  // files
  m.press('[data-rec="r1"] [data-act="save-xml"]');
  await tick(5);
  m.press('[data-rec="r1"] [data-act="save-mid"]');
  await tick(5);
  assert.deepEqual(saved, ["Waltz.musicxml", "Waltz.mid"]);
  // delete: one tap only asks
  m.press('[data-rec="r1"] [data-act="delete"]');
  await tick(5);
  assert.deepEqual(ids(), ["r2", "r1"]);
  tapTwice(m.q('[data-rec="r1"] [data-act="delete"]'));
  await tick(10);
  assert.deepEqual(ids(), ["r2"]);
  // the recording view keeps one
  await store.add({ ...recording("", "Third", 3000) });
  await tick(10);
  assert.equal(ids().length, 2);
  assert.equal(m.q("#recs-list .mu-name").textContent, "Third");
});

test("app recordings: none yet, no store, and a store that fails each say so", async () => {
  setRecordingStore(memory());
  const a = await music();
  assert.equal(a.q("#recs-status").textContent, "Nothing recorded yet. Press Record and play.");
  a.el.remove();
  setRecordingStore(null);
  const b = await music();
  assert.equal(b.q("#recs-status").textContent, "Recordings cannot be kept here.");
  b.el.remove();
  setRecordingStore({ ...memory(), list: async () => { throw new Error("The disk is full."); } });
  const c = await music();
  assert.equal(c.q("#recs-status").textContent, "The disk is full.");
});

test("the picture of a recording is its notes: one stroke per note, higher keys higher; no notes, no picture", () => {
  const strokes = [...notesPath(staffSmf([[60, 72]])).matchAll(/M([\d.]+) ([\d.]+)h([\d.]+)/g)].map((x) => x.slice(1).map(Number));
  assert.equal(strokes.length, 2);
  assert.ok(strokes[1]![0]! > strokes[0]![0]!, "later is further right");
  assert.ok(strokes[1]![1]! < strokes[0]![1]!, "higher is further up");
  assert.equal(notesPath(staffSmf([[]])), "");
});

test("● Record opens the recording view and sends nothing; recording into the piano's own memory stays next to its songs", async () => {
  const m = await music();
  const k = m.sent.length;
  m.press('.mu-head [data-act="rec"]');
  await tick(10);
  assert.equal(views(), 1);
  assert.ok(top().querySelector('[data-act="rec-shutter"]'));
  assert.equal(m.notes(k).length, 0);
  await m.back();
  assert.ok(byText(m.q('[data-group="piano"]'), "button", "● Record into the piano"));
});

test("not connected: said once, sheet music and app recordings stay", async () => {
  setRecordingStore(memory(recording("r1", "First", 1000)));
  const m = await music({ offline: true });
  assert.equal(m.q("#music-off").textContent, "Connect to the piano to see its songs and the USB memory.");
  assert.ok(m.el.hasAttribute("data-off"));
  assert.equal(m.pieces().length, 3);
  assert.equal(m.el.querySelectorAll("#recs-list .mu-row").length, 1);
});

test("without a score view (the panel): no sheet music, no app recordings, nothing that opens a score", async () => {
  const s = await setup();
  s.ctx.views = undefined;
  s.ctx.panel = {} as never;
  const el = musicScreen(s.ctx.store, s.ctx);
  assert.deepEqual([...el.querySelectorAll<HTMLElement>(".mu-chips button")].map((b) => b.dataset.view), ["all", "recs", "usb", "builtin"]);
  assert.equal(el.querySelector('[data-group="scores"], .mu-last, #score-file, #recs-list, [data-act="rec-piano"], [data-act="rec-song-score"]'), null);
  assert.ok(el.querySelector('[data-group="builtin"]'), "the built-in songs are in Everything there");
});

test("Korean", async () => {
  i18n.setLang("ko");
  setRecordingStore(memory());
  const m = await music();
  assert.deepEqual([...m.el.querySelectorAll(".mu-chips button")].map((b) => b.textContent), ["모두", "악보", "내 녹음", "USB", "피아노 내장 곡"]);
  assert.equal(m.q("h1").textContent, "뮤직");
  assert.equal(m.q(".mu-rec").textContent, "녹음");
});
