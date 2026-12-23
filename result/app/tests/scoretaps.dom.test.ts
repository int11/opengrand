// The beat told after playing (ui/scoreview/taps.ts): from a kept recording and from the result of a new one - heard
// again, tapped on the screen or the keys, written anew into the same entry with the playing untouched; and only another
// time signature.
import { tick } from "./_dom.ts";
import { W, closeAll, pick, setup, top, views } from "./_scoreview.ts";
import { fakeIdb } from "./_idb.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

const { _resetRecordForTests } = await import("../src/ui/scoreview/record.ts");
const { TAP_LEAD } = await import("../src/ui/scoreview/taps.ts");
const { keepTake, rewriteStored, storedSource, storedTake, writeDown } = await import("../src/ui/scoreview/written.ts");
const { recordings, setRecordingStore } = await import("../src/state/recordings.ts");
const { idbRecordingStore } = await import("../src/state/recstore.ts");
const { recordingOf } = await import("../src/score/capture.ts");
const { recsPane } = await import("../src/ui/musicrecs.ts");
const i18n = await import("../src/i18n.ts");

beforeEach(() => {
  i18n.setLang("en");
  localStorage.clear();
  localStorage.setItem("ca79ng.scoreRec", JSON.stringify({ metronome: false, countIn: false, bpm: 100, beats: 4, beatType: 4 }));
  setRecordingStore(idbRecordingStore(fakeIdb() as never));
  _resetRecordForTests();
  TAP_LEAD.ms = 150;
});
afterEach(async () => {
  await closeAll();
  setRecordingStore(null);
});

const BEAT = 330;
const C = [60, 62, 64, 65, 67, 69, 71, 72, 74, 76, 77, 79];
/** One note on every beat from `from` ms on, C major going up, the tempo not the one of the metronome. */
function played(n = 9, from = 400) {
  const events = Array.from({ length: n }, (_, i) => [
    { t: from + i * BEAT, msg: Uint8Array.of(0x90, C[i], 80) },
    { t: from + i * BEAT + 250, msg: Uint8Array.of(0x80, C[i], 0) },
  ]).flat();
  return recordingOf(events, { countIn: 0, meter: { bpm: 100, beats: 4, beatType: 4 }, length: from + n * BEAT });
}
async function kept(n?: number) {
  const rec = played(n);
  const info = (await keepTake(writeDown({ rec, title: "Mine", opts: { follow: true, meter: rec.meter, origin: 400, free: true } })))!;
  return info.id;
}
const get = async (id: string) => (await recordings()!.get(id))!;
const state = () => top().dataset.state;
const toastText = () => document.querySelector(".fv-toast")?.textContent ?? "";
const out = (n: string) => top().querySelector<HTMLElement>(`[data-out="${n}"]`)!;
const el = <T extends HTMLElement = HTMLButtonElement>(a: string) => top().querySelector<T>(`[data-act="${a}"]`)!;
const choose = (a: string, v: string) => { const s = el<HTMLSelectElement>(a); s.value = v; s.dispatchEvent(new W.Event("change", { bubbles: true })); };
const until = async (f: () => boolean, ms = 4000) => { for (const end = Date.now() + ms; !f() && Date.now() < end;) await tick(5); assert.ok(f(), String(f)); };
/** The keys the app has struck on the piano. */
const struck = (notes: string[]) => notes.filter((m) => /^9\w /.test(m) && !m.endsWith(" 00")).length;
const press = () => { const e = new W.Event("pointerdown", { bubbles: true, cancelable: true }); Object.defineProperty(e, "timeStamp", { value: performance.now() }); el("tap").dispatchEvent(e); };
const barsOf = (xml: string) => xml.split("<measure ").slice(1).map((b) => [...b.matchAll(/<step>(\w)<\/step>/g)].map((x) => x[1]).join(""));

