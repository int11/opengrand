// Online self-update of the desktop app: check the latest GitHub release, check its update.json, download and
// verify the Windows zip, extract it next to the install folder, and on restart (or quit) let a detached helper swap the
// folders. Format and swap rules: ./updatepolicy.cjs. Electron objects come in as arguments (fetch, spawn, quit),
// so tests/updater.test.cjs drives this module under plain Node with fakes.
"use strict";

const crypto = require("node:crypto");
const fs = require("node:fs");
const path = require("node:path");
const P = require("./updatepolicy.cjs");
const { extractZip } = require("./unzip.cjs");

const HEADERS = { accept: "application/vnd.github+json", "user-agent": "OpenGrand-desktop-updater", "x-github-api-version": "2022-11-28" };

/**
 * @param {object} o
 *   fetch(url, init)        WHATWG fetch (Electron net.fetch in the app)
 *   currentVersion          app.getVersion()
 *   currentBeta             this build is a test version (package.json "opengrandChannel": "beta")
 *   plan                    P.updatePlan(...)
 *   dir                     folder for downloads, markers and the helper (userData/update); also holds channel.json
 *   spawnHelper(script, env, cwd)   start the swap helper so it outlives the app (may return a promise: done starting)
 *   quit()                  quit the app (after the helper is started)
 *   log(...)
 */
