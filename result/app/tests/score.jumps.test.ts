// The playing order of scores with D.C., D.S., Fine and Coda (src/score/order.ts), against orders worked out by hand:
// what the engine plays (timemap, MIDI), the bars it is drawn with, the repeat of bars and the length check all follow it.
import { test } from "node:test";
import assert from "node:assert/strict";
import { scoreDesk } from "../src/score/desk.ts";
import { createEngine } from "../src/score/engine.ts";
import { countBars, inOrder, playOrder } from "../src/score/order.ts";
import { checkScore } from "../src/score/mxl.ts";
import { playLength, tooLongToPlay } from "../src/score/playlength.ts";
import { barEndings, repeatOf, repeatSpans } from "../src/score/repeat.ts";
import { startRepeats } from "../src/score/repeats.ts";
import { barMeters, meterOf, smfToEvents, timemapMarks } from "../src/score/timeline.ts";

const words = (w: string, more = "") => `<direction><direction-type>${w}</direction-type>${more}</direction>`;
const text = (w: string, more = "") => words(`<words>${w}</words>`, more);
const PITCH = "CDEFGAB";
const STEP = [0, 2, 4, 5, 7, 9, 11];
const key = (bar: number) => 48 + 12 * Math.floor(bar / 7) + STEP[bar % 7];

/** One whole note a bar, each bar another key. `s`: the bars between "|", in each what is there besides:
 *  <: :> :>3 :>after  repeat signs    [1 [1,2 ] ]-  brackets    || a final bar line
 *  segno=x coda=x to=x ds=x dc fine   a <sound> with its sign or words, x its name
 *  "..."  words only    % O  the segno's and the coda's sign only    q=90  a tempo */
function score(s: string, second = false): string {
  const bars = s.split(" | ").map((b, i, all) => {
    let left = "", right = "", body = "";
    for (const [k] of b.matchAll(/"[^"]*"|\S+/g)) {
      const [name, x = ""] = k.split("=");
      if (k === "<:") left += '<bar-style>heavy-light</bar-style><repeat direction="forward"/>';
      else if (k.startsWith(":>")) right += `<bar-style>light-heavy</bar-style><repeat direction="backward"${/\d/.test(k) ? ` times="${k.slice(2)}"` : ""}${k === ":>after" ? ' after-jump="yes"' : ""}/>`;
      else if (k.startsWith("[")) left += `<ending number="${k.slice(1)}" type="start"/>`;
      else if (k === "]" || k === "]-") right += `<ending number="N" type="${k === "]" ? "stop" : "discontinue"}"/>`;
      else if (k === "||") right += "<bar-style>light-heavy</bar-style>";
      else if (k.startsWith('"')) body += text(k.slice(1, -1));
      else if (k === "%") body += words("<segno/>");
      else if (k === "O") body += words("<coda/>");
      else if (name === "segno" || name === "coda") body += words(`<${name}/>`, `<sound ${name}="${x}"/>`);
      else if (name === "to") body += text("To Coda", `<sound tocoda="${x}"/>`);
      else if (name === "ds") body += text("D.S.", `<sound dalsegno="${x}"/>`);
      else if (name === "dc") body += text("D.C.", '<sound dacapo="yes"/>');
      else if (name === "fine") body += text("Fine", '<sound fine="yes"/>');
      else if (name === "q") body += `<sound tempo="${x}"/>`;
      else if (k !== "-") assert.fail(k);
    }
    // the bar line's parts in the order a file has them: style, ending, repeat
    const line = (at: string, x: string) => (x ? `<barline location="${at}">${["bar-style", "ending", "repeat"].flatMap((t) => x.match(new RegExp(`<${t}[^/]*/(?:bar-style)?>|<${t}.*?/>`, "g")) ?? []).slice(0, 3).join("")}</barline>` : "");
    void all;
    return { left: line("left", left), right: line("right", right), body, i };
  });
  let open = "1";
  const part = (id: string, marks: boolean) => `<part id="${id}">${bars.map(({ left, right, body, i }) => {
    open = /<ending number="([^"]*)" type="start"/.exec(left)?.[1] ?? open;
    return `<measure number="${i + 1}">${left}${i ? "" : '<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time></attributes>'}${marks ? body : ""}<note><pitch><step>${PITCH[i % 7]}</step><octave>${3 + Math.floor(i / 7)}</octave></pitch><duration>4</duration><type>whole</type></note>${right.replace('number="N"', `number="${open}"`)}</measure>`;
  }).join("")}</part>`;
  const list = second ? ["P1", "P2"] : ["P1"];
  return `<score-partwise version="4.0"><part-list>${list.map((id) => `<score-part id="${id}"><part-name/></score-part>`).join("")}</part-list>${list.map((id, n) => part(id, n === list.length - 1)).join("")}</score-partwise>`;
}

