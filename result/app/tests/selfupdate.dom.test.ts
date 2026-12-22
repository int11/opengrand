// Online self-update, page side (src/features/selfupdate.ts, src/ui/selfupdatebox.ts): which shell has an updater,
// when the page asks it to check (setting, start delay, 24 h, online), and what the Info block / banner show.
import { dom, tick } from "./_dom.ts";
import { beforeEach, test } from "node:test";
import assert from "node:assert/strict";

const U = await import("../src/features/selfupdate.ts");
const { selfUpdateBox, selfUpdateBanner, selfUpdateText } = await import("../src/ui/selfupdatebox.ts");
const { setLang } = await import("../src/i18n.ts");
type State = import("../src/features/selfupdate.ts").SelfUpdateState;

beforeEach(() => localStorage.clear());

/** A fake shell updater: check() resolves to `next` states, records calls. */
function fakeUpdater(initial: State) {
  let st = initial;
  const ls = new Set<(s: State) => void>();
  const calls = { check: 0, apply: 0, open: 0 };
  const u = {
    kind: "desktop" as const,
    state: async () => st,
    check: async () => {
      calls.check++;
    },
    apply: async () => (calls.apply++, true),
    openPage: () => void calls.open++,
    onChange: (cb: (s: State) => void) => (ls.add(cb), () => ls.delete(cb)),
  };
  const push = (s: State) => {
    st = s;
    for (const l of ls) l(s);
  };
  return { u, calls, push };
}

/** Manual clock and timers. */
function clock(start = 1_000_000) {
  let now = start;
  const timers: { at: number; f: () => void; every?: number }[] = [];
  return {
    now: () => now,
    setTimeout: (f: () => void, ms: number) => timers.push({ at: now + ms, f }),
    setInterval: (f: () => void, ms: number) => timers.push({ at: now + ms, f, every: ms }),
    clearTimeout: () => {},
    clearInterval: () => {},
    advance(ms: number) {
      const end = now + ms;
      for (;;) {
        const due = timers.filter((t) => t.at <= end).sort((a, b) => a.at - b.at)[0];
        if (!due) break;
        now = due.at;
        if (due.every) due.at += due.every;
        else timers.splice(timers.indexOf(due), 1);
        due.f();
      }
      now = end;
    },
  };
}

function eventsBox() {
  const ls = new Map<string, Set<() => void>>();
  return {
    addEventListener: (t: string, f: () => void) => (ls.get(t) ?? ls.set(t, new Set()).get(t)!).add(f),
    removeEventListener: (t: string, f: () => void) => ls.get(t)?.delete(f),
    fire: (t: string) => ls.get(t)?.forEach((f) => f()),
  };
}

test("detection: desktop preload, Android phone shell; the panel shell, a browser and old shells have none", () => {
  assert.equal(U.selfUpdater({}), null);
  assert.equal(U.selfUpdater({ ca79Desktop: { shell: "electron", bluetooth: {} } }), null); // 0.2.0 shell
  assert.equal(U.selfUpdater({ ca79Desktop: { shell: "electron", update: { state: async () => null, check: async () => null, apply: async () => false, openPage: async () => true, onChange: () => () => {} } } })?.kind, "desktop");
  const android = (state: string) => ({ ca79ng: { selfUpdateState: () => state, selfUpdateCheck: () => true, selfUpdateApply: () => true } });
  assert.equal(U.selfUpdater(android('{"phase":"idle","current":"1.2.0"}'))?.kind, "android");
  assert.equal(U.selfUpdater(android("")), null); // panel build
  assert.equal(U.selfUpdater({ ca79ng: { checkUpdate: () => "{}" } }), null); // shell before the online update
});