function createUpdater(o) {
  const log = o.log || (() => {});
  const dir = o.dir;
  const stagedFile = path.join(dir, "staged.json");
  const resultFile = path.join(dir, "result.json");
  const channelFile = path.join(dir, "channel.json"); // there = 「시험판도 받기」 is on
  const listeners = new Set();
  let beta = readBeta();
  let st = { phase: "idle", current: o.currentVersion, currentBeta: !!o.currentBeta, beta, kind: o.plan.kind, reason: o.plan.reason };
  let running = null;
  let abort = new AbortController(); // of the running check; aborted when the switch changes

  const set = (patch) => {
    st = { ...st, ...patch };
    for (const l of listeners) {
      try {
        l(st);
      } catch {
        /* a listener's problem is not the updater's */
      }
    }
  };
  const fail = (code, message) => Object.assign(new Error(message || code), { code });

  function readBeta() {
    try {
      return JSON.parse(fs.readFileSync(channelFile, "utf8")).beta === true;
    } catch {
      return false;
    }
  }

  /** The switch changed since this check began: nothing it found may be used. */
  const live = (signal) => {
    if (signal.aborted) throw fail("cancelled");
  };

  async function get(url, signal, accept) {
    let res;
    try {
      res = await o.fetch(url, { headers: accept ? { ...HEADERS, accept } : HEADERS, redirect: "follow", signal });
    } catch (e) {
      live(signal);
      throw fail("offline", e && e.message);
    }
    live(signal);
    const problem = P.httpProblem(res.status);
    if (problem) throw fail(problem, `HTTP ${res.status}`);
    return res;
  }

  function readStaged() {
    try {
      const s = JSON.parse(fs.readFileSync(stagedFile, "utf8"));
      return s && typeof s.version === "string" && typeof s.newDir === "string" ? s : null;
    } catch {
      return null;
    }
  }

  /** Remove the staged copy and its marker. */
  function dropStaged(s) {
    if (o.plan.kind === "dir" && s.newDir === o.plan.newDir) fs.rmSync(s.newDir, { recursive: true, force: true });
    fs.rmSync(stagedFile, { force: true });
  }

  function stagedReady(version, sha256) {
    const s = readStaged();
    return !!s && s.version === version && s.sha256 === sha256 && o.plan.kind === "dir" && s.newDir === o.plan.newDir && fs.existsSync(path.join(s.newDir, path.win32.basename(o.plan.exe)));
  }

  /** On start: what the last swap did, leftovers of an applied update cleaned, a staged update offered again. */
  function init() {
    try {
      const r = JSON.parse(fs.readFileSync(resultFile, "utf8").replace(/^﻿/, ""));
      fs.rmSync(resultFile, { force: true });
      if (r && (r.state === "ok" || r.state === "failed")) st.lastResult = { state: r.state, error: typeof r.error === "string" ? r.error : "" };
    } catch {
      /* no swap since the last start */
    }
    const s = readStaged();
    if (!s) return;
    if (P.compareVersions(s.version, o.currentVersion) <= 0 || (s.beta && !beta)) {
      // applied (or older than what runs), or a test version while they are off: the staged copy and its marker go
      dropStaged(s);
    } else if (stagedReady(s.version, s.sha256)) {
      st = { ...st, phase: "ready", available: s.version, availableBeta: s.beta === true, action: "restart" };
    }
  }

  async function download(asset, entry, signal) {
    fs.mkdirSync(dir, { recursive: true });
    const part = path.join(dir, `${entry.file}.part`);
    const res = await get(asset.url, signal, "application/octet-stream");
    const hash = crypto.createHash("sha256");
    const out = fs.openSync(part, "w");
    let got = 0;
    try {
      const reader = res.body.getReader();
      let lastPct = -1;
      for (;;) {
        const { done, value } = await reader.read();
        if (signal.aborted) {
          await reader.cancel().catch(() => {});
          throw fail("cancelled");
        }
        if (done) break;
        got += value.length;
        if (got > entry.size) {
          await reader.cancel().catch(() => {});
          throw fail("size", "download larger than update.json says");
        }
        hash.update(value);
        fs.writeSync(out, value);
        const pct = Math.floor((got * 100) / entry.size);
        if (pct !== lastPct) set({ progress: (lastPct = pct) });
      }
    } catch (e) {
      fs.closeSync(out);
      fs.rmSync(part, { force: true });
      live(signal);
      throw e.code ? e : fail("offline", e.message);
    }
    fs.closeSync(out);
    if (got !== entry.size) {
      fs.rmSync(part, { force: true });
      throw fail("size", `got ${got} of ${entry.size} bytes`);
    }
    if (hash.digest("hex") !== entry.sha256) {
      fs.rmSync(part, { force: true });
      throw fail("sha256", "download does not match update.json");
    }
    return part;
  }

  function canStage() {
    const probe = `${o.plan.newDir}.probe`;
    try {
      fs.mkdirSync(probe);
      fs.rmdirSync(probe);
      return true;
    } catch (e) {
      log(`update: cannot write next to the install folder (${e.code || e.message})`);
      return false;
    }
  }

  async function stage(zipFile, entry, isBeta, signal) {
    const plan = o.plan;
    fs.rmSync(plan.newDir, { recursive: true, force: true });
    try {
      await extractZip(fs.readFileSync(zipFile), plan.newDir);
    } catch (e) {
      fs.rmSync(plan.newDir, { recursive: true, force: true });
      throw fail(e.code === "EACCES" || e.code === "EPERM" ? "write" : "extract", e.message);
    } finally {
      fs.rmSync(zipFile, { force: true });
    }
    if (!fs.existsSync(path.join(plan.newDir, path.win32.basename(plan.exe)))) {
      fs.rmSync(plan.newDir, { recursive: true, force: true });
      throw fail("extract", `${path.win32.basename(plan.exe)} is not at the top of the zip`);
    }
    if (signal.aborted) {
      fs.rmSync(plan.newDir, { recursive: true, force: true });
      throw fail("cancelled");
    }
    fs.writeFileSync(stagedFile, JSON.stringify({ version: entry.version, sha256: entry.sha256, newDir: plan.newDir, beta: isBeta }));
  }

  const manifestOf = async (rel, signal) => {
    const mf = rel.assets.get(P.MANIFEST_NAME);
    if (!mf) throw fail("norelease", "the latest release has no update.json");
    return P.verifyManifest(await (await get(mf.url, signal, "application/octet-stream")).text());
  };

  /** The release to compare with this copy: { entry (absent: nothing for the desktop), assets, page, beta }. */
  async function findLatest(signal) {
    const rel = P.releaseAssets(await (await get(P.LATEST_URL, signal)).json());
    const m = await manifestOf(rel, signal);
    // a test version marked as the latest release by mistake is not offered
    return { entry: m.beta ? undefined : m.desktop, assets: rel.assets, page: rel.page, beta: false };
  }

  /** With test versions: the highest desktop version over the listed releases (the list is not in version order). */
  async function findNewest(signal) {
    const rels = P.releaseList(await (await get(P.LIST_URL, signal)).json());
    let best = null;
    let read = 0;
    let broken = null; // an unusable release: passed over
    let missed = null; // one that could not be read now: it may be the newest
    for (const rel of rels) {
      try {
        const m = await manifestOf(rel, signal);
        const entry = m.desktop;
        if (entry && !rel.assets.has(entry.file)) throw fail("manifest", `the release has no ${entry.file}`);
        read++;
        if (entry && (!best || P.compareVersions(entry.version, best.entry.version) > 0)) best = { entry, assets: rel.assets, page: rel.page, beta: m.beta || rel.prerelease };
      } catch (e) {
        if (e.code === "cancelled") throw e;
        log(`update: release ${rel.tag}: ${e.code || ""} ${e.message}`);
        if (e.code === "manifest" || e.code === "norelease") broken = e;
        else missed = e;
      }
    }
    if (missed && !(best && P.compareVersions(best.entry.version, o.currentVersion) > 0)) throw missed;
    if (best) return best;
    if (!read) throw broken && broken.code === "manifest" ? broken : fail("norelease", "no release has an update.json");
    return { entry: undefined, assets: new Map(), page: P.RELEASES_PAGE, beta: false };
  }

  async function run(signal) {
    set({ phase: "checking", error: undefined, progress: undefined });
    const { entry: d, assets, page, beta: isBeta } = await (beta ? findNewest(signal) : findLatest(signal));
    live(signal);
    if (!d || P.compareVersions(d.version, o.currentVersion) <= 0) return set({ phase: "uptodate", available: undefined, availableBeta: undefined, action: undefined, page, checkedAt: Date.now() });
    set({ available: d.version, availableBeta: isBeta, page });
    if (o.plan.kind !== "dir") return set({ phase: "ready", action: "manual", checkedAt: Date.now() });
    if (stagedReady(d.version, d.sha256)) return set({ phase: "ready", action: "restart", checkedAt: Date.now() });
    // the staged copy goes next to the install folder: if that is not writable (e.g. under Program Files), do not
    // download at all - every start would fetch the whole zip again just to fail at extraction
    if (!canStage()) return set({ phase: "ready", action: "manual", reason: "readonly", checkedAt: Date.now() });
    const asset = assets.get(d.file);
    if (!asset) throw fail("manifest", `the release has no ${d.file}`);
    set({ phase: "downloading", progress: 0 });
    const zip = await download(asset, d, signal);
    await stage(zip, d, isBeta, signal);
    log(`update ${d.version} staged in ${o.plan.newDir}`);
    set({ phase: "ready", action: "restart", progress: undefined, checkedAt: Date.now() });
  }

  /** Check (and download when newer). Never throws; the outcome is in the state. */
  function check() {
    if (st.phase === "ready" && st.action === "restart") return Promise.resolve(st);
    if (!running) {
      abort = new AbortController();
      const { signal } = abort;
      running = run(signal)
        .catch((e) => {
          // cancelled: whatever broke once the switch changed; setBeta() sets the state
          const code = signal.aborted ? "cancelled" : e.code || "error";
          if (code === "cancelled") return;
          log(`update check: ${code} ${e.message || ""}`);
          set({ phase: "error", error: code, message: e.message, progress: undefined, checkedAt: Date.now() });
        })
        .finally(() => (running = null))
        .then(() => st);
    }
    return running;
  }

  /**
   * Receive test versions too, or stop. Kept in channel.json. A running check ends and its result is dropped; when
   * switched off, a test version already staged is deleted, a staged full version stays. The caller checks again.
   * Resolves to the state (its `beta` tells what holds now: unchanged when it cannot be stored or the swap has begun).
   */
  async function setBeta(on) {
    if (applied || on === beta) return st;
    try {
      if (on) {
        fs.mkdirSync(dir, { recursive: true });
        fs.writeFileSync(channelFile, JSON.stringify({ beta: true }));
      } else fs.rmSync(channelFile, { force: true });
    } catch (e) {
      log(`update channel: ${e.message}`);
      return st;
    }
    beta = on;
    log(`update channel: ${on ? "test versions too" : "full versions only"}`);
    abort.abort();
    // from here a restart or quit must not apply what is about to be dropped
    const s = readStaged();
    const keep = s && !(s.beta && !on) && st.phase === "ready" && st.action === "restart";
    set({ beta: on, ...(keep ? {} : { phase: "idle", available: undefined, availableBeta: undefined, action: undefined, reason: o.plan.reason, error: undefined, message: undefined, progress: undefined }) });
    if (running) await running;
    if (!keep) {
      const left = readStaged(); // the check that just ended may have written it
      if (left && left.beta && !beta) dropStaged(left);
      if (st.phase !== "idle") set({ phase: "idle", available: undefined, availableBeta: undefined, action: undefined, progress: undefined });
    }
    return st;
  }

  let applied = false;
  let starting = null; // the helper start in progress: a quit meanwhile must wait for it too
  /**
   * Start the swap helper; with `relaunch` the app quits once the helper runs on its own (spawnHelper may return a
   * promise for that moment). Returns false when nothing is staged or the helper has already started; while a start
   * is still running, that start's promise (a quit in between waits instead of killing the launcher); else a promise
   * of true.
   */
  function apply({ relaunch }) {
    if (starting) return starting;
    if (applied || st.phase !== "ready" || st.action !== "restart" || o.plan.kind !== "dir") return false;
    applied = true;
    const script = path.join(dir, "apply.ps1");
    fs.writeFileSync(script, "﻿" + P.HELPER_PS1); // BOM: Windows PowerShell 5.1 reads a BOM-less script as ANSI
    const env = P.helperEnv(o.plan, { pid: process.pid, log: path.join(dir, "apply.log"), result: resultFile, relaunch });
    const started = Promise.resolve()
      .then(() => o.spawnHelper(script, env, dir))
      .then(() => log(`update helper started (${relaunch ? "restart" : "on quit"})`), (e) => log(`update helper: ${e && e.message}`));
    starting = started.then(() => {
      starting = null;
      if (relaunch) o.quit();
      return true;
    });
    return starting;
  }

  init();
  return {
    state: () => st,
    check,
    apply,
    setBeta,
    onChange(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

module.exports = { createUpdater };
