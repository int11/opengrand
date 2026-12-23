// Correcting a score in the score view (ui/scoreview/editmode.ts): selecting, the actions, undo, what is kept, exported and
// shown the next time, and that a piece of the library is only corrected as a copy.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import "./_dom.ts";
import { tick } from "./_dom.ts";
import { fakeIdb } from "./_idb.ts";
import { type Engine, W, closeAll, setup, top } from "./_scoreview.ts";
import { staffSmf } from "./fixtures/smf2.ts";
import { recsPane, soundingTake } from "../src/ui/musicrecs.ts";
import { barsLabel } from "../src/ui/scoreview/strip.ts";
import { stillToCheck } from "../src/ui/scoreview/edited.ts";
import { _setSaverForTests } from "../src/ui/savefile.ts";
import { idbRecordingStore } from "../src/state/recstore.ts";
import { recordings, setRecordingStore } from "../src/state/recordings.ts";
import { idbImportStore, _setImportStoreForTests, importStore } from "../src/state/importstore.ts";

const note = (step: string, oct: number, dur: number, type: string, staff: number, voice: number) =>
  `<note><pitch><step>${step}</step><octave>${oct}</octave></pitch><duration>${dur}</duration><voice>${voice}</voice><type>${type}</type><staff>${staff}</staff></note>`;
const bar = (n: number, first = "") => `<measure number="${n}">${first}${note("C", 5, 4, "quarter", 1, 1)}${note("E", 5, 4, "quarter", 1, 1)}<backup><duration>8</duration></backup>${note("C", 3, 8, "half", 2, 5)}</measure>`;
const XML = `<?xml version="1.0"?><score-partwise version="4.0"><movement-title>Two hands</movement-title><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">`
  + bar(1, "<attributes><divisions>4</divisions><time><beats>2</beats><beat-type>4</beat-type></time><staves>2</staves><clef number=\"1\"><sign>G</sign><line>2</line></clef><clef number=\"2\"><sign>F</sign><line>4</line></clef></attributes>") + bar(2) + bar(3) + "</part></score-partwise>";

const LINES = "<path></path>".repeat(5);
/** Draws every note and rest of the text with its id. */
function engine(log: string[]): Engine {
  const read = (xml: string) => {
    log.push(xml);
    const bars = [...xml.matchAll(/<measure\b[\s\S]*?<\/measure>/g)].map((m, i) => {
      const notes = [...m[0].matchAll(/<note\b[^>]*?(?:\sid="([^"]+)")?[^>]*>([\s\S]*?)<\/note>/g)].map((n) => ({ id: n[1] ?? "", rest: n[2].includes("<rest"), staff: /<staff>2/.test(n[2]) ? 2 : 1 }));
      const st = (k: number) => `<g class="staff">${LINES}${notes.filter((n) => n.staff === k && n.id).map((n) => `<g id="${n.id}" class="${n.rest ? "rest" : "note"}"><g class="notehead"></g></g>`).join("")}</g>`;
      return `<g id="b${log.length}-${i}" class="measure">${st(1)}${st(2)}</g>`;
    });
    return `<svg><g class="system">${bars.join("")}</g></svg>`;
  };
  let svg = "";
  return {
    load(xml) {
      svg = read(xml);
      const n = log.length;
      return {
        pages: [svg],
        timemap: [0, 1, 2].map((i) => ({ tstamp: i * 1000, qstamp: i * 2, measureOn: `b${n}-${i}`, on: [], tempo: 120 })).concat([{ tstamp: 3000, qstamp: 6 } as never]),
        midi: staffSmf([[72, 76], [48]]),
      };
    },
    layout: () => [svg],
  };
}


beforeEach(() => { _setImportStoreForTests(idbImportStore(fakeIdb() as never)); localStorage.clear(); });
const realFetch = globalThis.fetch;
afterEach(async () => {
  await closeAll();
  _setImportStoreForTests(null);
  setRecordingStore(null);
  _setSaverForTests(null);
  globalThis.fetch = realFetch;
});

async function opened(log: string[] = [], by = engine(log)) {
  const s = await setup({ engine: by });
  const data = new TextEncoder().encode(XML);
  const info = await importStore().add({ title: "Two hands", created: 1, from: "MusicXML" }, { open: { kind: "file", name: "x.musicxml", data } });
  const go = async () => { s.views.openScore({ kind: "file", name: "x.musicxml", data, kept: info.id }); await tick(60); };
  await go();
  const kept = async () => (await importStore().get(info.id))!.data;
  const ids = (k = 1) => [...top().querySelectorAll(`g.measure:nth-of-type(1) > g.staff:nth-of-type(${k}) > .note`)].map((x) => x.id);
  const tapNote = (id: string) => top().querySelector(`#${id} .notehead`)!.dispatchEvent(new W.MouseEvent("click", { bubbles: true }));
  const picked = () => [...top().querySelectorAll(".picked")].map((x) => x.id);
  const key = (key: string, o: object = {}) => (top().contains(document.activeElement) ? document.activeElement! : top()).dispatchEvent(new W.KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...o }));
  const text = () => top().querySelector(".fv-edittext")!.textContent;
  return { ...s, log, go, kept, ids, tapNote, picked, key, text, info };
}

