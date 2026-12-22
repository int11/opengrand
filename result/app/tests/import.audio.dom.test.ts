// transcribeAudio (src/import/audio.ts) and its small screen (audiopanel.ts) with a stand-in decoder and worker.
import { tick } from "./_dom.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

const A = await import("../src/import/audio.ts");
const { audioImport } = await import("../src/import/audiopanel.ts");
const i18n = await import("../src/i18n.ts");
type Job = import("../src/import/audioworker.ts").AudioJob;
type Reply = import("../src/import/audioworker.ts").AudioReply;
type Source = import("../src/ui/scorerec.ts").ScoreSource;
const g = globalThis as unknown as Record<string, unknown>;

class FakeWorker {
  static all: FakeWorker[] = [];
  onmessage: ((e: { data: Reply }) => void) | null = null;
  onerror: ((e: { message?: string }) => void) | null = null;
  job: Job | null = null;
  ended = false;
  constructor() {
    FakeWorker.all.push(this);
  }
  postMessage(j: Job) {
    this.job = j;
  }
  terminate() {
    this.ended = true;
  }
  say(data: Reply) {
    this.onmessage?.({ data });
  }
}
const HEARD: Reply = { heard: { notes: [60, 64, 67, 72, 76].map((pitch, i) => ({ on: i * 0.5, off: i * 0.5 + 0.4, pitch, vel: 70 })), pedals: [] } };
const file = (name = "Nocturne.take 2.mp3") => new File([new Uint8Array(8)], name, { type: "audio/mpeg" });

let seconds: number | null = 3;
let models: unknown = ["basic-pitch"];
let decodeFails = false;
const rates: number[] = [];
beforeEach(() => {
  i18n.setLang("en");
  g.OfflineAudioContext = function () {};
  seconds = 3;
  models = ["basic-pitch"];
  decodeFails = false;
  rates.length = 0;
  FakeWorker.all.length = 0;
  A._setAudioBackendForTests({
    duration: async () => seconds,
    decode: async (_f, rate) => {
      if (decodeFails) throw new Error("EncodingError");
      rates.push(rate);
      return new Float32Array(rate * 3);
    },
    models: async () => models,
    worker: () => new FakeWorker() as unknown as Worker,
  });
});
afterEach(() => {
  A._setAudioBackendForTests(null);
  delete g.OfflineAudioContext;
  document.body.replaceChildren();
});
async function worker(): Promise<FakeWorker> {
  for (let i = 0; i < 50 && !FakeWorker.all.at(-1)?.job; i++) await tick();
  return FakeWorker.all.at(-1)!;
}

test("file -> source for the score view, progress only forward, the worker ended", async () => {
  const seen: { stage: string; done: number }[] = [];
  const p = A.transcribeAudio(file(), { onProgress: (x) => seen.push(x) });
  const w = await worker();
  assert.equal(w.job!.model, "basic-pitch");
  assert.deepEqual(rates, [22050]);
  assert.equal(w.job!.pcm.length, 66150);
  assert.match(w.job!.dir, /^http:\/\/localhost\/audio-models\/$/);
  w.say({ stage: "model", done: 0 });
  for (const done of [0, 0.5, 1]) w.say({ stage: "listen", done });
  w.say(HEARD);
  const s = await p;
  assert.equal(s.title, "Nocturne.take 2");
  assert.equal(s.label, "Transcribed from audio");
  assert.equal(s.rec.notes.length, 5);
  assert.equal(s.rec.length, 3000);
  assert.equal(s.rec.meter, undefined); // the transcriber estimates the tempo
  assert.equal(String.fromCharCode(...s.smf!.subarray(0, 4)), "MThd");
  assert.ok(w.ended);
  assert.deepEqual([...new Set(seen.map((x) => x.stage))], ["decode", "model", "listen", "write"]);
  assert.ok(seen.every((x, i) => !i || x.done >= seen[i - 1].done));
  assert.equal(seen.at(-1)!.done, 1);
});

test("the accurate model is taken when the build has it, not on a small device", async () => {
  models = ["basic-pitch", "transkun"];
  assert.equal(await A.audioModel(), "transkun");
  Object.defineProperty(navigator, "deviceMemory", { value: 4, configurable: true });
  assert.equal(await A.audioModel(), "basic-pitch");
  delete (navigator as { deviceMemory?: number }).deviceMemory;
});

test("abort: before, while decoding and in the worker - AbortError, the worker ended", async () => {
  await assert.rejects(A.transcribeAudio(file(), { signal: AbortSignal.abort() }), { name: "AbortError" });
  assert.equal(FakeWorker.all.length, 0);
  const early = new AbortController();
  const q = A.transcribeAudio(file(), { signal: early.signal });
  early.abort();
  await assert.rejects(q, { name: "AbortError" });
  const c = new AbortController();
  const p = A.transcribeAudio(file(), { signal: c.signal });
  const w = await worker();
  c.abort();
  await assert.rejects(p, { name: "AbortError" });
  assert.ok(w.ended);
});

