// ● and ▶ while the piano is busy, or lets go of the app: a command goes out again only while it is still wanted, and the
// user's 「Record over it」 holds for the song it was said about (op 0x1E cmd 8 names none).
import { tick } from "./_dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";

const { BUSY_RETRY } = await import("../src/protocol/fileaccess.ts");
const { REBIND_RETRY } = await import("../src/ui/recsend.ts");
const { world } = await import("./_corerec.ts");
type Setup = import("./_corerec.ts").Setup;

const full = Array(10).fill(1) as number[];
const NAMES = /Song (\d+) (?:already has|may already have) a recording/;
test("「Record over it」, another song chosen at the piano before the command is sent again: asked about that one, never on standby over it", async () => {
  for (const o of [{ unbound: 1 }, { busy: 1 }, { unbound: 1, busy: 2 }] as Partial<Setup>[]) for (const told of [true, false]) {
    const w = await world({ ctl: true, parts: full, ...o });
    const say = JSON.stringify({ o, told });
    await w.rec();
    w.q('[data-act="rec-confirm"]').click();
    await tick(100);
    w.p.sel = 6;
    if (told) await w.notice();
    await tick(2600);
    assert.deepEqual([w.p.state, w.p.armed], [2, []], say);
    // with the notice the question went and the press with it, or it is put anew: about song 7
    assert.deepEqual(w.asked(), ["rec-confirm"], say);
    assert.equal(NAMES.exec(w.q("#rec-overwrite").textContent!)![1], "7", say);
    w.q('[data-act="rec-confirm"]').click();
    await tick(1700);
    assert.deepEqual([w.p.state, w.p.armed.map((a) => a.song)], [3, [6]], say);
    w.el.remove();
    await tick(10);
  }
});

test("「Record over it」 for part 1, part 2 chosen at the piano meanwhile: asked again", async () => {
  const w = await world({ ctl: true, parts: Array(10).fill(3), busy: 1 });
  await w.rec();
  w.q('[data-act="rec-confirm"]').click();
  await tick(100);
  w.p.part = 1;
  await tick(1200);
  assert.deepEqual([w.p.state, w.p.armed, w.asked()], [2, [], ["rec-confirm"]]);
  w.el.remove();
});

test("another song chosen between the last look and the standby: it is ended at once and asked about", async () => {
  for (const lag of [0, 60]) for (const left of [false, true]) {
    const w = await world({ ctl: true, parts: full, lag });
    await w.rec();
    w.p.came = () => (lag ? setTimeout(() => (w.p.sel = 6), 10) : (w.p.sel = 6));
    w.q('[data-act="rec-confirm"]').click();
    if (left) {
      await tick(30);
      await w.leave(400);
    } else await tick(400);
    assert.deepEqual(w.p.armed.map((a) => a.song), [6]);
    assert.equal(w.p.state, 2, `lag ${lag}, left ${left}`);
    assert.deepEqual(w.asked(), left ? [] : ["rec-confirm"]);
    if (!left) assert.equal(NAMES.exec(w.q("#rec-overwrite").textContent!)![1], "7");
    w.el.remove();
    await tick(10);
  }
});

test("● to standby: the piano says it, it is not asked again and again; a lost push costs one read", async () => {
  for (const used of [2, 10]) for (const [lose, more] of [[null, 0], [3, 0], [0, 1]] as const) {
    const w = await world({ ctl: true, parts: Array.from({ length: 10 }, (_, n) => (n < used ? 1 : 0)), lag: 60 });
    await tick(400);
    w.p.msgs.length = 0;
    w.p.came = () => (w.p.lose = lose);
    w.q('.mu-head [data-act="rec"]').click();
    await tick(200);
    if (used === 10) w.q('[data-act="rec-confirm"]').click();
    await tick(1500);
    assert.equal(w.p.state, 3);
    const at = w.p.msgs.indexOf("op 8");
    if (process.env.COUNT) console.log(`COUNT ${used} used, lost ${lose}: ${w.p.msgs.length} messages: ${w.p.msgs.join(" ").slice(0, 200)}`);
    assert.ok(w.p.msgs.slice(0, at).filter((x) => x === "status").length <= 1, w.p.msgs.join());
    assert.deepEqual(w.p.msgs.slice(at + 1), Array(more).fill("status"), `${used} used, lost ${lose}`);
    w.el.remove();
    await tick(10);
  }
});

test("without the record control: another song chosen right as Music 3 arrives", async () => {
  const w = await world({ ctl: false, parts: full });
  await w.rec();
  w.p.came = () => (w.p.sel = 6); // the bar still shows song 1
  w.q('[data-act="rec-confirm"]').click();
  await tick(500);
  assert.equal(w.p.sent.filter((s) => s === "8:3").length, 1);
  assert.equal(w.p.state, 2);
  assert.deepEqual(w.asked(), ["rec-confirm"]);
  w.el.remove();
});

