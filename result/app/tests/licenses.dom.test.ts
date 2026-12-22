// 「오픈소스 라이선스」 (ui/licenses.ts): the row opens the list, a file opens in the app, and every file listed is one
// that scripts/build.mjs ships.
import { byText, dom, tick } from "./_dom.ts";
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync, readdirSync } from "node:fs";

const i18n = await import("../src/i18n.ts");
const { LICENSE_FILES, LICENSE_ROWS, licensesRow } = await import("../src/ui/licenses.ts");
const proto = dom.window.HTMLDialogElement.prototype as unknown as { showModal(): void; close(): void };
proto.showModal = function (this: HTMLDialogElement) { this.open = true; };
proto.close = function (this: HTMLDialogElement) { this.open = false; this.dispatchEvent(new dom.window.Event("close")); };

const root = new URL("../../../", import.meta.url);
/** Where build.mjs takes a file of dist/ from. */
const source = (file: string): URL => {
  const top: Record<string, string> = { "licenses/NOTICE.txt": "docs/NOTICE", "licenses/GPL-3.0.txt": "LICENSE", "licenses/LICENSE-EXCEPTION.txt": "LICENSE-EXCEPTION.md" };
  return new URL(top[file] ?? (file.startsWith("licenses/") ? `docs/${file}` : `result/app/${file}`), root);
};

test("licenses: every listed file ships, and every file of docs/licenses is listed", () => {
  for (const [file] of LICENSE_FILES) assert.ok(existsSync(source(file)) && readFileSync(source(file)).length > 200, file);
  const listed = new Set(LICENSE_FILES.map(([f]) => f));
  for (const f of readdirSync(new URL("docs/licenses/", root))) assert.ok(listed.has(`licenses/${f}`), `${f} is not in the list`);
  const build = readFileSync(new URL("result/app/scripts/build.mjs", root), "utf8");
  for (const s of ['"../../docs/licenses"', '["LICENSE", "GPL-3.0.txt"]', '["LICENSE-EXCEPTION.md", "LICENSE-EXCEPTION.txt"]', '["docs/NOTICE", "NOTICE.txt"]']) assert.ok(build.includes(s), s);
});

test("licenses: row → list → text → back → close; a file that cannot be read says so", async () => {
  const doc = dom.window.document;
  const asked: string[] = [];
  const real = globalThis.fetch;
  let ok = true;
  globalThis.fetch = (async (u: string) => { asked.push(u); return { ok, status: ok ? 200 : 404, text: async () => "<b>text</b>" }; }) as unknown as typeof fetch;
  try {
    i18n.setLang("ko");
    const row = licensesRow();
    doc.body.append(row);
    assert.equal(row.querySelector("span")!.textContent, "오픈소스 라이선스");
    row.querySelector<HTMLButtonElement>("#licenses-open")!.click();
    const dlg = doc.querySelector<HTMLDialogElement>("#licenses")!;
    assert.equal(dlg.open, true);
    assert.equal(dlg.querySelectorAll("button[data-file]").length, LICENSE_FILES.length);
    assert.equal(dlg.querySelector("button[data-file='licenses/NOTICE.txt']")!.textContent, "OpenGrand와 함께 들어 있는 모든 것 (NOTICE)");
    for (const b of dlg.querySelectorAll("button[data-file]")) assert.match(b.textContent!, /[가-힣]|GPL|Apache|MIT|BSD|OFL/, "said in Korean, or a license's own name");
    const first = () => dlg.querySelector<HTMLButtonElement>("button[data-file='licenses/NOTICE.txt']")!;
    first().click();
    await tick();
    assert.deepEqual(asked, ["./licenses/NOTICE.txt"]);
    assert.equal(dlg.querySelector("pre")!.textContent, "<b>text</b>", "shown as text, not as HTML");
    byText(dlg, "button", "‹ 뒤로").click();
    ok = false;
    first().click();
    await tick();
    assert.equal(dlg.querySelector("pre")!.textContent, "이 파일을 읽지 못했습니다.");
    dlg.querySelector<HTMLButtonElement>("[data-act=lic-close]")!.click();
    assert.equal(doc.querySelector("#licenses"), null);
    row.remove();
  } finally {
    globalThis.fetch = real;
    i18n.setLang("en");
  }
});

test("licenses: strings in every language", () => {
  for (const r of LICENSE_ROWS) assert.ok(r.length === 3 && r.every(Boolean), r[0]);
});

test("the panel's bundle holds no third-party library and not this screen (docs/NOTICE, \"The piano panel\")", async () => {
  const { build } = await import("esbuild");
  // the same entry and flags as scripts/bundlecore.ts buildApp
  const res = await build({
    absWorkingDir: new URL("result/app/", root).pathname, entryPoints: ["src/main.ts"], bundle: true, format: "iife", target: ["es2017", "chrome60"],
    minify: true, write: false, metafile: true, outdir: "out", define: { __APP_VERSION__: '"0"', __NO_SCORE__: "true" }, logLevel: "warning",
  });
  const used = Object.values(res.metafile.outputs).flatMap((o) => Object.entries(o.inputs)).filter(([, i]) => i.bytesInOutput > 0).map(([f]) => f);
  assert.ok(used.includes("src/main.ts"));
  assert.deepEqual(used.filter((f) => f.includes("node_modules") || !f.startsWith("src/")), []);
  assert.ok(!used.includes("src/ui/licenses.ts"));
});
