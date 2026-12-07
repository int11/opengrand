// Sheet music core (src/score/): .mxl unpacking, Verovio's MIDI / timemap → what the player sends and shows, and the
// player itself on a fake clock - above all that stop, pause and a jump leave no key or pedal down on the piano.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { writeZip } from "../scripts/zip.ts";
import { tinySmf } from "./fixtures/smf.ts";

const { readScoreFile, unzipMxl, scoreTitle, ScoreFileError } = await import("../src/score/mxl.ts");
const { smfToEvents, timemapMarks, lastAt, silence, pedalsAt } = await import("../src/score/timeline.ts");
const { ScorePlayer } = await import("../src/score/player.ts");

const SAMPLE = readFileSync(join(import.meta.dirname, "..", "score-samples", "minuet_g.musicxml"), "utf8");
const hex = (m: Uint8Array) => [...m].map((b) => b.toString(16).padStart(2, "0")).join(" ");

test("mxl: container.xml names the score; deflate and stored entries; a plain .musicxml passes through", async () => {
  const container = '<?xml version="1.0"?><container><rootfiles><rootfile full-path="score/minuet.musicxml" media-type="application/vnd.recordare.musicxml+xml"/></rootfiles></container>';
  const mxl = new Uint8Array(writeZip([
    { name: "mimetype", data: Buffer.from("application/vnd.recordare.musicxml"), store: true },
    { name: "META-INF/container.xml", data: Buffer.from(container) },
    { name: "other.xml", data: Buffer.from("<score-partwise>wrong one</score-partwise>") },
    { name: "score/minuet.musicxml", data: Buffer.from(SAMPLE) },
  ]));
  assert.equal(await unzipMxl(mxl), SAMPLE);
  assert.equal(await readScoreFile(mxl), SAMPLE);
  // no container: the first score file outside META-INF
  const bare = new Uint8Array(writeZip([{ name: "a.musicxml", data: Buffer.from(SAMPLE), store: true }]));
  assert.equal(await readScoreFile(bare), SAMPLE);
  // plain text, with a UTF-8 byte-order mark, and UTF-16
  assert.equal(await readScoreFile(new TextEncoder().encode(SAMPLE)), SAMPLE);
  assert.equal(await readScoreFile(new Uint8Array([0xef, 0xbb, 0xbf, ...new TextEncoder().encode(SAMPLE)])), SAMPLE);
  const u16 = Buffer.concat([Buffer.from([0xff, 0xfe]), Buffer.from(SAMPLE, "utf16le")]);
  assert.equal(await readScoreFile(new Uint8Array(u16)), SAMPLE);
  // not a score
  await assert.rejects(readScoreFile(new TextEncoder().encode("<html></html>")), (e) => e instanceof ScoreFileError && e.code === "notxml");
  const noScore = new Uint8Array(writeZip([{ name: "readme.txt", data: Buffer.from("x") }]));
  await assert.rejects(readScoreFile(noScore), (e) => e instanceof ScoreFileError && e.code === "noscore");
  await assert.rejects(readScoreFile(new Uint8Array([0x50, 0x4b, 0x03, 0x04, 1, 2, 3])), (e) => e instanceof ScoreFileError && e.code === "zip");
  assert.equal(scoreTitle(SAMPLE), "Minuet in G major");
  assert.equal(scoreTitle("<score-partwise><movement-title>A &amp; B</movement-title></score-partwise>"), "A & B");
});

test("the sample is a hand-encoded public-domain piece: 16 bars of 3/4, two staves, no outside source named", () => {
  assert.match(SAMPLE, /BWV Anh\. 114/);
  assert.match(SAMPLE, /CC0/);
  assert.equal((SAMPLE.match(/<measure /g) ?? []).length, 16);
  assert.ok(!/kawai/i.test(SAMPLE));
});

