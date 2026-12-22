// A repeat of bars is the bars as they are written (src/score/repeat.ts): each once, in the printed order, of 1st / 2nd
// endings the last one, whatever the score's own repeat signs do.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createEngine } from "../src/score/engine.ts";
import { readScoreFile } from "../src/score/mxl.ts";
import { barEndings, lastOf, repeatOf, repeatSpans } from "../src/score/repeat.ts";
import { timemapMarks } from "../src/score/timeline.ts";

const order = (bars: number[]) => {
  const n = new Map<number, number>();
  return bars.map((bar, i) => ({ t: i * 1000, id: `m${bar}`, q: i * 4, bar, pass: (n.set(bar, (n.get(bar) ?? 0) + 1), n.get(bar)!) }));
};
const none: null[] = [];

test("endings: brackets that follow each other are one place, a later one is another", () => {
  const m = (x: string) => `<measure number="1">${x}</measure>`;
  const e = (n: number, ...t: string[]) => t.map((x) => `<ending number="${n}" type="${x}"/>`).join("");
  const xml = `<part id="P1">${[m(""), m(e(1, "start")), m(e(1, "stop")), m(e(2, "start", "discontinue")), m(""), m(e(1, "start", "stop")), m(e(2, "start", "stop"))].join("")}</part>`;
  assert.deepEqual(barEndings(xml, 7).map((x) => x && `${x.group}.${x.nth}`), [null, "0.0", "0.0", "0.1", null, "1.0", "1.1"]);
  assert.deepEqual(barEndings(xml, 6), Array(6).fill(null), "not the bars drawn");
});

test("Für Elise: bars 5 to 12 play 5 to 7, the 2nd ending and on, without a seam", async () => {
  const text = await readScoreFile(new Uint8Array(readFileSync("score-library/mutopia/mutopia-beethoven-woo59.mxl")));
  const r = (await createEngine()).load(text, { width: 900, scale: 40 } as never)!;
  const m = timemapMarks(r.timemap, r.expansion), end = barEndings(text, m.bars);
  assert.deepEqual(m.measures.slice(0, 22).map((x) => x.bar), [0, 1, 2, 3, 4, 5, 6, 7, 8, 0, 1, 2, 3, 4, 5, 6, 7, 9, 10, 11, 12, 13]);
  const l = repeatOf(m.measures, end, 5, 12)!;
  assert.deepEqual(l.places.map((p) => m.measures[p].bar), [5, 6, 7, 9, 10, 11, 12]);
  assert.deepEqual([l.from, l.to, l.skipped], [5, 12, [8]]);
  assert.equal(repeatSpans(m.measures, l.places, m.end).length, 1);
  assert.equal(lastOf(m.measures, end, 5, 8, m.bars), 13, "8 bars are 8 that are played");
  assert.deepEqual(repeatOf(m.measures, end, 3, 8)!.places, [3, 4, 5, 6, 7, 8], "it ends in the 1st ending: that one is played");
  const from8 = repeatOf(m.measures, end, 8, 11)!;
  assert.deepEqual([from8.from, from8.to], [9, 11], "what is said is what is played");
});

test("whichever way round, D.C. and D.S. are not followed; a jump over the coda is a seam", () => {
  const dc = order([0, 1, 2, 3, 0, 1]);
  assert.deepEqual(repeatOf(dc, none, 3, 0)!.places, [0, 1, 2, 3]);
  assert.deepEqual(repeatOf(dc, none, 0, 1, 5)!.places, [4, 5], "the pass being looked at");
  assert.deepEqual(repeatOf(dc, none, 0, 1, 1)!.places, [0, 1]);
  const ds = order([0, 1, 2, 3, 1, 2, 4]);
  const l = repeatOf(ds, none, 2, 4)!;
  assert.deepEqual(l.places.map((p) => ds[p].bar), [2, 3, 4]);
  assert.deepEqual(repeatSpans(ds, l.places, 7000), [{ a: 2000, b: 4000 }, { a: 6000, b: 7000 }]);
});

test("a repeat without a written start (src/score/repeats.ts): the bars chosen are still played once each", async () => {
  const bar = (n: number, x = "") => `<measure number="${n}">${n === 1 ? "<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>" : ""}<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><type>whole</type></note>${x}</measure>`;
  const back = '<barline location="right"><repeat direction="backward"/></barline>';
  const xml = `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${bar(1)}${bar(2, back)}${bar(3)}${bar(4, back)}${bar(5)}</part></score-partwise>`;
  const r = (await createEngine()).load(xml, { width: 900, scale: 40 } as never)!;
  const m = timemapMarks(r.timemap, r.expansion), end = barEndings(xml, m.bars);
  assert.deepEqual(m.measures.map((x) => x.bar), [0, 1, 0, 1, 2, 3, 2, 3, 4]);
  for (let a = 0; a < 5; a++) for (let b = a; b < 5; b++) {
    const l = repeatOf(m.measures, end, a, b)!;
    assert.deepEqual(l.places.map((p) => m.measures[p].bar), Array.from({ length: b - a + 1 }, (_, i) => a + i));
    // across the whole second repeat there is no pass without its return
    assert.equal(repeatSpans(m.measures, l.places, m.end).length, a < 2 && b > 3 ? 2 : 1, `${a}..${b}`);
  }
});
