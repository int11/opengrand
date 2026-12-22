// Rhythm as the engine plays it: tuplets that a file leaves unmarked, marks around several groups or across a bar line,
// gaps in a voice, grace notes (src/score/{tuplets,graces}.ts). Each case is loaded by the real engine (Verovio) and the
// notes must sound where the file's durations put them.
import { test } from "node:test";
import assert from "node:assert/strict";

const { createEngine } = await import("../src/score/engine.ts");
const { markTuplets } = await import("../src/score/tuplets.ts");
const { shortGraces } = await import("../src/score/graces.ts");
const { barFaults, compareNotes } = await import("../scripts/score_timing.ts");
const engine = await createEngine();
console.warn = () => {}; // Verovio's word on what the cases leave out

const DIV = 12;
let made = 0;
interface N { type?: string; beam?: string; marks?: string; x?: string; head?: string; tm?: string; step?: string; voice?: number }
const START = '<tuplet type="start"/>', STOP = '<tuplet type="stop"/>';
/** A note of `d` twelfths of a quarter. */
const n = (d: number, o: N = {}) =>
  `<note id="t${++made}"${o.head ?? ""}>${o.x ?? ""}<pitch><step>${o.step ?? "C"}</step><octave>5</octave></pitch>${d ? `<duration>${d}</duration>` : ""}<voice>${o.voice ?? 1}</voice><type>${o.type ?? "eighth"}</type>`
  + (o.tm ? `<time-modification><actual-notes>${o.tm.split(":")[0]}</actual-notes><normal-notes>${o.tm.split(":")[1]}</normal-notes></time-modification>` : "")
  + (o.beam ? `<beam number="1">${o.beam}</beam>` : "") + (o.marks ? `<notations>${o.marks}</notations>` : "") + "</note>";
/** A triplet eighth. */
const t = (o: N = {}) => n(4, { tm: "3:2", ...o });
const q = (o: N = {}) => n(12, { type: "quarter", ...o });
const move = (tag: "backup" | "forward", d: number) => `<${tag}><duration>${d}</duration></${tag}>`;
const score = (...bars: string[]) => '<score-partwise version="3.1"><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">'
  + bars.map((b, i) => `<measure number="${i + 1}">${i ? "" : `<attributes><divisions>${DIV}</divisions><time><beats>2</beats><beat-type>4</beat-type></time></attributes>`}${b}</measure>`).join("") + "</part></score-partwise>";