test("a tapped note goes to the other hand, is kept beside the original and is there the next time", async () => {
  const s = await opened();
  s.act("edit");
  await tick(30);
  assert.ok(top().classList.contains("fixing"));
  const [c5] = s.ids(1);
  s.tapNote(c5);
  assert.deepEqual(s.picked(), [c5]);
  assert.match(s.text()!, /1/);
  assert.equal(s.q('[data-act="hand-right"]').getAttribute("aria-pressed"), "true");
  s.act("hand-left");
  await tick(60);
  assert.ok(s.ids(2).includes(c5), "drawn in the other staff");
  assert.deepEqual(s.picked(), [c5], "still selected");
  assert.equal(s.q('[data-act="hand-left"]').getAttribute("aria-pressed"), "true");
  const d = await s.kept();
  assert.equal((d.open as { data: Uint8Array }).data.length, new TextEncoder().encode(XML).length, "the original stays");
  assert.equal(d.corrected!.of, XML);
  assert.notEqual(d.corrected!.xml, XML);
  assert.ok(!/og-/.test(d.corrected!.xml), "no ids of ours in what is kept");
  s.act("edit-done");
  await tick(30);
  assert.ok(!top().classList.contains("fixing"));
  assert.equal(s.q<HTMLButtonElement>('[data-act="export"]').hidden, false, "a corrected score can be exported");
  await s.go();
  assert.equal(s.log.at(-1), d.corrected!.xml);
});

test("undo, redo and back to the original", async () => {
  const s = await opened();
  s.act("edit");
  await tick(30);
  s.tapNote(s.ids(1)[0]);
  assert.equal(s.q<HTMLButtonElement>('[data-act="undo"]').disabled, true);
  s.key("ArrowUp");
  s.key("ArrowUp", { shiftKey: true });
  await tick(60);
  const two = (await s.kept()).corrected!.xml;
  assert.match(two, /<step>C<\/step><alter>1<\/alter><octave>6/);
  s.key("z", { ctrlKey: true });
  await tick(60);
  assert.match((await s.kept()).corrected!.xml, /<step>C<\/step><alter>1<\/alter><octave>5/);
  s.key("z", { ctrlKey: true });
  await tick(60);
  assert.equal((await s.kept()).corrected, undefined, "all undone: only the original");
  s.key("y", { ctrlKey: true });
  s.key("Z", { ctrlKey: true, shiftKey: true });
  await tick(60);
  assert.equal((await s.kept()).corrected!.xml, two);
  s.act("edit-clear");
  s.act("revert");
  await tick(60);
  assert.equal((await s.kept()).corrected, undefined);
  s.act("undo");
  await tick(60);
  assert.equal((await s.kept()).corrected!.xml, two);
  // the next time as well
  await s.go();
  s.act("edit");
  await tick(30);
  assert.equal(s.q<HTMLButtonElement>('[data-act="undo"]').disabled, true);
  s.act("revert");
  await tick(60);
  assert.equal((await s.kept()).corrected, undefined);
  s.act("edit-done");
  await tick(30);
  assert.equal(s.q<HTMLButtonElement>('[data-act="export"]').hidden, true);
});

