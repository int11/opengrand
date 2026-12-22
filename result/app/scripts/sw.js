// OpenGrand service worker (template: scripts/pwa.ts fills in VERSION, PRECACHE and LATER).
//   - index.html / navigations: network first, cached copy when offline
//   - everything else of this origin: cache first. A file with its content hash in the name is taken from any version's
//     cache; one without (score library, models, icons) only from this version's, whose name changes with those files
//   - a page that was open before an update goes on working: it is not reloaded, and the caches its files are in stay
//     until the app is opened with no other window of it open
// Not registered in the Android shell (assets are local there) nor on plain http
// other than localhost (src/pwa.ts).
const VERSION = "__VERSION__";
const PRECACHE = __PRECACHE__;
// loaded by the page only when needed: kept at once, or a page left open over an update would ask a server that no longer
// has them. The app also works without.
const LATER = __LATER__;
const KEEP_OLD = 3;
const PREFIX = "ca79ng-";
const CACHE = PREFIX + VERSION;
const scopeUrl = (p) => new URL(p, self.registration.scope).href;

self.addEventListener("install", (e) => {
  e.waitUntil(
    caches
      .open(CACHE)
      .then((c) =>
        c.addAll(PRECACHE.map(scopeUrl)).then(() =>
          Promise.all(LATER.map(scopeUrl).map(async (u) => {
            try {
              const res = (await fromAny(u)) || (await fetch(u));
              if (res.ok) await c.put(u, res);
            } catch {
              // fetched when it is asked for
            }
          })),
        ),
      )
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener("activate", (e) => {
  e.waitUntil(tidy(KEEP_OLD).then(() => self.clients.claim()));
});

/** The caches of earlier versions, oldest first. */
const oldCaches = async () => (await caches.keys()).filter((k) => k.startsWith(PREFIX) && k !== CACHE);

/** Delete the caches of earlier versions; while a window is open, all but the last `keep`. */
async function tidy(keep) {
  const open = (await self.clients.matchAll({ type: "window", includeUncontrolled: true })).length > 0;
  const old = await oldCaches();
  await Promise.all(old.slice(0, open ? Math.max(0, old.length - keep) : old.length).map((k) => caches.delete(k)));
}

/** From this version's cache, else the newest earlier one that has it. */
async function fromAny(req) {
  for (const k of [CACHE, ...(await oldCaches()).reverse()]) {
    const hit = await (await caches.open(k)).match(req);
    if (hit) return hit;
  }
  return undefined;
}

/** Keep a copy; a full disk must not cost the answer itself. */
async function keepCopy(cache, key, res) {
  try {
    await cache.put(key, res);
  } catch (err) {
    console.warn("[sw] not kept:", err);
  }
}

function isPage(req, url) {
  return req.mode === "navigate" || url.href === scopeUrl("./") || url.href === scopeUrl("index.html");
}

// The installed app must open with the last build when the server is gone (dev server stopped:
// fetch rejects), answers with an error (404 / 5xx: dist being rebuilt, another server on the port)
// or does not answer (half-open network): then the cached page, if there is one.
const PAGE_TIMEOUT_MS = 4000;

async function networkFirst(req) {
  const cache = await caches.open(CACHE);
  const key = scopeUrl("index.html");
  const cached = await cache.match(key);
  let timer;
  const net = fetch(req).then(async (res) => {
    if (res.ok) await keepCopy(cache, key, res.clone());
    return res;
  });
  const late = cached ? new Promise((resolve) => (timer = setTimeout(() => resolve(null), PAGE_TIMEOUT_MS))) : null;
  try {
    const res = await (late ? Promise.race([net, late]) : net);
    if (res && (res.ok || !cached)) return res;
    return cached;
  } catch {
    return cached || Response.error();
  } finally {
    clearTimeout(timer);
    net.catch(() => {}); // a late failure after the timeout is not an unhandled rejection
  }
}

const HASHED = /-[A-Z0-9]{8}\.(js|css|wasm)$/;

async function cacheFirst(req) {
  const path = new URL(req.url).pathname;
  const hashed = HASHED.test(path);
  const cache = await caches.open(CACHE);
  const hit = await (hashed ? fromAny(req) : cache.match(req));
  if (hit) return hit;
  let res;
  try {
    // a file that keeps its name: ask the server, not the browser's own cache
    res = await (hashed ? fetch(req) : fetch(req, { cache: "no-cache" }));
  } catch (err) {
    const old = hashed ? undefined : await fromAny(req);
    if (old) return old;
    throw err;
  }
  if (res.ok && !path.endsWith(".map")) await keepCopy(cache, req, res.clone());
  return res;
}

self.addEventListener("fetch", (e) => {
  const req = e.request;
  if (req.method !== "GET") return;
  const url = new URL(req.url);
  if (url.origin !== self.location.origin) return;
  // strip ?sim / ?tab=… for the page key; the app reads them from location itself
  const page = isPage(req, new URL(url.pathname, url.origin));
  e.respondWith(page ? networkFirst(req) : cacheFirst(req));
  if (page && req.mode === "navigate") e.waitUntil(tidy(Infinity).catch(() => {}));
});
