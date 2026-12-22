// PWA: registration guard, emitted manifest / icons, and the service worker's
// caching strategy (run in a vm sandbox with fake caches and fetch).
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import { spawn, spawnSync } from "node:child_process";

import { emitPwa, serviceWorker } from "../scripts/pwa.ts";
import { registerServiceWorker, swAllowed } from "../src/pwa.ts";

test("service worker only on https / localhost, never in the Android shell", () => {
  assert.equal(swAllowed({ protocol: "https:", hostname: "example.org" }, false), true);
  assert.equal(swAllowed({ protocol: "http:", hostname: "localhost" }, false), true);
  assert.equal(swAllowed({ protocol: "http:", hostname: "127.0.0.1" }, false), true);
  assert.equal(swAllowed({ protocol: "http:", hostname: "198.51.100.10" }, false), false);
  assert.equal(swAllowed({ protocol: "file:", hostname: "" }, false), false);
  assert.equal(swAllowed({ protocol: "https:", hostname: "appassets.androidplatform.net" }, true), false);

  const registered: string[] = [];
  const nav = { serviceWorker: { register: (u: string) => (registered.push(u), Promise.resolve()) } } as unknown as Navigator;
  assert.equal(registerServiceWorker(false, { protocol: "http:", hostname: "localhost" }, nav), true);
  assert.equal(registerServiceWorker(true, { protocol: "https:", hostname: "x" }, nav), false);
  assert.equal(registerServiceWorker(false, { protocol: "https:", hostname: "x" }, {} as Navigator), false); // old WebView
  assert.deepEqual(registered, ["sw.js"]);
});

