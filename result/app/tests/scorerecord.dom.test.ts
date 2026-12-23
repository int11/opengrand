// The full-screen recording view (ui/scoreview/record.ts) with a fake piano that sends the app's own clicks back:
// setup, count-in, the notes written down and shown, files, keeping, discarding, and nothing lost by leaving.
import { tick } from "./_dom.ts";
import { W, closeAll, setup, top, views, xmlOf } from "./_scoreview.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { staffSmf } from "./fixtures/smf2.ts";

const { _resetRecordForTests } = await import("../src/ui/scoreview/record.ts");
const { _setSaverForTests } = await import("../src/ui/savefile.ts");
const { setRecordingStore } = await import("../src/state/recordings.ts");
const { parseKso, readSmf } = await import("../src/protocol/kso.ts");
const { recordingOf } = await import("../src/score/capture.ts");
const i18n = await import("../src/i18n.ts");
type RecordingInfo = import("../src/state/recordings.ts").RecordingInfo;

beforeEach(() => {
  i18n.setLang("en");
  localStorage.clear();
  setRecordingStore(null);
  _resetRecordForTests();
});
afterEach(async () => {
  await closeAll();
  _setSaverForTests(null);
  setRecordingStore(null);
});

/** A store in memory; `fail` = it cannot keep anything. */
function store(fail = false) {
  const kept: { info: RecordingInfo; xml: string; smf: Uint8Array }[] = [];
  setRecordingStore({
    list: async () => kept.map((k) => k.info),
    get: async (id) => kept.find((k) => k.info.id === id) ?? null,
    add: async (r) => {
      if (fail) throw new Error("full");
      const info = { ...r.info, id: `r${kept.length + 1}` };
      kept.push({ ...r, info });
      return info;
    },
    rename: async (id, title) => { kept.find((k) => k.info.id === id)!.info.title = title; },
    remove: async () => {},
    onChange: () => () => {},
  });
  return kept;
}
const state = () => top().dataset.state;
const prefs = (o: object) => localStorage.setItem("ca79ng.scoreRec", JSON.stringify({ metronome: false, countIn: false, bpm: 100, beats: 4, beatType: 4, ...o }));
const quiet = async (s: Awaited<ReturnType<typeof setup>>, key = 67) => {
  s.views.openRecord();
  s.act("rec-shutter");
  s.piano.send(Uint8Array.of(0x90, key, 90));
  await tick(120);
  s.piano.send(Uint8Array.of(0x80, key, 0));
  await tick(10);
};
const toastText = () => document.querySelector(".fv-toast")?.textContent;