test("tapped with the keys: heard again, the taps neither sent nor recorded, and kept in the same entry with the playing as it was", async () => {
  const id = await kept();
  const before = await get(id);
  const s = await setup();
  s.views.openTaps(id);
  await until(() => views() > 0);
  assert.equal(state(), "choose");
  assert.equal(el<HTMLSelectElement>("tap-meter").value, "4/4");
  assert.ok(el("tap-only").disabled, "it has this time signature already");
  choose("tap-meter", "3/4");
  assert.ok(!el("tap-only").disabled);
  const from = s.sent.length;
  s.act("tap-start");
  assert.equal(state(), "tap");
  for (let i = 1; i <= 9; i++) {
    await until(() => struck(s.notes(from)) >= i);
    const key = Uint8Array.of(0x90, C[i - 1], 70);
    s.piano.send(key); // what the app struck comes back: not a tap
    s.piano.send(Uint8Array.of(0x90, 30, 70));
    s.piano.send(Uint8Array.of(0x90, 34, 70)); // a second finger
  }
  await until(() => state() === "done");
  assert.equal(struck(s.notes(from)), 9, "only the take is sounded");
  assert.match(out("tap-summary").textContent!, /3\/4/);
  const ms = Number(/♩ = (\d+)/.exec(out("tap-summary").textContent!)![1]);
  assert.ok(Math.abs(ms - 60000 / BEAT) < 12, `the tempo that was tapped, not 100: ${ms}`);
  assert.equal(out("tap-repaired").textContent, "");
  assert.deepEqual((await get(id)).xml, before.xml, "nothing is changed before it is kept");
  s.act("tap-keep");
  await until(() => views() === 0);
  const after = await get(id);
  assert.equal((await recordings()!.list()).length, 1);
  assert.deepEqual(after.smf, before.smf);
  assert.equal(after.info.title, "Mine");
  assert.equal(after.info.created, before.info.created);
  const { taps, ...made } = after.info.made!;
  assert.deepEqual(made, before.info.made, "it can be written again from the same facts");
  assert.deepEqual([taps!.times.length, taps!.unit, taps!.down, taps!.exact], [9, 12, 0, undefined], "the taps are kept as they were made");
  taps!.times.forEach((x, i) => assert.ok(Math.abs(x - 400 - i * BEAT) < 120, `tap ${i} at ${x}`));
  assert.deepEqual(barsOf(after.xml), ["CDE", "FGA", "BCD"]);
});

test("tapped on the screen: this is beat 1, back one bar, pause and go on, finish early", async () => {
  const id = await kept(12);
  const s = await setup();
  s.views.openTaps(id);
  await until(() => views() > 0);
  const from = s.sent.length;
  s.act("tap-start");
  let n = 0;
  const on = async (k: number) => { const at = struck(s.notes(from)); for (let i = 1; i <= k; i++) { await until(() => struck(s.notes(from)) >= at + i); press(); n++; } };
  assert.ok(el("tap-back").disabled);
  await on(2);
  s.act("tap-one"); // D is beat 1
  await on(3);
  const count = () => Number(/\d+/.exec(top().querySelector('.fv-tapfoot [role="status"]')!.textContent!)![0]);
  assert.equal(count(), 5);
  s.act("tap-back"); // a bar of four goes, one tap stays
  assert.equal(count(), 1);
  assert.equal(state(), "tap");
  s.act("tap-play");
  assert.match(top().querySelector('.fv-tapfoot [role="status"]')!.textContent!, /Paused/);
  press();
  s.act("tap-play");
  assert.equal(count(), 1, "a tap while it stands still does not count");
  await until(() => struck(s.notes(from)) >= n + 1); // C again: tapped already
  press();
  assert.equal(count(), 1, "the tap that is kept is not made twice");
  await on(3);
  s.act("tap-play");
  const slide = el<HTMLInputElement>("tap-place");
  slide.value = String(3 * BEAT - 100);
  slide.dispatchEvent(new W.Event("input", { bubbles: true }));
  s.act("tap-play");
  assert.equal(count(), 3, "the taps after the place go");
  await until(() => struck(s.notes(from)) >= n + 4);
  await on(4);
  s.act("tap-done");
  await until(() => state() === "done");
  s.act("tap-keep");
  await until(() => views() === 0);
  assert.deepEqual(barsOf((await get(id)).xml).slice(0, 3), ["C", "DEFG", "ABCD"], "C is the upbeat; the rest goes on in the last tempo");
});

