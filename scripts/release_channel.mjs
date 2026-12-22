// Full and test (beta) releases, the parts of scripts/release_build.mjs that decide and check which one is being made.
// Tests: node --test scripts/test_release_channel.mjs
//
// Versions stay plain numbers. Every release, test or full, takes the next number and never one that was published
// before, so "newer" is one comparison for every copy of the app:
//   test 1.2.3 (17) -> test 1.2.4 (18) -> full 1.3.0 (19)
// A full release is built again, not a test release with its mark taken off: the builds carry the mark
// (Android: manifest meta-data opengrand.beta; desktop: "opengrandChannel" in app.asar's package.json).
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";

const require = createRequire(import.meta.url);
const SRC = join(dirname(fileURLToPath(import.meta.url)), "../result/desktop/src");
const P = require(join(SRC, "updatepolicy.cjs"));
const { listZip, entryData } = require(join(SRC, "unzip.cjs"));

export const defaultTag = (day, beta) => `r${day}${beta ? "-beta" : ""}`;

/** What is wrong with the tag, or null: a test release says so in its tag, a full one must not. */
export function tagProblem(tag, beta) {
  if (!/^[A-Za-z0-9._-]+$/.test(tag)) return `bad tag ${tag}`;
  if (beta !== /beta/i.test(tag)) return beta ? `--beta, but the tag ${tag} does not say beta` : `the tag ${tag} says beta: add --beta, or use another tag`;
  return null;
}

/**
 * The published releases with an update.json: [{ tag, beta, android?, desktop? }], and every tag in `tags`. Reads
 * api.github.com without an account; throws when anything cannot be read (a release left out could hide a clash).
 */
export async function readPublished(fetch) {
  const get = async (url) => {
    const r = await fetch(url, { headers: { "user-agent": "OpenGrand-release-build" } });
    if (r.status !== 200) throw new Error(`${url}: HTTP ${r.status}`);
    return r.text();
  };
  const list = [];
  for (let page = 1; ; page++) {
    const part = JSON.parse(await get(`https://api.github.com/repos/${P.REPO}/releases?per_page=100&page=${page}`));
    list.push(...part);
    if (part.length < 100) break;
  }
  const releases = [];
  for (const r of P.releaseList(list)) {
    const m = P.verifyManifest(await get(r.assets.get(P.MANIFEST_NAME).url));
    releases.push({ tag: r.tag, beta: m.beta || r.prerelease, android: m.android, desktop: m.desktop });
  }
  return { tags: list.map((r) => r.tag_name), releases };
}

/**
 * What stops this release: [text]. A test version must be above everything published; a full one above every published
 * test version (whose users would not get it otherwise) and not below a published full one.
 *   now: { tag, beta, android: { version, versionCode }, desktop: { version } }
 */
export function versionProblems(now, { tags, releases }) {
  const bad = [];
  if (tags.includes(now.tag)) bad.push(`the tag ${now.tag} is already used by a release`);
  const cmp = {
    "Android versionCode": (r) => r.android && [now.android.versionCode - r.android.versionCode, now.android.versionCode, r.android.versionCode],
    "Android version": (r) => r.android && [P.compareVersions(now.android.version, r.android.version), now.android.version, r.android.version],
    "desktop version": (r) => r.desktop && [P.compareVersions(now.desktop.version, r.desktop.version), now.desktop.version, r.desktop.version],
  };
  for (const [what, f] of Object.entries(cmp)) {
    for (const r of releases) {
      const c = f(r);
      if (!c) continue;
      const strict = now.beta || r.beta;
      if (c[0] < 0 || (strict && c[0] === 0)) bad.push(`${what} ${c[1]} is not above ${c[2]} of ${r.beta ? "the test release" : "the release"} ${r.tag}`);
    }
  }
  return bad;
}

/** Whether the APK is marked as a test version, from `aapt2 dump xmltree --file AndroidManifest.xml`; null: no mark. */
export function apkBeta(xmltree) {
  const m = /="opengrand\.beta"[^\n]*\n\s*A: \S*:value\(0x01010024\)=(true|false)/.exec(xmltree);
  return m ? m[1] === "true" : null;
}

/** package.json inside an Electron asar archive. */
export function asarPackage(buf) {
  const size = buf.readUInt32LE(4);
  const header = JSON.parse(buf.toString("utf8", 16, 16 + buf.readUInt32LE(12)));
  const f = header.files["package.json"];
  const at = 8 + size + Number(f.offset);
  return JSON.parse(buf.toString("utf8", at, at + f.size));
}

/** Whether the desktop zip is marked as a test version. */
export async function zipBeta(file) {
  const zip = readFileSync(file);
  const e = listZip(zip).find((x) => x.name === "resources/app.asar");
  if (!e) throw new Error("no resources/app.asar in the zip");
  return asarPackage(await entryData(zip, e)).opengrandChannel === "beta";
}

/** Arguments of `gh release create` that keep the two kinds apart. */
export const ghChannelArgs = (beta) => (beta ? ["--prerelease", "--latest=false"] : ["--latest"]);