test("count-in and metronome clicks, notes written down and shown, the clicks coming back are not recorded; files; discard takes two taps", async () => {
  const saved: { name: string; bytes: Uint8Array; mime: string }[] = [];
  _setSaverForTests(async (name, bytes, mime) => { saved.push({ name, bytes, mime }); return true; });
  const s = await setup({ echo: true });
  s.views.openRecord();
  assert.equal(state(), "setup");
  assert.match(s.q('[data-out="rec-tempo"]').textContent!, /100/, "100 and 4/4 when nothing was chosen before");
  const meter = s.q<HTMLSelectElement>('[data-act="rec-meter"]');
  assert.equal(meter.value, "auto", "free playing: the time signature is looked for");
  const tempoRow = s.q(".fv-rectempo");
  assert.ok(tempoRow.hidden, "free playing: no tempo to set");
  for (const a of ["rec-metronome", "rec-countin"]) {
    assert.equal(s.q(`[data-act="${a}"]`).getAttribute("aria-pressed"), "false", "off when nothing was chosen before");
    s.act(a);
    assert.equal(s.q(`[data-act="${a}"]`).getAttribute("aria-pressed"), "true");
  }
  assert.ok(!tempoRow.hidden);
  assert.equal(meter.value, "4/4", "the metronome needs one");
  // 240 in 2/4: a beat is 250 ms, the count-in bar 500 ms
  meter.value = "2/4";
  meter.dispatchEvent(new W.Event("change", { bubbles: true }));
  const slide = s.q<HTMLInputElement>('[data-act="rec-tempo-slide"]');
  slide.value = "240";
  slide.dispatchEvent(new W.Event("input", { bubbles: true }));
  const k = s.sent.length;
  s.act("rec-shutter");
  const t0 = performance.now();
  assert.equal(state(), "countin");
  assert.equal(s.q(".fv-count").textContent, "1");
  assert.ok(meter.disabled && slide.disabled, "fixed while recording");
  const until = async (ms: number) => { while (performance.now() - t0 < ms) await tick(2); };
  const play = async (key: number, at: number) => {
    await until(at);
    s.piano.send(Uint8Array.of(0x90, key, 80));
    await until(at + 200);
    s.piano.send(Uint8Array.of(0x80, key, 0));
  };
  await play(60, 500);
  await play(64, 750);
  s.piano.send(Uint8Array.of(0xb0, 64, 127));
  await play(67, 1000);
  await play(72, 1250);
  s.piano.send(Uint8Array.of(0xb0, 64, 0));
  await until(1800); // 1.3 s into it: the clock is drawn a few times a second
  assert.equal(state(), "rec");
  assert.match(s.q(".fv-tt").textContent!, /^Recording · 0:01 · 4 notes$/);
  const clicks = s.sent.slice(k).filter((m) => m.startsWith("99"));
  assert.deepEqual(clicks.slice(0, 3), ["99 4B 64", "99 4B 64", "99 22 64"], "two count-in claves, then the accent");
  assert.ok(clicks.includes("99 21 64"));
  s.act("rec-shutter");
  await tick(30);
  assert.equal(state(), "result");
  assert.match(s.q('[data-out="rec-summary"]').textContent!, /^\d bars? · C major · ♩ = 240 · 2\/4 · 4 notes$/);
  assert.ok(top().querySelector(".fv-preview svg"), "the score is shown");
  const xml = s.log.xml.at(-1)!;
  assert.match(xml, /<beats>2<\/beats><beat-type>4<\/beat-type>/);
  const pitches = [...xml.matchAll(/<note>(?:(?!<\/note>).)*?<step>([A-G])<\/step>(?:<alter>-?\d<\/alter>)?<octave>(\d)<\/octave>((?:(?!<\/note>).)*)<\/note>/g)]
    .filter((m) => !m[0].includes('<tie type="stop"/>')).map((m) => m[1] + m[2]);
  assert.deepEqual(pitches, ["C4", "E4", "G4", "C5"], "the four notes only - no click recorded");
  assert.match(xml, /<pedal type="start"/);
  s.act("rec-xml");
  await tick(5);
  s.act("rec-mid");
  await tick(5);
  assert.match(saved[0].name, /^Recording \d{4}-\d\d-\d\d \d\d \d\d\.musicxml$/, "no ':' in the file name");
  assert.equal(new TextDecoder().decode(saved[0].bytes), xml);
  assert.match(saved[1].name, /\.mid$/);
  assert.deepEqual([saved[0].mime, saved[1].mime], ["application/vnd.recordare.musicxml+xml", "audio/midi"]);
  const smf = readSmf(saved[1].bytes);
  const ons = smf.events.filter((e) => (e.status & 0xf0) === 0x90 && e.d2 > 0);
  assert.deepEqual(ons.map((e) => e.d1), [60, 64, 67, 72]);
  assert.ok(ons.every((e) => (e.status & 0x0f) === 0), "channel 1 only");
  assert.ok(smf.events.some((e) => e.status === 0xb0 && e.d1 === 64 && e.d2 === 127), "the damper pedal is kept");
  s.act("rec-discard");
  assert.equal(views(), 1, "one tap asks");
  s.act("rec-discard");
  await tick(20);
  assert.equal(views(), 0);
});