test("too few taps; and only the time signature, back to the old score, or not kept at all", async () => {
  const id = await kept();
  const before = await get(id);
  const s = await setup();
  s.views.openTaps(id);
  await until(() => views() > 0);
  s.act("tap-start");
  s.act("tap-done");
  assert.equal(state(), "choose");
  assert.match(toastText(), /four beats/);
  choose("tap-meter", "3/4");
  s.act("tap-only");
  await until(() => state() === "done");
  assert.match(out("tap-summary").textContent!, /3\/4/);
  assert.ok(el("tap-exact").hidden);
  await tick(30);
  pick(top(), "tap-which", "old");
  await tick(30);
  assert.equal(s.log.xml.at(-1), before.xml, "the old score can be looked at");
  assert.match(s.log.xml.at(-2)!, /<beats>3</);
  s.act("tap-old");
  await until(() => views() === 0);
  assert.equal((await get(id)).xml, before.xml);
  s.views.openTaps(id);
  await until(() => views() > 0);
  choose("tap-meter", "3/4");
  s.act("tap-only");
  await until(() => state() === "done");
  s.act("tap-keep");
  await until(() => views() === 0);
  assert.match((await get(id)).xml, /<beats>3</);
});

test("a meter in eighths is tapped in its beat or in eighths", async () => {
  const id = await kept();
  const s = await setup();
  s.views.openTaps(id);
  await until(() => views() > 0);
  choose("tap-meter", "6/8");
  const units = () => [...top().querySelectorAll<HTMLInputElement>('input[name="tap-unit"]')].map((i) => i.value + (i.checked ? "*" : ""));
  assert.deepEqual(units(), ["18*", "6"]);
  assert.equal(el<HTMLSelectElement>("tap-first").options.length, 2);
  pick(top(), "tap-unit", "6");
  assert.equal(el<HTMLSelectElement>("tap-first").options.length, 6);
});

test("without a piano the take moves on the screen; closing ends it", async () => {
  const id = await kept();
  const s = await setup({ offline: true });
  s.views.openTaps(id);
  await until(() => views() > 0);
  s.act("tap-start");
  assert.match(toastText(), /without sound/);
  await tick(200);
  for (let i = 0; i < 4; i++) { press(); await tick(BEAT); }
  s.act("tap-done");
  await until(() => state() === "done");
  s.act("tap-close");
  await until(() => views() === 0);
});

test("closed while it plays: the piano is silent after it, and later keys do nothing", async () => {
  const id = await kept();
  const s = await setup();
  s.views.openTaps(id);
  await until(() => views() > 0);
  const from = s.sent.length;
  s.act("tap-start");
  await until(() => struck(s.notes(from)) >= 2);
  s.act("tap-close");
  await until(() => views() === 0);
  const n = struck(s.notes(from)), offs = s.notes(from).filter((m) => /^8\w |^9\w .* 00$/.test(m)).length;
  assert.ok(offs >= n, `every key is let go: ${n} struck, ${offs} let go`);
  s.piano.send(Uint8Array.of(0x90, 50, 70));
  await tick(BEAT + 50);
  assert.equal(struck(s.notes(from)), n);
});

test("a score corrected by hand: said before it is replaced, and it is what the old score shows", async () => {
  const id = await kept();
  const store = recordings()!;
  setRecordingStore({ ...store, get: async (i) => { const r = await store.get(i); return r && { ...r, corrected: { xml: r.xml.replace("<step>C<", "<step>A<"), of: r.xml } }; } });
  const s = await setup();
  s.views.openTaps(id);
  await until(() => views() > 0);
  choose("tap-meter", "3/4");
  s.act("tap-only");
  await until(() => state() === "done");
  assert.ok(!out("tap-edited").hidden);
  await tick(30);
  pick(top(), "tap-which", "old");
  await tick(30);
  assert.equal(s.log.xml.at(-1), (await recordings()!.get(id))!.corrected!.xml);
});