const bars = (order: readonly number[]) => order.map((b) => b + 1).join(" ");
const engine = await createEngine();

/** [what, the score, its bars as played by hand] */
const CASES: [string, string, string][] = [
  // --- da capo
  ["D.C.: once from the start to the end", "- | - | dc", "1 2 3 1 2 3"],
  ["D.C. al Fine", "- | fine | - | dc", "1 2 3 4 1 2"],
  ["D.C. al Coda", '- | to=c | - | dc | coda=c | -', "1 2 3 4 1 2 5 6"],
  ["D.C. at the end of a repeat: the repeat first, none after it", "<: - | fine :> | <: - | :> dc", "1 2 1 2 3 4 3 4 1 2"],
  ["repeats again after the jump where the file asks for it", "<: - | fine :>after | - | dc", "1 2 1 2 3 4 1 2 1 2"],
  ["1st and 2nd ending before the Fine: the 2nd after the jump", "<: - | [1 ] :> | [2 ]- fine | - | dc", "1 2 1 3 4 5 1 3"],
  ["the Fine in the 1st ending is looked for there", "<: - | [1 ] :> fine | [2 ]- | - | dc", "1 2 1 3 4 5 1 2"],
  // --- dal segno
  ["D.S.: from the sign to the end", "- | segno=s | - | ds=s", "1 2 3 4 2 3 4"],
  ["D.S. al Fine", "- | segno=s | fine | - | ds=s", "1 2 3 4 5 2 3"],
  ["D.S. al Coda", "- | segno=s | to=c | - | ds=s | coda=c", "1 2 3 4 5 2 3 6"],
  ["a repeat between the sign and the jump", "- | <: segno=s | :> to=c | - | ds=s | coda=c", "1 2 3 2 3 4 5 2 3 6"],
  ["a repeat in the coda is made", "segno=s | to=c | ds=s | <: coda=c | :> | -", "1 2 3 1 2 4 5 4 5 6"],
  ["endings with several numbers, then D.S.", "segno=s <: - | [1,2 ] :> | [3 ]- to=c | ds=s | coda=c", "1 2 1 2 1 3 4 1 3 5"],
  // --- the same name for a segno and a coda, for several of them
  ["segno and coda of one name", "- | segno=x | to=x | - | ds=x | coda=x", "1 2 3 4 5 2 3 6"],
  ["segno and coda of one name, the coda with a repeat", "- | segno=1 | - | to=1 | <: - | :> ds=1 | <: coda=1 | :>", "1 2 3 4 5 6 5 6 2 3 4 7 8 7 8"],
  ["segno and coda without a name", "- | segno= | to= | ds= | coda=", "1 2 3 4 2 3 5"],
  ["two segnos and two codas, all of one name", "- | segno=x | to=x | - | ds=x | coda=x | segno=x | to=x | - | ds=x | coda=x", "1 2 3 4 5 2 3 6 7 8 9 10 7 8 11"],
  ["two segnos and two codas, each with its name", "- | segno=a | to=p | - | ds=a | coda=p | segno=b | to=q | - | ds=b | coda=q", "1 2 3 4 5 2 3 6 7 8 9 10 7 8 11"],
  ["two D.S. to one segno, To Coda 1 and 2", "segno=s | to=p | - | to=q | ds=s | coda=p | ds=s | coda=q", "1 2 3 4 5 1 2 6 7 1 2 3 4 8"],
  ["D.S. al Fine with a Coda of the same piece left alone", 'segno=s | fine | "D.S. al Fine" ds=s', "1 2 3 1 2"],
  ["segno and D.S. in one bar", "- | segno=s ds=s | -", "1 2 2 3"],
  ["D.S. and To Coda in one bar", "segno=s | to=c ds=s | - | coda=c", "1 2 1 2 4"],
  // --- as printed, without <sound>
  ["words only: D.C. al Fine", '- | "Fine" | - | "D.C. al Fine"', "1 2 3 4 1 2"],
  ["words only: Da Capo al Coda", '- | "To Coda" | - | "Da Capo al Coda" | "Coda"', "1 2 3 4 1 2 5"],
  ["signs and words: D.S. al Coda", '- | % | "To Coda" | - | "D.S. al Coda" | O', "1 2 3 4 5 2 3 6"],
  ["the coda's sign at both places", '- | % | O | - | "D. S. al Coda" | O | -', "1 2 3 4 5 2 3 6 7"],
  ["two codas by their signs", '% | O | "D.S. al Coda" | O | % | O | "D.S. al Coda" | O', "1 2 3 1 2 4 5 6 7 5 6 8"],
  ["D.S. and D.S.S.", '% | % | "D.S. al Fine" | - | "D.S.S. al Fine" | -', "1 2 3 1 2 3 4 5 2 3 4 5 6"],
  ["dal segno al fine, with a repeat before", '- | % <: | "Fine" :> | - | "Dal Segno al Fine"', "1 2 3 2 3 4 5 2 3"],
  ["al Coda goes by a Fine, al Fine by a To Coda", '- | "To Coda" | "Fine" | "D.C. al Coda" | "Coda" | "D.C. al Fine"', "1 2 3 4 1 2 5 6 1 2 3"],
  ["D.C. al Fine, the Fine not written: the final bar line", '- | || | - | "D.C. al Fine"', "1 2 3 4 1 2"],
  // --- no jump
  ["a D.S. without a segno", "- | ds=s | -", "1 2 3"],
  ["a Fine, a segno and a coda without a jump", "segno=s | to=c | fine | coda=c", "1 2 3 4"],
  ["other words", '"Discantus" | "da cantare" | "con fine espressione" | "D. Scarlatti" | "D.Cello"', "1 2 3 4 5"],
  ["one bracket only", "<: - | [1 ] :> | -", "1 2 1 3"],
  ["a repeat three times, then the next", "<: - | :>3 | - | :>", "1 2 1 2 1 2 3 4 3 4"],
];

