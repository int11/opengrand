// Saving a file the app made (src/ui/savefile.ts): in the Android shell through its native save (the `ca79ng`
// saveBegin / saveChunk / saveCommit bridge, the outcome via ca79ngNative.onSave — android/…/FileSaver.kt), elsewhere
// a `download` link; the messages the score recorder and the panel screen card show for each outcome.
import "./_dom.ts";
import { afterEach, test } from "node:test";
import assert from "node:assert/strict";

const { saveBytes, saveMessage, dataUrlBytes, savesNatively } = await import("../src/ui/savefile.ts");
const { SAVE_CHUNK } = await import("../src/transport/android.ts");
const { panelScreenBox } = await import("../src/ui/panelscreenbox.ts");

const g = globalThis as unknown as { ca79ng?: unknown; ca79ngNative: { onSave(json: string): void } };

type Outcome = { status: string; error?: string } | "commit-fails";
/** A shell with the FileSaver bridge: records what was staged; the "picker" answers with `outcome`. */
function fakeShell(outcome: Outcome) {
  const files = new Map<string, { name: string; mime: string; chunks: string[]; committed: boolean; aborted: boolean }>();
  let n = 0;
  g.ca79ng = {
    saveBegin(name: string, mime: string) {
      const id = `s${++n}`;
      files.set(id, { name, mime, chunks: [], committed: false, aborted: false });
      return id;
    },
    saveChunk(id: string, b64: string) {
      files.get(id)!.chunks.push(b64);
      return true;
    },
    saveCommit(id: string) {
      if (outcome === "commit-fails") return false;
      files.get(id)!.committed = true;
      // the shell answers later, from onActivityResult (evaluateJavascript)
      setTimeout(() => g.ca79ngNative.onSave(JSON.stringify({ id, ...outcome })), 5);
      return true;
    },
    saveAbort(id: string) {
      files.get(id)!.aborted = true;
    },
  };
  const bytesOf = (id: string) => Buffer.concat(files.get(id)!.chunks.map((c) => Buffer.from(c, "base64")));
  return { files, bytesOf };
}

afterEach(() => {
  delete g.ca79ng;
});

test("Android shell: bytes go through the bridge in base64 chunks and the picker's save comes back", async () => {
  const shell = fakeShell({ status: "saved" });
  assert.equal(savesNatively(), true);
  const big = new Uint8Array(SAVE_CHUNK * 2 + 1234).map((_, i) => (i * 31 + 7) & 255);
  const r = await saveBytes("Recording 1.mid", big, "audio/midi");
  assert.deepEqual(r, { status: "saved" });
  const f = shell.files.get("s1")!;
  assert.equal(f.name, "Recording 1.mid");
  assert.equal(f.mime, "audio/midi");
  assert.equal(f.chunks.length, 3);
  assert.equal(f.committed, true);
  assert.deepEqual(new Uint8Array(shell.bytesOf("s1")), big);
  assert.equal(saveMessage("Recording 1.mid", r), "Saved Recording 1.mid.");
});

test("Android shell: closing the picker is a cancel, a write error is a failure", async () => {
  fakeShell({ status: "cancelled" });
  const c = await saveBytes("a.musicxml", new TextEncoder().encode("<score/>"), "application/vnd.recordare.musicxml+xml");
  assert.deepEqual(c, { status: "cancelled" });
  assert.equal(saveMessage("a.musicxml", c), "Cancelled. Nothing was saved.");

  fakeShell({ status: "error", error: "disk full" });
  const e = await saveBytes("a.mid", new Uint8Array([1, 2, 3]), "audio/midi");
  assert.deepEqual(e, { status: "failed", error: "disk full" });
  assert.equal(saveMessage("a.mid", e), "Failed: disk full");
});

test("Android shell: no picker to open fails at once and drops the staged bytes", async () => {
  const shell = fakeShell("commit-fails");
  const r = await saveBytes("a.mid", new Uint8Array([1]), "audio/midi");
  assert.equal(r.status, "failed");
  assert.equal(shell.files.get("s1")!.aborted, true);
});

