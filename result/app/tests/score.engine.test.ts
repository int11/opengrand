// The real engine (src/score/engine.ts = Verovio) on the bundled sample: it draws pages whose measure / note ids are
// the timemap's, and its MIDI becomes the player's messages - the bars and the sound come from one source.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const { createEngine } = await import("../src/score/engine.ts");
const { smfToEvents, timemapMarks } = await import("../src/score/timeline.ts");

const SAMPLE = readFileSync(join(import.meta.dirname, "..", "score-samples", "minuet_g.musicxml"), "utf8");

test("Verovio: the sample draws, the timemap gives 16 measures found in the SVG, the MIDI gives every note and the pedal", async () => {
  const eng = await createEngine();
  const r = eng.load(SAMPLE, { width: 800, scale: 40 });
  assert.ok(r, "loaded");
  const svg = r.pages.join("");
  assert.match(r.pages[0], /^<svg/);
  const marks = timemapMarks(r.timemap);
  assert.equal(marks.measures.length, 16);
  for (const m of marks.measures) assert.ok(svg.includes(`id="${m.id}" class="measure"`), `measure ${m.id} drawn`);
  const noteIds = new Set(marks.notes.flatMap((n) => n.on));
  for (const id of noteIds) assert.ok(svg.includes(`id="${id}"`), `note ${id} drawn`);
  // 3/4 at 112 bpm, 16 bars = 48 beats
  assert.ok(Math.abs(marks.end - (48 * 60000) / 112) < 5, `ends at ${marks.end}`);
  assert.equal(marks.measures[1].t, Math.round((3 * 60000) / 112));
  const ev = smfToEvents(r.midi);
  const ons = ev.filter((e) => (e.msg[0] & 0xf0) === 0x90);
  const offs = ev.filter((e) => (e.msg[0] & 0xf0) === 0x80);
  assert.equal(ons.length, noteIds.size, "one note on per drawn note");
  assert.equal(offs.length, ons.length, "every note ends");
  assert.ok(ev.every((e) => (e.msg[0] & 0x0f) === 0), "channel 1");
  assert.deepEqual(ev.filter((e) => e.msg[0] === 0xb0).map((e) => [e.msg[1], e.msg[2]]), [[64, 127], [64, 0]], "the last bar's pedal");
  assert.equal(ons[0].t, 0);
  assert.deepEqual([...ons.slice(0, 4)].map((e) => e.msg[1]).sort(), [55, 59, 62, 74], "D5 over the G chord");
  // the sound and the picture agree: each note on is at the time the timemap starts a note
  const starts = new Set(marks.notes.filter((n) => n.on.length).map((n) => n.t));
  for (const e of ons) assert.ok([...starts].some((t) => Math.abs(t - e.t) <= 2), `note at ${e.t} ms has a timemap start`);
  // a new width redraws with the same ids
  const narrow = eng.layout({ width: 360, scale: 34 }).join("");
  for (const m of marks.measures) assert.ok(narrow.includes(`id="${m.id}"`));
  assert.equal(eng.load("<score-partwise><nonsense/>", { width: 800, scale: 40 }), null, "no measures");
  assert.equal(eng.load("garbage", { width: 800, scale: 40 }), null);
});

test("Verovio: transpose re-engraves in the new key and the MIDI follows; pages of a set height; staves = 2", async () => {
  const { smfStaves } = await import("../src/score/timeline.ts");
  const eng = await createEngine();
  const base = eng.load(SAMPLE, { width: 800, scale: 40 })!;
  const keys = (r: { midi: Uint8Array }) => smfToEvents(r.midi).filter((e) => (e.msg[0] & 0xf0) === 0x90).map((e) => e.msg[1]);
  const k0 = keys(base);
  assert.equal(smfStaves(base.midi), 2, "right and left hand");
  const up = eng.load(SAMPLE, { width: 800, scale: 40, transpose: 2 })!;
  assert.deepEqual(keys(up), k0.map((k) => k + 2), "every note two semitones up");
  assert.notEqual(up.pages[0], base.pages[0], "the picture changes (A major)");
  assert.equal(timemapMarks(up.timemap).measures.length, 16);
  const down = eng.load(SAMPLE, { width: 800, scale: 40, transpose: -40 })!;
  assert.deepEqual(keys(down), k0.map((k) => k - 12), "clamped to an octave down");
  // a redraw keeps the transposition (layout does not load again)
  eng.load(SAMPLE, { width: 800, scale: 40, transpose: 5 });
  const svgA = eng.layout({ width: 600, scale: 40, transpose: 5 }).join("");
  assert.ok(svgA.length > 0);
  // paged: pages of the view's height, more than one
  const paged = eng.layout({ width: 800, scale: 60, pageHeight: 500, transpose: 5 });
  assert.ok(paged.length > 1, `${paged.length} pages`);
  const long = eng.layout({ width: 800, scale: 60, transpose: 5 });
  assert.equal(long.length, 1, "one long page");
});

test("the strip of an imported score's first bars is the picture the library has, and the next score is laid out as ever", async () => {
  const { firstLine } = await import("../src/score/incipit.ts");
  const { readScoreFile } = await import("../src/score/mxl.ts");
  const lib = join(import.meta.dirname, "..", "score-library");
  const piece = JSON.parse(readFileSync(join(lib, "index.json"), "utf8")).pieces[0] as { id: string; file: string };
  const eng = await createEngine();
  const plain = () => eng.load(SAMPLE, { width: 800, scale: 40, noHeader: true })!.pages.map((p) => /<svg[^>]*?width="[^"]*" height="[^"]*"/.exec(p)![0] + (p.match(/class="system"/g) ?? []).length);
  const before = plain();
  const pic = await firstLine(await readScoreFile(new Uint8Array(readFileSync(join(lib, "..", piece.file)))), (xml) => eng.load(xml, { width: 0, scale: 40, strip: true })?.pages[0]);
  assert.equal(pic!.svg, readFileSync(join(lib, "incipits", `${piece.id}.svg`), "utf8").replace(/^<!--\w+-->/, ""));
  assert.deepEqual(plain(), before);
});
