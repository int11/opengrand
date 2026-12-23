// A file into a piano song: 24 09 replaces the song without a word on every core, and the stock never says that a song
// was recorded. Only a song the piano itself calls empty right before the import takes the file without a question.
import { closeAll } from "./_scoreview.ts";
import { tick } from "./_dom.ts";
import { LAYOUT, MUSIC, SELECT, stockPiano } from "./_stockrec.ts";
import { staffSmf } from "./fixtures/smf2.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";

const i18n = await import("../src/i18n.ts");
const { putIntoSong, sendToPiano } = await import("../src/ui/scoreview/topiano.ts");
beforeEach(() => i18n.setLang("en"));
afterEach(closeAll);

const smf = staffSmf([[72, 74, 76], [48]]);
type W = Awaited<ReturnType<typeof stockPiano>>;
const disk = (...names: string[]) => new Map(names.map((n) => [n, smf]));
const into = async (w: W, name: string, act: "import" | "file-pick" = "import") => {
  if (act === "import" && !w.q(`[data-file="${name}"] .row-acts:not([hidden])`)) await w.click(`[data-file="${name}"] [data-act="file-more"]`);
  await w.click(`[data-file="${name}"] [data-act="${act}"]`, 300);
};

test("「Into the piano」 on the stock: songs recorded since the scan are passed over, nothing is replaced", async () => {
  for (const act of ["import", "file-pick"] as const) {
    const w = await stockPiano(LAYOUT(), disk("K.KSO"));
    await w.scan();
    w.st.layout[2] = [9, 0];
    w.st.layout[3] = [0, 9];
    await into(w, "K.KSO", act);
    assert.deepEqual(w.st.lost, []);
    assert.deepEqual(w.st.files, ["K.KSO > 5"]);
    assert.equal(w.row(3), "Recorded");
    assert.equal(w.st.sel, act === "import" ? 0 : 4, act === "import" ? "the song chosen before is chosen again" : "it plays there");
    w.el.remove();
  }
});

test("a MID: no answer about the song = a question; its KSO does not stay behind", async () => {
  const d = disk("S.MID");
  const w = await stockPiano(LAYOUT(), d);
  await w.scan();
  w.st.mute = "nodata";
  await into(w, "S.MID");
  await tick(300);
  assert.deepEqual(w.st.files, []);
  assert.deepEqual([...d.keys()], ["S.MID"]);
  assert.deepEqual(w.asked(), ["into-confirm"]);
  assert.match(w.q("#rec-overwrite")!.textContent!, /^S\.MID goes into song 3 and replaces what is there/);
  await w.click('[data-act="into-confirm"]', 300);
  assert.match(w.st.files.join(), /^S\S*\.KSO > 3$/, "agreed to");
  w.el.remove();
});

test("no song is empty after all: asked about the chosen one", async () => {
  const w = await stockPiano(LAYOUT(9), disk("K.KSO"));
  await w.scan();
  w.st.layout[9] = [9, 0];
  await into(w, "K.KSO");
  assert.deepEqual([w.st.files, w.st.lost], [[], []]);
  assert.match(w.q("#rec-overwrite")!.textContent!, /No piano song is empty\. K\.KSO goes into song 1/);
  w.el.remove();
});

test("a recording begun at the piano while the song is asked about: nothing is imported", async () => {
  const w = await stockPiano(LAYOUT(), disk("K.KSO"));
  await w.scan();
  w.st.after = () => w.say(4);
  await into(w, "K.KSO");
  assert.deepEqual(w.st.files, []);
  assert.match(w.q("#usb-result")!.textContent!, /Stop the recording first/);
  w.el.remove();
});

test("the piano is too busy for the import and a take is made meanwhile: the import is not sent again, agreed to or not", async () => {
  for (const used of [2, 10]) {
    const d = disk("K.KSO");
    const w = await stockPiano(LAYOUT(used), d);
    await w.scan();
    const n = used === 2 ? 2 : 0;
    w.st.onBusy = async () => {
      w.chooseThere(n + 1);
      w.say(3);
      w.say(4);
      w.st.layout[n] = [77, 0];
      w.say(2);
      await tick(20);
    };
    await into(w, "K.KSO");
    if (used === 10) await w.click('[data-act="into-confirm"]', 300);
    assert.deepEqual([w.st.files, w.st.lost, w.st.layout[n]], [[], [], [77, 0]], `${used} used`);
    assert.match(w.q("#usb-result")!.textContent!, new RegExp(`Song ${n + 1} has changed since you chose it`));
    // busy alone: it goes in
    w.st.onBusy = () => {};
    await into(w, "K.KSO");
    if (used === 10) await w.click('[data-act="into-confirm"]', 300);
    assert.equal(w.st.files.length, 1, `${used} used`);
    w.el.remove();
  }
});