test("an empty file still makes one picker call (no chunks)", async () => {
  const shell = fakeShell({ status: "saved" });
  assert.deepEqual(await saveBytes("empty.txt", new Uint8Array(0), "text/plain"), { status: "saved" });
  assert.equal(shell.files.get("s1")!.chunks.length, 0);
  assert.equal(shell.files.get("s1")!.committed, true);
});

test("a shell without the save bridge (older APK) and the browser use the download link", async () => {
  g.ca79ng = { listDevices: () => "[]" };
  assert.equal(savesNatively(), false);
  const created: string[] = [];
  const realCreate = URL.createObjectURL;
  const realRevoke = URL.revokeObjectURL;
  URL.createObjectURL = () => (created.push("blob:x"), "blob:x");
  URL.revokeObjectURL = () => {};
  const clicks: string[] = [];
  const onClick = (e: Event) => {
    const a = e.target as HTMLAnchorElement;
    clicks.push(a.download);
    e.preventDefault();
  };
  document.addEventListener("click", onClick);
  // the link's blob URL is revoked a minute later: keep that timer from holding the test process open
  const realSetTimeout = globalThis.setTimeout;
  globalThis.setTimeout = ((f: () => void, ms?: number) => realSetTimeout(f, ms).unref()) as typeof setTimeout;
  try {
    assert.deepEqual(await saveBytes("x.mid", new Uint8Array([1]), "audio/midi"), { status: "saved" });
    assert.deepEqual(clicks, ["x.mid"]);
    assert.equal(created.length, 1);
  } finally {
    document.removeEventListener("click", onClick);
    globalThis.setTimeout = realSetTimeout;
    URL.createObjectURL = realCreate;
    URL.revokeObjectURL = realRevoke;
  }
});

test("dataUrlBytes reads base64 and plain data URLs", () => {
  const b = dataUrlBytes(`data:image/jpeg;base64,${Buffer.from([255, 216, 255, 0]).toString("base64")}`)!;
  assert.equal(b.mime, "image/jpeg");
  assert.deepEqual([...b.bytes], [255, 216, 255, 0]);
  const p = dataUrlBytes("data:text/plain;charset=utf-8,a%20b")!;
  assert.equal(p.mime, "text/plain");
  assert.equal(new TextDecoder().decode(p.bytes), "a b");
  assert.equal(dataUrlBytes("blob:x"), null);
});

test("panel screen 「Save image」: the Android shell saves the picture natively, the browser follows the link", async () => {
  const box = panelScreenBox(() => null);
  document.body.append(box);
  const link = box.querySelector("#ps-save") as HTMLAnchorElement;
  const pic = Buffer.from([255, 216, 255, 224, 1, 2, 3]);
  link.href = `data:image/jpeg;base64,${pic.toString("base64")}`;
  link.download = "panel-2026-12-08T10-00-00.jpg";
  link.hidden = false;
  try {
    const shell = fakeShell({ status: "saved" });
    const ev = new (document.defaultView as unknown as typeof globalThis).MouseEvent("click", { bubbles: true, cancelable: true });
    link.dispatchEvent(ev);
    assert.equal(ev.defaultPrevented, true);
    for (let i = 0; i < 50 && !box.querySelector("#ps-msg")!.textContent; i++) await new Promise((r) => setTimeout(r, 5));
    assert.equal(box.querySelector("#ps-msg")!.textContent, "Saved panel-2026-12-08T10-00-00.jpg.");
    assert.equal(shell.files.get("s1")!.mime, "image/jpeg");
    assert.deepEqual(shell.bytesOf("s1"), pic);

    delete g.ca79ng;
    const ev2 = new (document.defaultView as unknown as typeof globalThis).MouseEvent("click", { bubbles: true, cancelable: true });
    let browserDefault = true;
    const stop = (e: Event) => { browserDefault = !e.defaultPrevented; e.preventDefault(); };
    document.addEventListener("click", stop);
    link.dispatchEvent(ev2);
    document.removeEventListener("click", stop);
    assert.equal(browserDefault, true, "no native save: the link's own download is left alone");
  } finally {
    box.remove();
  }
});
