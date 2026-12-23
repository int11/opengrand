// Converters with made-up programs (small node scripts), and the two real ones' command lines and progress lines.
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const { CONVERTERS, DRAW, LIMITS, checkInputs, createConverters, findDrawer, findProgram } = require("../src/converters.cjs");

const PDF = new TextEncoder().encode("%PDF-1.4 made up");
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 1, 2, 3]);
const posix = process.platform !== "win32";

/** a folder with a program `tool` that runs `body` as a node script, and converters that use it */
function setup(t, body, extra = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "convtest-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const bin = path.join(root, "bin"), tmpRoot = path.join(root, "tmp");
  fs.mkdirSync(bin), fs.mkdirSync(tmpRoot);
  fs.writeFileSync(path.join(bin, "tool"), `#!${process.execPath}\nconst fs = require("fs"), args = process.argv.slice(2);\n${body}`, { mode: 0o755 });
  const converters = {
    tool: { kind: "sheet", accept: ["pdf", "png"], exe: "tool", override: "X_TOOL", dirs: () => [bin], args: (f, out) => ["-o", out, ...f], output: /\.musicxml$/, progress: (l) => (/^page (\d)/.test(l) ? { stage: "read", page: +l[5] } : null) },
  };
  return { tmpRoot, bin, c: createConverters({ converters, env: { PATH: "", HOME: root }, tmpRoot, ...extra }) };
}
const left = (dir) => fs.readdirSync(dir);

test("runs the program on files with names of our own, reports progress, returns results in page order, leaves nothing", { skip: !posix }, async (t) => {
  const s = setup(t, `
    console.error("page 1"); process.stdout.write("page"); process.stdout.write(" 2\\n");
    fs.writeFileSync("out10.musicxml", "ten"); fs.writeFileSync("out2.musicxml", JSON.stringify([args, process.cwd()]));
    fs.symlinkSync("/etc/hostname", "link.musicxml");`);
  assert.deepEqual(s.c.list(), [{ id: "tool", kind: "sheet", accept: ["pdf", "png"], found: true, draws: false }]);
  const seen = [];
  const r = await s.c.run("j1", "tool", [{ name: "../../evil; rm -rf ~", data: PDF }, { data: PNG }], (p) => seen.push(p));
  assert.equal(r.ok, true);
  assert.deepEqual(r.outputs.map((o) => o.name), ["out2.musicxml", "out10.musicxml"]);
  const [args, cwd] = JSON.parse(new TextDecoder().decode(r.outputs[0].data));
  assert.deepEqual(args, ["-o", cwd, "in001.pdf", "in002.png"]);
  assert.deepEqual(seen.map((p) => p.page).sort(), [1, 2]);
  assert.ok(seen.every((p) => p.job === "j1"));
  assert.deepEqual(left(s.tmpRoot), []);
});

test("cancel stops the program and its children", { skip: !posix }, async (t) => {
  const s = setup(t, `
    const c = require("child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"]);
    fs.writeFileSync(${JSON.stringify("PIDS")}.replace("PIDS", process.env.HOME + "/pids"), process.pid + " " + c.pid);
    console.log("page 1"); setInterval(() => {}, 1000);`);
  let r2;
  const r = await s.c.run("j", "tool", [{ data: PDF }], async () => {
    r2 = await s.c.run("k", "tool", [{ data: PDF }]); // one at a time
    assert.equal(s.c.cancel("other"), false);
    assert.equal(s.c.cancel("j"), true);
  });
  assert.equal(r.error, "cancelled");
  assert.equal(r2.error, "busy");
  await new Promise((f) => setTimeout(f, 100));
  for (const pid of fs.readFileSync(path.join(s.tmpRoot, "..", "pids"), "utf8").split(" ")) {
    // gone, or a zombie nobody has collected yet
    const st = fs.existsSync(`/proc/${pid}/stat`) ? fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1][0] : "Z";
    assert.equal(st, "Z", `process ${pid} still runs`);
  }
  assert.deepEqual(left(s.tmpRoot), []);
  assert.equal(s.c.cancel("j"), false);
});

/** a program that leaves a child behind which holds the output open; the child's pid is in $HOME/pid */
const orphan = (more, detached = false) => `
    const c = require("child_process").spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit", detached: ${detached} });
    fs.writeFileSync(process.env.HOME + "/pid", String(c.pid)); c.unref(); ${more}`;