test("what went wrong is said: too long, unreadable, no notes, no model, a crash", async () => {
  seconds = A.MAX_MINUTES * 60 + 1;
  await assert.rejects(A.transcribeAudio(file()), /longer than 20 minutes/);
  seconds = null;
  decodeFails = true;
  await assert.rejects(A.transcribeAudio(file()), /could not be read/);
  decodeFails = false;
  for (const [reply, text] of [
    [{ heard: { notes: [], pedals: [] } }, /No piano notes/],
    [{ error: "x.onnx: 404", missing: true }, /model could not be loaded/],
    [{ error: "out of memory" }, /stopped: out of memory/],
  ] as [Reply, RegExp][]) {
    FakeWorker.all.length = 0;
    const p = A.transcribeAudio(file());
    (await worker()).say(reply);
    await assert.rejects(p, text);
    assert.ok(FakeWorker.all[0].ended);
  }
});

test("panel: file -> progress -> open; cancel goes back to picking; dispose stops", async () => {
  const opened: Source[] = [];
  const p = audioImport({ onOpen: (s) => opened.push(s) });
  document.body.append(p.el);
  assert.ok(p.el.querySelector("#audio-file"));
  p.add(file());
  let w = await worker();
  const bar = p.el.querySelector("progress")!;
  assert.equal(bar.hasAttribute("value"), false); // not known yet
  w.say({ stage: "listen", done: 0.5 });
  assert.ok(bar.value > 0.4 && bar.value < 0.7);
  assert.match(p.el.querySelector("label")!.textContent!, /Listening for notes… \d+ %/);
  p.add(file("other.wav")); // one at a time
  assert.equal(FakeWorker.all.length, 1);
  p.el.querySelector<HTMLButtonElement>("[data-act=audio-cancel]")!.click();
  await tick();
  await tick();
  assert.ok(w.ended && p.el.querySelector("#audio-file"));
  assert.equal(p.el.querySelector("[role=status]")!.textContent, "");

  FakeWorker.all.length = 0;
  p.add(file());
  w = await worker();
  w.say(HEARD);
  for (let i = 0; i < 20 && !p.el.querySelector("[data-act=audio-open]"); i++) await tick();
  assert.match(p.el.querySelector("[role=status]")!.textContent!, /^5 notes/);
  p.el.querySelector<HTMLButtonElement>("[data-act=audio-open]")!.click();
  assert.equal(opened[0].title, "Nocturne.take 2");

  FakeWorker.all.length = 0;
  p.add(file());
  w = await worker();
  p.dispose();
  await tick();
  assert.ok(w.ended);
  assert.equal(p.el.childElementCount, 0);
});

test("panel: a failure is shown where the file is picked; Japanese and Korean have every string", async () => {
  const p = audioImport({ onOpen() {} });
  decodeFails = true;
  p.add(file());
  for (let i = 0; i < 20 && !p.el.querySelector("[role=status]")?.textContent; i++) await tick();
  assert.equal(p.el.querySelector("[role=status]")!.textContent, "This audio file could not be read.");
  models = ["basic-pitch", "transkun"];
  audioImport({ onOpen() {} });
  await tick();
  for (const s of A.AUDIO_STRINGS) i18n.t(s);
  assert.deepEqual(i18n.untranslated("ko"), []);
  assert.deepEqual(i18n.untranslated("ja"), []);
});

test("a big file that does not say how long it is is not decoded", async () => {
  seconds = null;
  const big = Object.assign(file(), {});
  Object.defineProperty(big, "size", { value: 25_000_000 });
  await assert.rejects(A.transcribeAudio(big), /does not say how long it is/);
  assert.deepEqual(rates, []);
  const p = A.transcribeAudio(file());
  (await worker()).say(HEARD);
  await p; // a small one is
});

test("after a cancel the next file waits until the browser is done decoding the first", async () => {
  let ready = () => {};
  let at = 0, most = 0;
  const signals: (AbortSignal | undefined)[] = [];
  A._setAudioBackendForTests({
    duration: async () => 3,
    decode: async (_f, rate, signal) => {
      signals.push(signal);
      most = Math.max(most, ++at);
      await new Promise<void>((f) => (ready = f));
      at--;
      return new Float32Array(rate * 3);
    },
    models: async () => models,
    worker: () => new FakeWorker() as unknown as Worker,
  });
  const ctl = new AbortController();
  const first = A.transcribeAudio(file(), { signal: ctl.signal });
  await tick(5);
  ctl.abort();
  await assert.rejects(first, { name: "AbortError" }); // at once for the user
  assert.ok(signals[0]?.aborted);
  const second = A.transcribeAudio(file("b.mp3"));
  await tick(5);
  assert.equal(signals.length, 1);
  ready();
  await tick(5);
  assert.equal(signals.length, 2);
  ready();
  (await worker()).say(HEARD);
  assert.equal((await second).title, "b");
  assert.equal(most, 1);
});