const song = (n: number) => document.querySelector<HTMLButtonElement>(`.fv-songs [data-song="${n - 1}"]`)!;
const says = () => document.querySelector(".fv-card .fv-hint")!.textContent!;
const put = async (w: W, n: number) => {
  sendToPiano(w.ctx, { title: "T", xml: "", smf } as never);
  await tick(2200); // the stock does not know the app's identify request
  song(n).click();
  await tick(200);
};

test("a score into the stock: a song the list calls empty but recorded since is not replaced unasked", async () => {
  const d = disk("A.MID");
  const w = await stockPiano(LAYOUT(), d);
  await w.scan();
  w.st.layout[2] = [9, 0];
  await put(w, 3);
  assert.deepEqual([w.st.lost, w.st.files, [...d.keys()]], [[], [], ["A.MID"]]);
  assert.match(says(), /Song 3 is no longer empty/);
  assert.match(song(3).textContent!, /Recorded/);
  // recorded into while the file was on its way
  w.st.onWrite = () => (w.st.layout[3] = [9, 0]);
  song(4).click();
  await tick(300);
  assert.deepEqual([w.st.lost, w.st.files, [...d.keys()]], [[], [], ["A.MID"]], "found out before the import, the file is gone again");
  w.st.onWrite = null;
  song(5).click();
  await tick(300);
  assert.deepEqual([w.st.lost, w.st.files], [[], ["T.KSO > 5"]]);
  w.el.remove();
});

test("a score into the stock: a take made while the piano is too busy for the import is not replaced", async () => {
  const w = await stockPiano(LAYOUT(), disk("A.MID"));
  await w.scan();
  w.st.onBusy = async () => {
    w.chooseThere(3);
    w.say(3);
    w.say(4);
    w.st.layout[2] = [77, 0];
    w.say(2);
    await tick(20);
  };
  await put(w, 3);
  await tick(200);
  assert.deepEqual([w.st.lost, w.st.files], [[], []]);
  assert.match(says(), /Song 3 has changed since you chose it/);
  w.el.remove();
});

test("a score into the stock: no whole answer = not taken as empty; the next tap asks", async () => {
  const w = await stockPiano(LAYOUT(), disk("A.MID"));
  await w.scan();
  w.st.mute = "nodata";
  await put(w, 3);
  assert.deepEqual(w.st.files, []);
  assert.match(says(), /did not say whether song 3 is empty/);
  song(3).click();
  await tick(400);
  assert.deepEqual(w.st.files, []);
  assert.match(song(3).textContent!, /Tap again/);
  song(3).click();
  await tick(300);
  assert.deepEqual(w.st.files, ["T.KSO > 3"]);
  w.el.remove();
});

test("a score into the stock: refused while the piano records; what plays is stopped before a song is chosen", async () => {
  for (const state of [3, 4, 5, 6]) {
    const w = await stockPiano(LAYOUT(), disk("A.MID"));
    await w.scan();
    w.say(state);
    await tick(30);
    sendToPiano(w.ctx, { title: "T", xml: "", smf } as never);
    await tick(2200);
    assert.match(says(), /Stop the recording first/);
    assert.equal(song(3), null);
    assert.deepEqual(w.tx.filter((f) => f.startsWith("10 08 02 52 00")), []);
    w.el.remove();
    await closeAll();
  }
  const w = await stockPiano(LAYOUT(), disk("A.MID"));
  await w.scan();
  w.say(1);
  await tick(30);
  await put(w, 3);
  assert.deepEqual(w.st.files, ["T.KSO > 3"]);
  assert.ok(w.tx.indexOf(MUSIC(2)) >= 0 && w.tx.indexOf(MUSIC(2)) < w.tx.indexOf(SELECT(3)), w.tx.join("\n"));
  w.el.remove();
});

test("a score put into a song: the line over the list counts it as the rows do", async () => {
  const w = await stockPiano(LAYOUT(), disk());
  await w.scan();
  assert.equal(w.q("#songs-status")!.textContent, "2 of 10 songs recorded");
  await putIntoSong(w.ctx, { smf, title: "A" } as never, 4, () => {});
  await tick(300);
  assert.notEqual(w.row(5), "Empty");
  assert.equal(w.q("#songs-status")!.textContent, "3 of 10 songs recorded");
  w.el.remove();
});
