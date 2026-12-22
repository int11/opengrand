// Correcting a score in the score view (ui/scoreview/editmode.ts): selecting, the actions, undo, what is kept, exported and
// shown the next time, and that a piece of the library is only corrected as a copy.
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import "./_dom.ts";
import { tick } from "./_dom.ts";
import { fakeIdb } from "./_idb.ts";
import { type Engine, W, closeAll, setup, top } from "./_scoreview.ts";
import { staffSmf } from "./fixtures/smf2.ts";
import { idbImportStore, _setImportStoreForTests, importStore } from "../src/state/importstore.ts";

const note = (step: string, oct: number, dur: number, type: string, staff: number, voice: number) =>
  `<note><pitch><step>${step}</step><octave>${oct}</octave></pitch><duration>${dur}</duration><voice>${voice}</voice><type>${type}</type><staff>${staff}</staff></note>`;
const bar = (n: number, first = "") => `<measure number="${n}">${first}${note("C", 5, 4, "quarter", 1, 1)}${note("E", 5, 4, "quarter", 1, 1)}<backup><duration>8</duration></backup>${note("C", 3, 8, "half", 2, 5)}</measure>`;
const XML = `<?xml version="1.0"?><score-partwise version="4.0"><movement-title>Two hands</movement-title><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">`
  + bar(1, "<attributes><divisions>4</divisions><time><beats>2</beats><beat-type>4</beat-type></time><staves>2</staves><clef number=\"1\"><sign>G</sign><line>2</line></clef><clef number=\"2\"><sign>F</sign><line>4</line></clef></attributes>") + bar(2) + bar(3) + "</part></score-partwise>";

/** Draws every note and rest of the text with its id. */
function engine(log: string[]): Engine {
  const read = (xml: string) => {
    log.push(xml);
    const bars = [...xml.matchAll(/<measure\b[\s\S]*?<\/measure>/g)].map((m, i) => {
      const notes = [...m[0].matchAll(/<note\b[^>]*?(?:\sid="([^"]+)")?[^>]*>([\s\S]*?)<\/note>/g)].map((n) => ({ id: n[1] ?? "", rest: n[2].includes("<rest"), staff: /<staff>2/.test(n[2]) ? 2 : 1 }));
      const st = (k: number) => `<g class="staff">${notes.filter((n) => n.staff === k && n.id).map((n) => `<g id="${n.id}" class="${n.rest ? "rest" : "note"}"><g class="notehead"></g></g>`).join("")}</g>`;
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
afterEach(async () => { await closeAll(); _setImportStoreForTests(null); });

async function opened() {
  const log: string[] = [];
  const s = await setup({ engine: engine(log) });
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

test("Esc and back end the correcting, not the score", async () => {
  const s = await opened();
  s.act("edit");
  await tick(30);
  document.dispatchEvent(new W.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await tick(30);
  assert.ok(!top().classList.contains("fixing"));
  assert.equal(top().dataset.view, "score");
});
