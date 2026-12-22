// Tidying what a sheet reader wrote (src/import/omrclean.ts): bars that do not add up are mended when one reading
// fits and reported otherwise; pages and hands are joined; missing time signatures are worked out.
import { dom } from "./_dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
Object.assign(globalThis, { DOMParser: dom.window.DOMParser, XMLSerializer: dom.window.XMLSerializer });
const { cleanScore } = await import("../src/import/omrclean.ts");

type N = string;
/** one note: dur in divisions (4 per quarter unless said) */
const note = (dur: number, o: { p?: string; staff?: number; rest?: boolean; beam?: string; chord?: boolean; v?: number; alter?: number; type?: string; tup?: string } = {}): N => {
  const [s, oct] = [(o.p ?? "C4")[0], (o.p ?? "C4").slice(1)];
  return `<note>${o.chord ? "<chord/>" : ""}${o.rest ? "<rest/>" : `<pitch><step>${s}</step>${o.alter ? `<alter>${o.alter}</alter>` : ""}<octave>${oct}</octave></pitch>`}<duration>${dur}</duration><voice>${o.v ?? (o.staff === 2 ? 5 : 1)}</voice>${o.type ? `<type>${o.type}</type>` : ""}${o.tup ? `<time-modification><actual-notes>${o.tup.split(":")[0]}</actual-notes><normal-notes>${o.tup.split(":")[1]}</normal-notes></time-modification>` : ""}${o.staff ? `<staff>${o.staff}</staff>` : ""}${o.beam ? `<beam number="1">${o.beam}</beam>` : ""}</note>`;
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
  const three = trio.repeat(4) + back(24) + left;
  assert.deepEqual(said(cleanScore([doc([A44 + full, three, full])])), ["trimmed@1"], "a single bar like that is worth a look");
  const r = cleanScore([doc([A44 + full, three, three])]);
  assert.deepEqual(said(r), ["triplets@1", "triplets@2"], "a figure that goes on");
  const ns = [...bars(r.xml)[1].querySelectorAll("note")];
  const div = Number(parse(r.xml).querySelector("divisions")!.textContent);
  assert.equal(Number(ns[0].querySelector("duration")!.textContent), div / 3);
  assert.equal(Number(ns[1].querySelector("duration")!.textContent), div / 3, "the chord's other note");
  assert.equal(ns[0].querySelector("time-modification > actual-notes")!.textContent, "3");
  assert.equal(Number(bars(r.xml)[1].querySelector("backup > duration")!.textContent), div * 4);
});

