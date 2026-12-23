// ● on a piano without OpenGrand's record control (the stock V2.19): Music 3 records over the chosen song without a word
// and the stock never says that a song was recorded. Only a song the piano has just called empty is recorded into
// without a question; a song that holds something, or whose answer is missing or half, is asked about.
import { tick } from "./_dom.ts";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { LAYOUT, MUSIC, SELECT, stockPiano } from "./_stockrec.ts";

const { musicScreen } = await import("../src/ui/screens.ts");
const { findParam } = await import("../src/protocol/codecs.ts");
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
    // the stock ignores Stop there: over the other standby (Music 3, which records nothing by itself)
    { name: "waiting without the metronome: ● stops", music: 5, sent: 1, asked: [] },
    { name: "count-in: no command of the stock ends it", music: 6, sent: 0, asked: [] },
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
    if (r.music !== undefined && r.music >= 3) {
      assert.deepEqual(w.tx, r.music === 5 ? [MUSIC(3), MUSIC(2)] : [MUSIC(2)]);
      assert.equal(w.st.music, r.music === 6 ? 6 : 2);
      assert.equal(/count-in/.test(w.q("#rec-note")!.textContent!), r.music === 6, "said when it cannot be done");
    }
    await w.perform(1);
    assert.deepEqual(w.st.lost, []);
    w.el.remove();
  });
});

// ---- two hands ----
type World = Awaited<ReturnType<typeof stockPiano>>;
/** the play part chosen in the options (IntSongPart) */
const part = async (w: World, v: number) => {
  await w.store.set(findParam("IntSongPart")!, 0x7f, [v]);
  await tick(30);
};
const take = async (w: World, bars: number) => {
  await w.rec();
  assert.deepEqual(w.asked(), []);
  assert.ok(await w.perform(bars), "it waits for the first key");
  if (w.q("#save-sheet [data-act=\"close\"]")) w.q("#save-sheet [data-act=\"close\"]")!.click();
};

test("both hands one after the other go into one song, whatever is free elsewhere", async (t) => {
  for (const used of [2, 9]) for (const first of [0x7f, 0, 1]) for (const tapped of [false, true]) {
    await t.test(`${used} songs used, ${first === 0x7f ? "no part chosen" : `part ${first + 1}`} first${tapped ? ", the row tapped in between" : ""}`, async () => {
      const w = await stockPiano(LAYOUT(used));
      await w.scan();
      const song = used + 1;
      await part(w, first);
      if (first === 1) {
        w.chooseThere(song); // else the take is the second hand of song 1
        await tick(20);
        await w.rec();
        assert.deepEqual(w.asked(), ["rec-part1", "rec-part2"]);
        await w.click('[data-act="rec-part2"]', 200);
        assert.ok(await w.perform(4));
      } else await take(w, 4);
      if (tapped) {
        await w.click(`[data-song="1"] [data-act="song-pick"]`, 80);
        await w.click(`[data-song="${song}"] [data-act="song-pick"]`, 80);
      }
      await part(w, first === 1 ? 0 : 1);
      await take(w, 6);
      assert.deepEqual(w.st.layout[song - 1], first === 1 ? [6, 4] : [4, 6]);
      assert.deepEqual(w.st.lost, []);
      if (used === 2) { // both hands are there: the next take goes on to the next song
        await part(w, 0);
        await take(w, 1);
        assert.deepEqual(w.st.layout[song], [1, 0]);
      } else {
        await w.rec();
        assert.equal(w.asked().includes("rec-confirm"), true, "nothing is free");
      }
      assert.deepEqual(w.st.lost, []);
      w.el.remove();
    });
  }
});

test("part 1 chosen, take after take: each goes into the next empty song", async () => {
  const w = await stockPiano();
  await w.scan();
  await part(w, 0);
  for (const bars of [4, 5, 6]) await take(w, bars);
  assert.deepEqual(w.st.layout.slice(2, 5), [[4, 0], [5, 0], [6, 0]]);
  assert.deepEqual(w.st.lost, []);
  w.el.remove();
});