test("build emits an installable manifest, PNG icons and a service worker", () => {
  const dir = mkdtempSync(join(tmpdir(), "pwa-"));
  try {
    const files = emitPwa(dir, { version: "9.9.9", assets: ["index.html", "app-ABC.js", "styles-DEF.css"] });
    assert.deepEqual(files.sort(), ["icon-192.png", "icon-512.png", "icon-maskable-512.png", "manifest.webmanifest", "sw.js"]);
    const m = JSON.parse(readFileSync(join(dir, "manifest.webmanifest"), "utf8"));
    assert.equal(m.display, "standalone");
    assert.equal(m.start_url, "./");
    assert.match(m.theme_color, /^#[0-9a-f]{6}$/);
    assert.ok(m.icons.some((i: { sizes: string }) => i.sizes === "192x192"));
    assert.ok(m.icons.some((i: { sizes: string; purpose: string }) => i.sizes === "512x512" && i.purpose === "maskable"));
    for (const [f, size] of [["icon-192.png", 192], ["icon-512.png", 512], ["icon-maskable-512.png", 512]] as const) {
      const png = readFileSync(join(dir, f));
      assert.deepEqual([...png.subarray(0, 8)], [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
      assert.equal(png.readUInt32BE(16), size);
      assert.equal(png.readUInt32BE(20), size);
    }
    const sw = readFileSync(join(dir, "sw.js"), "utf8");
    assert.ok(!sw.includes("__PRECACHE__") && !sw.includes("__VERSION__"));
    assert.match(sw, /"app-ABC\.js"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---- the service worker itself -------------------------------------------

const SCOPE = "https://pwa.test/app/";

type Res = { ok: boolean; status: number; body: string; clone(): Res };
const res = (body: string, status = 200): Res => ({ ok: status < 300, status, body, clone() { return this; } });

type Req = { url: string; cache?: string };
/** Of Request, what the worker uses. */
class FakeRequest {
  url: string;
  cache: string;
  constructor(url: string, init: { cache?: string } = {}) {
    this.url = url;
    this.cache = init.cache ?? "default";
  }
}

class FakeCache {
  m = new Map<string, string>();
  load: (req: string | Req) => Promise<Res>;
  constructor(load: (req: string | Req) => Promise<Res> = async (u) => res(`net:${typeof u === "string" ? u : u.url}`)) {
    this.load = load;
  }
  async addAll(reqs: (string | Req)[]) {
    for (const q of reqs) {
      const u = typeof q === "string" ? q : q.url;
      const r = await this.load(q);
      if (!r.ok) throw new TypeError(`addAll: ${u} ${r.status}`); // Cache.addAll fails as a whole
      this.m.set(u, r.body);
    }
  }
  async put(req: string | { url: string }, res: { body: string }) {
    this.m.set(typeof req === "string" ? req : req.url, res.body);
  }
  async match(req: string | { url: string }, opt: { ignoreSearch?: boolean } = {}) {
    const u = typeof req === "string" ? req : req.url;
    const k = opt.ignoreSearch ? [...this.m.keys()].find((x) => x.split("?")[0] === u.split("?")[0]) : u;
    const b = k === undefined ? undefined : this.m.get(k);
    return b === undefined ? undefined : { ok: true, body: b, clone() { return this; } };
  }
}

/**
 * Run a service worker source in a sandbox. `net.mode`: "online" (the server answers through
 * `serve`), "offline" (fetch rejects, as with the dev server stopped), "hang" (never answers),
 * "error" (the server answers 404). `http`: what the browser's own cache still holds as fresh - given to every fetch that
 * does not say otherwise.
 */
function loadSw(src: string, serve: (url: string) => Res = (u) => res(`net:${u}`), stores = new Map<string, FakeCache>(), http = new Map<string, string>()) {
  const handlers: Record<string, (e: unknown) => void> = {};
  const net = { online: true, mode: "online" as "online" | "offline" | "hang" | "error", calls: [] as string[], windows: 0 };
  const fakeFetch = (req: Req | string, init: { cache?: string } = {}): Promise<Res> => {
    const url = typeof req === "string" ? req : req.url;
    const how = init.cache ?? (typeof req === "string" ? undefined : req.cache) ?? "default";
    if (how === "default" && http.has(url)) return Promise.resolve(res(http.get(url)!));
    net.calls.push(url);
    const mode = net.online ? net.mode : "offline";
    if (mode === "offline") return Promise.reject(new TypeError("Failed to fetch"));
    if (mode === "hang") return new Promise(() => {});
    if (mode === "error") return Promise.resolve(res("not found", 404));
    return Promise.resolve(serve(url));
  };
  const self = {
    registration: { scope: SCOPE },
    location: { origin: new URL(SCOPE).origin },
    skipWaiting: async () => undefined,
    clients: { claim: async () => undefined, matchAll: async () => Array.from({ length: net.windows }, () => ({})) },
    addEventListener: (t: string, h: (e: unknown) => void) => (handlers[t] = h),
  };
  const caches = {
    open: async (n: string) => (stores.has(n) ? stores.get(n)! : (stores.set(n, new FakeCache(fakeFetch)), stores.get(n)!)),
    keys: async () => [...stores.keys()],
    delete: async (n: string) => stores.delete(n),
  };
  // timers run fast: the page timeout (4 s) is exercised without waiting for it
  const fastTimer = (f: () => void, ms: number) => setTimeout(f, Math.min(ms, 20));
  runInNewContext(src, { self, caches, fetch: fakeFetch, URL, Request: FakeRequest, console: { warn: () => {} }, setTimeout: fastTimer, clearTimeout, Response: { error: () => ({ ok: false, body: "error" }) } });
  const run = async (type: string, extra: object = {}) => {
    const p: Promise<unknown>[] = [];
    let responded: Promise<{ body: string }> | undefined;
    handlers[type]({ ...extra, waitUntil: (x: Promise<unknown>) => p.push(x), respondWith: (x: Promise<{ body: string }>) => (responded = x) });
    await Promise.all(p);
    return responded ? await responded : undefined;
  };
  const get = (path: string, mode = "no-cors") => run("fetch", { request: { method: "GET", url: new URL(path, SCOPE).href, mode } });
  return { stores, net, run, get };
}

test("service worker: precache, network-first page, cache-first assets, old caches dropped", async () => {
  const sw = loadSw(serviceWorker("1.0.0-a", ["./", "index.html", "app-ABC.js"]));
  sw.stores.set("ca79ng-old", new FakeCache());
  sw.stores.set("other-app", new FakeCache());
  await sw.run("install");
  await sw.run("activate");
  assert.deepEqual([...sw.stores.keys()].sort(), ["ca79ng-1.0.0-a", "other-app"]);
  const cache = sw.stores.get("ca79ng-1.0.0-a")!;
  assert.ok(cache.m.has(SCOPE + "app-ABC.js") && cache.m.has(SCOPE + "index.html"));

  // hashed asset: served from the cache without touching the network
  sw.net.calls.length = 0;
  assert.equal((await sw.get("app-ABC.js"))?.body, `net:${SCOPE}app-ABC.js`);
  assert.deepEqual(sw.net.calls, []);

  // page: network first, the fresh copy replaces the cached index.html
  const page = await sw.get("./?sim", "navigate");
  assert.equal(page?.body, `net:${SCOPE}?sim`);
  assert.equal(cache.m.get(SCOPE + "index.html"), `net:${SCOPE}?sim`);

  // offline start: the cached page comes back
  sw.net.online = false;
  assert.equal((await sw.get("index.html", "navigate"))?.body, `net:${SCOPE}?sim`);

  // other origins and non-GET requests are left to the browser
  const r = await sw.run("fetch", { request: { method: "GET", url: "https://cdn.example/x.js", mode: "cors" } });
  assert.equal(r, undefined);
  const post = await sw.run("fetch", { request: { method: "POST", url: SCOPE + "x", mode: "cors" } });
  assert.equal(post, undefined);
});

test("service worker: the page falls back to the last cached copy on a 404 and on a server that does not answer", async () => {
  const sw = loadSw(serviceWorker("1.0.0-b", ["./", "index.html", "app-ABC.js"]));
  await sw.run("install");
  await sw.run("activate");
  const cached = `net:${SCOPE}index.html`;
  sw.net.mode = "error"; // dist being rebuilt, or another server on the port
  assert.equal((await sw.get("./", "navigate"))?.body, cached);
  sw.net.mode = "hang"; // half-open network: the cached page after PAGE_TIMEOUT_MS (shortened here)
  assert.equal((await sw.get("./", "navigate"))?.body, cached);
  sw.net.mode = "online";
  assert.equal((await sw.get("./", "navigate"))?.body, `net:${SCOPE}`);
});

test("service worker: with nothing cached yet, a server error is passed through (not an empty response)", async () => {
  const sw = loadSw(serviceWorker("1.0.0-c", []));
  await sw.run("install");
  sw.net.mode = "error";
  const r = (await sw.get("./", "navigate")) as unknown as Res;
  assert.equal(r.status, 404);
});

test("service worker: a page left open over an update still gets its own files; the old cache goes when the app is next opened alone", async () => {
  const engine = "score-engine-AAAAAAAA.js";
  const old = loadSw(serviceWorker("1.0.0-a", ["index.html"], [engine]));
  await old.run("install");
  await old.run("activate");
  // the next version is installed while the page is open, and its server no longer has the old files
  const now = loadSw(serviceWorker("1.0.0-b", ["index.html"], ["score-engine-BBBBBBBB.js"]), (u) => (u.includes("AAAAAAAA") ? res("gone", 404) : res(`net:${u}`)), old.stores);
  now.net.windows = 1;
  await now.run("install");
  await now.run("activate");
  assert.equal((await now.get(engine))?.body, `net:${SCOPE}${engine}`);
  await now.get("./", "navigate"); // reloaded: the page it replaces is still there
  assert.equal(now.stores.size, 2);
  now.net.windows = 0;
  await now.get("./", "navigate");
  assert.deepEqual([...now.stores.keys()], ["ca79ng-1.0.0-b"]);
});

test("service worker: a missing extra file does not stop the install", async () => {
  const sw = loadSw(serviceWorker("1.0.0-a", ["index.html"], ["score-engine-AAAAAAAA.js"]), (u) => (u.includes("engine") ? res("gone", 404) : res("page")));
  await sw.run("install");
  assert.deepEqual([...sw.stores.get("ca79ng-1.0.0-a")!.m.keys()], [SCOPE + "index.html"]);
});

test("service worker: an answer that cannot be kept (full disk) is still an answer", async () => {
  const sw = loadSw(serviceWorker("1.0.0-a", ["index.html"]));
  await sw.run("install");
  sw.stores.get("ca79ng-1.0.0-a")!.put = async () => { throw new Error("QuotaExceededError"); };
  assert.equal((await sw.get("audio-models/m.onnx"))?.body, `net:${SCOPE}audio-models/m.onnx`);
  assert.equal((await sw.get("./", "navigate"))?.body, `net:${SCOPE}`);
});

test("service worker: an install does not take the last build's page out of the browser's own cache", async () => {
  // two releases within the max-age the server gives (GitHub Pages: 10 minutes)
  const http = new Map([["index.html", "old page"], ["", "old page"], ["score-library/index.json?v=2", "old list"]].map(([k, v]) => [SCOPE + k, v]));
  const sw = loadSw(serviceWorker("1.0.0-b", ["./", "index.html"], ["score-library/index.json?v=2"]), () => res("new"), undefined, http);
  await sw.run("install");
  assert.deepEqual([...sw.stores.get("ca79ng-1.0.0-b")!.m.values()], ["new", "new", "new"]);
  await sw.get("./", "navigate");
  assert.equal(sw.stores.get("ca79ng-1.0.0-b")!.m.get(SCOPE + "index.html"), "new", "opening the app does not put it back either");
});

test("service worker: opened offline after an update, the app still has the list and the scores opened before", async () => {
  const old = loadSw(serviceWorker("1.0.0-a", ["index.html"], ["score-library/index.json?v=1"]));
  await old.run("install");
  await old.run("activate");
  await old.get("score-library/a.mxl");
  const now = loadSw(serviceWorker("1.0.0-b", ["index.html"], ["score-library/index.json?v=2"]), undefined, old.stores);
  now.net.windows = 1; // updated while the app was open
  await now.run("install");
  await now.run("activate");
  now.net.windows = 0;
  for (const mode of ["offline", "error", "hang"] as const) {
    now.net.mode = mode;
    assert.equal((await now.get("./", "navigate"))?.body, `net:${SCOPE}index.html`);
    assert.equal((await now.get("score-library/index.json?v=2"))?.body, `net:${SCOPE}score-library/index.json?v=2`);
    assert.equal(now.stores.size, 2, mode);
  }
  now.net.mode = "offline";
  assert.equal((await now.get("score-library/a.mxl"))?.body, `net:${SCOPE}score-library/a.mxl`);
  now.net.mode = "online";
  await now.get("./", "navigate");
  assert.equal(now.stores.size, 1, "the old files go once the server answered");
});

test("service worker: a new list that could not be fetched offline is answered by the one before", async () => {
  const old = loadSw(serviceWorker("1.0.0-a", ["index.html"], ["score-library/index.json?v=1"]));
  await old.run("install");
  const now = loadSw(serviceWorker("1.0.0-b", ["index.html"], ["score-library/index.json?v=2"]), (u) => (u.includes("v=2") ? res("busy", 503) : res("page")), old.stores);
  await now.run("install");
  now.net.mode = "offline";
  assert.equal((await now.get("score-library/index.json?v=2"))?.body, `net:${SCOPE}score-library/index.json?v=1`);
});

test("a changed file whose name stays the same makes a new version, and that version fetches it again", async () => {
  const dir = mkdtempSync(join(tmpdir(), "pwa-"));
  try {
    const build = (list: string) => {
      writeFileSync(join(dir, "models.json"), list);
      emitPwa(dir, { version: "1.0.0", assets: ["index.html"] });
      return readFileSync(join(dir, "sw.js"), "utf8");
    };
    const a = build("[1]");
    assert.equal(build("[1]"), a);
    const b = build("[1,2]");
    const old = loadSw(a, () => res("[1]"));
    await old.run("install");
    await old.get("models.json");
    const now = loadSw(b, () => res("[1,2]"), old.stores);
    now.net.windows = 1;
    await now.run("install");
    await now.run("activate");
    assert.equal((await now.get("models.json"))?.body, "[1,2]");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("the real build opens offline: every file index.html and the manifest load comes from the precache", () => {
  // npm run build into a temporary folder, then: first visit online (install), dev server stopped, start again
  const dir = mkdtempSync(join(tmpdir(), "pwa-build-"));
  const run = async () => {
    const appRoot = new URL("..", import.meta.url).pathname;
    const b = spawnSync(process.execPath, ["scripts/build.mjs"], { cwd: appRoot, env: { ...process.env, CA79_DIST: dir }, encoding: "utf8" });
    assert.equal(b.status, 0, b.stderr);
    const file = (rel: string) => readFileSync(join(dir, rel), "latin1");
    const serve = (url: string): Res => {
      const rel = url.slice(SCOPE.length).split("?")[0] || "index.html";
      try { return res(file(rel)); } catch { return res("not found", 404); }
    };
    const sw = loadSw(file("sw.js"), serve);
    await sw.run("install");
    await sw.run("activate");

    sw.net.online = false;
    sw.net.calls.length = 0;
    const html = (await sw.get("./", "navigate"))?.body ?? "";
    assert.equal(html, file("index.html"), "the start_url opens the last build's page");
    const refs = [...html.matchAll(/(?:href|src)="([^"]+)"/g)].map((m) => m[1]!).filter((u) => !/^[a-z]+:/i.test(u));
    const manifest = JSON.parse(file("manifest.webmanifest")) as { start_url: string; icons: { src: string }[] };
    assert.equal(manifest.start_url, "./");
    const need = [...new Set([...refs, ...manifest.icons.map((i) => i.src)])];
    assert.ok(need.some((u) => /^app-\w+\.js$/.test(u)) && need.some((u) => /^styles-\w+\.css$/.test(u)), need.join(" "));
    for (const u of need) assert.equal((await sw.get(u))?.body, file(u), `${u} offline`);
    // the list of scores is asked for by its content: a worker of an earlier version has no answer of its own to it
    const list = /score-library\/index\.json\?v=[0-9a-f]{10}/.exec(file(need.find((u) => /^app-/.test(u))!))?.[0];
    assert.ok(list, "the app asks for the list of this build");
    assert.equal((await sw.get(list))?.body, file("score-library/index.json"), "the list offline");
    assert.deepEqual(sw.net.calls, [SCOPE], "only the page tried the network (and fell back)");
  };
  return run().finally(() => rmSync(dir, { recursive: true, force: true }));
});

test("the page runs no script but its own files", () => {
  const html = readFileSync(join(import.meta.dirname, "..", "index.html"), "utf8");
  const rules = new Map(/http-equiv="Content-Security-Policy" content="([^"]+)"/.exec(html)![1]!.split(";").map((r) => { const [k, ...v] = r.trim().split(" "); return [k!, v] as const; }));
  assert.deepEqual(rules.get("script-src")!.filter((v) => !v.includes("eval")), ["'self'"]);
  assert.deepEqual(rules.get("default-src"), ["'self'"]);
  assert.doesNotMatch(html, /<script(?![^>]*src=)|\son\w+=/);
  assert.ok(html.indexOf("Content-Security-Policy") < html.indexOf("<link"), "before anything is loaded");
  assert.deepEqual(rules.get("connect-src"), ["'self'", "data:", "blob:"], "no local ports in what is shipped");
});

test("the development server alone lets the page reach the simulator", async () => {
  const dir = mkdtempSync(join(tmpdir(), "dev-"));
  const app = join(import.meta.dirname, "..");
  const page = readFileSync(join(app, "index.html"), "utf8");
  writeFileSync(join(dir, "index.html"), page);
  const server = spawn(process.execPath, ["scripts/dev-server.ts"], { cwd: app, env: { ...process.env, PORT: "0", CA79_DIST: dir }, stdio: ["ignore", "pipe", "inherit"] });
  try {
    const url = await new Promise<string>((done, fail) => {
      server.on("exit", () => fail(new Error("the server stopped")));
      server.stdout.on("data", (b: Buffer) => { const m = /http:\/\/localhost:\d+/.exec(String(b)); if (m) done(m[0]); });
    });
    for (const path of ["/", "/index.html?sim"]) {
      const html = await (await fetch(url + path)).text();
      assert.match(html, /connect-src 'self' data: blob: ws:\/\/localhost:\* ws:\/\/127\.0\.0\.1:\*;/);
      assert.equal(html.replace(" ws://localhost:* ws://127.0.0.1:*", ""), page, "nothing else changes");
    }
  } finally {
    server.kill();
    rmSync(dir, { recursive: true, force: true });
  }
});
