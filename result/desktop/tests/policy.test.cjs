// Unit tests for the desktop shell's pure decisions (no Electron needed): node --test
"use strict";

const test = require("node:test");
const assert = require("node:assert/strict");
const path = require("node:path");
const fs = require("node:fs");
const p = require("../src/policy.cjs");
const updates = require("../src/updatepolicy.cjs");

test("remote debugging and automation are off by default", () => {
  const o = p.parseOptions([], {});
  assert.equal(o.cdpPort, null);
  assert.equal(o.automation, false);
  assert.equal(o.btPattern, "CA79|KAWAI");
  assert.equal(o.query, "");
});

test("flags and env turn them on", () => {
  assert.equal(p.parseOptions(["--cdp"], {}).cdpPort, "9222");
  assert.equal(p.parseOptions(["--cdp=9333"], {}).cdpPort, "9333");
  assert.equal(p.parseOptions([], { CA79_CDP_PORT: "9444" }).cdpPort, "9444");
  assert.equal(p.parseOptions(["--automation"], {}).automation, true);
  assert.equal(p.parseOptions([], { CA79_AUTOMATION: "1" }).automation, true);
  assert.equal(p.parseOptions([], { CA79_AUTOMATION: "0" }).automation, false);
  assert.equal(p.parseOptions([], { PW_BT_DEVICE: "Piano" }).btPattern, "Piano");
  assert.equal(p.parseOptions(["--query=?log&tab=info"], {}).query, "log&tab=info");
  assert.throws(() => p.parseOptions(["--cdp=abc"], {}));
});

test("permissions: only the app origin, only the listed ones", () => {
  for (const perm of ["midi", "midiSysex", "screen-wake-lock", "persistent-storage"]) assert.ok(p.permissionAllowed(perm, "app://ca79ng/index.html"), perm);
  assert.ok(!p.permissionAllowed("geolocation", "app://ca79ng/"));
  assert.ok(!p.permissionAllowed("media", "app://ca79ng/"));
  assert.ok(!p.permissionAllowed("midiSysex", "https://example.com/"));
  assert.ok(!p.permissionAllowed("midiSysex", "app://other/"));
  assert.ok(!p.permissionAllowed("midiSysex", "file:///C:/x.html"));
  assert.ok(!p.permissionAllowed("midiSysex", ""));
  for (const perm of ["usb", "hid", "serial", "openExternal"]) assert.ok(!p.permissionAllowed(perm, "app://ca79ng/index.html"), perm);
});

test("the browser is opened only at the pages the app links to", () => {
  for (const url of ["https://github.com/Audiveris/audiveris/releases", updates.RELEASES_PAGE, `https://github.com/${updates.REPO}/releases/tag/v0.3.0`]) assert.ok(p.externalAllowed(url), url);
  for (const url of [
    "https://evil.example/?d=secret",
    "http://github.com/int11/opengrand/releases",
    "https://github.com.evil.example/int11/opengrand/releases",
    "https://github.com@evil.example/int11/opengrand/releases",
    "https://x@github.com/int11/opengrand/releases",
    "https://github.com:8443/int11/opengrand/releases",
    "https://github.com/int11/opengrand/releases/../../../evil/repo",
    "https://github.com/int11/opengrand/releases/%2e%2e/%2e%2e/%2e%2e/evil",
    "https://github.com/int11/opengrand/releases/..%2f..%2fissues",
    "https://github.com/int11/opengrand/releasesx",
    "https://github.com/int11/opengrand/issues/new?body=secret",
    "https://github.com/int11/opengrand/releases?d=secret",
    "https://github.com/int11/opengrand/releases#secret",
    "https://github.com/evil/repo/releases",
    "file:///C:/Windows/System32/calc.exe",
    "ms-settings:",
    "",
    undefined,
  ]) assert.ok(!p.externalAllowed(url), String(url));
});

