// Converters: programs the user installed that turn one kind of file into another (a PDF or photo of a score into
// MusicXML). The app ships none of them (size, AGPL): it looks for them in their usual install places, runs them and
// hands the result to the page. Node only, no Electron, so node --test can run it with made-up programs.
//
// What the page can do is small on purpose: name a converter from the list below and give it file contents. Commands
// and arguments are fixed here, are passed as an array (never a shell), and the files get names of our own in a fresh
// temp folder that is removed afterwards. The page never sees a path.
//
// To add one, put an entry in CONVERTERS:
//   kind      what it is for ("sheet": pictures of a score -> MusicXML); the page picks by it
//   accept    input types it can read (keys of TYPES)
//   exe       program name without .exe; dirs(env, platform) = folders to look in besides PATH
//   override  environment variable with the full path of the program
//   args      (input names, output folder) => arguments; the working directory is the output folder
//   output    pattern of the result files
//   progress  (line, state) => progress or null; reads one line the program printed. `state` lives as long as the job and
//             starts as { files: count }. It may set state.ready = { name, page }: the result of one page, which is kept
//             even if the program joins or deletes it later; and add pages without notes to the set state.empty
//   joined    (state, inputs) => { name, from }: the file in which a run over `inputs` that went well leaves all its pages
//             together, from page `from` on. Taken when the result of a page was deleted before it could be kept (optional)
//   rest      (state) => inputs still to be read after the program failed on one page, or [] (optional)
"use strict";

const childProcess = require("node:child_process");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const PREFIX = "opengrand-conv-";
const LIMITS = { files: 60, fileBytes: 100 << 20, totalBytes: 300 << 20, outputs: 300, outputBytes: 64 << 20, outputTotal: 128 << 20, restarts: 3, graceMs: 3000, idleMs: 15 * 60_000, totalMs: 120 * 60_000 };

const starts = (...sig) => (b) => sig.every((v, i) => v === null || b[i] === v);
const TYPES = {
  pdf: (b) => Buffer.from(b.subarray(0, 1024)).includes("%PDF-"),
  png: starts(0x89, 0x50, 0x4e, 0x47),
  jpg: starts(0xff, 0xd8, 0xff),
  wav: starts(0x52, 0x49, 0x46, 0x46, null, null, null, null, 0x57, 0x41, 0x56, 0x45),
};

const home = (env) => env.USERPROFILE || env.HOME || os.homedir();
/** where `uv tool install` and pipx put programs */
const pythonToolDirs = (env) => [env.UV_TOOL_BIN_DIR, env.XDG_BIN_HOME, path.join(home(env), ".local", "bin")];

const AUDIVERIS_STEPS = ["LOAD", "BINARY", "SCALE", "GRID", "HEADERS", "STEM_SEEDS", "BEAMS", "LEDGERS", "HEADS", "STEMS", "REDUCTION", "CUE_BEAMS", "TEXTS", "MEASURES", "CHORDS", "CURVES", "SYMBOLS", "LINKS", "RHYTHMS", "PAGE"];

// Some apps write PDF pages a metre wide. The readers draw every page at 300 dpi, whatever its size: 200 million dots,
// which homr has no memory for and Audiveris refuses. Such a PDF is drawn here first, each page with at most the dots of
// A4 at 300 dpi, by the Python and PDF library homr brings along. Prints "drawn" and the pictures of one file per line;
// nothing for a file with ordinary pages (or one it cannot open: the reader says why). Exit code 3: could not draw it.
const DRAW = `
import sys
import pypdfium2 as pdfium
A4, BIG = 3508 * 2480, 20e6
for name in sys.argv[1:]:
    try:
        pdf = pdfium.PdfDocument(name)
        sizes = [page.get_size() for page in pdf]
    except Exception:
        continue
    dots = lambda w, h: w * h * (300 / 72) ** 2
    if not any(dots(*s) > BIG for s in sizes):
        continue
    out = []
    try:
        import cv2
        import numpy as np
        from homr.autocrop import autocrop
        for i, (w, h) in enumerate(sizes):
            scale = 300 / 72 if dots(w, h) <= BIG else (A4 / (w * h)) ** 0.5
            img = cv2.cvtColor(np.array(pdf[i].render(scale=scale).to_pil().convert("RGB")), cv2.COLOR_RGB2BGR)
            out.append(f"{name[:-4]}_p{i + 1:04}.png")
            if not cv2.imwrite(out[-1], autocrop(img)):
                raise OSError("not written")
    except BaseException as e:
        print(repr(e), file=sys.stderr)
        sys.exit(3)
    print("drawn", *out, flush=True)
`;

