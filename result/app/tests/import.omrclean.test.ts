// Tidying what a sheet reader wrote (src/import/omrclean.ts): bars that do not add up are mended when one reading
// fits and reported otherwise; pages and hands are joined; missing time signatures are worked out.
import { dom } from "./_dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
Object.assign(globalThis, { DOMParser: dom.window.DOMParser, XMLSerializer: dom.window.XMLSerializer });
const { cleanScore } = await import("../src/import/omrclean.ts");

type N = string;
/** one note: dur in divisions (4 per quarter unless said) */
const note = (dur: number, o: { p?: string; staff?: number; rest?: boolean; beam?: string; chord?: boolean } = {}): N => {
  const [s, oct] = [(o.p ?? "C4")[0], (o.p ?? "C4").slice(1)];
  return `<note>${o.chord ? "<chord/>" : ""}${o.rest ? "<rest/>" : `<pitch><step>${s}</step><octave>${oct}</octave></pitch>`}<duration>${dur}</duration><voice>${o.staff === 2 ? 5 : 1}</voice>${o.staff ? `<staff>${o.staff}</staff>` : ""}${o.beam ? `<beam number="1">${o.beam}</beam>` : ""}</note>`;
};
const back = (d: number) => `<backup><duration>${d}</duration></backup>`;
const fwd = (d: number, staff = 1) => `<forward><duration>${d}</duration><staff>${staff}</staff></forward>`;
const attr = (o: { time?: string; key?: number; staves?: number; div?: number } = {}) =>
  `<attributes><divisions>${o.div ?? 4}</divisions>${o.key === undefined ? "" : `<key><fifths>${o.key}</fifths></key>`}${o.time ? `<time><beats>${o.time.split("/")[0]}</beats><beat-type>${o.time.split("/")[1]}</beat-type></time>` : ""}${o.staves ? `<staves>${o.staves}</staves>` : ""}<clef><sign>G</sign><line>2</line></clef></attributes>`;
const doc = (...parts: string[][]) =>
  `<?xml version="1.0"?><score-partwise version="4.0"><part-list>${parts.map((_, i) => `<score-part id="P${i + 1}"><part-name/></score-part>`).join("")}</part-list>${parts.map((ms, i) => `<part id="P${i + 1}">${ms.map((m, k) => `<measure number="${k + 1}">${m}</measure>`).join("")}</part>`).join("")}</score-partwise>`;
/** a full 4/4 bar in both hands */
const right = note(16, { staff: 1 }), left = note(16, { staff: 2, p: "C3" });
const full = right + back(16) + left;
const A44 = attr({ time: "4/4", key: 0, staves: 2 });

const parse = (xml: string) => new dom.window.DOMParser().parseFromString(xml, "text/xml");
const bars = (xml: string) => [...parse(xml).querySelectorAll("part:first-of-type > measure")];
/** "kind@bar" */
const said = (r: { warnings: { kind: string; bar?: number; staff?: number }[] }) => r.warnings.map((w) => (w.bar === undefined ? w.kind : `${w.kind}@${w.bar}`));

test("a clean score passes without a warning; the title is set", () => {
  const r = cleanScore([doc([A44 + full, full, full])], "Air");
  assert.deepEqual(said(r), []);
  assert.equal(r.bars, 3);
  assert.equal(parse(r.xml).querySelector("movement-title")?.textContent, "Air");
  assert.match(r.xml, /^<\?xml version="1.0" encoding="UTF-8"\?>\n<score-partwise/);
});

test("eighth triplets printed without their 3 are mended, chord notes and backup included", () => {
  const trio = [0, 1, 2].map((i) => note(2, { staff: 1, beam: ["begin", "continue", "end"][i] }) + (i ? "" : note(2, { staff: 1, chord: true, p: "E4" }))).join("");
  const r = cleanScore([doc([A44 + full, trio.repeat(4) + back(24) + left, full])]);
  assert.deepEqual(said(r), ["triplets@1"]);
  const ns = [...bars(r.xml)[1].querySelectorAll("note")];
  const div = Number(parse(r.xml).querySelector("divisions")!.textContent);
  assert.equal(Number(ns[0].querySelector("duration")!.textContent), div / 3);
  assert.equal(Number(ns[1].querySelector("duration")!.textContent), div / 3, "the chord's other note");
  assert.equal(ns[0].querySelector("time-modification > actual-notes")!.textContent, "3");
  assert.equal(Number(bars(r.xml)[1].querySelector("backup > duration")!.textContent), div * 4);
});

test("padding and rests at the end that make a bar too long go out", () => {
  const r = cleanScore([doc([
    A44 + full,
    note(8, { staff: 1 }) + fwd(4) + note(8, { staff: 1 }) + back(20) + left,
    right + note(4, { staff: 1, rest: true }) + back(20) + left,
  ])]);
  assert.deepEqual(said(r), ["trimmed@1", "trimmed@2"]);
  assert.equal(bars(r.xml)[1].querySelector("forward"), null);
});