const orphanOf = (t, s) => {
  const pid = +fs.readFileSync(path.join(s.tmpRoot, "..", "pid"), "utf8");
  t.after(() => { try { process.kill(pid, "SIGKILL"); } catch { /* gone, as it should */ } });
  return () => fs.existsSync(`/proc/${pid}/stat`) && fs.readFileSync(`/proc/${pid}/stat`, "utf8").split(") ")[1][0] !== "Z";
};

test("a program that is done is done, also when something it started holds its output open", { skip: !posix, timeout: 10_000 }, async (t) => {
  const s = setup(t, orphan(`fs.writeFileSync("a.musicxml", "a");`), { limits: { graceMs: 200 } });
  const r = await s.c.run("j", "tool", [{ data: PDF }]);
  const runs = orphanOf(t, s);
  assert.equal(r.ok, true);
  assert.equal(r.outputs.length, 1);
  await new Promise((f) => setTimeout(f, 100));
  assert.equal(runs(), false, "what it left running is stopped");
  assert.deepEqual(left(s.tmpRoot), []);
  assert.equal((await s.c.run("j2", "tool", [{ data: PDF }])).ok, true, "not busy for ever");
  orphanOf(t, s);
});

test("cancel works after the program is gone, and when a child cannot be reached", { skip: !posix, timeout: 10_000 }, async (t) => {
  const s = setup(t, orphan("", true), { limits: { graceMs: 400 } });
  const job = s.c.run("j", "tool", [{ data: PDF }]);
  await new Promise((f) => setTimeout(f, 250));
  assert.equal(s.c.cancel("j"), true);
  assert.equal((await job).error, "cancelled");
  orphanOf(t, s);
  assert.equal(s.c.cancel(), false);
});

test("more results than a score can be: none of them, rather than a score with bars missing", { skip: !posix }, async (t) => {
  const many = setup(t, `for (let i = 0; i < 9; i++) fs.writeFileSync(i + ".musicxml", "12345");`, { limits: { outputs: 8 } });
  assert.deepEqual(await many.c.run("j", "tool", [{ data: PDF }]), { ok: false, error: "failed", detail: "The result is too large." });
  const big = setup(t, `for (let i = 0; i < 3; i++) fs.writeFileSync(i + ".musicxml", "12345");`, { limits: { outputTotal: 14 } });
  assert.equal((await big.c.run("j", "tool", [{ data: PDF }])).error, "failed");
  const fits = setup(t, `for (let i = 0; i < 3; i++) fs.writeFileSync(i + ".musicxml", "12345");`, { limits: { outputs: 3, outputTotal: 15 } });
  assert.equal((await fits.c.run("j", "tool", [{ data: PDF }])).outputs.length, 3);
});

test("quitting the app stops the job and removes its folder right away", { skip: !posix }, async (t) => {
  const s = setup(t, `console.log("page 1"); setInterval(() => {}, 1000);`);
  const r = await s.c.run("j", "tool", [{ data: PDF }], () => {
    s.c.dispose();
    assert.deepEqual(left(s.tmpRoot), []);
  });
  assert.equal(r.error, "cancelled");
});

test("a silent program is stopped", { skip: !posix }, async (t) => {
  const s = setup(t, `setInterval(() => {}, 1000);`, { limits: { idleMs: 300 } });
  assert.equal((await s.c.run("j", "tool", [{ data: PDF }])).error, "timeout");
  assert.deepEqual(left(s.tmpRoot), []);
});

test("failures say why, without the user's folders", { skip: !posix }, async (t) => {
  const s = setup(t, `console.error("cannot read " + process.cwd() + "/in001.pdf in " + process.env.HOME); process.exit(2);`);
  const r = await s.c.run("j", "tool", [{ data: PDF }]);
  assert.equal(r.error, "failed");
  assert.match(r.detail, /cannot read …/);
  assert.ok(!r.detail.includes(path.dirname(s.tmpRoot)), r.detail);
  fs.writeFileSync(path.join(s.bin, "tool"), `#!${process.execPath}\n`);
  assert.equal((await s.c.run("j", "tool", [{ data: PDF }])).error, "nooutput");
  fs.rmSync(path.join(s.bin, "tool"));
  assert.equal((await s.c.run("j", "tool", [{ data: PDF }])).error, "notfound");
  assert.equal(s.c.list()[0].found, false);
});