test("schedule: one check shortly after start, then every 24 h, only online and only when on", async () => {
  const c = clock();
  const { u, calls } = fakeUpdater({ phase: "idle", current: "0.2.0" });
  let online = true;
  const hub = U.startSelfUpdate(u, { ...c, online: () => online, events: null });
  await tick(0);
  assert.equal(calls.check, 0, "not at once");
  c.advance(U.START_DELAY_MS);
  assert.equal(calls.check, 1, "start check");
  c.advance(U.CHECK_EVERY_MS - U.START_DELAY_MS); // the hourly tick at 24 h: 20 s short of a day since the check
  assert.equal(calls.check, 1, "not before 24 h");
  c.advance(U.TICK_MS);
  assert.equal(calls.check, 2, "24 h later");
  online = false;
  c.advance(U.CHECK_EVERY_MS);
  assert.equal(calls.check, 2, "offline: no check");
  online = true;
  c.advance(U.TICK_MS);
  assert.equal(calls.check, 3, "back online at the next tick");
  hub.setEnabled(false);
  c.advance(3 * U.CHECK_EVERY_MS);
  assert.equal(calls.check, 3, "off: no check");
  await hub.checkNow();
  assert.equal(calls.check, 4, "「지금 확인」 works while off");
  assert.equal(U.loadAutoUpdatePrefs().enabled, false);
  assert.equal(U.loadAutoUpdatePrefs().lastCheck, c.now());
  hub.stop();
});

test("schedule: default on; a disabled setting survives a restart; automation runs and a ready update never auto-check", async () => {
  assert.equal(U.loadAutoUpdatePrefs().enabled, true);
  const c = clock();
  const a = fakeUpdater({ phase: "idle", noAuto: true });
  const h1 = U.startSelfUpdate(a.u, { ...c, online: () => true, events: null });
  await tick(0);
  c.advance(U.START_DELAY_MS + U.CHECK_EVERY_MS);
  assert.equal(a.calls.check, 0);
  h1.stop();
  const b = fakeUpdater({ phase: "ready", available: "0.3.0", action: "restart" });
  const h2 = U.startSelfUpdate(b.u, { ...c, online: () => true, events: null });
  await tick(0);
  c.advance(U.START_DELAY_MS + U.CHECK_EVERY_MS);
  assert.equal(b.calls.check, 0);
  h2.stop();
});

test("schedule: after an offline failure, the browser's online event checks again", async () => {
  const c = clock();
  const ev = eventsBox();
  const { u, calls, push } = fakeUpdater({ phase: "idle" });
  const hub = U.startSelfUpdate(u, { ...c, online: () => true, events: ev });
  await tick(0);
  c.advance(U.START_DELAY_MS);
  assert.equal(calls.check, 1);
  push({ phase: "error", error: "offline" });
  ev.fire("online");
  assert.equal(calls.check, 2);
  push({ phase: "error", error: "ratelimit" });
  ev.fire("online");
  assert.equal(calls.check, 2, "rate limit waits for the next tick");
  hub.stop();
});

test("status texts: quiet problems read as such, refusals say why", () => {
  assert.match(selfUpdateText({ phase: "error", error: "offline" }), /internet/);
  assert.match(selfUpdateText({ phase: "error", error: "ratelimit" }), /request limit/);
  assert.match(selfUpdateText({ phase: "error", error: "norelease" }), /No release/);
  assert.match(selfUpdateText({ phase: "ready", action: "install", available: "1.2.2", hint: "source" }), /ready to install\. Turn on 「Allow from this source」/, "Android: the install source switch was opened");
  assert.doesNotMatch(selfUpdateText({ phase: "ready", action: "install", available: "1.2.2" }), /Allow from this source/);
  assert.match(selfUpdateText({ phase: "error", error: "signature" }), /signature/);
  assert.match(selfUpdateText({ phase: "error", error: "sha256" }), /checksum/);
  assert.match(selfUpdateText({ phase: "error", error: "http", message: "HTTP 500" }), /HTTP 500/);
  assert.match(selfUpdateText({ phase: "downloading", available: "0.3.0", progress: 42 }), /0\.3\.0.*42%/);
  assert.match(selfUpdateText({ phase: "ready", available: "0.3.0", action: "manual", reason: "portable" }), /portable/);
  assert.match(selfUpdateText({ phase: "uptodate", current: "0.3.0" }), /Up to date/);
});

