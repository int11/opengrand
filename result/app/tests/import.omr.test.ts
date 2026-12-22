// convertSheet (src/import/omr.ts) over a make-believe desktop shell, and its small screen (src/import/omrpanel.ts).
import { dom, tick } from "./_dom.ts";
import { afterEach, beforeEach, test } from "node:test";
import assert from "node:assert/strict";
Object.assign(globalThis, { DOMParser: dom.window.DOMParser, XMLSerializer: dom.window.XMLSerializer });
const O = await import("../src/import/omr.ts");
const { sheetImport, homrSteps } = await import("../src/import/omrpanel.ts");
const { _setSaverForTests } = await import("../src/ui/savefile.ts");
const i18n = await import("../src/i18n.ts");

const PDF = new TextEncoder().encode("%PDF-1.5\n");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 13, 10, 26, 10]);
const bar = (d: number) => `<note><pitch><step>C</step><octave>4</octave></pitch><duration>${d}</duration><staff>1</staff></note><backup><duration>${d}</duration></backup><note><pitch><step>C</step><octave>3</octave></pitch><duration>${d}</duration><staff>2</staff></note>`;
const xml = (...lens: number[]) => new TextEncoder().encode(`<?xml version="1.0"?><score-partwise><part-list><score-part id="P1"><part-name/></score-part></part-list><part id="P1">${lens.map((d, i) => `<measure number="${i + 1}">${i ? "" : "<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><staves>2</staves></attributes>"}${bar(d)}</measure>`).join("")}</part></score-partwise>`);

interface Run { job: string; id: string; files: { data: Uint8Array }[]; end: (r: unknown) => void }
let found: Record<string, boolean>, runs: Run[], cancelled: string[], say: Set<(p: unknown) => void>;
const g = globalThis as unknown as Record<string, unknown>;
const shell = (converters = true) => {
  g.ca79Desktop = {
    shell: "electron", platform: "win32",
    ...(converters ? { converters: {
      list: async () => [{ id: "audiveris", kind: "sheet", accept: ["pdf"], found: found.audiveris }, { id: "piano-audio", kind: "audio", accept: ["wav"], found: true }, { id: "homr", kind: "sheet", accept: ["pdf"], found: found.homr }],
      run: (job: string, id: string, files: { data: Uint8Array }[]) => new Promise((end) => runs.push({ job, id, files, end })),
      cancel: (job: string) => { cancelled.push(job); runs.find((r) => r.job === job)?.end({ ok: false, error: "cancelled" }); },
      onProgress: (cb: (p: unknown) => void) => { say.add(cb); return () => say.delete(cb); },
    } } : {}),
  };
};
beforeEach(() => { found = { homr: true, audiveris: true }; runs = []; cancelled = []; say = new Set(); shell(); });
afterEach(() => { delete g.ca79Desktop; _setSaverForTests(null); i18n.setLang("en"); });
const code = (c: string) => (e: unknown) => e instanceof O.OmrError && e.code === c;
const ok = (...lens: number[]) => ({ ok: true, outputs: [{ name: "a.musicxml", data: xml(...lens) }], exitCode: 0 });

test("place and readers: only a desktop shell with converters can, homr comes first", async () => {
  assert.equal(O.omrPlace(), "desktop");
  assert.deepEqual((await O.omrTools()).map((x) => x.id), ["homr", "audiveris"]);
  assert.equal(await O.omrAvailable(), true);
  found = { homr: false, audiveris: false };
  assert.equal(await O.omrAvailable(), false);
  await assert.rejects(O.convertSheet({ name: "a.pdf", data: PDF }), code("notfound"));
  shell(false);
  assert.equal(O.omrPlace(), "old-desktop");
  delete g.ca79Desktop;
  assert.equal(O.omrPlace(), "elsewhere");
  assert.equal(await O.omrAvailable(), false);
  await assert.rejects(O.convertSheet({ name: "a.pdf", data: PDF }), code("unavailable"));
});