test("taps add to the selection, whole bars take the hand; after a correction the next tap selects anew", async () => {
  const s = await opened();
  s.act("edit");
  await tick(30);
  const [a, b] = s.ids(1);
  s.tapNote(a);
  s.tapNote(b);
  assert.deepEqual(s.picked(), [a, b]);
  s.tapNote(b);
  assert.deepEqual(s.picked(), [a]);
  const last = [...top().querySelectorAll("g.measure:nth-of-type(3) .note")][0].id;
  s.tapNote(last);
  s.act("whole-bars");
  assert.equal(s.picked().length, 6, "three bars of the right hand");
  s.act("octave-down");
  await tick(60);
  assert.equal(s.picked().length, 6);
  s.tapNote(a);
  assert.deepEqual(s.picked(), [a]);
  s.key("ArrowRight");
  assert.deepEqual(s.picked(), [b]);
  s.key("Delete");
  await tick(60);
  assert.equal(top().querySelector(`#${b}.note`), null);
  s.act("double");
  await tick(20);
  assert.ok(top().querySelector(".fv-edittext"));
});

test("a changed note is heard on the piano and let go; nothing sounds while the piano records", async () => {
  const s = await opened();
  s.act("edit");
  await tick(30);
  s.tapNote(s.ids(1)[0]);
  await tick(5);
  let from = s.sent.length;
  s.act("semitone-up");
  await tick(500);
  const heard = s.notes(from);
  assert.ok(heard.some((m) => /^90 49 40/.test(m)) && heard.some((m) => /^80 49 00/.test(m)), heard.join());
  s.ctx.pianoRec = () => ({ stop() {} }) as never;
  from = s.sent.length;
  s.act("semitone-up");
  await tick(30);
  assert.deepEqual(s.notes(from), []);
});

test("a correction the engine cannot draw is undone and said", async () => {
  const s = await opened();
  s.act("edit");
  await tick(30);
  s.tapNote(s.ids(1)[0]);
  const push = s.log.push.bind(s.log);
  let bad = 2;
  s.log.push = (x) => { if (bad-- > 0) throw new Error("engine"); return push(x); };
  s.act("semitone-up");
  await tick(120);
  assert.match(document.querySelector(".fv-toast")!.textContent!, /undone/);
  assert.equal((await s.kept()).corrected, undefined);
  assert.equal(s.q<HTMLButtonElement>('[data-act="undo"]').disabled, true);
});

test("a correction the engine reads as no score at all is undone and said as well", async () => {
  const log: string[] = [], e = engine(log);
  let none = false;
  const s = await opened(log, { ...e, load: (xml, o) => (none ? null : e.load(xml, o)) });
  s.act("edit");
  await tick(30);
  s.tapNote(s.ids(1)[0]);
  none = true;
  s.act("semitone-up");
  await tick(120);
  assert.match(document.querySelector(".fv-toast")!.textContent!, /undone/);
  none = false;
  await tick(120);
  assert.equal((await s.kept()).corrected, undefined);
  assert.equal(top().querySelector(".stale, .fv-paper.pale"), null);
  assert.equal(s.q<HTMLButtonElement>('[data-act="undo"]').disabled, true);
});

