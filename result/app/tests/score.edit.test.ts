// Correcting a score note by note (src/score/edit.ts): after every correction each bar is as long as before, and chords,
// ties, beams, tuplets, grace notes and accidentals are in order (_scorecheck.ts reads the result on its own).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { addNote, editXml, hasHands, nextNote, noteInfo, notesIn, openEdit, removeNotes, savedXml, shiftNotes, staffPitch, stretchNotes, toHand, type Edited, type EditScore, type Outcome } from "../src/score/edit.ts";
import { checkScore, readScoreFile } from "../src/score/mxl.ts";
import { checkEdit } from "./_scorecheck.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
interface N { p?: string; d: number; type?: string; v?: number; s?: number; tie?: string; chord?: boolean; id?: string; tail?: string }
/** "C4", "F#4", "Bb3" */
const pitch = (p: string) => {
  const m = /^([A-G])(#|b)?(\d)$/.exec(p)!;
  return `<pitch><step>${m[1]}</step>${m[2] ? `<alter>${m[2] === "#" ? 1 : -1}</alter>` : ""}<octave>${m[3]}</octave></pitch>`;
};
const TYPES: Record<number, string> = { 1: "16th", 2: "eighth", 3: "eighth", 4: "quarter", 6: "quarter", 8: "half", 12: "half", 16: "whole" };
/** divisions 4: a quarter is 4 */
const note = (n: N) => `<note${n.id ? ` id="${n.id}"` : ""}>${n.chord ? "<chord/>" : ""}${n.p ? pitch(n.p) : "<rest/>"}<duration>${n.d}</duration>${n.tie ?? ""}<voice>${n.v ?? 1}</voice><type>${n.type ?? TYPES[n.d]}</type>${[3, 6, 12].includes(n.d) ? "<dot/>" : ""}<staff>${n.s ?? 1}</staff>${(n.tail ?? "")}</note>`;
const back = (d: number) => `<backup><duration>${d}</duration></backup>`;
const head = (staves = 2, fifths = 0) => `<attributes><divisions>4</divisions><key><fifths>${fifths}</fifths></key><time><beats>4</beats><beat-type>4</beat-type></time><staves>${staves}</staves><clef number="1"><sign>G</sign><line>2</line></clef>${staves > 1 ? `<clef number="2"><sign>F</sign><line>4</line></clef>` : ""}</attributes>`;
const score = (...bars: string[]) => `<?xml version="1.0" encoding="UTF-8"?><score-partwise version="4.0"><part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list><part id="P1">${bars.map((b, i) => `<measure number="${i + 1}">${i ? "" : head()}${b}</measure>`).join("")}</part></score-partwise>`;
const LEFT = back(16) + note({ d: 16, p: "C3", v: 5, s: 2, id: "L" });

const open = (xml: string): EditScore => { const s = openEdit(xml); assert.ok(s); return s; };
/** The correction, checked: nothing wrong in it, no bar of another length. */
function ok(s: EditScore, r: Outcome): Edited {
  assert.ok(!("why" in r), `refused: ${(r as { why: string }).why}`);
  const a = checkEdit(editXml(s)), b = checkEdit(editXml(r.score));
  assert.deepEqual(b.faults, a.faults);
  assert.deepEqual(b.bars, a.bars);
  checkScore(savedXml(editXml(r.score)));
  return r;
}
const heard = (s: EditScore) => checkEdit(editXml(s)).sound.map((x) => `${+x.t.toFixed(2)}:${x.midi}/${+x.dur.toFixed(2)}`);
const why = (r: Outcome) => ("why" in r ? r.why : "done");
const at = (s: EditScore, id: string) => noteInfo(s, [id])[0];
const text = (s: EditScore, id: string) => new RegExp(`<note[^>]* id="${id}"[^>]*>.*?</note>`, "s").exec(editXml(s))![0];

test("what is kept is the score itself: opening changes nothing that is heard, and our ids are not written", () => {
  const s = open(score(note({ d: 4, p: "C5" }) + note({ d: 12, p: "D5", id: "mine" }) + LEFT));
  const kept = savedXml(editXml(s));
  assert.doesNotMatch(kept, /og-/);
  assert.match(kept, /id="mine"/);
  assert.deepEqual(checkEdit(kept).sound.map((x) => x.midi), [48, 72, 74]);
  assert.equal(openEdit("<score-partwise></score-partwise>"), null);
  assert.equal(openEdit("not a score"), null);
});

test("pitch: a semitone, an octave, spelled by the key and with the accidentals the bar needs", () => {
  const s = open(score(note({ d: 4, p: "F5", id: "a" }) + note({ d: 4, p: "F5", id: "b" }) + note({ d: 8, p: "G5", id: "c" }) + LEFT));
  const up = ok(s, shiftNotes(s, ["a"], 1));
  assert.deepEqual(up.keys, [78]);
  assert.deepEqual(up.bars, [0]);
  assert.match(text(up.score, "a"), /<step>F<\/step><alter>1<\/alter>.*<accidental[^>]*>sharp</s);
  assert.match(text(up.score, "b"), /<accidental[^>]*>natural</, "the next F needs its natural now");
  const again = ok(up.score, shiftNotes(up.score, ["a"], -1));
  assert.doesNotMatch(text(again.score, "b"), /<accidental/);
  assert.equal(at(ok(s, shiftNotes(s, ["a", "c"], -12)).score, "c").key, 67);
  const top = open(score(note({ d: 16, p: "C8", id: "a" }) + LEFT));
  assert.equal(why(shiftNotes(top, ["a"], 1)), "range");
});

test("pitch: a tied note moves as a whole, over the bar line too", () => {
  const T = (type: string) => `<notations><tied type="${type}"/></notations>`;
  const s = open(score(
    note({ d: 12, p: "E5" }) + note({ d: 4, p: "G5", id: "a", tie: '<tie type="start"/>', tail: T("start") }) + LEFT,
    note({ d: 8, p: "G5", id: "b", tie: '<tie type="stop"/>', tail: T("stop") }) + note({ d: 8, p: "E5" }) + back(16) + note({ d: 16, p: "D3", v: 5, s: 2 })));
  assert.ok(heard(s).includes("3:79/3"));
  for (const id of ["a", "b"]) {
    const r = ok(s, shiftNotes(s, [id], 2));
    assert.ok(heard(r.score).includes("3:81/3"), id);
  }
  // one end deleted: the tie does not hang in the air (ok() reads that)
  assert.ok(!heard(ok(s, removeNotes(s, ["a"])).score).some((x) => x.includes(":79")));
});

test("delete: a rest in its place, a chord keeps its other notes and its value", () => {
  const s = open(score(note({ d: 4, p: "C5", id: "a" }) + note({ d: 4, p: "E5", chord: true, id: "b" }) + note({ d: 4, p: "D5", id: "c" }) + note({ d: 8, p: "G5" }) + LEFT));
  assert.deepEqual(heard(ok(s, removeNotes(s, ["a"])).score), ["0:48/4", "0:76/1", "1:74/1", "2:79/2"]);
  const r = ok(s, removeNotes(s, ["c"]));
  assert.deepEqual(heard(r.score), ["0:48/4", "0:72/1", "0:76/1", "2:79/2"]);
  assert.match(editXml(r.score), /<rest\/?>/);
  const none = ok(s, removeNotes(s, notesIn(s, 0, 0)));
  assert.deepEqual(heard(none.score), []);
});

test("delete: a beam loses one note and stays a beam, or goes", () => {
  const e = (p: string, id: string, b: string) => note({ d: 2, p, id, tail: `<beam number="1">${b}</beam>` });
  const s = open(score(e("C5", "a", "begin") + e("D5", "b", "continue") + e("E5", "c", "continue") + e("F5", "d", "end") + note({ d: 8, p: "G5" }) + LEFT));
  for (const ids of [["a"], ["b"], ["d"], ["a", "b"], ["b", "c"], ["a", "c"]]) ok(s, removeNotes(s, ids));
});

test("a tuplet stays whole: a note of it is deleted, moved or raised, its length is not changed beyond it", () => {
  const TM = "<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>";
  const x = (p: string, id: string, t = "") => `<note id="${id}">${pitch(p)}<duration>4</duration><voice>1</voice><type>eighth</type>${TM}<staff>1</staff>${t ? `<notations><tuplet type="${t}"/></notations>` : ""}</note>`;
  const xml = score(x("C5", "a", "start") + x("D5", "b") + x("E5", "c", "stop") + note({ d: 12, p: "G5" }) + note({ d: 24, type: "half", p: "A5" }) + back(48) + note({ d: 48, type: "whole", p: "C3", v: 5, s: 2 })).replace("<divisions>4<", "<divisions>12<");
  const s = open(xml.replace(/<duration>12<\/duration>(.*?)<type>half<\/type><dot\/>/, "<duration>12</duration>$1<type>quarter</type>"));
  assert.deepEqual(checkEdit(editXml(s)).faults, []);
  for (const id of ["a", "b", "c"]) {
    ok(s, removeNotes(s, [id]));
    ok(s, shiftNotes(s, [id], 1));
    ok(s, toHand(s, [id], 1));
    for (const how of ["half", "double", "dot"] as const) { const r = stretchNotes(s, [id], how); if (!("why" in r)) ok(s, r); }
  }
  ok(s, toHand(s, ["a", "b", "c"], 1));
  ok(s, removeNotes(s, ["a", "b", "c"]));
});

test("length: halve leaves a rest, double and dot take rests only, a chord goes together", () => {
  const s = open(score(note({ d: 4, p: "C5", id: "a" }) + note({ d: 4, p: "E5", chord: true, id: "b" }) + note({ d: 4 }) + note({ d: 8, p: "G5", id: "c" }) + LEFT));
  const sum = (r: Edited, id: string) => checkEdit(editXml(r.score)).sound.find((x) => x.id === id)!.dur;
  const half = ok(s, stretchNotes(s, ["a"], "half"));
  assert.deepEqual([sum(half, "a"), sum(half, "b")], [0.5, 0.5]);
  assert.equal(sum(ok(s, stretchNotes(s, ["a"], "double")), "a"), 2);
  const dot = ok(s, stretchNotes(s, ["b"], "dot"));
  assert.equal(sum(dot, "b"), 1.5);
  assert.equal(sum(ok(dot.score, stretchNotes(dot.score, ["b"], "dot")), "b"), 1, "again: the dot goes");
  assert.equal(why(stretchNotes(s, ["c"], "double")), "room");
  assert.equal(why(stretchNotes(s, ["a", "c"], "double")), "room", "all of them or none");
});

test("the other hand: one note, a selection, a range of bars; what is heard stays the same", () => {
  assert.ok(hasHands(open(score(note({ d: 16, p: "C5" }) + LEFT))));
  const bar = note({ d: 4, p: "C5", id: "a" }) + note({ d: 4, p: "C4", chord: true, id: "b" }) + note({ d: 4, p: "D5", id: "c" }) + note({ d: 8, p: "E5" });
  const s = open(score(bar + LEFT, note({ d: 16, p: "F4" }) + back(16) + note({ d: 16, v: 5, s: 2 })));
  const was = heard(s);
  const one = ok(s, toHand(s, ["b"], 1));
  assert.equal(at(one.score, "b").hand, 1);
  assert.equal(at(one.score, "a").hand, 0);
  assert.deepEqual(heard(one.score), was);
  assert.deepEqual(one.ids, ["b"]);
  const home = ok(one.score, toHand(one.score, ["b"], 0));
  assert.equal(at(home.score, "b").hand, 0);
  assert.deepEqual(heard(home.score), was);
  const all = ok(s, toHand(s, notesIn(s, 0, 1, 0), 1));
  assert.deepEqual(notesIn(all.score, 0, 1, 0), []);
  assert.deepEqual(heard(all.score), was);
  assert.deepEqual(all.bars, [0, 1]);
  assert.equal(why(toHand(s, ["L"], 1)), "none");
});

test("the other hand of a score with one part for each hand", () => {
  const one = (id: string, body: string) => `<part id="${id}"><measure number="1">${head(1)}${body}</measure></part>`;
  const s = open(`<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>R</part-name></score-part><score-part id="P2"><part-name>L</part-name></score-part></part-list>${one("P1", note({ d: 8, p: "C5", id: "a" }) + note({ d: 8, p: "C4", id: "b" }))}${one("P2", note({ d: 16 }))}</score-partwise>`);
  const was = heard(s), r = ok(s, toHand(s, ["b"], 1));
  assert.equal(at(r.score, "b").hand, 1);
  assert.deepEqual(heard(r.score).sort(), was.sort());
});

test("a note put in: into the chord of the note beside, or in place of a rest", () => {
  const s = open(score(note({ d: 4, p: "C5", id: "a" }) + note({ d: 4, id: "r" }) + note({ d: 8, p: "G5" }) + LEFT));
  const chord = ok(s, addNote(s, "a", { step: "E", octave: 5 }));
  assert.deepEqual(chord.keys, [76]);
  assert.ok(heard(chord.score).includes("0:76/1"));
  assert.equal(why(addNote(chord.score, "a", { step: "E", octave: 5 })), "none", "it is there already");
  const rest = ok(s, addNote(s, "r", { step: "F", octave: 5 }));
  assert.ok(heard(rest.score).some((x) => x.startsWith("1:77")));
  assert.deepEqual(staffPitch(s, "a", 0), { step: "F", octave: 5 });
  assert.deepEqual(staffPitch(s, "L", 8), { step: "G", octave: 2 });
});

test("a score is not changed by its corrections: undo is the one before", () => {
  const s = open(score(note({ d: 16, p: "C5", id: "a" }) + LEFT)), was = editXml(s);
  ok(s, shiftNotes(s, ["a"], 1));
  ok(s, removeNotes(s, ["a"]));
  assert.equal(editXml(s), was);
});

test("any corrections on scores of the library leave them valid", async () => {
  const lib = JSON.parse(readFileSync(`${root}/score-library/index.json`, "utf8")).pieces as { id: string; file: string }[];
  let seed = 11;
  const rnd = () => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
  const pick = <T>(a: readonly T[]): T => a[Math.floor(rnd() * a.length)];
  let done = 0;
  for (let i = 3; i < lib.length; i += 26) {
    let s = open(await readScoreFile(new Uint8Array(readFileSync(`${root}/${lib[i].file}`))));
    let was = checkEdit(editXml(s));
    for (let o = 0; o < 8; o++) {
      const b = Math.floor(rnd() * s.parts[0].bars.length), all = notesIn(s, b, b);
      if (!all.length) continue;
      const ids = rnd() < 0.6 ? [pick(all)] : all.filter(() => rnd() < 0.5);
      if (!ids.length) continue;
      const op = pick(["shift", "octave", "remove", "half", "double", "dot", "right", "left", "add"] as const);
      const r = op === "shift" ? shiftNotes(s, ids, pick([1, -1])) : op === "octave" ? shiftNotes(s, ids, pick([12, -12])) : op === "remove" ? removeNotes(s, ids)
        : op === "right" ? toHand(s, ids, 0) : op === "left" ? toHand(s, ids, 1) : op === "add" ? addNote(s, ids[0], { step: pick([..."CDEFGAB"]), octave: 4 }) : stretchNotes(s, ids, op);
      if ("why" in r) continue;
      const now = checkEdit(editXml(r.score)), what = `${lib[i].id} bar ${b} ${op} ${ids.length}`;
      assert.deepEqual(now.faults.filter((f) => !was.faults.includes(f)), [], what);
      assert.deepEqual(now.bars, was.bars, what);
      if (op === "right" || op === "left") {
        const set = (l: typeof now) => [...new Set(l.sound.map((x) => `${x.t.toFixed(3)}:${x.midi}`))].sort();
        assert.deepEqual(set(now), set(was), what);
      }
      checkScore(savedXml(editXml(r.score)));
      s = r.score;
      was = now;
      done++;
    }
  }
  assert.ok(done > 120, `${done} corrections`);
});

test("the next and the last note of the same hand: over rests and bar lines, the top note of a chord, the end stays", () => {
  const s = open(score(
    note({ d: 4, p: "C5", id: "a" }) + note({ d: 4 }) + note({ d: 8, p: "C5", id: "b" }) + note({ d: 8, p: "E5", chord: true, id: "c" }) + LEFT,
    note({ d: 16 }) + back(16) + note({ d: 16, p: "D3", v: 5, s: 2, id: "M" }),
    note({ d: 16, p: "G5", id: "d" }) + back(16) + note({ d: 16, v: 5, s: 2 })));
  assert.equal(nextNote(s, "a", 1), "c");
  assert.equal(nextNote(s, "b", 1), "d");
  assert.equal(nextNote(s, "d", -1), "c");
  assert.equal(nextNote(s, "c", -1), "a");
  assert.equal(nextNote(s, "L", 1), "M");
  assert.equal(nextNote(s, "M", 1), null);
  assert.equal(nextNote(s, "a", -1), null);
  assert.equal(nextNote(s, "gone", 1), null);
});