test("pages go in order, progress of this job only comes back, the result is one tidy score", async () => {
  const seen: string[] = [];
  const p = O.convertSheet([{ name: "x/Waltz p1.png", data: PNG }, { name: "p2.pdf", data: PDF }], { onProgress: (q) => seen.push(q.stage + (q.page ?? "")) });
  await tick();
  assert.equal(runs[0].id, "homr");
  assert.deepEqual(runs[0].files.map((f) => O.sheetType(f.data)), ["png", "pdf"]);
  for (const cb of say) { cb({ job: "other", stage: "read", page: 9 }); cb({ job: runs[0].job, stage: "read", page: 1, pages: 2 }); }
  runs[0].end({ ok: true, outputs: [{ name: "1", data: xml(4, 4) }, { name: "2", data: xml(4, 3, 4) }] });
  const r = await p;
  assert.deepEqual(seen, ["start", "read1", "tidy"]);
  assert.equal(r.bars, 5);
  assert.deepEqual(r.warnings, [{ kind: "short", bar: 3, number: 4 }]);
  assert.match(r.xml, /<movement-title[^>]*>Waltz p1</);
  assert.equal(say.size, 0, "no listener left");
});

test("the reader can be chosen", async () => {
  const p = O.convertSheet({ name: "a.pdf", data: PDF }, { tool: "audiveris" });
  await tick();
  assert.equal(runs[0].id, "audiveris");
  runs[0].end(ok(4));
  await p;
});

test("errors: cancel, a reader that fails, a broken result, a page without notes, a file that is no picture", async () => {
  const ac = new AbortController();
  let p = O.convertSheet({ name: "a.pdf", data: PDF }, { signal: ac.signal });
  await tick();
  ac.abort();
  await assert.rejects(p, code("cancelled"));
  assert.deepEqual(cancelled, [runs[0].job]);
  await assert.rejects(O.convertSheet({ name: "a.pdf", data: PDF }, { signal: ac.signal }), code("cancelled"));
  assert.equal(runs.length, 1, "not started when already cancelled");
  for (const [res, c] of [[{ ok: false, error: "failed", detail: "boom" }, "failed"], [{ ok: true, outputs: [{ name: "x", data: PNG }] }, "failed"], [{ ok: true, outputs: [{ name: "x", data: xml() }] }, "empty"]] as const) {
    p = O.convertSheet({ name: "a.pdf", data: PDF });
    await tick();
    runs[runs.length - 1].end(res);
    await assert.rejects(p, code(c));
  }
  await assert.rejects(O.convertSheet({ name: "a.txt", data: new Uint8Array([1, 2, 3]) }), code("badtype"));
  await assert.rejects(O.convertSheet([]), code("badinput"));
});

// ---- the screen ----
const q = <T extends HTMLElement = HTMLElement>(p: { el: HTMLElement }, s: string) => p.el.querySelector<T>(s)!;
const names = (p: { el: HTMLElement }) => [...p.el.querySelectorAll(".omr-name")].map((e) => e.textContent);

test("screen: elsewhere it says why and what to do; without a reader it shows how to install one", async () => {
  delete g.ca79Desktop;
  let p = sheetImport({ onOpen: () => {} });
  await tick();
  assert.equal(p.el.querySelectorAll(".omr-steps li").length, 3);
  assert.equal(q(p, "input"), null);
  shell();
  found = { homr: false, audiveris: false };
  p = sheetImport({ onOpen: () => {} });
  await tick();
  assert.deepEqual([...p.el.querySelectorAll("code")].map((e) => e.textContent), homrSteps(true));
  found.audiveris = true;
  q(p, "[data-act=omr-recheck]").click();
  await tick();
  assert.ok(q(p, "#omr-file"), "found after Check again");
  assert.equal(q(p, "#omr-tool"), null, "one reader: nothing to choose");
});