const CONVERTERS = {
  homr: {
    kind: "sheet",
    accept: ["pdf", "png", "jpg"],
    exe: "homr",
    override: "OPENGRAND_HOMR",
    dirs: (env) => pythonToolDirs(env),
    // its own Python: beside the program (a link to it on Linux and macOS), on Windows in uv's or pipx' folder
    pythonDirs: (env, platform) => (platform !== "win32" ? [] : [
      env.UV_TOOL_DIR && path.join(env.UV_TOOL_DIR, "homr", "Scripts"),
      env.APPDATA && path.join(env.APPDATA, "uv", "tools", "homr", "Scripts"),
      path.join(home(env), "pipx", "venvs", "homr", "Scripts"),
    ]),
    args: (files) => ["--no-title", ...files], // joins the pages in the order given
    output: /\.musicxml$/i,
    progress(line, s) {
      let m;
      if (/^Downloading \d+ models/.test(line)) return { stage: "download" };
      if ((m = /^Merging (\d+) files(.*)/.exec(line))) {
        s.pages ??= +m[1]; // a restart after a failed page names the rest only
        s.names ??= [...m[2].matchAll(/'([\w.-]+)'/g)].map((x) => x[1]); // the pages of a PDF have become pictures
      } else if ((m = /^Processing (.*)/.exec(line))) (s.page = s.names?.includes(m[1]) ? s.names.indexOf(m[1]) + 1 : (s.page ?? 0) + 1), (s.done = 0), (s.staves = 0);
      else if (/^Skipping empty page/.test(line)) return (s.empty ??= new Set()).add(s.page), null;
      else if (/^Finished parsing \d+ staves/.test(line)) {
        const n = s.names?.[s.page - 1];
        if (n) s.ready = { name: n.replace(/\.\w+$/, ".musicxml"), page: s.page };
        return null;
      }
      else if ((m = /^Systems after the repair of the layout: \[([\d, ]*)\]/.exec(line))) s.staves = m[1].split(",").reduce((a, v) => a + (+v || 0), 0);
      else if (/^Inference Time Tromr/.test(line)) s.done++;
      else return null;
      if (!s.page) return { stage: "start", pages: s.pages };
      // finding the staves is about a fifth of a page's work, reading them the rest
      const part = s.staves ? 0.2 + 0.8 * Math.min(1, s.done / s.staves) : 0;
      return { stage: "read", page: s.page, pages: s.pages, frac: s.pages ? (s.page - 1 + part) / s.pages : undefined };
    },
    // one page or several, they end up under the name of the first
    joined: (s, inputs) => {
      const from = Math.max(0, s.names?.indexOf(inputs[0]) ?? 0); // the first run may have got a PDF: from page 1
      return s.names?.[from] ? { name: s.names[from].replace(/\.\w+$/, ".musicxml"), from: from + 1 } : null;
    },
    // homr gives up on the whole file when one page fails; the pictures of the pages are still there
    rest: (s) => (s.names?.length === s.pages && s.page ? s.names.slice(s.page) : []),
  },
  audiveris: {
    kind: "sheet",
    accept: ["pdf", "png", "jpg"],
    exe: "Audiveris",
    override: "OPENGRAND_AUDIVERIS",
    dirs: (env, platform) =>
      platform === "win32"
        ? [env.ProgramFiles, env["ProgramFiles(x86)"], env.LOCALAPPDATA].filter(Boolean).map((d) => path.join(d, "Audiveris"))
        : ["/opt/audiveris/bin", "/Applications/Audiveris.app/Contents/MacOS"],
    args: (files, out) => ["-batch", "-transcribe", "-export", "-output", out, "--", ...files],
    output: /\.mxl$/i,
    progress(line, s) {
      let m;
      if ((m = /\| (\d+) sheets? in /.exec(line))) s.pages = (s.pages ?? 0) + +m[1];
      if (!(m = /\[(.*?)\]\s+StepMonitoring\s+\d+\s+\| (\w+)/.exec(line))) return null;
      const at = AUDIVERIS_STEPS.indexOf(m[2]);
      if (at < 0) return null;
      s.seen ??= new Map(); // sheet -> share of its steps done
      s.seen.set(m[1], at / AUDIVERIS_STEPS.length);
      const pages = Math.max(s.pages ?? 1, s.seen.size, s.files ?? 1);
      return { stage: "read", page: s.seen.size, pages, frac: [...s.seen.values()].reduce((a, v) => a + v, 0) / pages };
    },
  },
};

