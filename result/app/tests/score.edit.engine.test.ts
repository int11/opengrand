// A corrected score through the real engraver: each note drawn is the note of the MusicXML that is corrected (its id
// survives markTuplets, shortGraces, startRepeats and Verovio), and the sound the engraver gives is the corrected one,
// also as a song of the piano (KSO).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { test } from "node:test";
import { checkKso, readSmf, smfToKso } from "../src/protocol/kso.ts";
import { editXml, notesIn, openEdit, removeNotes, savedXml, shiftNotes, toHand } from "../src/score/edit.ts";
import { createEngine } from "../src/score/engine.ts";
import { readScoreFile } from "../src/score/mxl.ts";
import { smfStaves } from "../src/score/timeline.ts";
import { checkEdit } from "./_scorecheck.ts";

const root = fileURLToPath(new URL("..", import.meta.url));
const lib = JSON.parse(readFileSync(`${root}/score-library/index.json`, "utf8")).pieces as { id: string; file: string }[];
const read = (p: { file: string }) => readScoreFile(new Uint8Array(readFileSync(`${root}/${p.file}`)));
const size = { width: 1100, scale: 50, noHeader: true, chunkHeight: 900 };

test("every note of the score is drawn under its own id, and no other", async () => {
  const e = await createEngine();
  let notes = 0;
  for (let i = 5; i < lib.length; i += 39) {
    const xml = editXml(openEdit(await read(lib[i]))!);
    const r = e.load(xml, size);
    assert.ok(r, lib[i].id);
    const want = new Set([...xml.matchAll(/<note\b(?=[^>]*\bid="([^"]*)")[^>]*>(?:(?!<\/note>)[^])*?<pitch>/g)].map((m) => m[1]));
    const got = new Set([...r.pages.join("").matchAll(/<g\b(?=[^>]*\bclass="note\b)(?=[^>]*\bid="([^"]*)")/g)].map((m) => m[1]));
    assert.deepEqual([...want].filter((x) => !got.has(x)), [], `${lib[i].id}: not drawn`);
    assert.deepEqual([...got].filter((x) => !want.has(x)), [], `${lib[i].id}: unknown`);
    notes += want.size;
  }
  assert.ok(notes > 8000, `${notes} notes`);
});

test("the sound is the corrected one, on the staff of its hand, and goes into the piano", async () => {
  const e = await createEngine();
  // a key struck by two voices at once counts once, here and below
  const keys = (smf: Uint8Array) => [...new Set(readSmf(smf).events.filter((x) => (x.status & 0xf0) === 0x90 && x.d2 > 0).map((x) => `${x.tick}:${x.d1}`))].map((x) => Number(x.split(":")[1]));
  let done = 0;
  for (let i = 0; i < lib.length && done < 6; i += 7) {
    const xml = await read(lib[i]);
    if (/<repeat\b|<sound\b[^>]*(dalsegno|dacapo)|<ornaments|<grace|<octave-shift|<transpose/.test(xml) || xml.length > 300_000) continue;
    let s = openEdit(xml)!;
    for (const [n, f] of [(ids: string[]) => shiftNotes(s, ids.slice(0, 2), 1), (ids: string[]) => removeNotes(s, ids.slice(2, 3)), (ids: string[]) => toHand(s, ids.slice(-1), 1)].entries()) {
      const r = f(notesIn(s, n, n, 0));
      if (!("why" in r)) s = r.score;
    }
    for (const text of [editXml(s), savedXml(editXml(s))]) {
      const r = e.load(text, size)!;
      const heard = [...new Set(checkEdit(text).sound.map((x) => `${x.t.toFixed(2)}:${x.midi}`))].map((x) => Number(x.split(":")[1]));
      assert.deepEqual(keys(r.midi).sort((a, b) => a - b), heard.sort((a, b) => a - b), lib[i].id);
      assert.equal(smfStaves(r.midi), 2);
      const k = smfToKso(r.midi, { name: "EDITED" });
      assert.equal(checkKso(k.kso), null, lib[i].id);
      assert.ok(k.notes[0] + k.notes[1] > 0);
    }
    done++;
  }
  assert.equal(done, 6);
});
