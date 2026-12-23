// ● by what the piano holds, on an OpenGrand core with the record control (op 0x1E cmd 8: the core refuses a recorded
// part) and on an older one without it (Music 3 records over anything): what goes out, what is asked, nothing lost.
// The stock's half of the table is tests/recstock.dom.test.ts.
import { tick } from "./_dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

const { findParam } = await import("../src/protocol/codecs.ts");
const { world } = await import("./_corerec.ts");
type Setup = import("./_corerec.ts").Setup;

const full = Array(10).fill(1) as number[];
type W = Awaited<ReturnType<typeof world>>;
type Row = { name: string; o?: Partial<Setup>; before?: (w: W) => unknown; ctl: string[]; old: string[]; asked?: string[]; oldAsked?: string[]; song?: number };
const ROWS: Row[] = [
  { name: "an empty song", ctl: ["op 4", "op 8"], old: ["op 4", "8:3"], song: 3 },
  { name: "song 3 recorded at the piano, told", before: async (w) => { w.p.parts[2] = 1; await w.notice(); }, ctl: ["op 4", "op 8"], old: ["op 4", "8:3"], song: 4 },
  { name: "song 3 recorded at the piano, the notice lost", before: (w) => { w.p.parts[2] = 1; }, ctl: ["op 4", "op 8"], old: ["op 4", "op 4", "8:3"] },
  { name: "all ten used", o: { parts: full }, ctl: [], old: [], asked: ["rec-confirm"] },
  { name: "part 2 of an empty song", o: { parts: Array(10).fill(0), part: 1 }, ctl: [], old: [], asked: ["rec-part1", "rec-part2"] },
  { name: "song table broken", o: { store: 2 }, ctl: [], old: [] },
  { name: "song table not read yet", o: { store: 0xff }, ctl: [], old: [] },
  { name: "song table breaks later", before: async (w) => { w.p.store = 2; await w.notice(); }, ctl: [], old: [] },
  { name: "song table breaks, the notice lost", before: (w) => { w.p.store = 2; }, ctl: ["op 4"], old: ["op 4"] },
  { name: "playing", o: { state: 1 }, ctl: ["op 4", "op 8"], old: ["op 4", "8:3"], song: 3 },
  ...[3, 4, 5, 6].map((state): Row => ({ name: `state ${state}: ● stops`, o: { state }, ctl: ["op 2"], old: state === 5 ? ["8:3", "8:2"] : ["8:2"] })),
];
for (const ctl of [true, false]) {
  for (const r of ROWS) {
    test(`${ctl ? "record control" : "no record control"}: ${r.name}`, async () => {
      const w = await world({ ctl, ...r.o });
      await r.before?.(w);
      await w.rec();
      const writes = w.p.sent.filter((s) => !s.startsWith("1d:"));
      assert.deepEqual(writes, ctl ? r.ctl : r.old);
      if (r.asked) assert.deepEqual(w.asked(), r.asked);
      assert.deepEqual(w.p.lost, []);
      if (r.song) assert.equal(w.p.sel, r.song - 1);
      w.el.remove();
      await tick(10);
    });
  }
}

test("all ten used: the red button records over the song that was named, on both", async () => {
  for (const ctl of [true, false]) {
    const w = await world({ ctl, parts: full });
    await w.rec();
    assert.match(w.q("#rec-overwrite").textContent!, /Song 1 already has a recording/);
    w.q('[data-act="rec-confirm"]').click();
    await tick(100);
    assert.equal(w.p.sent.at(-1), ctl ? "op 8" : "8:3");
    assert.equal(w.p.sel, 0);
    w.el.remove();
  }
});

test("both hands go into one song, on both: part 1 then 2, part 2 then 1, the row tapped in between, one song free", async () => {
  for (const ctl of [true, false]) for (const first of [0, 1]) for (const tapped of [false, true]) for (const used of [2, 9]) {
    const w = await world({ ctl, parts: Array.from({ length: 10 }, (_, n) => (n < used ? 3 : 0)) });
    const say = `${ctl} part ${first + 1} first, tapped ${tapped}, ${used} used`;
    const part = async (v: number) => (await w.store.set(findParam("IntSongPart")!, 0x7f, [v]), tick(20));
    await part(first);
    await w.rec();
    if (first) {
      assert.deepEqual(w.asked(), ["rec-part1", "rec-part2"], say);
      w.q('[data-act="rec-part2"]').click();
      await tick(350);
    }
    await w.perform();
    assert.equal(w.p.parts[used], 1 << first, say);
    if (tapped) for (const n of [1, used + 1]) {
      w.q(`[data-song="${n}"] [data-act="song-pick"]`).click();
      await tick(60);
    }
    await part(1 - first);
    await w.rec();
    assert.deepEqual(w.asked(), [], say);
    await w.perform();
    assert.equal(w.p.parts[used], 3, say);
    assert.deepEqual(w.p.lost, []);
    await part(0);
    await w.rec();
    if (used === 2) assert.equal(w.p.sel, 3, say);
    else assert.deepEqual(w.asked(), ["rec-confirm"], say);
    w.el.remove();
    await tick(10);
  }
});