const isFile = (p) => {
  try {
    return fs.statSync(p).isFile();
  } catch {
    return false;
  }
};

/** Full path of the converter's program, or null. Only real programs: a .cmd / .bat would need a shell. */
function findProgram(conv, env = process.env, platform = process.platform) {
  const own = env[conv.override];
  if (own) return path.isAbsolute(own) && isFile(own) ? own : null;
  const name = platform === "win32" ? `${conv.exe}.exe` : conv.exe;
  const dirs = [...conv.dirs(env, platform), ...(env.PATH || env.Path || "").split(platform === "win32" ? ";" : ":")];
  for (const d of dirs) {
    // relative PATH entries would mean "wherever the app was started"
    if (d && path.isAbsolute(d) && isFile(path.join(d, name))) return path.join(d, name);
  }
  return null;
}

/** The Python that homr runs in (it draws PDF pages, see DRAW), or null. */
function findDrawer(homr, env = process.env, platform = process.platform) {
  const program = homr?.pythonDirs && findProgram(homr, env, platform);
  if (!program) return null;
  let beside = path.dirname(program);
  try {
    beside = path.dirname(fs.realpathSync(program));
  } catch {
    /* gone just now */
  }
  for (const d of [beside, ...homr.pythonDirs(env, platform)]) {
    const p = d && path.join(d, platform === "win32" ? "python.exe" : "python");
    if (p && path.isAbsolute(p) && isFile(p)) return p;
  }
  return null;
}

/** The bytes and type of each input, or an error code. The type comes from the content, not from the name. */
function checkInputs(conv, files, limits = LIMITS) {
  if (!Array.isArray(files) || !files.length || files.length > limits.files) return { error: "badinput" };
  let total = 0;
  const out = [];
  for (const f of files) {
    const data = f?.data;
    if (!(data instanceof Uint8Array) || !data.length) return { error: "badinput" };
    total += data.length;
    if (data.length > limits.fileBytes || total > limits.totalBytes) return { error: "toobig" };
    const type = conv.accept.find((t) => TYPES[t](data));
    if (!type) return { error: "badtype" };
    out.push({ data, type });
  }
  return { files: out };
}

/** Stops the program and everything it started (`wait`: before returning, when the app is about to be gone). What it
 *  started may outlive it: its process group can still be stopped then; Windows has no way to find those any more. */