test("MIDI → events: ms through the tempo map, every channel on channel 1, offs before ons, only notes and pedals", () => {
  // tinySmf: 120 bpm, 480 ppq, three notes of 0x60 ticks each, plus channel 2
  const ev = smfToEvents(tinySmf([60, 64], [67]));
  assert.deepEqual(ev.map((e) => [e.t, hex(e.msg)]), [
    [0, "90 3c 50"], [100, "80 3c 00"], [100, "90 40 50"], [200, "80 40 00"], [200, "90 43 46"], [300, "80 43 00"],
  ]);
  // a tempo change halfway, a program change and a modulation CC (left out), pedals 64/66/67 (kept)
  const track = [
    0x00, 0xc0, 0x05, // program change: not sent
    0x00, 0xb0, 0x40, 0x7f, 0x00, 0xb0, 0x42, 0x7f, 0x00, 0xb1, 0x43, 0x40, 0x00, 0xb0, 0x01, 0x40,
    0x00, 0x90, 60, 80,
    0x83, 0x60, 0xff, 0x51, 0x03, 0x0f, 0x42, 0x40, // after 480 ticks: 60 bpm
    0x00, 0x80, 60, 0,
    0x83, 0x60, 0xb0, 0x40, 0x00,
    0x00, 0xff, 0x2f, 0x00,
  ];
  const smf = Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, track.length, ...track]);
  assert.deepEqual(smfToEvents(smf).map((e) => [e.t, hex(e.msg)]), [
    [0, "b0 40 7f"], [0, "b0 42 7f"], [0, "b0 43 40"], [0, "90 3c 50"], [500, "80 3c 00"], [1500, "b0 40 00"],
  ]);
  // the same key from two staves: struck again, released when the last one lets go
  const two = [0x00, 0x90, 60, 80, 0x60, 0x91, 60, 70, 0x60, 0x80, 60, 0, 0x60, 0x81, 60, 0, 0x00, 0xff, 0x2f, 0x00];
  const smf2 = Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 0, 0, 1, 0x01, 0xe0, 0x4d, 0x54, 0x72, 0x6b, 0, 0, 0, two.length, ...two]);
  assert.deepEqual(smfToEvents(smf2).map((e) => [e.t, hex(e.msg)]), [[0, "90 3c 50"], [100, "80 3c 00"], [100, "90 3c 46"], [300, "80 3c 00"]]);
  assert.deepEqual([...pedalsAt(smfToEvents(smf), 100)], [[64, 127], [66, 127], [67, 64]]);
});

test("timemap → measures and notes in time order; lastAt finds the playing one", () => {
  const m = timemapMarks([
    { tstamp: 1000, qstamp: 3, measureOn: "m2", on: ["n3"], off: ["n2"] },
    { tstamp: 0, qstamp: 0, measureOn: "m1", on: ["n1"], tempo: 120 },
    { tstamp: 500, qstamp: 1, on: ["n2"], off: ["n1"] },
    { tstamp: 2000, qstamp: 6, off: ["n3"] },
  ]);
  assert.deepEqual(m.measures, [{ t: 0, id: "m1", q: 0, bar: 0, pass: 1 }, { t: 1000, id: "m2", q: 3, bar: 1, pass: 1 }]);
  assert.equal(m.qEnd, 6);
  assert.equal(m.tempo, 120);
  assert.deepEqual(m.notes.map((n) => n.t), [0, 500, 1000, 2000]);
  assert.equal(m.end, 2000);
  assert.equal(lastAt(m.measures, -1), -1);
  assert.equal(lastAt(m.measures, 999), 0);
  assert.equal(lastAt(m.measures, 1000), 1);
  assert.equal(lastAt(m.measures, 5000), 1);
});

/** A player on a hand-driven clock; `run(ms)` advances it and fires due timers. */
function rig() {
  let now = 0;
  const timers: { at: number; f: () => void; id: number }[] = [];
  let nid = 0;
  const sent: { t: number; m: string }[] = [];
  const states: string[] = [];
  const p = new ScorePlayer({
    send: (m) => sent.push({ t: now, m: hex(m) }),
    now: () => now,
    setTimer: (f, ms) => { const id = ++nid; timers.push({ at: now + ms, f, id }); return id; },
    clearTimer: (h) => { const i = timers.findIndex((x) => x.id === h); if (i >= 0) timers.splice(i, 1); },
    onState: (s) => states.push(s),
  });
  const run = (ms: number) => {
    const end = now + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > end) break;
      timers.shift();
      now = t.at;
      t.f();
    }
    now = end;
  };
  return { p, sent, states, run, timers };
}

