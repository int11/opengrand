// S4 output through the real engine (src/score/engine.ts = Verovio, as tests/score.engine.test.ts): what musicxml.ts
// writes is read and drawn, and Verovio's MIDI of it plays the transcribed notes at the transcribed times.
// Plus the evaluation on the S1 sample: its own MIDI (Verovio), humanized, recorded, transcribed back, compared.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { soundingNotes } from "./_mxlnotes.ts";

const { createEngine } = await import("../src/score/engine.ts");
const { smfToEvents, timemapMarks } = await import("../src/score/timeline.ts");
const { recordingOf } = await import("../src/score/capture.ts");
const { toMusicXml } = await import("../src/score/musicxml.ts");

const SAMPLE = readFileSync(join(import.meta.dirname, "..", "score-samples", "minuet_g.musicxml"), "utf8");
const eng = await createEngine();
const LAYOUT = { width: 800, scale: 40 };

/** Seeded humanizing: onsets +-jitter ms, each note held `legato` of its length, pedal +-jitter. */
function humanize(ev: { t: number; msg: Uint8Array }[], jitter: number, legato: number, seed: number, scale = 1, lead = 500) {
  let s = seed;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  const exact = recordingOf(ev.map((e) => ({ t: e.t * scale + lead, msg: e.msg })));
  const out: { t: number; msg: Uint8Array }[] = [];
  for (const n of exact.notes) {
    const on = n.on + rnd() * jitter;
    out.push({ t: on, msg: Uint8Array.of(0x90, n.pitch, 80) }, { t: on + (n.off - n.on) * legato, msg: Uint8Array.of(0x80, n.pitch, 0) });
  }
  for (const p of exact.pedals) out.push({ t: p.t + rnd() * jitter, msg: Uint8Array.of(0xb0, p.cc, p.v) });
  return out;
}

function compare(refXml: string, gotXml: string) {
  const ref = soundingNotes(refXml), got = soundingNotes(gotXml);
  const k = (n: { t: number; midi: number }) => `${Math.round(n.t * 12)}|${n.midi}`;
  const byKey = new Map(got.map((g) => [k(g), g]));
  let hit = 0, staff = 0, spelled = 0, dur = 0;
  for (const n of ref) {
    const g = byKey.get(k(n));
    if (!g) continue;
    hit++;
    if (g.staff === n.staff) staff++;
    if (g.step === n.step && g.alter === n.alter) spelled++;
    if (Math.abs(g.dur - n.dur) < 1e-6) dur++;
  }
  return { ref: ref.length, got: got.length, precision: hit / got.length, recall: hit / ref.length, staff: staff / ref.length, spelled: spelled / ref.length, dur: dur / ref.length };
}

test("evaluation: the minuet's own MIDI humanized (+-20 ms, 90 % legato) and transcribed back matches the score", (t) => {
  const r = eng.load(SAMPLE, LAYOUT)!;
  const ev = smfToEvents(r.midi);
  const rows: string[] = [];
  for (const [jitter, bpm] of [[0, 112], [20, 112], [20, 80], [20, 160], [30, 112]] as const) {
    let worst = 1;
    for (const seed of [1, 2, 3]) {
      const rec = recordingOf(humanize(ev, jitter, 0.9, seed, 112 / bpm), { countIn: 500, meter: { bpm, beats: 3, beatType: 4 } });
      const { xml, transcription } = toMusicXml(rec);
      const c = compare(SAMPLE, xml);
      assert.equal(transcription.report.key, "G major");
      assert.equal(c.got, c.ref);
      rows.push(`jitter ${jitter} ms, ${bpm} bpm, seed ${seed}: notes ${(c.recall * 100).toFixed(1)} % staff ${(c.staff * 100).toFixed(1)} % spelling ${(c.spelled * 100).toFixed(1)} % duration ${(c.dur * 100).toFixed(1)} %`);
      worst = Math.min(worst, c.recall, c.staff);
    }
    if (jitter <= 20) assert.equal(worst, 1, `jitter ${jitter} at ${bpm} bpm: every note, every staff`);
    else assert.ok(worst >= 0.9, `jitter ${jitter}: ${worst}`);
  }
  for (const row of rows) t.diagnostic(row);
});