function killTree(child, platform, wait = false) {
  if (!child.pid) return;
  if (platform === "win32") {
    if (child.exitCode !== null || child.signalCode !== null) return;
    const cmd = [path.join(process.env.SystemRoot || "C:\\Windows", "System32", "taskkill.exe"), ["/pid", String(child.pid), "/T", "/F"], { windowsHide: true, stdio: "ignore" }];
    if (wait) childProcess.spawnSync(...cmd);
    else childProcess.spawn(...cmd).on("error", () => child.kill());
  } else {
    try {
      process.kill(-child.pid, "SIGKILL"); // its own process group (detached below)
    } catch {
      child.kill("SIGKILL"); // nobody left in the group, or the program has not got one yet
    }
  }
}

function createConverters({ converters = CONVERTERS, env = process.env, platform = process.platform, tmpRoot = os.tmpdir(), limits: lim = {}, log = () => {} } = {}) {
  const limits = { ...LIMITS, ...lim };
  let job = null; // one at a time: these programs take all the memory and cores they can get
  let swept = false;

  /** folders a crash or a power cut left behind (a day old: another copy of the app may be at work) */
  function sweep() {
    if (swept) return;
    swept = true;
    try {
      for (const n of fs.readdirSync(tmpRoot)) {
        if (!n.startsWith(PREFIX)) continue;
        const d = path.join(tmpRoot, n), st = fs.lstatSync(d);
        if (st.isDirectory() && Date.now() - st.mtimeMs > 86_400_000) fs.rmSync(d, { recursive: true, force: true });
      }
    } catch (e) {
      log(`converters: old folders not removed: ${e.code || e}`);
    }
  }

  /** `draws`: pages of any size can be read; without it the page has to turn down PDFs with giant pages */
  function list() {
    sweep();
    const draws = !!findDrawer(converters.homr, env, platform);
    return Object.entries(converters).map(([id, c]) => ({ id, kind: c.kind, accept: [...c.accept], found: !!findProgram(c, env, platform), draws }));
  }

  /** The results in page order, or null when they are more than a score can be: a part of them would be a score with
   *  bars missing. Symbolic links and empty files are left alone. */
  async function collect(dir, conv) {
    const names = [];
    for await (const e of await fs.promises.opendir(dir)) {
      if (e.isFile() && conv.output.test(e.name) && names.push(e.name) > limits.outputs) return null;
    }
    names.sort((a, b) => a.localeCompare(b, "en", { numeric: true }));
    const found = [];
    let total = 0;
    for (const name of names) {
      const { size } = await fs.promises.lstat(path.join(dir, name));
      if (size > limits.outputBytes || (total += size) > limits.outputTotal) return null;
      if (size) found.push(name);
    }
    const out = [];
    for (const name of found) out.push({ name, data: new Uint8Array(await fs.promises.readFile(path.join(dir, name))) });
    return out;
  }

  /** { ok: true, outputs: [{ name, data, page? }], pages?, missing? } (`missing`: pages nothing was read on) or { ok: false, error, detail }; never rejects. */
  async function run(jobId, id, files, onProgress = () => {}) {
    const fail = (error, detail = "") => ({ ok: false, error, detail });
    if (typeof jobId !== "string" || !/^[\w-]{1,64}$/.test(jobId)) return fail("badinput");
    if (typeof id !== "string" || !Object.hasOwn(converters, id)) return fail("unknown");
    if (job) return fail("busy");
    const conv = converters[id];
    const input = checkInputs(conv, files, limits);
    if (input.error) return fail(input.error);
    const program = findProgram(conv, env, platform);
    if (!program) return fail("notfound");

    const me = (job = { id: jobId, stop: null, kill: null, dir: null });
    // one limit for the whole job, however often the program is started
    const whole = setTimeout(() => (me.kill ? me.kill("timeout") : (me.stop ??= "timeout")), limits.totalMs);
    let dir = null;
    const tail = []; // last lines, for the error text
    try {
      dir = me.dir = await fs.promises.mkdtemp(path.join(tmpRoot, PREFIX));
      let names = [];
      for (const [i, f] of input.files.entries()) {
        const n = `in${String(i + 1).padStart(3, "0")}.${f.type}`;
        await fs.promises.writeFile(path.join(dir, n), f.data, { flag: "wx" });
        names.push(n);
      }
      if (me.stop) return fail(me.stop);
      const state = {};
      const kept = new Map(); // page -> name of its result
      const keep = ({ name, page }) => {
        const own = `page${String(page).padStart(4, "0")}.kept`;
        try {
          fs.linkSync(path.join(dir, name), path.join(dir, own)); // the program's own file may go or change its content
        } catch {
          try {
            fs.copyFileSync(path.join(dir, name), path.join(dir, own));
          } catch {
            lost = true;
            return;
          }
        }
        kept.set(page, own);
      };
      // The program deletes the results of the pages once it has joined them. When this process was held up at that moment
      // a page is gone, or its name already is the joined file: then the joined file stands for all pages of that run.
      let lost = false, joined = 0;
      const read = async (inputs) => {
        lost = false;
        const code = await once(program, conv.args(inputs, dir), readLine);
        const all = lost && code === 0 ? conv.joined?.(state, inputs) : null;
        if (all && fs.lstatSync(path.join(dir, all.name), { throwIfNoEntry: false })?.size) {
          for (const [page, own] of kept) if (page >= all.from) fs.rmSync(path.join(dir, own)), kept.delete(page);
          keep({ name: all.name, page: (joined = all.from) });
        }
        return code;
      };
      const readLine = (l) => {
        const p = conv.progress(l, state);
        if (state.ready) keep(state.ready), delete state.ready;
        if (p && !me.stop) onProgress({ job: jobId, ...p });
      };
      const once = (exe, args, onLine) => new Promise((resolve, reject) => {
        if (me.stop) return resolve(null);
        const child = childProcess.spawn(exe, args, {
          cwd: dir,
          env: { ...env, PYTHONUTF8: "1", PYTHONUNBUFFERED: "1" },
          shell: false,
          windowsHide: true,
          detached: platform !== "win32", // a process group of its own, so that cancel reaches its children
          stdio: ["ignore", "pipe", "pipe"],
        });
        // The program is over when it exits. "close" waits for its output to end as well, and something it started may
        // hold that open for ever: after a moment that is stopped and no longer waited for. The same after a kill.
        let last = null;
        const finish = (settle, v) => {
          for (const x of [idle, last]) clearTimeout(x);
          me.kill = null;
          if (platform !== "win32") killTree(child, platform); // what it left running would go on in a folder that is gone
          child.stdout?.destroy();
          child.stderr?.destroy();
          settle(v);
        };
        const soon = () => (last ??= setTimeout(() => finish(resolve, child.exitCode), limits.graceMs));
        const kill = (why, wait) => {
          me.stop ??= why;
          killTree(child, platform, wait);
          soon();
        };
        me.kill = kill;
        let idle = setTimeout(kill, limits.idleMs, "timeout");
        const line = (l) => {
          if (!l.trim()) return;
          tail.push(l.slice(0, 300));
          if (tail.length > 12) tail.shift();
          onLine(l);
        };
        for (const s of [child.stdout, child.stderr]) {
          let rest = "";
          s.setEncoding("utf8");
          s.on("data", (d) => {
            clearTimeout(idle);
            if (!last) idle = setTimeout(kill, limits.idleMs, "timeout");
            const lines = (rest + d).split(/[\r\n]+/);
            rest = lines.pop().slice(-4096);
            lines.forEach(line);
          });
          s.on("end", () => line(rest));
        }
        child.on("error", (e) => finish(reject, e));
        child.on("exit", soon);
        child.on("close", (code) => finish(resolve, code));
        try {
          if (child.pid) os.setPriority(child.pid, os.constants.priority.PRIORITY_BELOW_NORMAL); // the piano link goes first
        } catch {
          /* not allowed: normal priority */
        }
      });
      const pdfs = names.filter((n) => n.endsWith(".pdf")), drawer = pdfs.length ? findDrawer(converters.homr, env, platform) : null;
      if (drawer) {
        const drawn = new Map(); // PDF -> pictures of its pages
        await fs.promises.writeFile(path.join(dir, "draw.py"), DRAW, { flag: "wx" });
        const left = await once(drawer, ["-I", "draw.py", ...pdfs], (l) => {
          const m = /^drawn((?: in\d{3}_p\d+\.png)+)$/.exec(l);
          if (m) drawn.set(`${m[1].slice(1, 6)}.pdf`, m[1].trim().split(" "));
        });
        if (me.stop) return fail(me.stop);
        if (left === 3 || left === null) return fail("bigpage", scrub(tail, dir, env)); // null: killed, no memory
        names = names.flatMap((n) => drawn.get(n) ?? [n]);
        tail.length = 0;
      }
      state.files = names.length;
      let code = await read(names);
      for (let n = 0, rest; !me.stop && code !== 0 && n < limits.restarts && (rest = conv.rest?.(state) ?? []).length; n++) {
        log(`converters: ${id}: failed on page ${state.page}, going on with the next`);
        code = await read(rest);
      }
      if (me.stop && !(me.stop === "timeout" && kept.size)) return fail(me.stop); // out of time: the pages read so far count
      if (kept.size) {
        // page by page: the caller learns which page a bar is on and which pages gave nothing
        const pages = Math.max(state.pages ?? 0, ...kept.keys());
        const outputs = await collect(dir, { output: /^page\d+\.kept$/ });
        if (!outputs) return fail("failed", "The result is too large.");
        for (const o of outputs) o.page = +/\d+/.exec(o.name)[0];
        const got = new Set(outputs.map((o) => o.page));
        if (joined) {
          for (const o of outputs) if (o.page === joined) delete o.page; // it is on several
          for (let p = joined; p <= pages; p++) if (!state.empty?.has(p)) got.add(p);
        }
        return { ok: true, outputs, exitCode: code, pages, missing: Array.from({ length: pages }, (_, i) => i + 1).filter((p) => !got.has(p)) };
      }
      const outputs = await collect(dir, conv);
      if (!outputs) return fail("failed", "The result is too large.");
      // a result counts even with an exit code: Audiveris reports trouble on one page that way
      if (outputs.length) return { ok: true, outputs, exitCode: code };
      return fail(code ? "failed" : "nooutput", scrub(tail, dir, env));
    } catch (e) {
      log(`converters: ${id}: ${e.message || e}`);
      return fail(me.stop || "failed", scrub([String(e.code || e.message || e)], dir, env));
    } finally {
      clearTimeout(whole);
      if (dir) {
        // Windows keeps a killed program's files open for a moment
        await fs.promises.rm(dir, { recursive: true, force: true, maxRetries: 8, retryDelay: 150 }).catch((e) => log(`converters: temp folder not removed: ${e.code || e}`));
      }
      if (job === me) job = null;
    }
  }

  /** Stops the job (any job without an id: the page that asked is gone). True if there was one. */
  function cancel(jobId) {
    if (!job || (jobId !== undefined && job.id !== jobId)) return false;
    job.stop ??= "cancelled";
    job.kill?.("cancelled");
    return true;
  }

  /** The app quits: stop the job and remove its folder before the process is gone. */
  function dispose() {
    if (!job) return;
    job.stop ??= "cancelled";
    job.kill?.("cancelled", true);
    try {
      if (job.dir) fs.rmSync(job.dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    } catch (e) {
      log(`converters: temp folder not removed: ${e.code || e}`); // the next start's sweep takes it
    }
  }

  return { list, run, cancel, dispose };
}

/** The program's last words without the user's folders in them. */
function scrub(lines, dir, env) {
  let s = lines.join("\n");
  for (const p of [dir, home(env)]) if (p) s = s.split(p).join("…");
  return s.slice(-1500);
}

module.exports = { CONVERTERS, LIMITS, TYPES, DRAW, findProgram, findDrawer, checkInputs, createConverters };