test("Info block: toggle, 「지금 확인」, and the install / restart button when ready", async () => {
  const c = clock();
  const { u, calls, push } = fakeUpdater({ phase: "uptodate", current: "1.2.0", checkedAt: Date.now() });
  const hub = U.startSelfUpdate(u, { ...c, online: () => true, events: null });
  await tick(0);
  const box = selfUpdateBox(hub);
  dom.window.document.body.append(box);
  assert.match(box.querySelector("#self-update-status")!.textContent!, /Up to date/);
  assert.equal(box.querySelector("#self-update-apply"), null);
  const auto = box.querySelector<HTMLInputElement>("#self-update-auto")!;
  assert.equal(auto.checked, true);
  auto.checked = false;
  auto.dispatchEvent(new dom.window.Event("change"));
  assert.equal(U.loadAutoUpdatePrefs().enabled, false);
  box.querySelector<HTMLButtonElement>("#self-update-check")!.click();
  await tick(0);
  assert.equal(calls.check, 1);
  push({ phase: "downloading", current: "1.2.0", available: "1.3.0", progress: 10 });
  assert.equal(box.querySelector<HTMLButtonElement>("#self-update-check")!.disabled, true);
  push({ phase: "ready", current: "1.2.0", available: "1.3.0", action: "install" });
  const apply = box.querySelector<HTMLButtonElement>("#self-update-apply")!;
  assert.equal(apply.textContent, "Install");
  apply.click();
  await tick(0);
  assert.equal(calls.apply, 1);
  box.remove();
  hub.stop();
});

test("banner: shows when ready, 「나중에」 hides it until a newer version; manual opens the release page", async () => {
  const c = clock();
  const { u, calls, push } = fakeUpdater({ phase: "idle" });
  const hub = U.startSelfUpdate(u, { ...c, online: () => true, events: null });
  await tick(0);
  const { el, redraw } = selfUpdateBanner(hub);
  assert.equal(el.hidden, true);
  push({ phase: "ready", available: "0.3.0", action: "restart" });
  assert.equal(el.hidden, false);
  assert.match(el.textContent!, /0\.3\.0/);
  assert.equal(el.querySelector("#self-update-banner-apply")!.textContent, "Restart to update");
  setLang("ko");
  redraw();
  assert.equal(el.querySelector("#self-update-later")!.textContent, "나중에");
  setLang("en");
  redraw();
  el.querySelector<HTMLButtonElement>("#self-update-later")!.click();
  assert.equal(el.hidden, true);
  push({ phase: "ready", available: "0.3.0", action: "restart" });
  assert.equal(el.hidden, true, "same version stays dismissed");
  push({ phase: "ready", available: "0.4.0", action: "manual", reason: "portable" });
  assert.equal(el.hidden, false);
  el.querySelector<HTMLButtonElement>("#self-update-banner-apply")!.click();
  assert.equal(calls.open, 1);
  assert.equal(calls.apply, 0);
  hub.stop();
});

/** A shell with the test-version switch: keeps it, and reports it in the state. */
function betaShell(initial: State, o: { refuse?: boolean } = {}) {
  const f = fakeUpdater(initial);
  const set: boolean[] = [];
  const u = {
    ...f.u,
    setBeta: async (on: boolean) => {
      set.push(on);
      if (!o.refuse) f.push({ ...(await f.u.state()), beta: on });
    },
  };
  return { ...f, u, set };
}
const boxIn = async (u: import("../src/features/selfupdate.ts").SelfUpdater) => {
  const hub = U.startSelfUpdate(u, { ...clock(), online: () => true, events: null });
  await tick(0);
  const box = selfUpdateBox(hub);
  dom.window.document.body.append(box);
  const q = <T extends HTMLElement>(id: string) => box.querySelector<T>(`#${id}`)!;
  const flip = (on: boolean) => {
    q<HTMLInputElement>("self-update-beta").checked = on;
    q("self-update-beta").dispatchEvent(new dom.window.Event("change"));
  };
  return { hub, box, q, flip, end: () => (box.remove(), hub.stop()) };
};