test("the row of a recording and the result of a new one lead here", async () => {
  await kept();
  const s = await setup();
  const pane = recsPane(s.ctx, { changed: () => {} });
  document.querySelector("main")!.append(...([] as Node[]).concat((pane as unknown as { el: Node }).el));
  await until(() => !!document.querySelector('[data-act="rec-taps"], [data-act="rec-more"]'));
  (document.querySelector('[data-act="rec-taps"]') as HTMLButtonElement | null ?? (document.querySelector('[data-act="rec-more"]') as HTMLButtonElement)).click();
  if (!views()) document.querySelector<HTMLButtonElement>('[data-act="rec-taps"]')?.click();
  await until(() => views() > 0);
  assert.equal(state(), "choose");
  await closeAll();

  const r = await setup();
  r.views.openRecord();
  r.act("rec-shutter");
  for (let i = 0; i < 5; i++) { r.piano.send(Uint8Array.of(0x90, 60 + i, 90)); await tick(60); r.piano.send(Uint8Array.of(0x80, 60 + i, 0)); await tick(60); }
  r.act("rec-shutter");
  await until(() => !!top().querySelector('[data-act="rec-taps"]') && !el("rec-taps").closest("[hidden]"));
  await tick(50);
  const count = (await recordings()!.list()).length;
  r.act("rec-taps");
  await until(() => !!top().querySelector('[data-act="tap-only"]'));
  choose("tap-meter", "5/4"); // not what is found in five even notes
  r.act("tap-only");
  await until(() => state() === "done");
  r.act("tap-keep");
  await until(() => !top().querySelector('[data-act="tap-only"]'));
  assert.match(top().querySelector('[data-out="rec-summary"]')!.textContent!, /5\/4/, "the result shows the new score");
  await tick(50);
  const list = await recordings()!.list();
  assert.equal(list.length, count);
  assert.ok((await Promise.all(list.map((i) => get(i.id)))).some((x) => /<beats>5</.test(x.xml)) , "its entry has the new score");
});

test("a recording kept before its facts were: written again from its MIDI file alone; one deleted meanwhile is not brought back", async () => {
  const id = await kept();
  const r = await get(id);
  const { made: _m, ...info } = r.info;
  await recordings()!.update!(id, { info, xml: r.xml, smf: r.smf });
  const got = (await storedSource(id))!;
  assert.equal(got.src.rec.notes.length, 9);
  assert.ok(Math.abs(got.src.rec.meter!.bpm - 100) < 0.01);
  assert.ok(Math.abs(got.src.rec.notes[1].on - got.src.rec.notes[0].on - BEAT) < 2);
  assert.ok(writeDown(got.src).xml.match(/<pitch>/g)!.length >= 9);
  const take = writeDown(got.src);
  await recordings()!.remove(id);
  assert.equal(await rewriteStored(id, take), false);
  assert.equal(await storedSource(id), null);
  assert.equal(await storedTake(id), null);
});

/** A kept recording that was tapped on every note, D being beat 1 of a bar of four. */
async function keptTapped() {
  const id = await kept(12);
  const { src } = (await storedSource(id))!;
  const times = src.rec.notes.map((n) => n.on);
  await rewriteStored(id, writeDown({ ...src, made: src.opts, opts: { ...src.opts, meter: { bpm: 100, beats: 4, beatType: 4 }, beatTimes: times, beatUnit: 12, downbeat: 1 } }));
  assert.deepEqual(barsOf((await get(id)).xml).slice(0, 2), ["C", "DEFG"]);
  return id;
}