test("screen: put pages in order, read, tap a bar to check, open, save", async () => {
  const opened: [string, number | undefined][] = [];
  const p = sheetImport({ onOpen: (f, b) => opened.push([f.name, b]) });
  await tick();
  p.add([{ name: "b.png", data: PNG }, { name: "a.png", data: PNG }, { name: "c.pdf", data: PDF }]);
  q(p, "[aria-label='Move a.png up']").click();
  q(p, "[aria-label='Remove c.pdf']").click();
  assert.deepEqual(names(p), ["a.png", "b.png"]);
  q(p, "[data-act=omr-read]").click();
  await tick();
  for (const cb of say) cb({ job: runs[0].job, stage: "read", page: 2, pages: 3, frac: 0.5 });
  assert.equal(q(p, "label[for=omr-bar]").textContent, "Reading page 2 of 3…");
  assert.equal(q<HTMLProgressElement>(p, "#omr-bar").value, 0.5);
  runs[0].end(ok(4, 3, 4, 5));
  await tick();
  assert.match(p.el.textContent!, /4 bars read\. Check 2 of them/);
  assert.deepEqual([...p.el.querySelectorAll(".omr-bars button")].map((b) => b.textContent), ["Bar 2too short", "Bar 4too long"]);
  q(p, ".omr-bars button").click();
  q(p, "[data-act=omr-open]").click();
  assert.deepEqual(opened, [["a.musicxml", 1], ["a.musicxml", undefined]]);
  const saved: string[] = [];
  _setSaverForTests(async (name: string) => { saved.push(name); return { status: "saved" } as never; });
  q(p, "[data-act=omr-save]").click();
  await tick();
  assert.deepEqual(saved, ["a.musicxml"]);
  q(p, "[data-act=omr-again]").click();
  assert.deepEqual(names(p), []);
});

test("screen: cancel keeps the pages; a failure shows the reader's words; leaving stops the reader", async () => {
  const p = sheetImport({ onOpen: () => {} });
  await tick();
  p.add([{ name: "a.pdf", data: PDF }]);
  q(p, "[data-act=omr-read]").click();
  await tick();
  q(p, "[data-act=omr-cancel]").click();
  await tick();
  assert.equal(q(p, ".omr-status").textContent, "Cancelled.");
  assert.deepEqual(names(p), ["a.pdf"]);
  q(p, "[data-act=omr-read]").click();
  await tick();
  runs[1].end({ ok: false, error: "failed", detail: "out of memory" });
  await tick();
  assert.equal(q(p, ".omr-detail pre").textContent, "out of memory");
  q(p, "[data-act=omr-read]").click();
  await tick();
  p.dispose();
  assert.equal(cancelled.length, 2);
});

test("screen: every text has Japanese and Korean", async () => {
  for (const lang of ["ja", "ko"] as const) {
    i18n.setLang(lang);
    for (const place of ["none", "old", "install", "run"]) {
      if (place === "none") delete g.ca79Desktop; else shell(place !== "old");
      found = place === "install" ? { homr: false, audiveris: false } : { homr: true, audiveris: true };
      runs = [];
      const p = sheetImport({ onOpen: () => {} });
      await tick();
      if (place !== "run") continue;
      p.add([{ name: "a.pdf", data: PDF }, { name: "b.pdf", data: PDF }]);
      for (const error of ["cancelled", "busy", "badtype", "toobig", "badinput", "timeout", "nooutput", "failed"]) {
        q(p, "[data-act=omr-read]").click();
        await tick();
        for (const s of [{ stage: "download" }, { stage: "tidy" }, { stage: "read", page: 1 }, { stage: "read", page: 1, pages: 2 }]) for (const cb of say) cb({ job: runs[runs.length - 1].job, ...s });
        runs[runs.length - 1].end({ ok: false, error });
        await tick();
      }
      q(p, "[data-act=omr-read]").click();
      await tick();
      runs[runs.length - 1].end(ok(4, 3, 4, 5));
      await tick();
      assert.ok(q(p, ".omr-bars"));
    }
    assert.deepEqual(i18n.untranslated(lang), []);
  }
});