test("every web address the app links to is one the browser may be opened at", () => {
  const src = path.join(__dirname, "../../app/src");
  const links = fs.readdirSync(src, { recursive: true }).filter((f) => /\.ts$/.test(f)).flatMap((f) => [...fs.readFileSync(path.join(src, f), "utf8").matchAll(/"(https:\/\/[^"\s]+)"/g)].map((m) => m[1]));
  assert.ok(links.length);
  for (const url of links) assert.ok(p.externalAllowed(url), url);
});

test("app:// requests stay inside the app folder", () => {
  const root = path.resolve("/srv/dist");
  assert.equal(p.resolveAppFile(root, "app://ca79ng/"), path.join(root, "index.html"));
  assert.equal(p.resolveAppFile(root, "app://ca79ng/index.html?log"), path.join(root, "index.html"));
  assert.equal(p.resolveAppFile(root, "app://ca79ng/app-X.js"), path.join(root, "app-X.js"));
  assert.equal(p.resolveAppFile(root, "app://ca79ng/a%20b.png"), path.join(root, "a b.png"));
  assert.equal(p.resolveAppFile(root, "app://ca79ng/%2e%2e/secret"), path.join(root, "secret")); // URL parser folds it
  assert.equal(p.resolveAppFile(root, "app://ca79ng/..%2fsecret"), null);
  assert.equal(p.resolveAppFile(root, "app://other/index.html"), null);
  assert.equal(p.resolveAppFile(root, "https://ca79ng/index.html"), null);
  assert.equal(p.mimeType("x/app-1.js"), "text/javascript; charset=utf-8");
  assert.equal(p.mimeType("manifest.webmanifest"), "application/manifest+json");
  const page = p.headersFor("dist/index.html");
  assert.equal(page["content-security-policy"], "script-src 'self' 'wasm-unsafe-eval'", "no inline script, no eval");
  assert.equal(p.headersFor("dist/app-1.js")["content-type"], "text/javascript; charset=utf-8");
});

test("automation picks only a matching name, never an arbitrary device", () => {
  const devs = [
    { deviceId: "a", deviceName: "" },
    { deviceId: "b", deviceName: "Headphones" },
    { deviceId: "c", deviceName: "KAWAI CA79 MIDI" },
  ];
  assert.equal(p.autoPick(devs, "CA79|KAWAI"), "c");
  assert.equal(p.autoPick(devs.slice(0, 2), "CA79|KAWAI"), null);
  assert.equal(p.autoPick([], "CA79|KAWAI"), null);
  assert.equal(p.autoPick(devs, "head"), "b");
  assert.deepEqual(p.sortDevices(devs).map((d) => d.deviceId), ["c", "b", "a"]);
});

test("reconnect picks only the remembered device id; the remembered device survives a restart as json", () => {
  const rem = p.lastBluetoothOf("BB:02", [{ deviceId: "AA:01", deviceName: "Headphones" }, { deviceId: "BB:02", deviceName: "KAWAI CA79" }]);
  assert.deepEqual(rem, { deviceId: "BB:02", deviceName: "KAWAI CA79" });
  assert.equal(p.lastBluetoothOf("", []), null, "a cancel stores nothing");
  assert.deepEqual(p.parseLastBluetooth(JSON.stringify(rem)), rem);
  assert.equal(p.parseLastBluetooth("{"), null);
  assert.equal(p.parseLastBluetooth(JSON.stringify({ deviceName: "CA79" })), null);
  // same name, another id (a second CA79, a re-paired module): not picked
  assert.equal(p.reconnectPick([{ deviceId: "CC:03", deviceName: "KAWAI CA79" }], rem), null);
  assert.equal(p.reconnectPick([{ deviceId: "AA:01", deviceName: "Headphones" }, { deviceId: "BB:02", deviceName: "" }], rem), "BB:02");
  assert.equal(p.reconnectPick([], rem), null);
  assert.equal(p.reconnectPick([{ deviceId: "BB:02", deviceName: "x" }], null), null);
});

test("the app window is never throttled while minimized (field 2026-11-03: OTA ~7 min instead of ~83 s)", () => {
  const w = p.appWebPreferences("/x/preload.cjs");
  assert.equal(w.backgroundThrottling, false);
  assert.deepEqual([w.contextIsolation, w.sandbox, w.nodeIntegration, w.preload], [true, true, false, "/x/preload.cjs"]);
  for (const sw of ["disable-background-timer-throttling", "disable-renderer-backgrounding", "disable-backgrounding-occluded-windows"]) assert.ok(p.NO_THROTTLE_SWITCHES.includes(sw), sw);
});

test("a Bluetooth request goes to the app's own dialog when the page listens; the chooser window only for an old app build", () => {
  const r = (o) => p.bluetoothRoute({ armed: false, automation: false, cancelNext: false, listening: false, ...o });
  assert.equal(r({}), "window", "nobody listens (app build without the in-app list)");
  assert.equal(r({ listening: true }), "inapp");
  assert.equal(r({ listening: true, automation: true }), "auto", "automation still picks by name");
  assert.equal(r({ listening: true, armed: true, automation: true, cancelNext: true }), "reconnect", "the app's armed reconnect first");
  assert.equal(r({ cancelNext: true }), "cancel", "given up before a device showed");
  assert.equal(r({ cancelNext: true, listening: true }), "cancel");
});

test("in-app choice: only \"\" (cancel) or an id from the list that was sent", () => {
  const devs = [{ deviceId: "AA:01", deviceName: "Headphones" }, { deviceId: "BB:02", deviceName: "KAWAI CA79" }];
  assert.equal(p.inAppChoice("BB:02", devs), "BB:02");
  assert.equal(p.inAppChoice("", devs), "");
  assert.equal(p.inAppChoice("CC:03", devs), null, "an id the shell never offered");
  assert.equal(p.inAppChoice("BB:02", []), null);
  assert.equal(p.inAppChoice("BB:02", undefined), null);
  assert.equal(p.inAppChoice(undefined, devs), null);
  assert.equal(p.inAppChoice({ deviceId: "BB:02" }, devs), null);
  // what the page gets: piano-like names first, id + name only
  const sent = p.inAppDevices([{ deviceId: "AA:01", deviceName: "Headphones", extra: 1 }, { deviceId: "CC:03" }, null, { deviceId: "", deviceName: "x" }, { deviceId: "BB:02", deviceName: "KAWAI CA79" }]);
  assert.deepEqual(sent, [{ deviceId: "BB:02", deviceName: "KAWAI CA79" }, { deviceId: "AA:01", deviceName: "Headphones" }, { deviceId: "CC:03", deviceName: "" }]);
  assert.deepEqual(p.inAppDevices(undefined), []);
});