for (const [what, s, hand] of CASES) {
  test(what, () => {
    const xml = score(s), count = s.split(" | ").length;
    assert.equal(bars(playOrder(xml)), hand);
    const r = engine.load(xml, { width: 900, scale: 40 })!;
    const m = timemapMarks(r.timemap, r.expansion, r.written);
    // the bars drawn, in the order of the page
    const drawn = [...r.pages.join("").matchAll(/<g id="([^"]+)" class="measure\b/g)].map((x) => x[1]);
    assert.equal(drawn.length, count);
    const played = m.measures.map((x) => drawn.indexOf(x.id));
    assert.equal(bars(played), hand, "the picture");
    assert.deepEqual(m.measures.map((x) => x.bar), played, "a bar's number is its place in the score");
    assert.equal(m.bars, count);
    assert.deepEqual(m.measures.map((x) => Math.round(x.t / 2000)), played.map((_, i) => i));
    const ons = smfToEvents(r.midi, { at: m.qt }).filter((e) => (e.msg[0] & 0xf0) === 0x90);
    assert.deepEqual(ons.map((e) => e.msg[1]), played.map(key), "the sound");
    assert.deepEqual(ons.map((e) => Math.round(e.t / 2000)), played.map((_, i) => i));
    const notes = m.notes.flatMap((n) => n.on);
    assert.equal(notes.length, played.length);
    for (const id of notes) assert.ok(r.pages.some((p) => p.includes(`id="${id}"`)), "the note played is on the page");
    // bars repeated: as written, wherever they are in the order
    {
      const end = barEndings(xml, m.bars);
      for (let b = 1; b < count; b++) {
        if (!played.includes(b - 1) || !played.includes(b)) continue;
        const l = repeatOf(m.measures, end, b - 1, b)!;
        assert.deepEqual(l.places.map((p) => m.measures[p].bar), [b - 1, b].filter((x) => !l.skipped.includes(x)));
        assert.ok(repeatSpans(m.measures, l.places, m.end).length <= l.places.length);
      }
    }
    assert.ok(playLength(startRepeats(xml)).bars >= played.length, "the length check knows of every bar");
  });
}

test("marks that stand in another part than the first", () => {
  assert.equal(bars(playOrder(score('- | "Fine" | - | dc', true))), "1 2 3 4 1 2");
});

test("time-only: the times a jump or To Coda is for", () => {
  const xml = score("<: - | to=c | :> | coda=c").replace('tocoda="c"', 'tocoda="c" time-only="2"');
  assert.equal(bars(playOrder(xml)), "1 2 3 1 2 4");
  const twice = score("- | dc").replace('dacapo="yes"', 'dacapo="yes" time-only="1,2"');
  assert.equal(bars(playOrder(twice)), "1 2 1 2 1 2");
});

test("the way back has the tempo it had", () => {
  const xml = score("q=120 | segno=s | fine | q=60 | ds=s");
  const r = engine.load(xml, { width: 900, scale: 40 })!, m = timemapMarks(r.timemap, r.expansion);
  assert.deepEqual(m.measures.map((x) => x.t), [0, 2000, 4000, 6000, 10000, 14000, 16000]);
});

test("a score played in another order is transposed once, and layout() keeps its bars", () => {
  const xml = score("- | segno=x | to=x | ds=x | coda=x");
  const r = engine.load(xml, { width: 900, scale: 40, transpose: 3 })!, m = timemapMarks(r.timemap, r.expansion);
  const ons = smfToEvents(r.midi).filter((e) => (e.msg[0] & 0xf0) === 0x90).map((e) => e.msg[1]);
  assert.deepEqual(ons, [0, 1, 2, 3, 1, 2, 4].map((b) => key(b) + 3));
  const again = engine.layout({ width: 400, scale: 30, transpose: 3 }).join("");
  for (const x of m.measures) assert.ok(again.includes(`id="${x.id}" class="measure`));
});

