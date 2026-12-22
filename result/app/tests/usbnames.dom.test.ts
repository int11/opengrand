// The piano replaces a file on the USB memory without a word when one of the same name is written or renamed over it
// (stock FUN_4014F364). So every name is chosen against the list the piano gives right then: a name the app makes up
// gets a number, a name the user typed is refused with the reason. The fake below keeps in `lost` what a write destroys;
// its files change behind the app's list, as another stick or the piano's own panel change them. Not run on a piano.
import { pianoPair, tick } from "./_dom.ts";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";
import { staffSmf } from "./fixtures/smf2.ts";

const { ParamStore } = await import("../src/state/store.ts");
const { bindStore } = await import("../src/ui/controls.ts");
const { createContext } = await import("../src/ui/context.ts");
const { fromHex } = await import("../src/protocol/sysex.ts");
const { musicScreen } = await import("../src/ui/screens/music.ts");
const files = await import("../src/ui/files.ts");
const { viewSongAsScore } = await import("../src/ui/recscore.ts");
const i18n = await import("../src/i18n.ts");

beforeEach(() => {
  localStorage.clear();
  document.body.replaceChildren();
  i18n.setLang("en");
});

async function world(start: Record<string, string>) {
  const p = await pianoPair();
  const store = new ParamStore();
  bindStore(store);
  store.attach(p.session);
  const fs = new Map(Object.entries(start));
  const lost: string[] = [], calls: string[] = [], st = { fail: false };
  const has = (n: string) => [...fs.keys()].find((k) => k.toUpperCase() === n.toUpperCase());
  const put = (n: string, v: string) => {
    for (const c of n) assert.ok(c.charCodeAt(0) < 0x7f, `${n}: a name the piano cannot keep`);
    const old = has(n);
    if (old) lost.push(`${old}=${fs.get(old)}`), fs.delete(old);
    fs.set(n, v);
  };
  const fa = {
    list: async () => {
      if (st.fail) throw new Error("no answer");
      return [...fs.keys()];
    },
    read: async () => staffSmf([[72, 74, 76], [48]]),
    write: async (n: string) => (calls.push(`write ${n}`), put(n, "new"), 0),
    saveSong: async (s: number, n: string) => (calls.push(`save ${s} ${n}`), put(n, `song ${s}`), 0),
    rename: async (a: string, b: string) => {
      calls.push(`rename ${a} ${b}`);
      const v = fs.get(a)!;
      fs.delete(a);
      put(b, v);
      return 0;
    },
    delete: async (n: string) => (calls.push(`delete ${n}`), fs.delete(has(n)!), 0),
    load: async () => 0, select: async () => 0,
  };
  const ctx = createContext(store, { session: () => p.session, files: () => fa as never });
  p.piano.send(fromHex("F0 40 7F 10 04 1E 51 2E 7F 01 F7"));
  files.songCache(ctx).songs.splice(0, 10, ...Array.from({ length: 10 }, (_, n) => ({ n, hasData: n < 3, bars: n < 3 ? 4 : 0, parts: null }) as never));
  const el = musicScreen(store, ctx) as HTMLElement;
  document.body.append(el);
  await tick(100);
  const click = async (s: string) => {
    const b = document.querySelector(s) as HTMLElement | null;
    assert.ok(b, `no ${s}`);
    b.click();
    await tick(100);
  };
  return {
    ctx, fs, fa, st, lost, calls, el, click,
    text: () => el.textContent!,
    async rename(from: string, to: string) {
      if (!el.querySelector(".mu-naming input")) await click(`[data-file="${from}"] [data-act="rename"]`);
      (el.querySelector(".mu-naming input") as HTMLInputElement).value = to;
      await click('[data-act="rename-save"]');
    },
    async upload(name: string) {
      const inp = [...el.querySelectorAll<HTMLInputElement>("input[type=file]")].find((x) => /mid/i.test(x.accept))!;
      Object.defineProperty(inp, "files", { configurable: true, value: [{ name, arrayBuffer: async () => new ArrayBuffer(4) }] });
      await click('[data-act="upload"]');
    },
    typed: () => (el.querySelector(".mu-naming input") as HTMLInputElement | null)?.value,
  };
}

