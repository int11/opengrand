// Scores with repeat signs: Verovio plays them expanded (repeat barlines, 1st / 2nd endings, D.C. / D.S. / Fine /
// Coda) and names the copies `<id>-rend2`, ... which are not drawn. timemapMarks maps every pass back to the drawn
// measure / note (src/score/timeline.ts drawnId), so the view highlights, scrolls and seeks in the drawn score.
import { test } from "node:test";
import assert from "node:assert/strict";

const T = await import("../src/score/timeline.ts");
const { createEngine } = await import("../src/score/engine.ts");

const ATTRS = '<attributes><divisions>1</divisions><key><fifths>0</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><sound tempo="120"/>';
const note = (step: string) => `<note><pitch><step>${step}</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>`;
/** A one-part score, a whole note per bar (2000 ms at 120 bpm); `bars[i]` = what bar i holds besides nothing. */
const score = (bars: string[]) =>
  '<?xml version="1.0" encoding="UTF-8"?><score-partwise version="3.1"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">'
  + bars.map((b, i) => `<measure number="${i + 1}">${i === 0 ? ATTRS : ""}${b}</measure>`).join("")
  + "</part></score-partwise>";

/** C D |1. E :| 2. F | G - plays C D E C D F G. */
const VOLTA = score([
  '<barline location="left"><bar-style>heavy-light</bar-style><repeat direction="forward"/></barline>' + note("C"),
  note("D"),
  '<barline location="left"><ending number="1" type="start"/></barline>' + note("E")
    + '<barline location="right"><bar-style>light-heavy</bar-style><ending number="1" type="stop"/><repeat direction="backward"/></barline>',
  '<barline location="left"><ending number="2" type="start"/></barline>' + note("F") + '<barline location="right"><ending number="2" type="discontinue"/></barline>',
  note("G") + '<barline location="right"><bar-style>light-heavy</bar-style></barline>',
]);
/** C D(Fine) E F(D.C. al Fine) - plays C D E F C D. */
const DC = score([
  note("C"),
  note("D") + '<direction><direction-type><words>Fine</words></direction-type><sound fine="yes"/></direction><barline location="right"><bar-style>light-heavy</bar-style></barline>',
  note("E"),
  note("F") + '<direction><direction-type><words>D.C. al Fine</words></direction-type><sound dacapo="yes"/></direction>',
]);
/** C %D E(To Coda) F(D.S. al Coda) (Coda)G - plays C D E F D E G. */
const DS = score([
  note("C"),
  '<direction><direction-type><segno/></direction-type><sound segno="s1"/></direction>' + note("D"),
  note("E") + '<direction><direction-type><words>To Coda</words></direction-type><sound tocoda="c1"/></direction>',
  note("F") + '<direction><direction-type><words>D.S. al Coda</words></direction-type><sound dalsegno="s1"/></direction>',
  '<direction><direction-type><coda/></direction-type><sound coda="c1"/></direction>' + note("G"),
]);

test("timemapMarks maps repeated passes to the drawn ids: bar = drawn place, pass counts the times played", () => {
  const tm = [
    { tstamp: 0, qstamp: 0, measureOn: "m1", on: ["n1"] },
    { tstamp: 1000, qstamp: 2, measureOn: "m2", on: ["n2"], off: ["n1"] },
    { tstamp: 2000, qstamp: 4, measureOn: "m1-rend2", on: ["n1-rend2"], off: ["n2"] },
    { tstamp: 3000, qstamp: 6, measureOn: "m3", on: ["n3"], off: ["n1-rend2"] },
    { tstamp: 4000, qstamp: 8, off: ["n3"] },
  ];
  const exp = { m1: ["m1", "m1-rend2"], "m1-rend2": ["m1", "m1-rend2"], n1: ["n1", "n1-rend2"], "n1-rend2": ["n1", "n1-rend2"] };
  for (const m of [T.timemapMarks(tm, exp), T.timemapMarks(tm)]) { // the map, or the suffix cut off without one
    assert.deepEqual(m.measures.map((x) => [x.id, x.bar, x.pass, x.t]), [["m1", 0, 1, 0], ["m2", 1, 1, 1000], ["m1", 0, 2, 2000], ["m3", 2, 1, 3000]]);
    assert.equal(m.bars, 3);
    assert.deepEqual(m.notes.map((n) => [n.on, n.off]), [[["n1"], []], [["n2"], ["n1"]], [["n1"], ["n2"]], [["n3"], ["n1"]], [[], ["n3"]]]);
    assert.equal(m.end, 4000);
  }
  assert.equal(T.drawnId("x-rend12"), "x");
  assert.equal(T.drawnId("x-rend2", { "x-rend2": ["orig", "x-rend2"] }), "orig", "the map wins");
  assert.equal(T.drawnId("plain"), "plain");
});

/** Load `xml` in the real engine; check every pass maps to a drawn measure / note and the MIDI plays each pass. */
async function playOrder(xml: string, letters: string): Promise<void> {
  const eng = await createEngine();
  const r = eng.load(xml, { width: 1000, scale: 40 });
  assert.ok(r, "loaded");
  const svg = r.pages.join("");
  assert.ok(r.timemap.some((e) => /-rend\d+$/.test(e.measureOn ?? "")), "Verovio expanded the repeat");
  assert.ok(r.expansion && Object.keys(r.expansion).length > 0, "with an expansion map");
  const marks = T.timemapMarks(r.timemap, r.expansion);
  assert.equal(marks.measures.length, letters.length, "a measure start per bar played");
  for (const m of marks.measures) assert.ok(svg.includes(`id="${m.id}" class="measure"`), `measure ${m.id} drawn`);
  const ons = marks.notes.flatMap((n) => n.on);
  for (const id of ons) assert.ok(svg.includes(`id="${id}"`), `note ${id} drawn`);
  // the timemap's order is the playing order: the bar of each measure start spells `letters`
  const drawnOrder = [...new Set(marks.measures.map((m) => m.id))];
  assert.deepEqual(marks.measures.map((m) => m.bar), marks.measures.map((m) => drawnOrder.indexOf(m.id)));
  const ev = T.smfToEvents(r.midi).filter((e) => (e.msg[0] & 0xf0) === 0x90);
  assert.equal(ev.length, ons.length, "a note on per expanded note");
  const name = (k: number) => "C D EF G A B".charAt(k % 12);
  assert.equal(ev.map((e) => name(e.msg[1])).join(""), letters, "the sound in playing order");
  marks.measures.forEach((m, i) => assert.ok(Math.abs(m.t - i * 2000) <= 2 && Math.abs(ev[i].t - m.t) <= 2, `bar ${i} at ${m.t} ms`));
  // the ids stay the drawn ones after a new layout
  const narrow = eng.layout({ width: 400, scale: 30 }).join("");
  for (const m of marks.measures) assert.ok(narrow.includes(`id="${m.id}"`));
}

test("Verovio + timemapMarks: repeat barlines with 1st / 2nd endings play C D E C D F G on the drawn bars", async () => {
  await playOrder(VOLTA, "CDECDFG");
  const eng = await createEngine();
  const marks = T.timemapMarks(eng.load(VOLTA, { width: 1000, scale: 40 })!.timemap, undefined);
  assert.deepEqual(marks.measures.map((m) => [m.bar + 1, m.pass]), [[1, 1], [2, 1], [3, 1], [1, 2], [2, 2], [4, 1], [5, 1]]);
  assert.equal(marks.bars, 5);
});

test("Verovio + timemapMarks: D.C. al Fine and D.S. al Coda", async () => {
  await playOrder(DC, "CDEFCD");
  await playOrder(DS, "CDEFDEG");
});