test("the second hand of a song whose parts are not known: the piano is asked, never guessed", async () => {
  // recorded at the piano in both parts: part 2 is not free, the take goes on to an empty song
  for (const both of [true, false]) {
    const w = await stockPiano();
    await w.scan();
    await take(w, 4); // no part was ever chosen: which one it went into is not known
    if (both) w.st.layout[2] = [4, 4];
    await part(w, 1);
    await w.rec();
    if (both) assert.deepEqual(w.asked(), ["rec-part1", "rec-part2"], "the empty song 4, part 2");
    else assert.ok(await w.perform(2));
    assert.deepEqual(w.st.layout[2], both ? [4, 4] : [4, 2]);
    assert.deepEqual(w.st.lost, []);
    w.el.remove();
  }
  // no answer about it: nothing is recorded unasked
  const v = await stockPiano();
  await v.scan();
  await take(v, 4);
  await part(v, 1);
  v.tx.length = 0;
  v.st.mute = "all";
  await v.rec();
  await tick(3500);
  assert.equal(v.records(), 0);
  assert.notDeepEqual(v.asked(), []);
  v.el.remove();
});

// ---- while the piano's answer is awaited ----
test("■, or another tab, before the piano has answered: no question comes late, nothing starts", async () => {
  for (const how of ["stop", "leave"] as const) for (const [name, used, mute] of [["free", 2, null], ["all used", 9, null], ["no answer", 2, "maxtime"]] as const) {
    const w = await stockPiano(LAYOUT(used));
    await w.scan();
    if (name === "all used") w.st.layout[9] = [9, 0];
    w.st.mute = mute;
    const act = () => (how === "stop" ? w.q('#rec-panel [data-act="stop"]')!.click() : w.el.remove());
    if (mute) {
      w.q('.mu-head [data-act="rec"]')!.click();
      await tick(100);
      act();
    } else {
      w.st.after = () => (w.st.after = act);
      w.q('.mu-head [data-act="rec"]')!.click();
    }
    await tick(1900);
    assert.equal(w.records(), 0, `${how}, ${name}`);
    assert.deepEqual(w.asked(), [], `${how}, ${name}`);
    assert.notEqual(w.st.music, 3);
    w.el.remove();
  }
});

test("■, or another tab, while the songs are read for ●: nothing starts after it", async () => {
  for (const how of ["stop", "leave"] as const) {
    const w = await stockPiano();
    w.st.lag = 4;
    w.q('.mu-head [data-act="rec"]')!.click();
    await tick(40);
    assert.ok(w.tx.length > 2 && w.tx.length < 20, "in the middle of it");
    how === "stop" ? w.q('#rec-panel [data-act="stop"]')!.click() : w.el.remove();
    await tick(700);
    assert.equal(w.records(), 0, how);
    assert.deepEqual(w.asked(), []);
    // and the next ● works
    if (how === "stop") {
      await w.rec();
      assert.equal(w.records(), 1);
    }
    w.el.remove();
  }
});

test("the tab left and opened again while the piano records: ● stops it", async () => {
  for (const state of [3, 4, 5]) {
    const w = await stockPiano();
    await w.scan();
    await w.rec();
    if (state === 4) await w.perform(4, false);
    if (state === 5) w.say(5);
    await tick(20);
    const away = w.el;
    away.remove();
    await tick(300);
    const el = musicScreen(w.store, w.ctx) as HTMLElement;
    document.body.append(el);
    await tick(50);
    w.tx.length = 0;
    (el.querySelector('.mu-head [data-act="rec"]') as HTMLElement).click();
    await tick(300);
    // an empty USB list is asked for once more by the clock (ui/usblist.ts): on a busy computer that falls in here
    assert.deepEqual(w.tx.filter((f) => !f.startsWith("24 08 02 11")), state === 5 ? [MUSIC(3), MUSIC(2)] : [MUSIC(2)], `state ${state}`);
    assert.equal(w.st.music, 2);
    el.remove();
  }
});

test("the piano's songs are being read again: ● and an answered question start nothing, whatever song the scan is at", async () => {
  for (const asked of [false, true]) for (let ms = 0; ms <= 48; ms += 8) {
    const w = await stockPiano(LAYOUT(asked ? 10 : 2));
    await w.scan();
    if (asked) {
      await w.rec();
      assert.deepEqual(w.asked(), ["rec-confirm"]);
    }
    w.st.lag = 4;
    w.q('[data-act="songs-scan"]')!.click();
    await tick(ms);
    w.q(asked ? '[data-act="rec-confirm"]' : '.mu-head [data-act="rec"]')!.click();
    await tick(12);
    assert.match(w.q("#rec-note")!.textContent!, /busy/, `${asked} ${ms}`);
    await tick(400);
    assert.equal(w.records(), 0, `${asked} ${ms}`);
    assert.deepEqual(w.asked(), []);
    assert.equal(w.tx.filter((f) => f.startsWith(SELECT(1).slice(0, -2))).length, 11, "the scan's own choices only");
    w.el.remove();
  }
});