test("Rename onto a file that is there is refused, the reason is said and the typed name is still there to change", async () => {
  const w = await world({ "A.MID": "a", "B.MID": "b" });
  await w.rename("A.MID", "b");
  assert.deepEqual([w.calls, w.lost, [...w.fs]], [[], [], [["A.MID", "a"], ["B.MID", "b"]]]);
  assert.match(w.text(), /There is already a file named b\.MID\. Choose another name\./);
  assert.equal(w.typed(), "b.MID");
  await w.rename("A.MID", "C");
  assert.deepEqual([w.calls, w.lost], [["rename A.MID C.MID"], []]);
});

test("Rename onto a file the app's list does not show yet: the list is read first", async () => {
  const w = await world({ "A.MID": "a" });
  w.fs.set("B.MID", "copied at the piano");
  await w.rename("A.MID", "B");
  assert.deepEqual([w.calls, w.lost], [[], []]);
});

test("Rename that changes only capitals: refused here, the piano is not asked", async () => {
  const w = await world({ "SONG.MID": "a" });
  await w.rename("SONG.MID", "Song");
  assert.deepEqual([w.calls, [...w.fs.keys()]], [[], ["SONG.MID"]]);
  assert.match(w.text(), /upper and lower case are the same name/);
});

test("Rename to a Hangul or accented name: a name the piano can keep, and the user is told", async () => {
  const w = await world({ "A.MID": "a", "D.MID": "d" });
  await w.rename("A.MID", "Étude 연습 1");
  assert.deepEqual(w.calls, ["rename A.MID Etude _ 1.MID"]);
  assert.match(w.text(), /The file is now called Etude _ 1\.MID/);
});

test("Upload of a name that is taken gets a number, also when only the piano knows it is taken", async () => {
  const w = await world({ "Nocturne.mid": "old" });
  await w.upload("Nocturne.mid");
  w.fs.set("WALTZ.MID", "copied at the piano");
  await w.upload("Waltz.mid");
  assert.deepEqual(w.lost, []);
  assert.deepEqual([w.fs.get("Nocturne.mid"), w.fs.get("WALTZ.MID"), w.fs.size], ["old", "copied at the piano", 4]);
  assert.match(w.calls[0]!, /^write Nocturne_2\.mid$/i);
  assert.match(w.calls[1]!, /^write Waltz_2\.mid$/i);
  assert.match(w.text(), /Saved to USB: Waltz_2\.mid/i);
});

test("Upload of files with Hangul names: each its own plain name, and the user is told which", async () => {
  const w = await world({ "A.MID": "a" });
  await w.upload("연습.mid");
  await w.upload("봄노래.mid");
  assert.deepEqual(w.lost, []);
  assert.deepEqual(w.calls.map((c) => c.toUpperCase()), ["WRITE SONG.MID", "WRITE SONG_2.MID"]);
  assert.match(w.text(), /The file is now called SONG_2\.mid/i);
});

test("The list cannot be read: nothing is written or renamed", async () => {
  const w = await world({ "A.MID": "a" });
  w.st.fail = true;
  await w.upload("B.mid");
  await w.rename("A.MID", "C");
  await w.click('[data-song="3"] [data-act="song-save"]');
  await w.click('#save-sheet [data-format="MID"]');
  assert.deepEqual(w.calls, []);
});

test("Save to USB of a song: an earlier SONG_03 stays, also one the app has not seen", async () => {
  const w = await world({ "SONG_03.MID": "an earlier recording" });
  w.fs.set("SONG_03.KSO", "another earlier recording");
  await w.click('[data-song="3"] [data-act="song-save"]');
  await w.click('#save-sheet [data-format="MID"]');
  await w.click('#save-sheet [data-format="KSO"]');
  assert.deepEqual([w.calls, w.lost], [["save 2 SONG_03_2.MID", "save 2 SONG_03_2.KSO"], []]);
  assert.match(document.querySelector("#save-sheet-status")!.textContent!, /SONG_03_2\.KSO/);
});

test("A piano song as a score: the passing SCORE file does not land on the user's own", async () => {
  const w = await world({ "A.MID": "a" });
  w.fs.set("SCORE_01.MID", "the user's own");
  let shown = 0;
  const out = document.createElement("p");
  document.body.append(out);
  await viewSongAsScore(w.ctx, 0, document.createElement("button"), { lock: { busy: false }, out, refused: () => false, open: () => void shown++ } as never);
  assert.equal(shown, 1);
  assert.deepEqual(w.lost, []);
  assert.equal(w.fs.get("SCORE_01.MID"), "the user's own");
  assert.ok(w.calls.some((c) => c.startsWith("save 0 ")), w.calls.join());
});