const ev = (t: number, ...b: number[]) => ({ t, msg: Uint8Array.from(b) });
const SONG = [
  ev(0, 0xb0, 64, 127), ev(0, 0x90, 60, 80), ev(0, 0x90, 64, 80),
  ev(500, 0x80, 60, 0), ev(500, 0x90, 62, 80),
  ev(1000, 0x80, 62, 0), ev(1000, 0x80, 64, 0), ev(1000, 0xb0, 64, 0),
];

test("player: each message leaves when due (a chord as one burst), the end stops it", () => {
  const { p, sent, states, run } = rig();
  p.load(SONG, 1200);
  p.play();
  assert.deepEqual(sent.map((s) => [s.t, s.m]), [[0, "b0 40 7f"], [0, "90 3c 50"], [0, "90 40 50"]]);
  run(499);
  assert.equal(sent.length, 3, "nothing early beyond the 4 ms window");
  run(10);
  assert.deepEqual(sent.slice(3).map((s) => s.m), ["80 3c 00", "90 3e 50"]);
  assert.ok(sent[3].t >= 496 && sent[3].t <= 500);
  run(1000);
  assert.deepEqual(states, ["playing", "stopped"]);
  assert.equal(p.position, 0);
  // the last events were the piece's own offs; the end still silences
  assert.deepEqual(sent.slice(-5).map((s) => s.m), ["b0 40 00", "b0 42 00", "b0 43 00", "b0 7b 00", "b0 78 00"]);
});

test("player: stop in the middle sends note off for held keys, pedals 0, CC 123 and CC 120; stopping again sends nothing", () => {
  const { p, sent, run, timers } = rig();
  p.load(SONG, 1200);
  p.play();
  run(600); // C released, D and E held, damper down
  const n = sent.length;
  p.stop();
  const tail = sent.slice(n).map((s) => s.m);
  assert.deepEqual(tail.slice(0, 2).sort(), ["80 3e 00", "80 40 00"]);
  assert.deepEqual(tail.slice(2), ["b0 40 00", "b0 42 00", "b0 43 00", "b0 7b 00", "b0 78 00"]);
  assert.equal(timers.length, 0, "no timer left");
  const m = sent.length;
  p.stop();
  run(2000);
  assert.equal(sent.length, m);
  assert.deepEqual(silence([61]).map(hex), ["80 3d 00", "b0 40 00", "b0 42 00", "b0 43 00", "b0 7b 00", "b0 78 00"]);
});

test("player: pause silences and keeps the place; play goes on with the pedal held there; a jump while playing silences first", () => {
  const { p, sent, run } = rig();
  p.load(SONG, 1200);
  p.play();
  run(600);
  p.pause();
  assert.equal(p.state, "paused");
  assert.equal(p.position, 600);
  assert.deepEqual(sent.slice(-2).map((s) => s.m), ["b0 7b 00", "b0 78 00"]);
  run(5000);
  const n = sent.length;
  p.play();
  assert.deepEqual(sent.slice(n).map((s) => s.m), ["b0 40 7f"], "the damper held at 600 ms goes down again; the struck notes are not repeated");
  run(450);
  assert.deepEqual(sent.slice(n + 1).map((s) => s.m), ["80 3e 00", "80 40 00", "b0 40 00"], "the rest plays on time");
  // jump back while playing: silence, then from 0
  const { p: q, sent: s2, run: r2 } = rig();
  q.load(SONG, 1200);
  q.play();
  r2(200);
  const k = s2.length;
  q.seek(0);
  const after = s2.slice(k).map((s) => s.m);
  assert.deepEqual(after.slice(0, 7).sort(), ["80 3c 00", "80 40 00", "b0 40 00", "b0 42 00", "b0 43 00", "b0 78 00", "b0 7b 00"]);
  assert.deepEqual(after.slice(7), ["b0 40 7f", "90 3c 50", "90 40 50"], "and it starts again");
  assert.equal(q.state, "playing");
});
