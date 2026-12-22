// The tempo a score starts in, the note it is counted in, and the repeat signs a file leaves out
// (src/score/{tempo,repeats}.ts).
import { test } from "node:test";
import assert from "node:assert/strict";

const { hasTempo, tempoUnit, withTempo } = await import("../src/score/tempo.ts");
const { startRepeats } = await import("../src/score/repeats.ts");
const { createEngine } = await import("../src/score/engine.ts");
const { timemapMarks } = await import("../src/score/timeline.ts");
const engine = await createEngine();

const time = (b: number, t: number) => `<attributes><divisions>4</divisions><time><beats>${b}</beats><beat-type>${t}</beat-type></time></attributes>`;
const note = (d: number, step = "C") => `<note><pitch><step>${step}</step><octave>5</octave></pitch><duration>${d}</duration><type>${({ 2: "eighth", 4: "quarter", 8: "half", 16: "whole" } as Record<number, string>)[d]}</type></note>`;
const score = (...bars: string[]) => '<score-partwise version="3.1"><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">'
  + bars.map((b, i) => `<measure number="${i + 1}">${b}</measure>`).join("") + "</part></score-partwise>";
const metronome = (unit: string, dot: boolean, n: number) => `<direction><direction-type><metronome><beat-unit>${unit}</beat-unit>${dot ? "<beat-unit-dot/>" : ""}<per-minute>${n}</per-minute></metronome></direction-type></direction>`;

test("the note a tempo is counted in: the metronome mark's, else the beat of the time signature", () => {
  const of = (b: number, t: number, more = "") => tempoUnit(score(time(b, t) + more + note(4)));
  assert.deepEqual([of(4, 4), of(3, 4), of(6, 8), of(9, 8), of(12, 8), of(2, 2)], [1, 1, 1.5, 1.5, 1.5, 2]);
  assert.equal(of(6, 8, metronome("eighth", false, 120)), 0.5);
  assert.equal(of(3, 4, metronome("half", true, 60)), 3);
  assert.equal(tempoUnit(score(time(3, 4) + note(4), metronome("eighth", false, 100) + note(4))), 1, "a later mark does not say how the start is counted");
});

test("a tempo is put in only where the piece names none at its start", () => {
  const none = score(time(2, 4) + note(4) + note(4), metronome("quarter", false, 50) + note(8));
  assert.ok(!hasTempo(none));
  assert.ok(hasTempo(score(time(2, 4) + metronome("quarter", false, 90) + note(8))));
  assert.ok(hasTempo(score('<sound tempo="70"/>' + time(2, 4) + note(8))));
  const at = (xml: string, bpm?: number) => engine.load(xml, { width: 900, scale: 40, bpm })!.timemap.find((e) => e.tempo)?.tempo;
  assert.equal(at(none, 60), 60);
  assert.equal(at(score(time(2, 4) + metronome("quarter", false, 90) + note(8)), 60), 90, "the file's own wins");
  for (const bad of [undefined, 0, -3, NaN, Infinity]) assert.equal(withTempo(none, bad), none);
});

test("a tempo put in: an upbeat keeps its place, and the piece lasts as long as the tempo says", () => {
  const xml = '<score-partwise version="3.1"><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">'
    + `<measure number="0" implicit="yes">${time(2, 4)}${note(2)}</measure><measure number="1">${note(8)}</measure></part></score-partwise>`;
  const m = timemapMarks(engine.load(xml, { width: 900, scale: 40, bpm: 60 })!.timemap);
  assert.deepEqual(m.measures.map((x) => Math.round(x.t)), [0, 500]);
  assert.equal(Math.round(m.end), 2500);
});

test("|: A :| B :| plays A A B B; what is written in full is left alone", () => {
  const fwd = '<barline location="left"><repeat direction="forward"/></barline>', back = '<barline location="right"><repeat direction="backward"/></barline>';
  const order = (xml: string) => {
    const r = engine.load(xml, { width: 900, scale: 40 })!;
    return timemapMarks(r.timemap, r.expansion).measures.map((m) => m.bar);
  };
  const xml = score(time(2, 4) + fwd + note(8), note(8, "D") + back, note(8, "E"), note(8, "F") + back);
  assert.deepEqual(order(xml), [0, 1, 0, 1, 2, 3, 2, 3]);
  const full = startRepeats(xml);
  assert.notEqual(full, xml);
  assert.equal(startRepeats(full), full, "once");
  const bare = score(time(2, 4) + note(8) + back, note(8, "D") + back);
  assert.deepEqual(order(bare), [0, 0, 1, 1], "no start sign anywhere");
  const one = score(time(2, 4) + note(8), note(8, "D") + back, note(8, "E"));
  assert.equal(startRepeats(one), one);
});
