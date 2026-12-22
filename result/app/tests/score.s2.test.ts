// Sheet music S2 controls below the screen: tempo scaling, staves muted (one hand), the A-B loop's wrap, metronome
// clicks and count-in, the pedal page turn state machine, the messages of one instant bundled into one write, and the
// per-score settings kept in storage.
import "./_dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { staffSmf } from "./fixtures/smf2.ts";

const { ScorePlayer } = await import("../src/score/player.ts");
const T = await import("../src/score/timeline.ts");
const { PageTurner } = await import("../src/score/pageturn.ts");
const { encodeBlePackets, BleMidiDecoder } = await import("../src/protocol/blemidi.ts");
const { BleLink } = await import("../src/transport/ble.ts");
const { PianoSession } = await import("../src/protocol/session.ts");
const { toHex } = await import("../src/protocol/sysex.ts");
const S = await import("../src/ui/scoreview/prefs.ts");

const { paperScale } = await import("../src/ui/scoreview/sheet.ts");

const hex = (m: Uint8Array) => [...m].map((b) => b.toString(16).padStart(2, "0")).join(" ");
const ev = (t: number, ...b: number[]) => ({ t, msg: Uint8Array.from(b) });

/** A player on a hand-driven clock; `run(ms)` advances it and fires due timers. Bundles are kept as one entry. */
function rig() {
  let now = 0;
  const timers: { at: number; f: () => void; id: number }[] = [];
  let nid = 0;
  const sent: { t: number; m: string }[] = [];
  const bundles: string[][] = [];
  const p = new ScorePlayer({
    send: (m) => sent.push({ t: now, m: hex(m) }),
    sendMany: (ms) => { bundles.push(ms.map(hex)); for (const m of ms) sent.push({ t: now, m: hex(m) }); },
    now: () => now,
    setTimer: (f, ms) => { const id = ++nid; timers.push({ at: now + ms, f, id }); return id; },
    clearTimer: (h) => { const i = timers.findIndex((x) => x.id === h); if (i >= 0) timers.splice(i, 1); },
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
  return { p, sent, bundles, run, clock: () => now };
}

const SONG = [
  ev(0, 0xb0, 64, 127), ev(0, 0x90, 60, 80), ev(0, 0x90, 64, 80),
  ev(500, 0x80, 60, 0), ev(500, 0x90, 62, 80),
  ev(1000, 0x80, 62, 0), ev(1000, 0x80, 64, 0), ev(1000, 0xb0, 64, 0),
];

test("tempo: at 0.5x a message at 500 score-ms leaves at 1000 ms; a change while playing keeps the place", () => {
  const { p, sent, run } = rig();
  p.load(SONG, 1200);
  p.setRate(0.5);
  p.play();
  run(990);
  assert.equal(sent.length, 3, "nothing of 500 ms yet");
  run(20);
  assert.deepEqual(sent.slice(3).map((s) => s.m), ["80 3c 00", "90 3e 50"]);
  assert.ok(sent[3].t >= 992 && sent[3].t <= 1000, `at ${sent[3].t}`);
  assert.ok(Math.abs(p.position - 505) < 1);
  // to 2x at score 505: the next messages (1000) come (1000 - 505) / 2 = 247.5 ms later
  p.setRate(2);
  assert.ok(Math.abs(p.position - 505) < 1, "the place is kept");
  const n = sent.length;
  run(240);
  assert.equal(sent.length, n);
  run(10);
  assert.deepEqual(sent.slice(n).map((s) => s.m), ["80 3e 00", "80 40 00", "b0 40 00"]);
  p.setRate(9);
  assert.equal(p.rate, 2, "clamped to 2x");
  p.setRate(0.1);
  assert.equal(p.rate, 0.5, "and 0.5x");
});

test("bundling: the messages of one instant go out as one sendMany; one message alone uses send", () => {
  const { p, bundles, sent, run } = rig();
  p.load(SONG, 1200);
  p.play();
  assert.deepEqual(bundles, [["b0 40 7f", "90 3c 50", "90 40 50"]]);
  run(510);
  assert.deepEqual(bundles[1], ["80 3c 00", "90 3e 50"]);
  p.load([ev(0, 0x90, 60, 80), ev(100, 0x80, 60, 0)], 200);
  const k = bundles.length, n = sent.length;
  p.play();
  assert.equal(bundles.length, k, "a single message is not a bundle");
  assert.equal(sent.length, n + 1);
});

test("A-B loop: at B the held keys are released, play jumps to A (its pedals down), messages at B are not sent", () => {
  const { p, sent, run } = rig();
  // C at 0-600, D at 400-1000 (B = 500), pedal down at 100, E at 500
  p.load([ev(0, 0x90, 60, 80), ev(100, 0xb0, 64, 127), ev(400, 0x90, 62, 80), ev(500, 0x90, 64, 80), ev(600, 0x80, 60, 0), ev(1000, 0x80, 62, 0), ev(1000, 0x80, 64, 0)], 1200);
  p.setLoop({ a: 200, b: 500 });
  p.play();
  assert.deepEqual(sent.map((s) => s.m), ["b0 40 7f"], "starts at A (200): only the pedal held there");
  run(201);
  assert.deepEqual(sent.slice(1).map((s) => s.m), ["90 3e 50"]);
  const n = sent.length;
  run(110); // past B (500 score-ms = 300 ms after the start)
  const wrap = sent.slice(n).map((s) => s.m);
  assert.ok(!wrap.includes("90 40 50"), "E at B is not played in the loop");
  assert.deepEqual(wrap.slice(0, 6), ["80 3e 00", "b0 40 00", "b0 42 00", "b0 43 00", "b0 7b 00", "b0 78 00"]);
  assert.equal(wrap[6], "b0 40 7f", "A's pedal down again");
  assert.ok(p.position >= 200 && p.position < 260, `back near A: ${p.position}`);
  run(300 * 3);
  assert.equal(p.state, "playing", "loops until stopped");
  assert.ok(p.position >= 200 && p.position < 500);
  // no loop: plays to the end and stops
  p.setLoop(null);
  run(2000);
  assert.equal(p.state, "stopped");
  // a play from outside the loop starts at A
  p.setLoop({ a: 400, b: 600 });
  p.seek(900);
  p.play();
  assert.ok(Math.abs(p.position - 400) < 1);
  p.setLoop({ a: 500, b: 500 });
  assert.equal(p.loop, null, "an empty range is no loop");
});

test("a repeat in several stretches: each one's end goes on at the next, the last one's at the first; nothing between is sent", () => {
  const { p, sent, run } = rig();
  p.load([0, 1, 2, 3, 4].flatMap((i) => [ev(i * 100, 0x90, 60 + i, 80), ev(i * 100 + 90, 0x80, 60 + i, 0)]), 500);
  p.setLoop([{ a: 100, b: 200 }, { a: 300, b: 400 }]);
  p.play();
  run(450);
  assert.deepEqual(sent.filter((x) => x.m.startsWith("90")).map((x) => parseInt(x.m.slice(3, 5), 16)), [61, 63, 61, 63, 61]);
  p.pause();
  p.seek(320);
  p.play();
  assert.ok(p.position >= 320, "inside the second stretch it starts there");
  p.pause();
  p.seek(250);
  p.play();
  assert.ok(p.position < 110, "between them: from the start");
});

test("staves: Verovio's one track per staff; a muted staff's notes are left out, the other staff's stay", () => {
  const smf = staffSmf([[72, 74], [48]]);
  assert.equal(T.smfStaves(smf), 2);
  const all = T.smfToEvents(smf).map((e) => hex(e.msg));
  assert.deepEqual(all, ["90 48 50", "90 30 50", "80 48 00", "80 30 00", "90 4a 50", "80 4a 00"]);
  const rightOnly = T.smfToEvents(smf, { mute: new Set([1]) }).map((e) => hex(e.msg));
  assert.deepEqual(rightOnly, ["90 48 50", "80 48 00", "90 4a 50", "80 4a 00"]);
  const leftOnly = T.smfToEvents(smf, { mute: new Set([0]) }).map((e) => hex(e.msg));
  assert.deepEqual(leftOnly, ["90 30 50", "80 30 00"]);
  assert.equal(T.smfStaves(staffSmf([[60], [62], [64]])), 3);
});

test("player: muting while playing silences and goes on with the new messages; the metronome swaps without a break", () => {
  const { p, sent, run } = rig();
  const both = [ev(0, 0x90, 60, 80), ev(0, 0x90, 48, 80), ev(500, 0x80, 60, 0), ev(500, 0x80, 48, 0), ev(600, 0x90, 62, 80), ev(700, 0x80, 62, 0)];
  p.load(both, 800);
  p.play();
  run(100);
  const n = sent.length;
  p.setEvents(both.filter((e) => e.msg[1] !== 48), true);
  const after = sent.slice(n).map((s) => s.m);
  assert.ok(after.includes("80 30 00") && after.includes("b0 7b 00"), "the muted key is released");
  assert.equal(p.state, "playing");
  const k = sent.length;
  p.setEvents([...both, ev(300, 0x99, 0x21, 100), ev(340, 0x89, 0x21, 0)].sort((a, b) => a.t - b.t), false);
  assert.equal(sent.length, k, "no silence for a metronome change");
  run(210);
  assert.deepEqual(sent.slice(k).map((s) => s.m), ["99 21 64"]);
  // a click held at a stop is released on its own channel
  const m = sent.length;
  p.stop();
  assert.ok(sent.slice(m).map((s) => s.m).includes("89 21 00"));
});

test("metronome: clicks on each beat (bar starts accented), a pickup counted back from its end, 6/8 in dotted quarters", () => {
  // 3/4 at 120 bpm: a pickup bar of one beat, then two full bars
  const tm = [
    { tstamp: 0, qstamp: 0, measureOn: "p", tempo: 120 },
    { tstamp: 500, qstamp: 1, measureOn: "m1" },
    { tstamp: 2000, qstamp: 4, measureOn: "m2" },
    { tstamp: 3500, qstamp: 7 },
  ];
  const marks = T.timemapMarks(tm);
  assert.deepEqual(T.meterOf("<attributes><time><beats>3</beats><beat-type>4</beat-type></time></attributes>"), { beats: 3, beatType: 4 });
  assert.deepEqual(T.meterOf("<score-partwise/>"), { beats: 4, beatType: 4 });
  const c = T.clickTimes(marks, { beats: 3, beatType: 4 });
  assert.deepEqual(c.map((x) => [x.t, x.accent]), [[0, false], [500, true], [1000, false], [1500, false], [2000, true], [2500, false], [3000, false]]);
  const evs = T.clickEvents(c.slice(0, 2));
  assert.deepEqual(evs.map((e) => [e.t, hex(e.msg)]), [[0, "99 21 64"], [40, "89 21 00"], [500, "99 22 64"], [540, "89 22 00"]]);
  // 6/8: two beats a bar
  const tm68 = [{ tstamp: 0, qstamp: 0, measureOn: "a", tempo: 120 }, { tstamp: 1500, qstamp: 3, measureOn: "b" }, { tstamp: 3000, qstamp: 6 }];
  assert.deepEqual(T.clickTimes(T.timemapMarks(tm68), { beats: 6, beatType: 8 }).map((x) => x.t), [0, 750, 1500, 2250]);
  assert.equal(T.qToMs(marks.qt, 2.5), 1250);
  assert.equal(T.qToMs(marks.qt, 8), 4000, "past the end at the last speed");
  const merged = T.mergeEvents([ev(0, 1), ev(10, 2)], [ev(0, 3), ev(5, 4)]);
  assert.deepEqual(merged.map((e) => e.msg[0]), [1, 3, 4, 2]);
});

test("count-in: its clicks play for the given span before the start point, the position shown stays at the start", () => {
  const { p, sent, run } = rig();
  p.load(SONG, 1200);
  p.play({ ms: 1000, events: T.clickEvents([{ t: 0, accent: true }, { t: 500, accent: false }]) });
  assert.deepEqual(sent.map((s) => s.m), ["99 22 64"]);
  assert.equal(p.position, 0);
  run(600);
  assert.deepEqual(sent.map((s) => s.m), ["99 22 64", "89 22 00", "99 21 64", "89 21 00"]);
  run(410);
  assert.deepEqual(sent.slice(4).map((s) => s.m), ["b0 40 7f", "90 3c 50", "90 40 50"], "the score starts after one bar");
  assert.ok(sent[4].t >= 996 && sent[4].t <= 1000);
});

test("pedal page turn: sostenuto once = next after 500 ms, twice within 500 ms = previous; >64 press, <32 release", () => {
  const turns: number[] = [];
  let now = 0;
  const timers: { at: number; f: () => void; id: number }[] = [];
  let nid = 0;
  const pt = new PageTurner({
    turn: (d) => turns.push(d),
    setTimer: (f, ms) => { const id = ++nid; timers.push({ at: now + ms, f, id }); return id; },
    clearTimer: (h) => { const i = timers.findIndex((x) => x.id === h); if (i >= 0) timers.splice(i, 1); },
  });
  const run = (ms: number) => { now += ms; for (const t of [...timers].sort((a, b) => a.at - b.at)) if (t.at <= now) { timers.splice(timers.indexOf(t), 1); t.f(); } };
  /** a real press as the CA79 sends it: 0 -> 127 -> 0 in steps */
  const press = (cc: number, ch = 0) => { for (const v of [0, 20, 50, 70, 100, 127, 90, 60, 40, 20, 0]) pt.feed([0xb0 | ch, cc, v]); };
  press(66);
  assert.deepEqual(turns, [], "waits for a second press");
  run(499);
  assert.deepEqual(turns, []);
  run(2);
  assert.deepEqual(turns, [1], "one press = next");
  press(66);
  run(200);
  press(66, 3); // any channel
  assert.deepEqual(turns, [1, -1], "two presses within 500 ms = previous");
  run(1000);
  assert.deepEqual(turns, [1, -1], "and no next after it");
  // hysteresis: values between 32 and 64 do not end a press, so wobbling there counts once
  for (const v of [100, 50, 40, 60, 45, 100, 50]) pt.feed([0xb0, 66, v]);
  run(600);
  assert.deepEqual(turns, [1, -1, 1]);
  pt.feed([0xb0, 66, 10]);
  // the damper and other controllers are not read
  assert.equal(pt.feed([0xb0, 64, 127]), false);
  assert.equal(pt.feed([0x90, 66, 127]), false);
  press(67);
  run(600);
  assert.deepEqual(turns, [1, -1, 1], "soft does nothing in this mode");
  // soft mode: sostenuto = next, soft = previous, at once
  pt.mode = "soft";
  press(66);
  press(67);
  assert.deepEqual(turns.slice(3), [1, -1]);
  // off, and not active (the score plays): nothing; a waiting single press is dropped when it stops being active
  pt.mode = "off";
  press(66);
  pt.mode = "sostenuto";
  press(66, 0);
  pt.feed([0xb0, 66, 127], false);
  pt.feed([0xb0, 66, 0], false);
  run(600);
  assert.deepEqual(turns.slice(5), [], "off, then a press dropped by playing");
  pt.feed([0xb0, 66, 127], false);
  run(600);
  assert.deepEqual(turns.slice(5), [], "a press while playing turns nothing");
});

test("BLE: several messages in one write - one packet, a timestamp byte before each message; split at the MTU", () => {
  const msgs = [Uint8Array.of(0x90, 60, 80), Uint8Array.of(0x90, 64, 80), Uint8Array.of(0x90, 67, 80)];
  const pk = encodeBlePackets(msgs, 0x1234, 23);
  assert.equal(pk.length, 1);
  const ts = 0x80 | (0x1234 & 0x7f);
  assert.deepEqual([...pk[0]], [0x80 | ((0x1234 >> 7) & 0x3f), ts, 0x90, 60, 80, ts, 0x90, 64, 80, ts, 0x90, 67, 80]);
  const got: string[] = [];
  const dec = new BleMidiDecoder((m) => got.push(toHex(m)));
  const six = [60, 62, 64, 65, 67, 69].map((k) => Uint8Array.of(0x90, k, 80));
  const two = encodeBlePackets(six, 0, 23);
  assert.equal(two.length, 2, "20-byte packets: four notes, then two");
  for (const p of two) { assert.ok(p.length <= 20); dec.feed(p); }
  assert.deepEqual(got, six.map((m) => toHex(m)));
});

test("BLE link: sendMany is one job on the write chain; a session without sendMany on its link sends one by one", async () => {
  const writes: Uint8Array[] = [];
  const ch = {
    value: undefined,
    startNotifications: async () => undefined,
    writeValueWithoutResponse: async (d: Uint8Array) => void writes.push(d),
    addEventListener: () => {},
    removeEventListener: () => {},
  };
  const link = new BleLink("CA79", ch as never, () => {}, 23);
  link.sendMany([Uint8Array.of(0x90, 60, 80), Uint8Array.of(0x90, 64, 80), Uint8Array.of(0x90, 67, 80)]);
  await link.writer.idle();
  assert.equal(writes.length, 1, "a chord = one write");
  link.send(Uint8Array.of(0x80, 60, 0));
  link.send(Uint8Array.of(0x80, 64, 0));
  await link.writer.idle();
  assert.equal(writes.length, 3, "one write per send()");
  // the session uses the link's sendMany when it has one
  const s = new PianoSession(link);
  s.sendRawMany([Uint8Array.of(0x90, 1, 1), Uint8Array.of(0x90, 2, 1)]);
  await link.writer.idle();
  assert.equal(writes.length, 4);
  const plain: string[] = [];
  const s2 = new PianoSession({ kind: "loopback", name: "x", send: (m: Uint8Array) => plain.push(toHex(m)), onMessage: () => {}, onClose: () => {}, close: () => {} });
  s2.sendRawMany([Uint8Array.of(0x90, 1, 1), Uint8Array.of(0x90, 2, 1)]);
  assert.deepEqual(plain, ["90 01 01", "90 02 01"]);
});

test("per-score settings: a piece, a recording and an import keep theirs when the score's text changes; settings from before move over once", () => {
  const p = { rate: 0.5, transpose: 0, mute: [], from: null, to: null, a: 1, b: 3 }; // (a, b: the repeat as it was kept then)
  const lib = { kind: "library", id: "og-a" } as const;
  for (const [kind, id] of [["library", "og-a"], ["recording", "7"], ["import", "7"]] as const) {
    localStorage.clear();
    // kept by an older app under the text's hash
    S.savePrefs(S.scoreHash("<v1/>"), p);
    const key = S.prefsKey("<v1/>", { kind, id });
    assert.deepEqual(S.loadPrefs(key), p, "moved");
    assert.deepEqual(S.loadPrefs(S.scoreHash("<v1/>")), S.DEFAULT_PREFS, "not left behind");
    assert.equal(S.prefsKey("<v2 title='new'/>", { kind, id }), key, "corrected file, renamed recording");
    assert.deepEqual(S.loadPrefs(key), p);
  }
  // the text changed since, but the card of the last score still knows the old hash
  localStorage.clear();
  S.savePrefs("0badf00d", p);
  localStorage.setItem("ca79ng.scoreLast", JSON.stringify({ ...lib, hash: "0badf00d" }));
  assert.deepEqual(S.loadPrefs(S.prefsKey("<v2/>", { kind: "library", id: "og-b" })), S.DEFAULT_PREFS, "another piece's");
  assert.deepEqual(S.loadPrefs(S.prefsKey("<v2/>", lib)), p);
  // newer settings are not replaced by old ones
  S.savePrefs(S.scoreHash("<v2/>"), { ...p, rate: 2 });
  assert.equal(S.loadPrefs(S.prefsKey("<v2/>", lib)).rate, 0.5);
  // a library piece corrected since: known by its earlier texts (score/oldhashes.ts), its bars only where they stayed
  for (const [id, old, bars] of [["mutopia-burgmuller-op100-01", "d6b8fd3b", true], ["mutopia-burgmuller-op100-01", "be85a3d3", false]] as const) {
    localStorage.clear();
    S.savePrefs(old, { ...p, transpose: 2, bar: 5, barName: "6" });
    const now = S.loadPrefs(S.prefsKey("<today/>", { kind: "library", id }));
    assert.deepEqual(now, bars ? { ...p, transpose: 2, bar: 5, barName: "6" } : { rate: 0.5, transpose: 2, mute: [], from: null, to: null });
  }
  // a file opened without keeping it has no id
  assert.equal(S.prefsKey("<v1/>"), S.scoreHash("<v1/>"));
  localStorage.clear();
});

test("per-score settings: kept under the score's hash, repaired when out of range, the oldest dropped past 40", () => {
  localStorage.clear();
  const h = S.scoreHash("<score-partwise>a</score-partwise>");
  assert.match(h, /^[0-9a-f]{8}$/);
  assert.notEqual(h, S.scoreHash("<score-partwise>b</score-partwise>"));
  assert.deepEqual(S.loadPrefs(h), S.DEFAULT_PREFS);
  S.savePrefs(h, { rate: 0.75, transpose: -3, mute: [1], from: 2, to: 5 });
  assert.deepEqual(S.loadPrefs(h), { rate: 0.75, transpose: -3, mute: [1], from: 2, to: 5 });
  localStorage.setItem("ca79ng.scorePrefs", JSON.stringify({ [h]: { rate: 7, transpose: 40, mute: ["x", 1], from: -1, to: 1.5 } }));
  assert.deepEqual(S.loadPrefs(h), { rate: 2, transpose: 12, mute: [1], from: null, to: null });
  for (let i = 0; i < 45; i++) S.savePrefs(`k${i}`, { ...S.DEFAULT_PREFS });
  assert.equal(Object.keys(JSON.parse(localStorage.getItem("ca79ng.scorePrefs")!)).length, 40);
  localStorage.clear();
  assert.deepEqual(S.loadViewPrefs(), { pageTurn: "sostenuto", layout: "scroll", metronome: false, countIn: false, zoom: 1 });
});

test("default scale: a phone 46, wider views 50 to 56 (printed size)", () => {
  assert.equal(paperScale(390), 46);
  assert.equal(paperScale(800), 50);
  assert.equal(paperScale(1500), 54);
  assert.equal(paperScale(1973), 56);
});

test("count-in clicks use one sound apart from the metronome clicks", () => {
  const evs = T.clickEvents([{ t: 0, accent: true }, { t: 500, accent: false }], 100, T.COUNTIN_KEY);
  const keys = evs.filter((e) => (e.msg[0] & 0xf0) === 0x90).map((e) => e.msg[1]);
  assert.deepEqual(keys, [T.COUNTIN_KEY, T.COUNTIN_KEY]);
  assert.notEqual(T.COUNTIN_KEY, T.CLICK_ACCENT);
  assert.notEqual(T.COUNTIN_KEY, T.CLICK_BEAT);
});