test("a bar with no single mend is reported and left alone", () => {
  const five = note(4, { staff: 1 }).repeat(5);
  const r = cleanScore([doc([A44 + full, five + back(20) + left, note(12, { staff: 1 }) + back(12) + left])]);
  assert.deepEqual(said(r), ["long@1", "short@2"]);
  assert.equal(r.warnings[0].number, 2);
  assert.equal(bars(r.xml)[1].querySelectorAll("note").length, 6);
});

test("a note no piano has is reported", () => {
  assert.deepEqual(said(cleanScore([doc([A44 + note(16, { staff: 1, p: "C9" }) + back(16) + left])])), ["pitch@0"]);
});

test("time signature: missing is added, contradicted is changed, repeated is dropped, a right one stays", () => {
  const three = note(12, { staff: 1 }) + back(12) + note(12, { staff: 2 });
  let r = cleanScore([doc([attr({ staves: 2 }) + three, three, three])]);
  assert.deepEqual(r.warnings.map((w) => [w.kind, w.time]), [["time-added", "3/4"]]);
  assert.equal(bars(r.xml)[0].querySelector("time > beats")?.textContent, "3");
  r = cleanScore([doc([A44 + three, three, three, three, three])]);
  assert.deepEqual(r.warnings.map((w) => [w.kind, w.time]), [["time-changed", "3/4"]]);
  r = cleanScore([doc([A44 + full, A44 + full])]);
  assert.equal(parse(r.xml).querySelectorAll("time").length, 1);
  const e = (b: string) => note(2, { staff: 1, beam: b });
  const six = (e("begin") + e("continue") + e("end")).repeat(2) + back(12) + note(12, { staff: 2 });
  r = cleanScore([doc([attr({ staves: 2 }) + six, six, six])]);
  assert.equal(r.warnings[0].time, "6/8", "beams of three eighths");
});

test("an upbeat is bar 0; two halves around a repeat sign are fine; a lone short bar is not", () => {
  const q = (n: number) => note(4 * n, { staff: 1 }) + back(4 * n) + note(4 * n, { staff: 2 });
  const rep = `<barline location="right"><bar-style>light-heavy</bar-style><repeat direction="backward"/></barline>`;
  let r = cleanScore([doc([A44 + q(1), full, q(3) + rep, q(1), full])]);
  assert.deepEqual(said(r), []);
  assert.deepEqual(bars(r.xml).map((m) => m.getAttribute("number")), ["0", "1", "2", "3", "4"]);
  r = cleanScore([doc([A44 + full, q(3), full])]);
  assert.deepEqual(said(r), ["short@1"]);
});

test("two one-staff parts become one piano part", () => {
  const a = attr({ time: "4/4", key: 1 });
  const r = cleanScore([doc([a + note(16), note(16)], [a + note(16, { p: "C3" }), note(16, { p: "C3" })])]);
  assert.deepEqual(said(r), []);
  const d = parse(r.xml);
  assert.equal(d.querySelectorAll("part").length, 1);
  assert.equal(d.querySelectorAll("score-part").length, 1);
  assert.equal(d.querySelector("staves")?.textContent, "2");
  assert.deepEqual([...d.querySelectorAll("measure:first-of-type clef")].map((c) => c.getAttribute("number")), ["1", "2"]);
  assert.deepEqual([...bars(r.xml)[0].querySelectorAll("note > staff")].map((s) => s.textContent), ["1", "2"]);
});

test("pages are joined in order with one number of divisions; a page without a key is in C", () => {
  const p1 = doc([attr({ time: "4/4", key: 2, staves: 2 }) + full, full]);
  const eight = note(32, { staff: 1 }) + back(32) + note(32, { staff: 2 });
  const r = cleanScore([p1, doc([attr({ time: "4/4", staves: 2, div: 8 }) + eight])]);
  assert.deepEqual(said(r), ["key@2"], "nothing on paper says so: worth a look");
  assert.equal(r.bars, 3);
  assert.equal(parse(r.xml).querySelectorAll("divisions").length, 1);
  assert.deepEqual([...parse(r.xml).querySelectorAll("fifths")].map((k) => k.textContent), ["2", "0"]);
  const same = cleanScore([p1, p1]);
  assert.equal(parse(same.xml).querySelectorAll("fifths").length, 1, "the same key again is dropped");
});

test("a key change without a double bar is reported: a misread signature shifts a whole system", () => {
  const key = (n: number) => `<attributes><key><fifths>${n}</fifths></key></attributes>`;
  const dbl = `<barline location="right"><bar-style>light-light</bar-style></barline>`;
  assert.deepEqual(said(cleanScore([doc([A44 + full, key(3) + full])])), ["key@1"]);
  assert.deepEqual(said(cleanScore([doc([A44 + full + dbl, key(3) + full])])), []);
});

test("one staff, more parts, no notes", () => {
  assert.deepEqual(said(cleanScore([doc([attr({ time: "4/4" }) + note(16)])])), ["one-staff"]);
  assert.ok(said(cleanScore([doc([A44 + full], [A44 + full])])).includes("parts"));
  assert.ok(said(cleanScore([doc([attr({ time: "4/4" }) + note(16, { rest: true })])])).includes("empty"));
  assert.throws(() => cleanScore(["<html/>"]));
  assert.throws(() => cleanScore([]));
});
