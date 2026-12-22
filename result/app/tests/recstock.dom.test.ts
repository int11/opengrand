// ● on a piano without OpenGrand's record control (the stock V2.19): Music 3 records over the chosen song without a word
// and the stock never says that a song was recorded. Only a song the piano has just called empty is recorded into
// without a question; a song that holds something, or whose answer is missing or half, is asked about.
import { tick } from "./_dom.ts";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { LAYOUT, MUSIC, SELECT, stockPiano } from "./_stockrec.ts";

const i18n = await import("../src/i18n.ts");
beforeEach(() => i18n.setLang("en"));

test("two takes one after another: the second goes into the next empty song", async () => {
  const w = await stockPiano();
  await w.scan();
  await w.rec();
  assert.deepEqual(w.tx.slice(-2), [SELECT(3), MUSIC(3)], "asked about song 3, then the standby right behind the answer");
  assert.ok(await w.perform(6));
  assert.equal(w.row(3), "Recorded", "the row no longer says Empty");
  await w.rec();
  assert.deepEqual(w.tx.slice(-2), [SELECT(4), MUSIC(3)]);
  assert.ok(await w.perform(1));
  assert.deepEqual(w.st.lost, []);
  assert.deepEqual([w.st.layout[2], w.st.layout[3]], [[6, 0], [1, 0]]);
  w.el.remove();
});

test("recorded at the piano itself after the scan (its report missed): the song is passed over", async () => {
  for (const song of [3, 5]) {
    const w = await stockPiano();
    await w.scan();
    w.st.layout[song - 1] = [9, 0]; // nothing told this app
    await w.rec();
    assert.equal(w.records(), 1);
    assert.equal(w.st.sel, song === 3 ? 3 : 2);
    assert.ok(await w.perform(1));
    assert.deepEqual(w.st.lost, []);
    w.el.remove();
  }
});

test("all the songs listed as empty turn out recorded: a question, and only its answer records", async () => {
  const w = await stockPiano(LAYOUT(8));
  await w.scan();
  w.st.layout[8] = [9, 0];
  w.st.layout[9] = [9, 0];
  await w.rec();
  assert.equal(w.records(), 0);
  assert.deepEqual(w.asked(), ["rec-confirm"]);
  assert.match(w.q("#rec-overwrite")!.textContent!, /Song 10 already has a recording/);
  await w.click('[data-act="rec-confirm"]', 200);
  assert.equal(w.records(), 1);
  assert.ok(await w.perform(2));
  assert.deepEqual(w.st.lost, ["song 10 part 1: a take over 9 bars"], "the one the user agreed to");
  w.el.remove();
});

test("no answer, or half of one: not known to be empty, so asked", { timeout: 20_000 }, async () => {
  for (const mute of ["all", "nodata", "maxtime"] as const) {
    const w = await stockPiano();
    await w.scan();
    w.st.mute = mute;
    await w.rec();
    await tick(1700);
    assert.equal(w.records(), 0, mute);
    assert.deepEqual(w.asked(), ["rec-confirm"], mute);
    assert.match(w.q("#rec-overwrite")!.textContent!, /Song 3 may already have a recording|Song 3 already has/);
    w.el.remove();
  }
});

test("another song's late answer is not taken for this one", async () => {
  const { InternalSongs } = await import("../src/protocol/songs.ts");
  const w = await stockPiano();
  const c = new InternalSongs(w.session, 200);
  // song 5 (empty) is chosen and at once song 1 is asked about: 5's 「no data, 0 bars」 arrives first
  void w.session.sendParam({ v1: 0x52, v2: 0, part: 0x7f, data: [0, 0, 4] });
  assert.equal(await c.emptyNow(0), false);
  assert.equal(await c.emptyNow(4), true);
  assert.equal(await c.emptyNow(1, 0), false);
  w.st.layout[1] = [0, 5];
  assert.equal(await c.emptyNow(1, 0), true, "the part alone");
  assert.equal(await c.emptyNow(1), false);
  w.el.remove();
});