test("nothing played = nothing shown, no clicks when both are off; without a count-in bar 1 starts at the first note", async () => {
  prefs({});
  const s = await setup();
  s.views.openRecord();
  const k = s.sent.length;
  s.act("rec-shutter");
  assert.equal(state(), "rec");
  await tick(300);
  s.act("rec-shutter");
  assert.equal(state(), "setup");
  assert.equal(toastText(), "Nothing was recorded.");
  assert.equal(s.sent.slice(k).filter((m) => /^[89]9 /.test(m)).length, 0);
  s.act("rec-shutter");
  await tick(400);
  s.piano.send(Uint8Array.of(0x90, 67, 90));
  await tick(120);
  s.piano.send(Uint8Array.of(0x80, 67, 0));
  await tick(10);
  s.act("rec-shutter");
  await tick(20);
  const xml = s.log.xml.at(-1)!;
  assert.match(xml, /<step>G<\/step><octave>4<\/octave>/);
  assert.doesNotMatch(xml, /<measure number="2"/, "no empty bar before it");
  // record again: a second tap while it is not kept
  s.act("rec-again");
  assert.equal(state(), "result");
  s.act("rec-again");
  assert.equal(state(), "setup");
});

test("metronome and count-in both off: the tempo is looked for in the playing, not taken from the setting", async () => {
  prefs({ bpm: 60 });
  const s = await setup();
  s.views.openRecord();
  s.act("rec-shutter");
  const t0 = performance.now();
  for (let i = 0; i < 16; i++) {
    while (performance.now() - t0 < i * 200) await tick(2);
    s.piano.send(Uint8Array.of(0x90, 60 + (i % 5), 90));
    await tick(80);
    s.piano.send(Uint8Array.of(0x80, 60 + (i % 5), 0));
  }
  s.act("rec-shutter");
  await tick(30);
  const bpm = Number(/♩ = (\d+)/.exec(s.q('[data-out="rec-summary"]').textContent!)?.[1]);
  assert.ok([75, 150, 300].some((v) => Math.abs(bpm - v) < v * 0.06), `a note every 200 ms, got ${bpm}`);
});

test("saving: under the name given, once; then renamed in place; the score opens over it and comes back", async () => {
  prefs({});
  const kept = store();
  const s = await setup();
  await quiet(s);
  s.act("rec-shutter");
  await tick(20);
  const name = s.q<HTMLInputElement>('[data-act="rec-name"]');
  name.value = "Evening";
  s.act("rec-save");
  await tick(20);
  assert.equal(kept.length, 1);
  assert.equal(kept[0].info.title, "Evening");
  assert.match(kept[0].xml, /Evening/);
  assert.equal(kept[0].info.notes, 1);
  assert.ok(s.q<HTMLButtonElement>('[data-act="rec-save"]').disabled);
  name.value = "Morning";
  name.dispatchEvent(new W.Event("change", { bubbles: true }));
  await tick(5);
  assert.equal(kept[0].info.title, "Morning");
  s.act("rec-open");
  await tick(30);
  assert.equal(views(), 2);
  assert.equal(s.q(".fv-tt").textContent, "Morning");
  s.act("back");
  await tick(20);
  assert.equal(state(), "result");
  s.act("rec-close");
  await tick(20);
  assert.equal(views(), 0);
  assert.equal(kept.length, 1, "not kept twice");
});