test("● on an empty song, the tab left while the piano is busy or unbound: no standby afterwards", async () => {
  for (const o of [{ unbound: 2 }, { busy: 2 }] as Partial<Setup>[]) {
    const w = await world({ ctl: true, ...o });
    await w.rec();
    await w.leave(2200);
    assert.deepEqual([w.p.state, w.p.armed], [2, []], JSON.stringify(o));
    w.el.remove();
  }
});

test("▶ in standby, sent again: not when the standby is over another song by then, or the tab is left", async () => {
  for (const how of ["same", "song", "ended", "left"]) {
    const w = await world({ ctl: true, busyStart: 1 });
    await w.rec();
    assert.equal(w.p.state, 3);
    w.q('#rec-panel [data-act="play"]').click();
    await tick(100);
    if (how === "song") w.p.sel = 0;
    if (how === "ended") w.p.state = 2;
    if (how === "left") await w.leave(1000);
    await tick(1000);
    assert.equal(w.p.sent.filter((s) => s === "op 11").length, how === "same" ? 2 : 1, how);
    assert.equal(w.p.state, how === "same" ? 4 : how === "ended" ? 2 : 3, how);
    if (how === "song") assert.match(w.q("#rec-note").textContent!, /another song chosen now/);
    w.el.remove();
    await tick(10);
  }
});

test("at random: presses, tabs, songs chosen at the piano, refusals in any order - no standby stays over a song nobody agreed to replace", { timeout: 300_000 }, async () => {
  const was = [BUSY_RETRY.ms, REBIND_RETRY.ms];
  [BUSY_RETRY.ms, REBIND_RETRY.ms] = [45, 30];
  try {
    let armed = 0;
    for (let seed = 1; seed <= +(process.env.SEEDS ?? 24); seed++) {
      let x = seed * 7919;
      const rnd = (n: number) => ((x = (x * 1103515245 + 12345) & 0x7fffffff) >> 8) % n;
      const o: Setup = { ctl: true, parts: Array.from({ length: 10 }, () => (rnd(4) ? 1 + rnd(3) : 0)), part: rnd(2), lag: rnd(2) * 25 };
      if (seed % 3 === 0) o.parts!.fill(3);
      const w = await world(o);
      const log: string[] = [];
      let word = -1; // the song the user's last 「Record over it」 was about
      const say = () => `seed ${seed}: ${log.join(", ")}`;
      const check = () => {
        for (const a of w.p.armed.splice(0)) {
          armed++;
          if (!a.over || a.song === word) continue;
          log.push(`armed over ${a.song + 1}`);
          stray = a.at;
        }
        if (w.p.state !== 3) stray = 0;
        assert.ok(!stray || Date.now() - stray < 400, `on standby over a song not agreed to; ${say()}`);
      };
      let stray = 0;
      w.p.came = () => {
        w.p.lose = [null, null, 0, 3][rnd(4)]!;
        if (w.p.lose !== null) log.push(`5E 0${w.p.lose} lost`);
        if (!rnd(4)) log.push(`song ${(w.p.sel = rnd(10)) + 1} as it arrives`);
      };
      for (let i = 0; i < 14; i++) {
        const what = rnd(9);
        if (what < 2) log.push("rec"), (w.q('.mu-head [data-act="rec"]') as HTMLElement).click();
        else if (what < 5) {
          const b = w.q("#rec-overwrite").hidden ? null : w.q('[data-act="rec-confirm"]');
          const n = b && NAMES.exec(w.q("#rec-overwrite").textContent!);
          if (n) {
            word = +n[1]! - 1;
            log.push(`over ${word + 1}`);
            b.click();
          }
        } else if (what === 5 && w.p.state < 3) {
          log.push(`song ${(w.p.sel = rnd(10)) + 1}`);
          if (rnd(2)) await w.notice();
        } else if (what === 6) log.push("redraw"), w.redraw();
        else if (what === 7) log.push("leave"), await w.leave(rnd(80));
        else {
          o.busy = rnd(4);
          o.unbound = rnd(3);
          log.push(`busy ${o.busy} unbound ${o.unbound}`);
        }
        for (const end = Date.now() + rnd(120); Date.now() < end;) await tick(5), check();
      }
      for (const end = Date.now() + 500; Date.now() < end;) await tick(10), check();
      w.el.remove();
      await tick(5);
    }
    assert.ok(armed > 10, `standbys that came about: ${armed}`);
  } finally {
    [BUSY_RETRY.ms, REBIND_RETRY.ms] = was as [number, number];
  }
});