test("only listed converters, only files of the right type and size", async (t) => {
  const s = setup(t, "");
  const err = async (...a) => (await s.c.run(...a)).error;
  assert.equal(await err("j", "sh", [{ data: PDF }]), "unknown");
  assert.equal(await err("j", "constructor", [{ data: PDF }]), "unknown");
  assert.equal(await err("../j", "tool", [{ data: PDF }]), "badinput");
  assert.equal(await err("j", "tool", []), "badinput");
  assert.equal(await err("j", "tool", [{ data: "/etc/passwd" }]), "badinput");
  assert.equal(await err("j", "tool", [{ data: new TextEncoder().encode("MZ program") }]), "badtype");
  assert.equal(checkInputs(CONVERTERS.homr, [{ data: PDF }, { data: PDF }], { files: 9, fileBytes: 99, totalBytes: 20 }).error, "toobig");
});

test("folders a crash left behind go after a day", (t) => {
  const s = setup(t, "");
  for (const n of ["opengrand-conv-old", "opengrand-conv-new", "other"]) fs.mkdirSync(path.join(s.tmpRoot, n));
  for (const n of ["opengrand-conv-old", "other"]) fs.utimesSync(path.join(s.tmpRoot, n), 1e9, 1e9);
  s.c.list();
  assert.deepEqual(left(s.tmpRoot).sort(), ["opengrand-conv-new", "other"]);
});

test("where programs are looked for", (t) => {
  const s = setup(t, "");
  const conv = { exe: "tool", override: "X_TOOL", dirs: () => [] };
  assert.equal(findProgram(conv, { PATH: `.:${s.bin}` }, "linux"), path.join(s.bin, "tool"));
  assert.equal(findProgram(conv, { PATH: "." }, "linux"), null);
  assert.equal(findProgram(conv, { PATH: s.bin, X_TOOL: "/nowhere/tool" }, "linux"), null); // a wrong override is not papered over
  assert.equal(findProgram(conv, { PATH: s.bin }, "win32"), null); // tool.exe only: no .cmd, no shell
  assert.ok(CONVERTERS.audiveris.dirs({ ProgramFiles: "C:\\Program Files" }, "win32")[0].startsWith("C:\\Program Files"));
  assert.ok(CONVERTERS.homr.dirs({ USERPROFILE: "D:\\me" }, "win32").some((d) => d && d.startsWith("D:\\me")));
});

test("homr's lines become page progress", () => {
  const s = {}, p = (l) => CONVERTERS.homr.progress(l, s);
  assert.deepEqual(p("Downloading 5 models - this is only required once"), { stage: "download" });
  assert.equal(p("Merging 2 files: ['a.png', 'b.png']").pages, 2);
  assert.deepEqual(p("Processing /t/a.png"), { stage: "read", page: 1, pages: 2, frac: 0 });
  p("Systems after the repair of the layout: [1, 2, 1]");
  assert.equal(p("Dewarping staff 0"), null);
  assert.ok(Math.abs(p("Inference Time Tromr: 2.3").frac - 0.2) < 1e-9); // (0.2 + 0.8 * 1/4) / 2
  assert.equal(p("Processing /t/b.png").frac, 0.5);
});

test("Audiveris' lines become page progress", () => {
  const s = {}, p = (l) => CONVERTERS.audiveris.progress(l, s);
  assert.equal(p("INFO  [x]                      Book 560  | 2 sheets in /t/x.pdf"), null);
  assert.equal(p("INFO  [x#1]            StepMonitoring 98   | LOAD").frac, 0);
  const a = p("INFO  [x#1]            StepMonitoring 98   | REDUCTION");
  assert.deepEqual([a.page, a.pages, a.frac], [1, 2, 0.25]);
  assert.ok(p("INFO  [x#2]            StepMonitoring 98   | PAGE").frac > 0.7);
});