test("test versions: shown only for a shell that has the switch; off by default", async () => {
  const old = await boxIn(fakeUpdater({ phase: "idle", current: "1.2.0" }).u);
  assert.equal(old.q("self-update-beta"), null);
  old.end();
  const b = await boxIn(betaShell({ phase: "idle", current: "1.2.0", beta: false }).u);
  assert.equal(b.q("self-update-beta-block").hidden, false);
  assert.equal(b.q<HTMLInputElement>("self-update-beta").checked, false);
  assert.equal(b.q("self-update-current").hidden, true);
  b.end();
  // a shell with the method that does not report the switch (panel, half-old): nothing to switch
  const none = await boxIn(betaShell({ phase: "idle" }).u);
  assert.equal(none.q("self-update-beta-block").hidden, true);
  none.end();
  const d = { state: async () => null, check: async () => null, apply: async () => false, openPage: async () => true, onChange: () => () => {} };
  assert.equal(U.selfUpdater({ ca79Desktop: { shell: "electron", update: d } })?.setBeta, undefined);
  const got: boolean[] = [];
  await U.selfUpdater({ ca79Desktop: { shell: "electron", update: { ...d, setBeta: async (on: boolean) => void got.push(on) } } })!.setBeta!(true);
  await U.selfUpdater({ ca79ng: { selfUpdateState: () => "{}", selfUpdateCheck: () => true, selfUpdateApply: () => true, selfUpdateSetBeta: (on: boolean) => (got.push(on), true) } })!.setBeta!(false);
  assert.deepEqual(got, [true, false]);
});

test("test versions: turning on tells first; only the second button turns it on and checks; off acts at once", async () => {
  const s = betaShell({ phase: "uptodate", current: "1.2.0", beta: false });
  const b = await boxIn(s.u);
  const box = b.q<HTMLInputElement>("self-update-beta");
  b.flip(true);
  assert.equal(box.checked, false);
  assert.equal(b.q("self-update-beta-ask").hidden, false);
  assert.match(b.q("self-update-beta-ask").textContent!, /recordings and settings.*until the next full version/);
  assert.deepEqual(s.set, []);
  b.q("self-update-beta-no").click();
  assert.equal(b.q("self-update-beta-ask").hidden, true);
  assert.deepEqual(s.set, []);
  b.flip(true);
  b.q("self-update-beta-yes").click();
  await tick(0);
  assert.deepEqual(s.set, [true]);
  assert.equal(box.checked, true);
  assert.equal(box.disabled, false);
  assert.equal(s.calls.check, 1);
  assert.equal(b.q("self-update-current").textContent, "Installed: 1.2.0");
  s.push({ phase: "ready", current: "1.2.1", currentBeta: true, beta: true, available: "1.2.2", availableBeta: true, action: "install" });
  assert.equal(b.q("self-update-current").textContent, "Installed: 1.2.1 (test version)");
  assert.match(b.q("self-update-status").textContent!, /1\.2\.2 \(test version\)/);
  b.flip(false);
  await tick(0);
  assert.deepEqual(s.set, [true, false]);
  assert.equal(b.q("self-update-current").hidden, false, "still a test version: said also when off");
  b.end();
});

test("test versions: no check when automatic checks are off; a shell that cannot store it says so", async () => {
  U.startSelfUpdate(fakeUpdater({ phase: "idle" }).u, { ...clock(), online: () => true, events: null }).setEnabled(false);
  const s = betaShell({ phase: "idle", beta: false });
  const b = await boxIn(s.u);
  assert.equal(await b.hub.setBeta(true), true);
  assert.equal(s.calls.check, 0);
  b.end();
  const r = await boxIn(betaShell({ phase: "idle", beta: false }, { refuse: true }).u);
  r.flip(true);
  r.q("self-update-beta-yes").click();
  await tick(0);
  assert.equal(r.q<HTMLInputElement>("self-update-beta").checked, false);
  assert.equal(r.q("self-update-beta-error").hidden, false);
  r.end();
});