test("marks by the thousand: refused before the engraver, and at once", () => {
  const many = score(Array.from({ length: 2100 }, () => '"D.C."').join(" | "));
  const t = performance.now();
  assert.ok(tooLongToPlay(playLength(many)));
  assert.ok(performance.now() - t < 1500);
  assert.equal(playOrder(many, 5000).length, 5000);
  assert.equal(inOrder("<mei/>", [0]), null);
});

test("a bar first played after a later one, and a bar never played: names, brackets and meters are the written bars'", () => {
  // [the score, its bars as played, the group of brackets each written bar is in]
  for (const [s, hand, ends] of [
    ["<: - | [1 dc | - ] :> | [2 - ] | -", "1 2 1 4 5", [-1, 0, 0, 0, -1]], // the D.C. inside the first bracket
    ["- | ds=s | - | segno=s | dc", "1 2 4 5 1 2 3 4 5", [-1, -1, -1, -1, -1]],
  ] as const) {
    // the third bar is in 3/4, the ones after it in 4/4 again
    const xml = score(s).replace('<measure number="3">', '<measure number="3"><attributes><time><beats>3</beats><beat-type>4</beat-type></time></attributes>');
    const r = engine.load(xml, { width: 900, scale: 40 })!, m = timemapMarks(r.timemap, r.expansion, r.written);
    const order = playOrder(xml);
    assert.equal(bars(order), hand);
    const drawn = [...r.pages.join("").matchAll(/<g id="([^"]+)" class="measure\b/g)].map((x) => x[1]);
    assert.deepEqual(m.measures.map((x) => [x.bar, x.id]), order.map((b) => [b, drawn[b]]));
    assert.equal(m.bars, 5);
    assert.deepEqual(barEndings(xml, m.bars).map((e) => e?.group ?? -1), ends);
    assert.deepEqual(barMeters(xml, m.bars).map((x) => x.beats), [4, 4, 3, 3, 3]);
  }
});

test("a bar full of small marks and a jump is read at once, however large the file", () => {
  const jump = '<direction><direction-type><words>D.C.</words></direction-type><sound dacapo="yes"/></direction>';
  const n = 3.6e6;
  for (const [what, much] of [
    ["directions", `${jump}<direction><direction-type><words>dolce</words></direction-type></direction>${"<direction/>".repeat(n / 12)}`],
    ["directions before the jump", "<direction/>".repeat(n / 12) + jump],
    ["a time signature of beats", `${jump}<attributes><time>${"<beats>4</beats>".repeat(n / 16)}</time></attributes>`],
  ]) {
    const xml = score("- | - | -").replace('<measure number="2">', () => `<measure number="2">${much}`);
    assert.ok(xml.length > n);
    const t = performance.now();
    checkScore(xml);
    assert.equal(bars(playOrder(xml)), "1 2 1 2 3", what);
    meterOf(xml);
    barMeters(xml, countBars(xml));
    const took = performance.now() - t;
    assert.ok(took < 2500, `${what}: ${Math.round(took)} ms`); // some 0.1 s; it was minutes
  }
});

test("marks the engraver crashes on: the score is read again without them, and still played in their order", async (t) => {
  t.mock.method(console, "warn", () => {});
  let made = 0;
  const desk = scoreDesk(() => (made++, createEngine()), null);
  const open = async (s: string, first?: () => void) => {
    const xml = score(s), pages: string[] = [];
    const r = (await desk.load(xml, { width: 900, scale: 40 }, { more: (p) => pages.push(p.svg), first }))!;
    const m = timemapMarks(r.timemap, r.expansion, r.written);
    const drawn = [...pages.join("").matchAll(/<g id="([^"]+)" class="measure\b/g)].map((x) => x[1]);
    assert.equal(bars(m.measures.map((x) => drawn.indexOf(x.id))), bars(playOrder(xml)), s);
    const ons = smfToEvents(r.midi).filter((e) => (e.msg[0] & 0xf0) === 0x90).map((e) => e.msg[1]);
    assert.deepEqual(ons, playOrder(xml).map(key), "the sound");
    return pages.join("");
  };
  const crash = "coda=c | :> | to=c | <: - | dc";
  const svg = await open(crash);
  assert.equal(made, 2, "one engine crashed (if this is 1, the engraver was mended: all of this can go)");
  assert.match(svg, /To Coda/, "the signs are still in the picture");
  await open(crash);
  assert.equal(made, 2, "known by then: no second crash");
  await open("- | to=c | dc | coda=c");
  assert.equal(made, 2, "the new engine reads the next score");
});