test("leaving while recording, by back or Esc, keeps what was played; when it cannot be kept it is there on the next opening", async () => {
  prefs({});
  const kept = store();
  const s = await setup();
  await quiet(s);
  history.back();
  await tick(40);
  assert.equal(views(), 0);
  assert.equal(kept.length, 1);
  assert.equal(toastText(), "Saved to recordings.");
  assert.match(kept[0].xml, /<step>G<\/step>/);
  store(true);
  const err = console.error;
  console.error = () => {};
  try {
    await quiet(s, 69);
    document.dispatchEvent(new W.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await tick(30);
  } finally { console.error = err; }
  assert.match(toastText()!, /kept until the app closes/);
  s.views.openRecord();
  await tick(20);
  assert.equal(state(), "result");
  assert.match(s.log.xml.at(-1)!, /<step>A<\/step>/);
  s.act("rec-discard");
  s.act("rec-discard");
  await tick(20);
  s.views.openRecord();
  assert.equal(state(), "setup", "discarded is gone");
});

test("not connected: said, and nothing starts", async () => {
  const s = await setup({ offline: true });
  s.views.openRecord();
  s.act("rec-shutter");
  assert.equal(state(), "setup");
  assert.equal(toastText(), "Connect to the piano to record.");
});

test("into the piano: written to the USB memory, read back and compared, then imported; a copy that differs is deleted and not imported", async () => {
  const { putIntoSong } = await import("../src/ui/scoreview/topiano.ts");
  prefs({});
  const s = await setup();
  await quiet(s);
  s.act("rec-shutter");
  await tick(20);
  const smf = staffSmf([[60, 62]]);
  const disk = new Map<string, Uint8Array>();
  const log: string[] = [];
  let spoil = false;
  let refuse: Error | null = null;
  (s.ctx as unknown as { files: () => unknown }).files = () => ({
    list: async () => [...disk.keys()],
    write: async (n: string, d: Uint8Array) => { log.push("write"); disk.set(n, d.slice()); },
    read: async (n: string) => { log.push("read"); const d = disk.get(n)!.slice(); if (spoil) d[d.length - 1] ^= 1; return d; },
    delete: async (n: string) => { log.push("delete"); disk.delete(n); },
    load: async (_n: string, song: number) => { log.push(`load ${song}`); if (refuse) throw refuse; },
  });
  const w = { title: "Evening: one", xml: xmlOf(), smf };
  await putIntoSong(s.ctx, w, 2, () => {});
  assert.deepEqual(log, ["write", "read", "load 2"]);
  assert.deepEqual([...disk.keys()].map((k) => k.toUpperCase()), ["EVENING_ONE.KSO"]);
  log.length = 0;
  spoil = true;
  await assert.rejects(putIntoSong(s.ctx, w, 3, () => {}));
  assert.deepEqual(log, ["write", "read", "delete"]);
  assert.equal(disk.size, 1);
  // a recording made with a count-in: the song begins at bar 1, the recording stays as it is
  spoil = false;
  const events = [{ t: 2400, msg: Uint8Array.of(0x90, 60, 80) }, { t: 2900, msg: Uint8Array.of(0x80, 60, 0) }];
  const take = writeDown({ rec: recordingOf(events, { countIn: 2400, meter: { bpm: 100, beats: 4, beatType: 4 } }), title: "Counted", opts: {} });
  const master = take.smf.slice();
  await putIntoSong(s.ctx, take, 4, () => {});
  const counted = [...disk].find(([k]) => /^counted/i.test(k))!;
  assert.equal(parseKso(counted[1]).bars, 1);
  assert.deepEqual(take.smf, master);
  disk.delete(counted[0]);
  // the piano does not take it: the file made for this does not stay behind
  log.length = 0;
  spoil = false;
  refuse = new Error("no");
  await assert.rejects(putIntoSong(s.ctx, w, 3, () => {}), /no/);
  assert.deepEqual(log, ["write", "read", "load 3", "delete"]);
  assert.equal(disk.size, 1);
});

// ---- a long recording is written down beside the page ----

const { _setWriteWorkerForTests, SLOW_NOTES, retitle, writeDown, writeDownAsync } = await import("../src/ui/scoreview/written.ts");
const { toMusicXml } = await import("../src/score/musicxml.ts");
type Job = import("../src/score/writeworker.ts").WriteJob;

/** Workers that answer when told to. */
function workers() {
  const w: { job: Job | null; ended: boolean; answer(): void; fail(): void }[] = [];
  _setWriteWorkerForTests(() => {
    const me = { onmessage: null as unknown as (e: object) => void, onerror: null as unknown as (e: object) => void };
    const it = {
      job: null as Job | null, ended: false,
      answer: () => me.onmessage({ data: structuredClone(toMusicXml(it.job!.rec, it.job!.opts)) }),
      fail: () => me.onerror({ message: "no worker" }),
    };
    w.push(it);
    return Object.assign(me, { postMessage: (j: Job) => { it.job = structuredClone(j); }, terminate: () => { it.ended = true; } }) as unknown as Worker;
  });
  return w;
}
const long = async (s: Awaited<ReturnType<typeof setup>>) => {
  s.views.openRecord();
  s.act("rec-shutter");
  for (let i = 0; i < SLOW_NOTES; i++) {
    s.piano.send(Uint8Array.of(0x90, 40 + (i % 40), 90));
    s.piano.send(Uint8Array.of(0x80, 40 + (i % 40), 0));
    if (i % 5 === 4) await tick(1);
  }
  await tick(30);
};

test("a long recording: the screen says it is being written, the worker's score is the page's; without a worker the page does it", async (t) => {
  t.after(() => _setWriteWorkerForTests(null));
  const w = workers();
  prefs({});
  const s = await setup();
  await long(s);
  s.act("rec-shutter");
  assert.equal(state(), "writing");
  assert.equal(s.q(".fv-tt").textContent, "Writing the score…");
  assert.ok(s.q('[data-act="rec-shutter"]').hidden);
  assert.equal(w[0].job!.rec.notes.length, SLOW_NOTES);
  w[0].answer();
  await tick(30);
  assert.equal(state(), "result");
  assert.ok(w[0].ended);
  const { rec, opts } = w[0].job!;
  assert.equal(s.log.xml.at(-1), toMusicXml(rec, opts).xml);
  // the fallback, and a new name without writing all of it again
  const { title: _t, ...rest } = opts;
  const src = { rec, title: "A", opts: rest };
  const got = writeDownAsync(src);
  w[1].fail();
  const plain = writeDown(src);
  assert.equal((await got).xml, plain.xml);
  const name = 'R&B <"$&">';
  assert.equal(retitle(plain, name).xml, writeDown({ ...src, title: name }).xml);
});

test("closing or leaving the page while a long recording is being written keeps it, once", async (t) => {
  t.after(() => _setWriteWorkerForTests(null));
  const w = workers();
  const kept = store();
  prefs({});
  const s = await setup();
  await long(s);
  s.act("rec-shutter"); // writing
  document.dispatchEvent(new W.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await tick(20);
  assert.equal(views(), 0, "closes at once");
  w.at(-1)!.answer();
  await tick(20);
  assert.equal(kept.length, 1);
  w[0].answer();
  await tick(20);
  assert.equal(kept.length, 1, "the first worker's late answer is not a second recording");
  // closed while it records, and the page goes away before the worker is done
  await long(s);
  document.dispatchEvent(new W.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
  await tick(20);
  assert.equal(kept.length, 1);
  window.dispatchEvent(new W.Event("pagehide"));
  await tick(20);
  assert.equal(kept.length, 2);
  w.at(-1)!.answer();
  await tick(20);
  assert.equal(kept.length, 2);
  // the page goes away while the view shows it is writing
  await long(s);
  s.act("rec-shutter");
  window.dispatchEvent(new W.Event("pagehide"));
  await tick(20);
  assert.equal(state(), "result");
  assert.equal(kept.length, 3);
});

test("what the piano plays ends before the recording starts", async () => {
  const s = await setup();
  prefs({});
  let ended: () => void = () => {};
  s.ctx.hush = () => new Promise<void>((ok) => { ended = ok; });
  s.views.openRecord();
  s.act("rec-shutter");
  await tick(20);
  assert.equal(state(), "setup");
  ended();
  await tick(5);
  assert.equal(state(), "rec");
});

test("not connected: said before anything is played, with a way to connect; once connected the hint is about playing", async () => {
  prefs({});
  const o = { offline: true };
  const s = await setup(o);
  let asked = 0;
  s.ctx.connect = () => void asked++;
  s.views.openRecord();
  const hello = () => s.q(".fv-hello span").textContent;
  assert.equal(hello(), "Connect to the piano to record.");
  const b = s.q('[data-act="rec-connect"]');
  assert.equal(b.hidden, false);
  b.click();
  assert.equal(asked, 1);
  s.act("rec-shutter");
  assert.equal(state(), "setup", "nothing is recorded");
  (document.querySelector(".fv-toast button") as HTMLElement).click();
  assert.equal(asked, 2, "the notice has the button too");
  o.offline = false;
  await tick(600);
  assert.equal(b.hidden, true);
  assert.equal(hello(), "Bar 1 starts with your first note.");
});