/** a made-up homr: three pictures from one PDF, joined at the end; the pages in $BAD fail (n) or are empty (n-) */
const HOMR = `
  const bad = fs.readFileSync(process.env.HOME + "/bad", "utf8").split(","), all = ["in001.png", "in001_1.png", "in001_2.png"];
  const files = args[1].endsWith(".pdf") ? all : args.slice(1), done = [];
  if (args[1].endsWith(".pdf")) all.forEach((f) => fs.writeFileSync(f, "x"));
  console.error("Merging " + files.length + " files: [" + files.map((f) => "'" + f + "'").join(", ") + "]");
  for (const f of files) {
    if (!fs.existsSync(f)) process.exit(3);
    const n = String(all.indexOf(f) + 1), out = f.replace(".png", ".musicxml");
    console.error("Processing " + f);
    if (bad.includes(n + "-")) { console.error("Skipping empty page (" + f + "): none"); continue; }
    if (bad.includes(n + "!")) Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0); // for ever
    if (bad.includes(n)) { console.error("An error occurred while processing " + f + ": boom"); process.exit(1); }
    fs.writeFileSync(out, "page " + n), done.push(out);
    console.error("Finished parsing 4 staves");
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 200); // the real one draws a picture here
  }
  if (!done.length) process.exit(2);
  const text = done.map((f) => fs.readFileSync(f, "utf8")).join("+");
  if (done.length > 1) done.forEach((f) => fs.unlinkSync(f)), fs.writeFileSync(files[0].replace(".png", ".musicxml"), text);`;

test("homr joined the pages before they were kept: the joined file stands for them, none is called missing", { skip: !posix }, async (t) => {
  // the result of the page in $LATE is gone before its line is read, as when this process is held up
  const s = setup(t, HOMR.replace("page \" + n), done.push(out);", `page " + n), done.push(out);
    if (fs.readFileSync(process.env.HOME + "/late", "utf8").includes(n)) fs.renameSync(out, out + "x"), late.push(out);`)
    .replace("done = [];", "done = [], late = [];").replace("if (!done.length)", `late.forEach((f) => fs.renameSync(f + "x", f));\n  if (!done.length)`));
  const homr = { ...CONVERTERS.homr, exe: "tool", dirs: () => [s.bin] };
  const c = createConverters({ converters: { homr }, env: { PATH: "", HOME: path.dirname(s.bin) }, tmpRoot: s.tmpRoot });
  const read = async (late, bad) => {
    fs.writeFileSync(path.join(s.bin, "../bad"), bad), fs.writeFileSync(path.join(s.bin, "../late"), late);
    const r = await c.run("j", "homr", [{ data: PDF }]);
    return [r.outputs.map((o) => [new TextDecoder().decode(o.data), o.page]), r.missing];
  };
  assert.deepEqual(await read("3", ""), [[["page 1+page 2+page 3", undefined]], []]);
  assert.deepEqual(await read("123", ""), [[["page 1+page 2+page 3", undefined]], []]);
  assert.deepEqual(await read("3", "2-"), [[["page 1+page 3", undefined]], [2]]);
  assert.deepEqual(await read("3", "1"), [[["page 2+page 3", undefined]], [1]], "the run after a failed page");
  assert.deepEqual(await read("", ""), [[["page 1", 1], ["page 2", 2], ["page 3", 3]], []]);
});

test("one time limit for the whole job, not one for each start", { skip: !posix }, async (t) => {
  const s = setup(t, `fs.appendFileSync(process.env.HOME + "/starts", "x"); setTimeout(() => process.exit(1), 400);`);
  const tool = { kind: "sheet", accept: ["pdf"], exe: "tool", override: "X_TOOL", dirs: () => [s.bin], args: (f) => f, output: /\.musicxml$/, progress: () => null, rest: () => ["in001.pdf"] };
  const c = createConverters({ converters: { tool }, env: { PATH: "", HOME: path.dirname(s.bin) }, tmpRoot: s.tmpRoot, limits: { ...LIMITS, restarts: 20, totalMs: 1000 } });
  assert.equal((await c.run("j", "tool", [{ data: PDF }])).error, "timeout");
  assert.ok(fs.readFileSync(path.join(s.bin, "../starts"), "utf8").length <= 3);
  assert.deepEqual(left(s.tmpRoot), []);
});