function load(xml: string) {
  const r = engine.load(xml, { width: 900, scale: 40 });
  assert.ok(r);
  const on = r.timemap.filter((e) => e.on?.length).map((e) => Math.round((e.qstamp ?? 0) * 1000) / 1000);
  return { r, on, numbers: (r.pages.join("").match(/class="tupletNum/g) ?? []).length };
}
const third = [0, 0.333, 0.667, 1, 1.333, 1.667];
const near = (got: number[], want: number[], what: string) => {
  assert.equal(got.length, want.length, `${what}: ${got.join(" ")}`);
  got.forEach((x, i) => assert.ok(Math.abs(x - want[i]) < 0.02, `${what}: ${got.join(" ")} instead of ${want.join(" ")}`));
};

test("triplets without a <tuplet>, or with one around several groups, last as long as the file says; no number appears", () => {
  const cases: [string, string, number][] = [
    ["no marks", t() + t() + t() + t() + t() + t(), 0],
    ["one mark around two groups", t({ marks: START }) + t() + t() + t() + t() + t({ marks: STOP }), 1],
    ["the first group marked, the next not", t({ marks: START }) + t() + t({ marks: STOP }) + t() + t() + t(), 1],
    ["beams", t({ beam: "begin" }) + t({ beam: "continue" }) + t({ beam: "end" }) + t({ beam: "begin" }) + t({ beam: "continue" }) + t({ beam: "end" }), 0],
    ["one beam over two groups", t({ beam: "begin" }) + t({ beam: "continue" }) + t({ beam: "continue" }) + t({ beam: "continue" }) + t({ beam: "continue" }) + t({ beam: "end" }), 0],
  ];
  for (const [what, bar, numbers] of cases) {
    const got = load(score(bar, q() + q()));
    near(got.on, [...third, 2, 3], what);
    assert.equal(got.numbers, numbers, `${what}: numbers drawn`);
    assert.deepEqual(barFaults(score(bar, q() + q()), got.r), [], what);
  }
});

test("well marked triplets are left as they are", () => {
  const xml = score(t({ marks: START }) + t() + t({ marks: STOP }) + q());
  assert.equal(markTuplets(xml), xml);
  near(load(xml).on, [0, 0.333, 0.667, 1], "marked");
  assert.equal(load(xml).numbers, 1);
});

test("rests, chords, a quarter and an eighth in a triplet, other ratios", () => {
  near(load(score(t() + `<note><rest/><duration>4</duration><voice>1</voice><type>eighth</type><time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification></note>` + t() + q())).on, [0, 0.667, 1], "a rest inside");
  near(load(score(t() + t({ x: "<chord/>", step: "E" }) + t() + t({ x: "<chord/>", step: "E" }) + t() + q())).on, [0, 0.333, 0.667, 1], "chords");
  near(load(score(n(8, { type: "quarter", tm: "3:2" }) + t() + t() + n(8, { type: "quarter", tm: "3:2" }))).on, [0, 0.667, 1, 1.333], "long and short");
  near(load(score(n(2, { type: "16th", tm: "6:4" }).repeat(6) + n(3, { type: "16th" }).repeat(4))).on, [0, 1 / 6, 2 / 6, 3 / 6, 4 / 6, 5 / 6, 1, 1.25, 1.5, 1.75], "six in a beat, then four");
});

test("two voices: only the one without marks is written again; a gap before and inside a voice keeps its length", () => {
  const xml = score(t({ marks: START }) + t() + t({ marks: STOP }) + q() + move("backup", 24)
    + move("forward", 4) + t({ voice: 2, step: "E" }) + t({ voice: 2, step: "E" }) + move("forward", 8) + t({ voice: 2, step: "E" }), q() + q());
  const got = load(xml);
  near(got.on, [0, 0.333, 0.667, 1, 1.667, 2, 3], "both voices");
  assert.equal(got.numbers, 1);
  assert.deepEqual(barFaults(xml, got.r), []);
  // the beam goes on over the gap, and stays one beam
  const beam = score(q() + q() + move("backup", 24) + t({ voice: 2, beam: "begin" }) + move("forward", 4) + t({ voice: 2, beam: "end" }) + q({ voice: 2 }));
  near(load(beam).on, [0, 0.667, 1], "a beam over a gap");
  assert.equal((load(beam).r.pages[0].match(/class="beam/g) ?? []).length, 1);
});

test("marks that run over a bar line, or stop and start on one note", () => {
  near(load(score(q() + t({ marks: START }) + t() + t(), t() + t() + t({ marks: STOP }) + q())).on, [0, 1, 1.333, 1.667, 2, 2.333, 2.667, 3], "over the bar line");
  near(load(score(t({ marks: START }) + t() + t({ marks: STOP + START }) + t() + t() + t({ marks: STOP }))).on, third, "stop and start");
});

test("a bar that ends in a gap keeps its length", () => {
  const xml = score(q() + move("forward", 12), q() + q());
  near(load(xml).on, [0, 2, 3], "after the gap");
});

test("the notes of a tremolo are not taken for a tuplet", () => {
  const tr = (kind: string) => n(12, { type: "half", tm: "2:1", marks: `<ornaments><tremolo type="${kind}">3</tremolo></ornaments>` });
  assert.doesNotMatch(markTuplets(score(tr("start") + tr("stop"))), /<tuplet/);
});

test("a grace note takes a moment, not half of its main note, and is drawn as the file has it", () => {
  const grace = (slash: string, o: N = {}) => n(0, { x: `<grace${slash}/>`, ...o });
  const strokes = (xml: string) => (load(xml).r.pages[0].match(/class="stem\b[^>]*>\s*<path [^>]*\/>\s*<path /g) ?? []).length;
  const half = n(24, { type: "half" });
  for (const [xml, drawn] of [[score(grace("") + half), 0], [score(grace(' slash="yes"') + half), 1], [score(grace(' slash="no"') + grace("", { x: "<grace/><chord/>", step: "E" }) + half), 0]] as const) {
    const { on } = load(xml);
    assert.ok(on[1] > 0 && on[1] < 0.1, `main note at ${on.join(" ")}`);
    assert.equal(strokes(xml), drawn);
  }
  // a note of the file's own name keeps it, and a layout after the load has no strokes either
  assert.deepEqual([...shortGraces('<note id="a"><grace/></note><note><grace slash="yes"/></note><note><grace/></note>').plain], ["a", "plain-grace-1"]);
  load(score(grace("") + half));
  assert.doesNotMatch(engine.layout({ width: 700, scale: 50 })[0], /class="stem\b[^>]*>\s*<path [^>]*\/>\s*<path /);
});

test("the checks see a stretched bar and a late note", () => {
  const xml = score(t() + t() + t() + q(), q() + q());
  const r = load(score(n(6) + n(6) + n(6) + q(), q() + q())).r; // what the engine made of it without the marks
  assert.deepEqual(barFaults(xml, r).map((f) => [f.bar, f.written, f.played]), [[0, 2, 2.5]]);
  const notes = (at: number[]) => at.map((x, i) => ({ q: x, key: 60 + i, len: 0.3, bar: 0 }));
  const m = compareNotes(notes([0, 0.5, 1, 1.5, 2]), notes([10, 10.5, 11, 11.5, 12.33]), 1);
  assert.deepEqual([m.notes, m.same, m.late, m.missing], [5, 4, 1, 0]);
});