test("only another time signature after tapping: the same beats, other bar lines; and back to the first one", async () => {
  const id = await keptTapped();
  const taps = (await get(id)).info.made!.taps!;
  const s = await setup();
  s.views.openTaps(id);
  await until(() => views() > 0);
  assert.ok(el("tap-only").disabled);
  assert.equal(el<HTMLSelectElement>("tap-first").value, "3", "C is the last beat of a bar of four");
  choose("tap-meter", "3/4");
  s.act("tap-only");
  await until(() => state() === "done");
  assert.match(out("tap-summary").textContent!, /3\/4/);
  pick(top(), "tap-which", "old");
  assert.match(out("tap-summary").textContent!, /4\/4/, "the words are about the score that is shown");
  assert.equal(top().querySelector(".fv-tt")!.textContent, "The old score");
  pick(top(), "tap-which", "new");
  assert.equal(top().querySelector(".fv-tt")!.textContent, "The new score");
  s.act("tap-keep");
  await until(() => views() === 0);
  assert.deepEqual(barsOf((await get(id)).xml).slice(0, 4), ["C", "DEF", "GAB", "CDE"]);
  assert.deepEqual((await get(id)).info.made!.taps, taps);
  s.views.openTaps(id);
  await until(() => views() > 0);
  choose("tap-meter", "4/4");
  choose("tap-first", "0");
  s.act("tap-only");
  await until(() => state() === "done");
  s.act("tap-bar-up");
  await until(() => /4\/4/.test(out("tap-summary").textContent!));
  await tick(50);
  s.act("tap-keep");
  await until(() => views() === 0);
  assert.deepEqual(barsOf((await get(id)).xml).slice(0, 2), ["C", "DEFG"]);
});

test("opened again it goes on from the earlier taps", async () => {
  const id = await keptTapped();
  const s = await setup();
  s.views.openTaps(id);
  await until(() => views() > 0);
  pick(top(), "tap-unit", "6");
  assert.ok(el("tap-resume").hidden, "not in another unit");
  pick(top(), "tap-unit", "12");
  s.act("tap-resume");
  assert.equal(state(), "tap");
  const line = () => top().querySelector('.fv-tapfoot [role="status"]')!.textContent!;
  assert.match(line(), /Paused/);
  const slide = el<HTMLInputElement>("tap-place");
  slide.value = String(9 * BEAT - 100);
  slide.dispatchEvent(new W.Event("input", { bubbles: true }));
  const from = s.sent.length;
  s.act("tap-play");
  assert.match(line(), /^9 /, "the taps before the place stay");
  // the last three notes are tapped once more
  await until(() => s.notes(from).some((m) => m.startsWith("9") && parseInt(m.split(" ")[1], 16) === C[9]));
  press();
  assert.match(line(), /^10 /);
  s.act("tap-done");
  await until(() => state() === "done");
  s.act("tap-keep");
  await until(() => views() === 0);
  const after = await get(id);
  assert.equal(after.info.made!.taps!.times.length, 10);
  assert.deepEqual(barsOf(after.xml).slice(0, 3), ["C", "DEFG", "ABCD"]);
});

test("the taps outlive corrections, another name and the way back to the original", async () => {
  const id = await keptTapped();
  const { info: { made }, xml } = await get(id);
  const store = recordings()!;
  await store.correct!(id, { xml: xml.replace("<step>C<", "<step>A<"), of: xml });
  await store.rename(id, "Other");
  assert.deepEqual((await get(id)).info.made, made);
  await store.correct!(id, null);
  assert.deepEqual((await get(id)).info.made, made);
  assert.deepEqual((await storedSource(id))!.taps, made!.taps);
});

test("the menu of an opened recording leads here and closing leads back to its score", async () => {
  const id = await keptTapped();
  const s = await setup();
  s.views.openScore({ kind: "recording", id });
  await until(() => views() > 0 && !!top().querySelector("svg .measure"));
  await tick(30);
  s.act("export");
  s.act("rec-taps");
  await until(() => views() > 0 && top().dataset.view === "taps");
  assert.equal(state(), "choose");
  s.act("tap-close");
  await until(() => views() === 1 && top().dataset.view === "score");
  await until(() => !!top().querySelector("svg .measure"));
  assert.equal(top().querySelector(".fv-tt")!.textContent, "Mine");
});