test("homr: every page's own result, in page order; a page that fails or is empty costs only itself", { skip: !posix }, async (t) => {
  const s = setup(t, HOMR);
  const homr = { ...CONVERTERS.homr, exe: "tool", dirs: () => [s.bin] };
  const c = createConverters({ converters: { homr }, env: { PATH: "", HOME: path.dirname(s.bin) }, tmpRoot: s.tmpRoot });
  const read = async (bad) => {
    fs.writeFileSync(path.join(s.bin, "../bad"), bad);
    const seen = [];
    const r = await c.run("j", "homr", [{ data: PDF }], (p) => seen.push(`${p.page}/${p.pages}`));
    return { r, seen, got: r.ok && r.outputs.map((o) => [o.page, new TextDecoder().decode(o.data)]) };
  };
  const all = await read("");
  assert.deepEqual(all.got, [[1, "page 1"], [2, "page 2"], [3, "page 3"]]);
  assert.deepEqual([all.r.pages, all.r.missing], [3, []]);
  const two = await read("2");
  assert.deepEqual(two.got, [[1, "page 1"], [3, "page 3"]]);
  assert.deepEqual([two.r.pages, two.r.missing, two.seen.at(-1)], [3, [2], "3/3"]);
  assert.deepEqual((await read("1")).r.missing, [1]);
  assert.deepEqual((await read("1-")).got, [[2, "page 2"], [3, "page 3"]]);
  assert.equal((await read("1,2,3")).r.error, "failed");
  const slow = createConverters({ converters: { homr }, env: { PATH: "", HOME: path.dirname(s.bin) }, tmpRoot: s.tmpRoot, limits: { idleMs: 1500 } });
  fs.writeFileSync(path.join(s.bin, "../bad"), "3!");
  const late = await slow.run("j", "homr", [{ data: PDF }]);
  assert.deepEqual([late.ok, late.outputs.length, late.missing], [true, 2, [3]], "out of time: the pages read so far");
  assert.deepEqual(left(s.tmpRoot), []);
});

/** A PDF with one page for each [w, h] in points, a line on each. */
const pdfOf = (...pages) => {
  const objs = ["<</Type/Catalog/Pages 2 0 R>>", `<</Type/Pages/Count ${pages.length}/Kids[${pages.map((_, i) => `${4 + i} 0 R`).join(" ")}]>>`, "<</Length 28>>stream\n20 w 0 50 m 9999 50 l S      \nendstream",
    ...pages.map(([w, h]) => `<</Type/Page/Parent 2 0 R/MediaBox[0 0 ${w} ${h}]/Contents 3 0 R>>`)];
  let s = "%PDF-1.4\n";
  const at = objs.map((o, i) => { const n = s.length; s += `${i + 1} 0 obj ${o} endobj\n`; return n; });
  const x = s.length;
  s += `xref\n0 ${objs.length + 1}\n0000000000 65535 f \n${at.map((n) => `${String(n).padStart(10, "0")} 00000 n \n`).join("")}trailer <</Size ${objs.length + 1}/Root 1 0 R>>\nstartxref\n${x}\n%%EOF\n`;
  return new TextEncoder().encode(s);
};

/** homr made up of a program that writes down its arguments, and a "python" beside it that runs `python` as a node script */
function drawing(t, python) {
  const s = setup(t, ""), root = path.dirname(s.bin), venv = path.join(root, "venv");
  fs.mkdirSync(venv);
  const script = (name, body) => fs.writeFileSync(path.join(venv, name), `#!${process.execPath}\nconst fs = require("fs"), args = process.argv.slice(2);\n${body}`, { mode: 0o755 });
  script("homr", `console.log("Merging 1 files: ['x.png']"); console.log("Processing x.png"); fs.writeFileSync("x.musicxml", JSON.stringify(args)); console.log("Finished parsing 2 staves");`);
  if (python) script("python", python);
  fs.symlinkSync(path.join(venv, "homr"), path.join(s.bin, "homr")); // as uv puts it on the PATH
  const homr = { ...CONVERTERS.homr, dirs: () => [s.bin] };
  const c = createConverters({ converters: { homr }, env: { PATH: "", HOME: root }, tmpRoot: s.tmpRoot });
  const given = async (files) => {
    const r = await c.run("j", "homr", files);
    assert.deepEqual(left(s.tmpRoot), []);
    return r.ok ? JSON.parse(new TextDecoder().decode(r.outputs[0].data)).slice(1) : r.error;
  };
  return { c, given, root, homr };
}