test("other tuplets without their number: 5 in the time of 4, in 12/8 also 4 in the time of 3", () => {
  const group = (n: number, dur: number) => Array.from({ length: n }, (_, i) => note(dur, { staff: 1, beam: i ? (i < n - 1 ? "continue" : "end") : "begin" })).join("");
  const five = cleanScore([doc([A44 + full, group(5, 1) + note(12, { staff: 1 }) + back(17) + left])]);
  assert.deepEqual(said(five), ["trimmed@1"]);
  const n = bars(five.xml)[1].querySelector("note")!;
  assert.equal(n.querySelector("actual-notes")!.textContent + ":" + n.querySelector("normal-notes")!.textContent, "5:4");
  const A128 = attr({ time: "12/8", key: 0, staves: 2 });
  const all = note(24, { staff: 1 }) + back(24) + note(24, { staff: 2 });
  const four = cleanScore([doc([A128 + all, group(3, 2) + group(4, 2) + note(12, { staff: 1 }) + back(26) + note(24, { staff: 2 })])]);
  assert.deepEqual(said(four), ["trimmed@1"]);
  const ns = [...bars(four.xml)[1].querySelectorAll("note")];
  assert.equal(ns[0].querySelector("time-modification"), null, "three eighths are a beat there");
  assert.equal(ns[3].querySelector("actual-notes")!.textContent, "4");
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

test("a small staff with another version of a few bars is left out; a voice line stays, piano behind piano", () => {
  const rest = note(16, { rest: true }), one = attr({ time: "4/4" });
  const page = doc([A44 + full, full, full, full, full]);
  const ossia = doc([one + rest, note(16, { p: "B5" }), rest], [A44 + full, full, full, full, full]);
  let r = cleanScore([page, ossia]);
  assert.deepEqual(said(r), ["aside"]);
  assert.equal(parse(r.xml).querySelectorAll("part, score-part").length, 2);
  assert.equal(bars(r.xml).length, 10);
  assert.ok(!r.xml.includes("<step>B</step>"));
  assert.ok(bars(r.xml).every((m) => m.querySelectorAll("note").length === 2), "the piano goes on");
  const song = doc([one + note(16, { p: "B5" }), note(16, { p: "B5" }), note(16, { p: "B5" }), note(16, { p: "B5" })], [A44 + full, full, full, full]);
  r = cleanScore([doc([A44 + full, full]), song]);
  assert.deepEqual(said(r), ["parts"]);
  const [piano, voice] = [...parse(r.xml).querySelectorAll("part")].map((p) => [...p.querySelectorAll("measure")].map((m) => m.querySelectorAll("note").length));
  assert.deepEqual(piano, [2, 2, 2, 2, 2, 2]);
  assert.deepEqual(voice.map((n) => Math.min(n, 1)), [0, 0, 1, 1, 1, 1]);
});

test("3/4 at the top of a page after 6/8 is the reader's guess; after a final bar line it is a new piece's", () => {
  const q = note(12, { staff: 1 }) + back(12) + note(12, { staff: 2 }), at = (time: string) => attr({ time, staves: 2 });
  const end = `<barline location="right"><bar-style>light-heavy</bar-style></barline>`;
  const beats = (xml: string) => [...parse(xml).querySelectorAll("beats")].map((e) => e.textContent);
  assert.deepEqual(beats(cleanScore([doc([at("6/8") + q, q]), doc([at("3/4") + q, q])]).xml), ["6"]);
  assert.deepEqual(beats(cleanScore([doc([at("6/8") + q, q + end]), doc([at("3/4") + q, q])]).xml), ["6", "3"]);
});

// ---- what real scans brought up ----
const R = { staff: 1 }, L = { staff: 2, p: "C3" };
/** beamed notes of the upper staff */
const beamed = (n: number, dur: number, o: object = {}) => Array.from({ length: n }, (_, i) => note(dur, { ...R, beam: i ? (i < n - 1 ? "continue" : "end") : "begin", ...o }));
const durs = (m: Element, staff = "1") => [...m.querySelectorAll("note, forward")].filter((e) => (e.querySelector("staff")?.textContent ?? "1") === staff).map((e) => Number(e.querySelector("duration")!.textContent));
/** durations in quarters */
const quarters = (r: { xml: string }, bar: number) => { const D = Number(parse(r.xml).querySelector("divisions")!.textContent); return durs(bars(r.xml)[bar]).map((d) => Math.round((d / D) * 1000) / 1000); };

test("a tuplet sign that is not there goes out", () => {
  const A = attr({ time: "4/4", key: 0, staves: 2, div: 12 });
  const plain = note(48, R) + back(48) + note(48, L);
  const r = cleanScore([doc([A + plain, beamed(3, 4, { type: "eighth", tup: "3:2" }).join("") + note(6, { ...R, type: "eighth" }) + note(24, R) + back(42) + note(48, L)])]);
  assert.deepEqual(said(r), ["trimmed@1"]);
  assert.deepEqual(quarters(r, 1), [0.5, 0.5, 0.5, 0.5, 2]);
  assert.equal(bars(r.xml)[1].querySelector("time-modification"), null);
});

test("eleven notes in the time of eight; a gap inside a beam", () => {
  let r = cleanScore([doc([A44 + full, beamed(11, 1).join("") + note(8, R) + back(19) + left])]);
  assert.deepEqual(said(r), ["trimmed@1"]);
  assert.equal(bars(r.xml)[1].querySelector("actual-notes")!.textContent, "11");
  assert.ok(Math.abs(durs(bars(r.xml)[1]).reduce((a, b) => a + b, 0) / Number(parse(r.xml).querySelector("divisions")!.textContent) - 4) < 1e-9, "adds up to the bar");
  const b = beamed(4, 2);
  r = cleanScore([doc([A44 + full, b[0] + b[1] + fwd(2) + b[2] + b[3] + note(8, R) + back(18) + left])]);
  assert.deepEqual(said(r), ["trimmed@1"]);
  assert.deepEqual(quarters(r, 1), [0.5, 0.5, 0.5, 0.5, 2]);
});

test("a hand that ends early is mended when the other one fills the bar; an upbeat is not touched", () => {
  const A = attr({ time: "4/4", key: 0, staves: 2, div: 12 });
  const plain = note(48, R) + back(48) + note(48, L);
  // four eighths, three of them read as a triplet
  const short = beamed(3, 4, { type: "eighth", tup: "3:2" }).join("");
  let r = cleanScore([doc([A + plain, short + note(6, { ...R, type: "eighth" }) + note(24, R) + back(42) + note(48, L)])]);
  assert.deepEqual(quarters(r, 1), [0.5, 0.5, 0.5, 0.5, 2]);
  r = cleanScore([doc([A + short + back(12) + note(12, L), plain])]);
  assert.deepEqual(said(r), []);
  assert.equal(bars(r.xml)[0].querySelectorAll("time-modification").length, 3);
});

test("in 9/8 two beamed eighths with an eighth's time open behind them are a duplet", () => {
  const A98 = attr({ time: "9/8", key: 0, staves: 2 });
  const e = { type: "eighth" }, all = note(18, R) + back(18) + note(18, L);
  const bar = beamed(2, 2, e).join("") + fwd(2) + note(12, R) + back(18) + note(18, L);
  const r = cleanScore([doc([A98 + all, bar, bar])]);
  assert.deepEqual(said(r), ["triplets@1", "triplets@2"]);
  assert.deepEqual(quarters(r, 1), [0.75, 0.75, 3]);
  assert.equal(bars(r.xml)[1].querySelector("normal-notes")!.textContent, "3");
});

test("a gap in the only voice of a staff lengthens the note before it; beside a second voice it stays", () => {
  const h = note(4, { ...R, type: "quarter" }) + fwd(4) + note(8, { ...R, type: "half" });
  let r = cleanScore([doc([A44 + full, h + back(16) + left])]);
  assert.deepEqual(said(r), []);
  assert.deepEqual(quarters(r, 1), [2, 2]);
  assert.equal(bars(r.xml)[1].querySelector("type")!.textContent, "half");
  r = cleanScore([doc([A44 + full, h + back(16) + note(16, { ...R, v: 2 }) + back(16) + left])]);
  assert.deepEqual(quarters(r, 1), [1, 1, 2, 4]);
});

test("the end of a beam that landed in the other voice comes back", () => {
  const b = beamed(4, 2);
  // the fourth eighth stands in voice 2
  const r = cleanScore([doc([A44 + full, b[0] + b[1] + b[2] + fwd(2) + note(8, R) + back(16) + note(4, { ...R, v: 2, p: "E4" }) + fwd(2) + note(2, { ...R, v: 2, beam: "end" }) + note(8, { ...R, v: 2, p: "E4" }) + back(16) + left])]);
  const first = [...bars(r.xml)[1].querySelectorAll("note")].filter((n) => n.querySelector("staff")!.textContent === "1" && n.querySelector("voice")!.textContent === "1");
  assert.deepEqual(first.map((n) => n.querySelector("beam")?.textContent ?? ""), ["begin", "continue", "continue", "end", ""]);
});

test("time in which neither hand goes on is taken out", () => {
  const four = (s: { staff: number }) => note(4, s) + fwd(4, s.staff) + note(12, s);
  const r = cleanScore([doc([A44 + full, four(R) + back(20) + four(L)])]);
  assert.deepEqual(said(r), ["trimmed@1"]);
  assert.deepEqual(quarters(r, 1), [1, 3]);
});

test("a natural that leans on the next raised note may be a double sharp; the leading note of the minor key is none", () => {
  const A = (key: number) => attr({ time: "4/4", key, staves: 2 });
  const two = (a: object, b: object) => note(8, { ...R, ...a }) + note(8, { ...R, ...b }) + back(16) + left;
  assert.deepEqual(said(cleanScore([doc([A(4) + full, two({ p: "F4" }, { p: "G4", alter: 1 })])])), ["double@1"]);
  assert.deepEqual(said(cleanScore([doc([A(4) + full, two({ p: "F4", alter: 1 }, { p: "G4", alter: 1 })])])), []);
  assert.deepEqual(said(cleanScore([doc([A(-5) + full, two({ p: "B4" }, { p: "A4", alter: -1 })])])), ["double@1"]);
  assert.deepEqual(said(cleanScore([doc([A(-3) + full, two({ p: "B4" }, { p: "A4", alter: -1 })])])), [], "B natural in C minor");
});

test("an 8va line with a jump of an octave at both ends is reported, one the melody climbs into is not", () => {
  const shift = (type: string) => `<direction><direction-type><octave-shift type="${type}" size="8"/></direction-type><staff>1</staff></direction>`;
  const four = (...p: string[]) => p.map((x) => note(4, { ...R, p: x })).join("") + back(16) + left;
  const line = (a: string[], b: string[], c: string[]) => cleanScore([doc([A44 + four(...a), shift("down") + four(...b) + shift("stop"), four(...c)])]);
  assert.deepEqual(said(line(["C5", "D5", "E5", "F5"], ["G6", "F6", "E6", "D6"], ["C5", "D5", "C5", "D5"])), ["octave@1"]);
  assert.deepEqual(said(line(["C6", "D6", "E6", "F6"], ["G6", "F6", "E6", "D6"], ["C6", "D6", "C6", "D6"])), []);
});

test("another piece behind a final bar line; page and line of the bars to check", () => {
  const end = `<barline location="right"><bar-style>light-heavy</bar-style></barline>`, sys = `<print new-system="yes"/>`;
  const early = note(12, R) + back(12) + left;
  const r = cleanScore([doc([A44 + full, full + end]), doc([A44 + full, sys + early])], "", [3, 5]);
  assert.deepEqual(r.warnings.map((w) => [w.kind, w.bar, w.page, w.line]), [["piece", 2, 5, 1], ["short", 3, 5, 2]]);
  assert.doesNotMatch(r.xml, /data-place/);
  const again = cleanScore([doc([A44 + full, full + end.replace("</bar-style>", '</bar-style><repeat direction="backward"/>'), full])]);
  assert.deepEqual(said(again), [], "a repeat sign is no end");
  assert.deepEqual(said(cleanScore([doc([A44 + full, full + end, full])])), [], "nothing starts there");
  assert.deepEqual(said(cleanScore([doc([A44 + full, full + end, `<attributes><time><beats>4</beats><beat-type>4</beat-type></time></attributes>` + full])])), ["piece@2"]);
  assert.equal(cleanScore([doc([A44 + full, early])]).warnings[0].page, undefined);
});