test("Esc and back end the correcting, not the score", async () => {
  const s = await opened();
  s.act("edit");
  await tick(30);
  document.dispatchEvent(new W.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await tick(30);
  assert.ok(!top().classList.contains("fixing"));
  assert.equal(top().dataset.view, "score");
});

test("a new note is put where the staff is tapped, with the length of the note it stands at", async () => {
  const s = await opened();
  s.act("edit");
  await tick(30);
  // jsdom has no layout: bar i is 100 px wide, the staves are at y 100 and 200 with 10 px between the lines, a note 40 px
  const proto = (window as unknown as { Element: typeof Element }).Element.prototype, real = proto.getBoundingClientRect;
  proto.getBoundingClientRect = function (this: Element) {
    const box = (x: number, y: number, w: number, h: number) => ({ x, y, left: x, top: y, right: x + w, bottom: y + h, width: w, height: h }) as DOMRect;
    const st = this.closest("g.staff"), m = this.closest("g.measure");
    if (!st || !m) return box(0, 0, 400, 400);
    const bx = [...m.parentElement!.children].indexOf(m) * 100, y = 100 + [...m.children].indexOf(st) * 100;
    if (this.tagName === "path") return box(bx, y + [...st.children].indexOf(this) * 10, 100, 0);
    const n = this.closest(".note, .rest");
    return n ? box(bx + 10 + [...st.querySelectorAll(".note, .rest")].indexOf(n) * 40, y + 20, 10, 10) : box(bx, y, 100, 40);
  };
  try {
    s.act("add-note");
    assert.equal(s.q('[data-act="add-note"]').getAttribute("aria-pressed"), "true");
    // bar 2, over its second note, the fourth line from the top: G4
    top().querySelector("g.measure:nth-of-type(2) > g.staff")!.dispatchEvent(new W.MouseEvent("click", { bubbles: true, clientX: 156, clientY: 131 }));
    await tick(60);
  } finally {
    proto.getBoundingClientRect = real;
  }
  const bar2 = (await s.kept()).corrected!.xml.split("<measure")[2];
  assert.match(bar2, /<step>E<\/step>[\s\S]*?<chord\/>[\s\S]*?<step>G<\/step><octave>4<\/octave><\/pitch><duration>96<\/duration><voice>1<\/voice><type>quarter<\/type>/);
  assert.equal(s.picked().length, 1, "the new note is selected");
  assert.equal(s.q('[data-act="add-note"]').getAttribute("aria-pressed"), "false");
});

test("a piece of the library stays as it is: a copy is made, corrected and kept among the imported scores", async () => {
  const s = await setup({ engine: engine([]) });
  const piece = { id: "two", composer: "A. Person", title: "Two hands", collection: "", number: "", difficulty: 0, file: "score-library/two.musicxml", license: "CC0-1.0", source: "test", attribution: "" };
  globalThis.fetch = (async (u: string) => new Response(String(u).endsWith("index.json") ? JSON.stringify({ version: 1, pieces: [piece] }) : XML)) as typeof fetch;
  s.views.openScore({ kind: "library", id: "two" });
  await tick(60);
  s.act("edit");
  await tick(20);
  assert.ok(!top().classList.contains("fixing"));
  assert.equal((await importStore().list()).length, 0, "nothing is made before it is asked for");
  const b = document.querySelector<HTMLButtonElement>(".fv-toast button")!;
  assert.equal(b.textContent, "Make a copy");
  b.click();
  await tick(60);
  assert.ok(top().classList.contains("fixing"));
  const id = top().querySelector(".note")!.id;
  top().querySelector(`#${id} .notehead`)!.dispatchEvent(new W.MouseEvent("click", { bubbles: true }));
  s.act("semitone-up");
  await tick(60);
  const [info, ...more] = await importStore().list();
  assert.equal(more.length, 0);
  assert.equal(info.title, "Two hands (copy)", "told apart from the original");
  assert.equal(top().querySelector(".fv-tt")!.textContent, "Two hands (copy)");
  const d = (await importStore().get(info.id))!.data;
  assert.equal(d.corrected!.of, XML);
  assert.match(d.corrected!.xml, /<alter>1<\/alter>/);
});

test("the message about a library piece goes at the next tap elsewhere, and a second copy has its own name", async () => {
  const s = await setup({ engine: engine([]) });
  const piece = { id: "two", composer: "A. Person", title: "Two hands", collection: "", number: "", difficulty: 0, file: "score-library/two.musicxml", license: "CC0-1.0", source: "test", attribution: "" };
  globalThis.fetch = (async (u: string) => new Response(String(u).endsWith("index.json") ? JSON.stringify({ version: 1, pieces: [piece] }) : XML)) as typeof fetch;
  await importStore().add({ title: "Two hands (copy)", created: 1, from: "MusicXML" }, { open: { kind: "file", name: "x.musicxml", data: new Uint8Array(1) } });
  s.views.openScore({ kind: "library", id: "two" });
  await tick(60);
  s.act("edit");
  assert.ok(document.querySelector(".fv-toast"));
  s.act("loop");
  assert.equal(document.querySelector(".fv-toast"), null);
  assert.ok(top().classList.contains("picking"));
  s.act("edit");
  document.querySelector<HTMLButtonElement>(".fv-toast button")!.click();
  await tick(60);
  assert.ok(top().classList.contains("fixing"));
  assert.deepEqual((await importStore().list()).map((x) => x.title).sort(), ["Two hands (copy 2)", "Two hands (copy)"]);
});

test("the text names every bar of the selection; going to another bar to check lets the selection go", async () => {
  const s = await setup({ engine: engine([]) });
  s.views.openScore({ kind: "file", name: "x.musicxml", data: new TextEncoder().encode(XML), check: [{ bar: 1, number: 2, why: "long" }] });
  await tick(60);
  s.act("edit");
  await tick(30);
  const first = (i: number) => top().querySelector(`g.measure:nth-of-type(${i}) .note`)!.id;
  const tapNote = (id: string) => top().querySelector(`#${id} .notehead`)!.dispatchEvent(new W.MouseEvent("click", { bubbles: true }));
  const text = () => top().querySelector(".fv-edittext")!.textContent;
  tapNote(first(3));
  assert.equal(text(), "1 selected · Bar 3");
  tapNote(first(1));
  assert.equal(text(), "2 selected · Bars 1, 3");
  assert.equal(s.q('[data-act="edit-clear"]').textContent, "Deselect", "says what it does");
  s.act("check-next");
  assert.equal(top().querySelectorAll(".picked").length, 0);
  assert.ok(s.q<HTMLButtonElement>('[data-act="remove"]').disabled);
  tapNote(first(1));
  assert.equal(text(), "1 selected · Bar 1");
});

test("only a bar the import doubts gets shorter when a note goes", async () => {
  const long = XML.replace(/(<measure number="2">)/, `$1${note("G", 4, 4, "quarter", 1, 1)}`).replace(/(<measure number="2">.*?<backup><duration>)8/, "$112"), kept = async (check?: { bar: number; number: number; why: "long" }[]) => {
    const log: string[] = [], s = await setup({ engine: engine(log) });
    s.views.openScore({ kind: "file", name: "x.musicxml", data: new TextEncoder().encode(long), check });
    await tick(60);
    s.act("edit");
    await tick(30);
    top().querySelector("g.measure:nth-of-type(2) .note .notehead")!.dispatchEvent(new W.MouseEvent("click", { bubbles: true }));
    s.act("remove");
    await tick(30);
    const bar = /<measure number="2">.*?<\/measure>/s.exec(log[log.length - 1])![0];
    await closeAll();
    return bar.match(/<rest/g)?.length ?? 0;
  };
  assert.deepEqual([await kept(), await kept([{ bar: 1, number: 2, why: "long" }])], [1, 0]);
});

test("several bars in words: runs, an upbeat, a bar in two halves", () => {
  assert.equal(barsLabel([9, 3, 9]), "Bars 4, 10");
  assert.equal(barsLabel([0, 1, 2, 5]), "Bars 1–3, 6");
  assert.equal(barsLabel([0, 1], ["0", "1"]), "Bars 0–1");
  assert.equal(barsLabel([1, 2], ["1", "2", "2"]), "Bar 2");
  assert.equal(barsLabel([0], ["0"]), "Upbeat");
});

test("My recordings: into the piano as it was played, a corrected one as it is written", async () => {
  setRecordingStore(idbRecordingStore(fakeIdb() as never));
  const smf = staffSmf([[60], [36]]);
  const info = await recordings()!.add({ info: { title: "Evening", created: 1, bars: 3, key: "C major", bpm: 120, notes: 9, durationMs: 3000 }, xml: XML, smf } as never);
  const s = await setup({ engine: engine([]) });
  assert.deepEqual((await soundingTake(info.id, () => {}))!.smf, smf);
  const pane = recsPane(s.ctx, { changed() {} });
  document.querySelector("main")!.append(pane.el);
  await tick(20);
  const b = pane.el.querySelector<HTMLButtonElement>('[data-act="rec-to-piano"]')!;
  assert.equal(b.textContent, "Put into the piano");
  await recordings()!.correct!(info.id, { of: XML, xml: XML.replace("<step>E</step>", "<step>F</step>") });
  assert.deepEqual((await soundingTake(info.id, () => {}))!.smf, staffSmf([[72, 76], [48]]));
  b.click();
  await tick(30);
  assert.equal(top().querySelector("h2")!.textContent, "Put into the piano");
  assert.equal(await soundingTake("none", () => {}), null);
});

test("a corrected recording: the take stays, the score view and both exports have the correction", async () => {
  setRecordingStore(idbRecordingStore(fakeIdb() as never));
  const smf = staffSmf([[60], [36]]);
  const info = await recordings()!.add({ info: { title: "Evening", created: 1, bars: 3, key: "C major", bpm: 120, notes: 9, durationMs: 3000 }, xml: XML, smf } as never);
  const saved: Record<string, Uint8Array> = {};
  _setSaverForTests(async (name: string, bytes: Uint8Array) => { saved[name.split(".").pop()!] = bytes; return true; });
  const log: string[] = [];
  const s = await setup({ engine: engine(log) });
  const go = async () => { s.views.openScore({ kind: "recording", id: info.id }); await tick(60); };
  const out = async (k: string) => { s.act("export"); s.act(k); await tick(60); };
  await go();
  await out("export-mid");
  assert.deepEqual(saved.mid, smf, "not corrected: what was played");
  s.act("edit");
  await tick(30);
  const id = top().querySelector(".note")!.id;
  top().querySelector(`#${id} .notehead`)!.dispatchEvent(new W.MouseEvent("click", { bubbles: true }));
  s.act("remove");
  await tick(60);
  s.act("edit-done");
  await tick(30);
  const r = (await recordings()!.get(info.id))!;
  assert.equal(r.xml, XML);
  assert.deepEqual(r.smf, smf);
  const xml = r.corrected!.xml;
  assert.notEqual(xml, XML);
  await go();
  await out("export-xml");
  await out("export-mid");
  const text = new TextDecoder().decode(saved.musicxml);
  assert.equal((text.match(/<rest/g) ?? []).length, 1);
  assert.deepEqual(saved.mid, staffSmf([[72, 76], [48]]), "corrected: what is written");
});

test("a bar to look at is off the list once it was corrected", () => {
  const check = [{ bar: 0, number: 1, why: "long" }, { bar: 1, number: 2, why: "short" }] as const;
  const bars = XML.split("<measure");
  bars[2] = bars[2].replace("<step>E</step>", "<step>F</step>");
  assert.deepEqual(stillToCheck([...check], { of: XML, xml: bars.join("<measure") })!.map((x) => x.bar), [0]);
  assert.equal(stillToCheck(undefined, { of: XML, xml: XML }), undefined);
});

test("an imported score opens as it was at first, and says so, when the corrections cannot be read", async () => {
  const s = await opened();
  await closeAll();
  _setImportStoreForTests({ ...importStore(), get: async () => { throw new Error("gone"); } });
  const log: string[] = [];
  const again = await setup({ engine: engine(log) });
  again.views.openScore({ kind: "file", name: "x.musicxml", data: new TextEncoder().encode(XML), kept: s.info.id });
  await tick(60);
  assert.equal(top().querySelectorAll("g.measure").length, 3);
  assert.match(document.querySelector(".fv-toast")!.textContent!, /could not be read/);
});