test("another song chosen at the piano, or a recording begun there, between the answer and the standby", async () => {
  const w = await stockPiano();
  await w.scan();
  let at = 0;
  // the first choice is the app's own, the second its question
  w.st.after = () => (w.st.after = () => (at++, w.chooseThere(1)));
  await w.rec();
  assert.equal(at, 1);
  assert.equal(w.records(), 0, "song 1 holds a recording");
  assert.deepEqual(w.asked(), ["rec-confirm"]);
  assert.match(w.q("#rec-overwrite")!.textContent!, /Song 1 already/);
  // the question is about song 1: with song 2 chosen meanwhile it is gone
  w.chooseThere(2);
  await tick(20);
  assert.deepEqual(w.asked(), []);
  w.el.remove();

  const v = await stockPiano();
  await v.scan();
  v.st.after = () => (v.st.after = () => v.say(4));
  await v.rec();
  assert.equal(v.records(), 0);
  v.el.remove();
});

test("the second hand of a song: that part is asked about, not the song", async () => {
  for (const late of [false, true]) {
    const w = await stockPiano();
    await w.scan();
    w.st.recPart = 1;
    w.out("10 04 1E 52 01 7F 01"); // part 2 alone, chosen at the piano; song 1 holds part 1
    await tick(20);
    if (late) w.st.layout[0] = [3, 7]; // part 2 recorded meanwhile
    await w.rec();
    assert.equal(w.records(), late ? 0 : 1);
    assert.deepEqual(w.asked(), late ? ["rec-confirm"] : []);
    await w.perform(2);
    assert.deepEqual(w.st.lost, []);
    w.el.remove();
  }
});

test("● during the scan starts nothing: the scan chooses song after song", async () => {
  const w = await stockPiano();
  await w.scan();
  w.q('[data-act="songs-scan"]')!.click();
  w.q('.mu-head [data-act="rec"]')!.click();
  await tick(500);
  assert.ok(new Set(w.tx.filter((f) => f.startsWith(SELECT(1).slice(0, -2)))).size >= 9, "the scan ran");
  assert.equal(w.records(), 0);
  w.el.remove();
});

test("while a song plays: stopped before an empty song is asked about", async () => {
  const w = await stockPiano();
  await w.scan();
  await w.click('[data-song="1"] [data-act="song-pick"]', 100);
  assert.equal(w.st.music, 1);
  w.tx.length = 0;
  await w.rec();
  assert.ok(w.tx.indexOf(MUSIC(2)) >= 0 && w.tx.indexOf(MUSIC(2)) < w.tx.lastIndexOf(SELECT(3)));
  assert.equal(w.tx.at(-1), MUSIC(3));
  w.el.remove();
});

test("states on the stock: list read or not, songs free or not, part 2, recording", async (t) => {
  type Row = { name: string; used?: number; scan?: boolean; part?: number; music?: number; sent: number; asked: string[] };
  const rows: Row[] = [
    { name: "list read, empty songs", sent: 1, asked: [] },
    { name: "list not read: it is read, then the take goes to an empty song", scan: false, sent: 1, asked: [] },
    { name: "list not read, all ten used: read, then the question", scan: false, used: 10, sent: 0, asked: ["rec-confirm"] },
    { name: "all ten used", used: 10, sent: 0, asked: ["rec-confirm"] },
    { name: "part 2 chosen, song 2 with both parts", part: 1, sent: 0, asked: ["rec-part1", "rec-part2"] },
    { name: "playing", music: 1, sent: 1, asked: [] },
    { name: "waiting for a key: ● stops", music: 3, sent: 0, asked: [] },
    { name: "recording: ● stops", music: 4, sent: 0, asked: [] },
    { name: "count-in: ● stops", music: 5, sent: 0, asked: [] },
    { name: "count-in 2: ● stops", music: 6, sent: 0, asked: [] },
  ];
  for (const r of rows) await t.test(r.name, async () => {
    const w = await stockPiano(LAYOUT(r.used ?? 2));
    if (r.scan !== false) await w.scan();
    if (r.part !== undefined) {
      w.chooseThere(2);
      w.out(`10 04 1E 52 01 7F 0${r.part}`);
    }
    if (r.music !== undefined) w.say(r.music);
    await tick(30);
    w.tx.length = 0;
    await w.rec();
    assert.equal(w.records(), r.sent);
    assert.deepEqual(w.asked(), r.asked);
    if (r.music !== undefined && r.music >= 3) assert.deepEqual(w.tx, [MUSIC(2)]);
    await w.perform(1);
    assert.deepEqual(w.st.lost, []);
    w.el.remove();
  });
});