test("the piano let go of this app without a word: ● is asked again once it is bound, and refused where it stays so", async () => {
  const w = await world({ ctl: true, unbound: 1 });
  await w.rec();
  await tick(400);
  assert.deepEqual(w.p.sent.filter((s) => s.startsWith("op 8")), ["op 8", "op 8"]);
  assert.equal(w.p.state, 3, "it stands by");
  assert.equal(w.q("#rec-note").textContent, "");
  w.el.remove();
  const x = await world({ ctl: true, unbound: 99 });
  await x.rec();
  await tick(1400);
  assert.equal(x.p.sent.filter((s) => s === "op 8").length, 4);
  assert.equal(x.q("#rec-note").textContent, "The piano is controlled by another device.");
  x.el.remove();
});

// ---- the tab is drawn again while ● is under way (main.ts: a re-sync ended, field 2026-12-23) ----
test("● with the tab drawn again meanwhile: it stands by or asks, whenever that comes; nothing is recorded over", { timeout: 60_000 }, async () => {
  for (const used of [3, 10]) for (const busy of [0, 2]) for (const ms of [0, 1, 5, 30, 400, 900]) {
    const w = await world({ ctl: true, busy, parts: Array.from({ length: 10 }, (_, n) => (n < used - 1 ? 1 : 0)) });
    w.p.parts[used - 1] = 1; // a take the list does not show: cmd 8 is refused with Exists
    const say = `${used} used, busy ${busy}, drawn again after ${ms} ms`;
    w.q('.mu-head [data-act="rec"]').click();
    await tick(ms);
    w.redraw();
    await tick(busy ? 2200 : 900);
    assert.deepEqual(w.p.lost, [], say);
    if (used === 10) assert.deepEqual([w.asked(), w.p.state], [["rec-confirm"], 2], say);
    else assert.ok(w.p.state === 3 ? w.p.sel === 3 : w.asked().includes("rec-confirm"), say);
    w.el.remove();
    await tick(10);
  }
});

test("a take the list does not show, the tab left alone: the question about that song, not only a refusal", async () => {
  const w = await world({ ctl: true, parts: [1, 1, 1, 1, 1, 1, 1, 1, 1, 0] });
  await w.store.set(findParam("IntSongPart")!, 0x7f, [0x7f]);
  w.p.parts[9] = 1;
  await w.rec();
  assert.deepEqual(w.asked(), ["rec-confirm"]);
  assert.match(w.q("#rec-overwrite").textContent!, /Song 10 already has a recording/);
  assert.deepEqual(w.p.lost, []);
  w.el.remove();
});

test("a refusal that comes after the tab was drawn again is said on the new one", async () => {
  const w = await world({ ctl: true, unbound: 99 });
  w.q('.mu-head [data-act="rec"]').click();
  await tick(300);
  w.redraw();
  await tick(1400);
  assert.equal(w.q("#rec-note").textContent, "The piano is controlled by another device.");
  w.el.remove();
});

test("■ on the new tab, or another tab opened, ends a ● under way: nothing is asked or started later", async () => {
  for (const how of ["stop", "leave"] as const) {
    const w = await world({ ctl: true, busy: 2, parts: Array(9).fill(1).concat(0) });
    w.p.parts[9] = 1;
    w.q('.mu-head [data-act="rec"]').click();
    await tick(300);
    if (how === "stop") {
      w.redraw();
      w.q('#rec-panel [data-act="stop"]').click();
    } else await w.leave(50);
    await tick(2200);
    assert.deepEqual([w.asked(), w.p.state, w.p.lost], [[], 2, []], how);
    w.el.remove();
  }
});

test("the question about a recorded song stays when the tab is drawn again", async () => {
  const w = await world({ ctl: true, parts: full });
  await w.rec();
  w.redraw();
  await tick(200);
  assert.deepEqual(w.asked(), ["rec-confirm"]);
  assert.deepEqual(w.p.sent.filter((s) => s === "op 8"), []);
  w.el.remove();
});

test("the tab left and opened again during a recording: 「Saved」 opens at its end only where Rec was pressed", async () => {
  for (const mine of [true, false]) for (const at of [3, 4]) {
    const w = await world({ ctl: true });
    const open = () => w.q("#save-sheet").hasAttribute("open");
    if (mine) await w.rec();
    else await w.to(3);
    if (at === 4) await w.to(4);
    await w.leave(300);
    await w.to(4);
    assert.equal(open(), false);
    await w.to(2);
    assert.equal(open(), mine, `mine ${mine}, left in state ${at}`);
    // the next one is another device's
    if (mine) w.q('#save-sheet [data-act="save-close"]').click();
    await w.to(4);
    await w.to(2);
    assert.equal(open(), false);
    w.el.remove();
  }
});
