// node --test scripts/test_release_channel.mjs
import assert from "node:assert/strict";
import { test } from "node:test";
import { apkBeta, asarPackage, defaultTag, ghChannelArgs, readPublished, tagProblem, versionProblems } from "./release_channel.mjs";

const now = (beta, v, code, tag = "new") => ({ tag, beta, android: { version: v, versionCode: code }, desktop: { version: v } });
const rel = (tag, beta, v, code) => ({ tag, beta, android: { version: v, versionCode: code }, desktop: { version: v } });
const pub = (...releases) => ({ tags: releases.map((r) => r.tag), releases });

test("the tag says which kind it is", () => {
  assert.equal(defaultTag("20270102", false), "r20270102");
  assert.equal(defaultTag("20270102", true), "r20270102-beta");
  for (const beta of [false, true]) assert.equal(tagProblem(defaultTag("20270102", beta), beta), null);
  assert.match(tagProblem("r20270102", true), /does not say beta/);
  assert.match(tagProblem("v1-BETA2", false), /add --beta/);
  assert.match(tagProblem("a b", false), /bad tag/);
});

test("the gh arguments", () => {
  assert.deepEqual(ghChannelArgs(true), ["--prerelease", "--latest=false"]);
  assert.deepEqual(ghChannelArgs(false), ["--latest"]);
});

test("a test release must be above everything published", () => {
  const p = pub(rel("full", false, "0.3.3", 16), rel("t1", true, "0.3.4", 17));
  assert.deepEqual(versionProblems(now(true, "0.3.5", 18), p), []);
  assert.equal(versionProblems(now(true, "0.3.4", 17), p).length, 3);
  assert.equal(versionProblems(now(true, "0.3.3", 16), pub(rel("full", false, "0.3.3", 16))).length, 3);
  assert.deepEqual(versionProblems(now(true, "0.3.10", 18), pub(rel("t", true, "0.3.9", 17))), []);
});

test("a full release must be above every test release", () => {
  const p = pub(rel("full", false, "0.3.3", 16), rel("t2", true, "0.3.5", 18), rel("t1", true, "0.3.4", 17));
  assert.deepEqual(versionProblems(now(false, "0.4.0", 19), p), []);
  assert.match(versionProblems(now(false, "0.4.0", 18), p).join(), /versionCode 18 is not above 18 of the test release t2/);
  assert.equal(versionProblems(now(false, "0.3.5", 19), p).length, 2);
  // an app that did not change may keep its version from one full release to the next
  assert.deepEqual(versionProblems(now(false, "0.3.3", 16), pub(rel("full", false, "0.3.3", 16))), []);
  assert.equal(versionProblems(now(false, "0.3.2", 15), pub(rel("full", false, "0.3.3", 16))).length, 3);
});

test("a tag is not used twice", () => {
  assert.match(versionProblems(now(false, "9", 99, "full"), pub(rel("full", false, "1", 1))).join(), /already used/);
});

const manifest = (v, versionCode, extra = {}) => {
  const f = (name) => ({ file: name, sha256: "a".repeat(64), size: 5, version: v });
  return JSON.stringify({ schema: 1, ...extra, android: { ...f("a.apk"), versionCode }, desktop: f("d.zip") });
};
const ghRel = (tag, prerelease, assets = ["update.json"]) => ({
  tag_name: tag, prerelease, draft: false, assets: assets.map((name) => ({ name, browser_download_url: `https://example.invalid/${tag}/${name}`, size: 1 })),
});
const fake = (pages, files) => async (url) => {
  const page = /[?&]page=(\d+)/.exec(url);
  const body = page ? JSON.stringify(pages[page[1] - 1] ?? []) : files[url];
  return { status: body === undefined ? 404 : 200, text: async () => body };
};

test("the published releases: every page, both marks, releases without update.json only by tag", async () => {
  const filler = Array.from({ length: 99 }, (_, i) => ghRel(`old${i}`, false, []));
  const got = await readPublished(fake([[ghRel("pre", true), ...filler], [ghRel("chan", false), ghRel("full", false)]], {
    "https://example.invalid/pre/update.json": manifest("0.3.4", 17),
    "https://example.invalid/chan/update.json": manifest("0.3.5", 18, { channel: "beta" }),
    "https://example.invalid/full/update.json": manifest("0.3.3", 16),
  }));
  assert.equal(got.tags.length, 102);
  assert.deepEqual(got.releases.map((r) => [r.tag, r.beta, r.android.versionCode]), [["pre", true, 17], ["chan", true, 18], ["full", false, 16]]);
});

test("the published releases: unreadable means an error, not an empty list", async () => {
  await assert.rejects(readPublished(async () => ({ status: 403, text: async () => "" })), /HTTP 403/);
  await assert.rejects(readPublished(async () => { throw new Error("offline"); }), /offline/);
  await assert.rejects(readPublished(fake([[ghRel("full", false)]], {})), /HTTP 404/);
});

test("the mark in the APK manifest", () => {
  const tree = (v) => `    E: meta-data (line=9)
        A: http://schemas.android.com/apk/res/android:name(0x01010003)="opengrand.beta" (Raw: "opengrand.beta")
        A: http://schemas.android.com/apk/res/android:value(0x01010024)=${v}
`;
  assert.equal(apkBeta(tree("true")), true);
  assert.equal(apkBeta(tree("false")), false);
  assert.equal(apkBeta("E: manifest"), null);
});

test("package.json of an asar archive", () => {
  const pkg = Buffer.from('{"opengrandChannel":"beta"}');
  const json = Buffer.from(JSON.stringify({ files: { "x": { offset: "0", size: 3 }, "package.json": { offset: "3", size: pkg.length } } }));
  const pad = (4 - (json.length % 4)) % 4;
  const head = Buffer.alloc(16);
  head.writeUInt32LE(4, 0);
  head.writeUInt32LE(8 + json.length + pad, 4);
  head.writeUInt32LE(4 + json.length + pad, 8);
  head.writeUInt32LE(json.length, 12);
  assert.equal(asarPackage(Buffer.concat([head, json, Buffer.alloc(pad), Buffer.from("abc"), pkg])).opengrandChannel, "beta");
});