test("a PDF with giant pages reaches the reader as pictures, in its place; others stay PDFs", { skip: !posix }, async (t) => {
  const s = drawing(t, `if (args[0] !== "-I" || !fs.existsSync(args[1])) process.exit(1);
    fs.writeFileSync(process.env.HOME + "/drawn", args.slice(2).join(" "));
    console.log("drawn in002_p0001.png in002_p0002.png"); console.log("drawn ../x.png");`);
  assert.equal(s.c.list()[0].draws, true);
  assert.deepEqual(await s.given([{ data: PNG }, { data: PDF }, { data: PDF }]), ["in001.png", "in002_p0001.png", "in002_p0002.png", "in003.pdf"]);
  assert.equal(fs.readFileSync(path.join(s.root, "drawn"), "utf8"), "in002.pdf in003.pdf");
  fs.rmSync(path.join(s.root, "drawn"));
  assert.deepEqual(await s.given([{ data: PNG }]), ["in001.png"]);
  assert.equal(fs.existsSync(path.join(s.root, "drawn")), false, "no PDF: nothing to draw");
});

test("drawing: too big is said, a drawer that does not work leaves the PDF to the reader, cancel stops it", { skip: !posix }, async (t) => {
  assert.equal(await drawing(t, "process.exit(3)").given([{ data: PDF }]), "bigpage");
  assert.equal(await drawing(t, `process.kill(process.pid, "SIGKILL"); setInterval(() => {}, 1000)`).given([{ data: PDF }]), "bigpage");
  assert.deepEqual(await drawing(t, "process.exit(1)").given([{ data: PDF }]), ["in001.pdf"]);
  const none = drawing(t, "");
  assert.equal(none.c.list()[0].draws, false);
  assert.deepEqual(await none.given([{ data: PDF }]), ["in001.pdf"]);
  const slow = drawing(t, `fs.writeFileSync(process.env.HOME + "/on", ""); setInterval(() => {}, 1000)`);
  const run = slow.given([{ data: PDF }]);
  while (!fs.existsSync(path.join(slow.root, "on"))) await new Promise((f) => setTimeout(f, 20));
  assert.equal(slow.c.cancel("j"), true);
  assert.equal(await run, "cancelled");
});

test("homr's own Python on Windows is in uv's folder, homr.exe is a copy elsewhere", { skip: !posix }, (t) => {
  const { root, homr } = drawing(t, "");
  const py = path.join(root, "roaming", "uv", "tools", "homr", "Scripts");
  fs.mkdirSync(py, { recursive: true });
  fs.writeFileSync(path.join(py, "python.exe"), "");
  fs.writeFileSync(path.join(root, "homr.exe"), "");
  const env = { PATH: "", USERPROFILE: root, APPDATA: path.join(root, "roaming"), OPENGRAND_HOMR: path.join(root, "homr.exe") };
  assert.equal(findDrawer(homr, env, "win32"), path.join(py, "python.exe"));
});

// The real drawing, only where homr is installed (or OPENGRAND_HOMR names it): not on GitHub.
test("the real drawing: metre-wide pages get the dots of A4, ordinary files are left alone", { skip: !posix || !findDrawer(CONVERTERS.homr) }, (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "convtest-"));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  fs.writeFileSync(path.join(dir, "draw.py"), DRAW);
  fs.writeFileSync(path.join(dir, "in001.pdf"), pdfOf([595, 842], [595, 842]));
  fs.writeFileSync(path.join(dir, "in002.pdf"), pdfOf([595, 842], [3060, 3960], [14000, 14000]));
  fs.writeFileSync(path.join(dir, "in003.pdf"), PDF);
  const r = require("node:child_process").spawnSync(findDrawer(CONVERTERS.homr), ["-I", "draw.py", "in001.pdf", "in002.pdf", "in003.pdf"], { cwd: dir, encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  assert.equal(r.stdout.trim(), "drawn in002_p0001.png in002_p0002.png in002_p0003.png");
  for (const n of [1, 2, 3]) {
    const b = fs.readFileSync(path.join(dir, `in002_p000${n}.png`)), dots = b.readUInt32BE(16) * b.readUInt32BE(20);
    assert.ok(dots > 8.5e6 && dots < 8.9e6, `${dots}`);
  }
});