test("Verovio reads the transcription: bars drawn, its MIDI plays every transcribed note at its time", () => {
  // two hands, triplets, a tie over the barline, a pickup, pedal - humanized
  const qms = 60000 / 100, lead = 1500;
  const at = (q: number) => lead + q * qms;
  let s = 3;
  const rnd = () => ((s = (s * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
  const ev: { t: number; msg: Uint8Array }[] = [];
  const note = (q: number, d: number, p: number) => {
    const on = at(q) + rnd() * 15;
    ev.push({ t: on, msg: Uint8Array.of(0x90, p, 70) }, { t: on + d * qms * 0.92, msg: Uint8Array.of(0x80, p, 0) });
  };
  const rh: [number, number, number][] = [
    [-1, 1, 67], // pickup
    [0, 1 / 3, 71], [1 / 3, 1 / 3, 72], [2 / 3, 1 / 3, 74], [1, 0.5, 76], [1.5, 0.5, 74], [2, 1, 72], [3, 0.5, 71],
    [3.5, 1.5, 79], // over the barline
    [5, 1, 77], [6, 0.5, 76], [6.5, 0.5, 74], [7, 1, 72],
  ];
  for (const [q, d, p] of rh) note(q, d, p);
  [[0, 43], [0, 50], [2, 47], [2, 50], [4, 48], [4, 52], [6, 43], [6, 47]].forEach(([q, p]) => note(q, 2, p));
  ev.push({ t: at(0) + 20, msg: Uint8Array.of(0xb0, 64, 127) }, { t: at(3.9), msg: Uint8Array.of(0xb0, 64, 0) });
  const rec = recordingOf(ev, { countIn: lead, meter: { bpm: 100, beats: 4, beatType: 4 } });
  const { xml, transcription } = toMusicXml(rec, { title: "Test & take" });
  assert.equal(transcription.pickup, 12);
  const r = eng.load(xml, LAYOUT);
  assert.ok(r, "Verovio loaded it");
  const marks = timemapMarks(r.timemap);
  assert.equal(marks.measures.length, 3, "pickup + 2 bars");
  const svg = r.pages.join("");
  for (const m of marks.measures) assert.ok(svg.includes(`id="${m.id}" class="measure"`));
  assert.match(svg, /class="tuplet"/);
  assert.match(svg, /class="tie"/);
  assert.match(svg, /class="pedal"/);
  // Verovio's MIDI: one note on per sounding (tied = one) note, at its transcribed position
  const ons = smfToEvents(r.midi).filter((e) => (e.msg[0] & 0xf0) === 0x90);
  const mine = soundingNotes(xml);
  assert.equal(ons.length, mine.length);
  const t0 = mine[0].t;
  const want = mine.map((n) => ({ t: (n.t - t0) * qms, p: n.midi })).sort((a, b) => a.p - b.p || a.t - b.t);
  const got = ons.map((e) => ({ t: e.t, p: e.msg[1] })).sort((a, b) => a.p - b.p || a.t - b.t);
  got.forEach((g, i) => {
    assert.equal(g.p, want[i].p);
    assert.ok(Math.abs(g.t - want[i].t) <= 6, `${g.p} at ${g.t} ms, transcribed ${want[i].t} ms`); // Verovio's MIDI ticks round triplets
  });
});

test("a pedal changed at every chord: a drawn line for each press (no Ped. / * signs on top of each other), and every change is still played", () => {
  const ev: { t: number; msg: Uint8Array }[] = [];
  for (let b = 0; b < 16; b++) {
    const t = b * 1000;
    for (const p of [48, 64, 67]) ev.push({ t, msg: Uint8Array.of(0x90, p, 80) }, { t: t + 950, msg: Uint8Array.of(0x80, p, 0) });
    if (b) ev.push({ t: t + 5, msg: Uint8Array.of(0xb0, 64, 0) });
    ev.push({ t: t + 10, msg: Uint8Array.of(0xb0, 64, 127) });
  }
  ev.push({ t: 16000, msg: Uint8Array.of(0xb0, 64, 0) });
  const { xml, transcription } = toMusicXml(recordingOf(ev, { countIn: 0, meter: { bpm: 120, beats: 4, beatType: 4 } }));
  assert.ok(transcription.pedals.length >= 30);
  const r = eng.load(xml, { width: 900, scale: 45 } as never)!;
  const svg = r.pages.join("");
  assert.doesNotMatch(svg, /#E65[05]/, "the Ped. and * glyphs");
  const lines = [...svg.matchAll(/class="pedal[^"]*">\s*<rect/g)].length; // an empty <g class="pedal"/> draws nothing
  assert.ok(lines >= transcription.pedals.filter((p) => p.down).length, `${lines} lines drawn`);
  const cc = smfToEvents(r.midi).filter((e) => (e.msg[0] & 0xf0) === 0xb0 && e.msg[1] === 64);
  assert.equal(cc.length, transcription.pedals.length);
});
