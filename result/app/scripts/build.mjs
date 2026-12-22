// Bundles the app into dist/: content-hashed ES module + stylesheet, index.html
// pointing at them, and the PWA pieces (manifest, icons, service worker).
import { build } from "esbuild";
import { createHash } from "node:crypto";
import { copyFileSync, cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";

import { APP_SHEETS, sheets } from "./css.ts";
import { THEME, emitPwa } from "./pwa.ts";
import { AUDIO_MODELS } from "../src/import/audiomodels.ts";

const pkg = JSON.parse(readFileSync("package.json", "utf8"));
const DIST = process.env.CA79_DIST || "dist"; // tests build into a temporary folder (tests/pwa.test.ts)

mkdirSync(DIST, { recursive: true });
// drop the previous build's hashed files (and the old unhashed names)
for (const f of readdirSync(DIST)) {
  if (/^(app|styles|score-engine|score-verovio|score-worker|audio-worker|audio-ort)(-[\w]+)?\.(js|mjs|css|wasm)(\.map)?$/.test(f)) rmSync(join(DIST, f));
}

// The score engine is its own file, loaded by the app only when a score is opened (src/score/load.ts); the app names
// it through __SCORE_ENGINE__. Verovio's module (LGPL-3.0, the WebAssembly embedded as a string) is copied as it ships
// and imported by the engine file (re-encoding it through esbuild adds 0.9 MB of escapes). The
// service worker keeps both (sw.js LATER). Verovio's license text and package.json go next to them.
const VEROVIO = "node_modules/verovio/dist/verovio-module.mjs";
const vrvBytes = readFileSync(VEROVIO);
const vrvJs = `score-verovio-${createHash("sha256").update(vrvBytes).digest("hex").slice(0, 8).toUpperCase()}.js`; // .js: module scripts need a JavaScript MIME type and the Android asset loader does not know .mjs
writeFileSync(join(DIST, vrvJs), vrvBytes);
const eng = await build({
  entryPoints: ["src/score/engine.ts"],
  bundle: true,
  format: "esm",
  target: ["es2020", "chrome89"],
  minify: true,
  outdir: DIST,
  entryNames: "score-engine-[hash]",
  metafile: true,
  logLevel: "warning",
  plugins: [{ name: "verovio-module", setup: (b) => b.onResolve({ filter: /^verovio\/wasm$/ }, () => ({ path: `./${vrvJs}`, external: true })) }],
});
const engineJs = basename(Object.keys(eng.metafile.outputs).find((f) => f.endsWith(".js")));
copyFileSync("node_modules/verovio/package.json", join(DIST, "score-engine.verovio-package.json"));
copyFileSync("../../docs/licenses/LGPL-3.0.txt", join(DIST, "score-engine.LICENSE.txt"));
mkdirSync(join(DIST, "score-samples"), { recursive: true });
for (const f of readdirSync("score-samples")) copyFileSync(join("score-samples", f), join(DIST, "score-samples", f));
// the score library (src/score/library.ts): its list and files are fetched when opened, not bundled
rmSync(join(DIST, "score-library"), { recursive: true, force: true });
cpSync("score-library", join(DIST, "score-library"), { recursive: true });
// asked for by its content, so that a list kept by an earlier version (service worker, browser cache) is not taken for it
const catalog = `score-library/index.json?v=${createHash("sha256").update(readFileSync("score-library/index.json")).digest("hex").slice(0, 10)}`;
// what everything in dist/ is licensed under (src/ui/licenses.ts shows these files; the list of parts is docs/NOTICE)
rmSync(join(DIST, "licenses"), { recursive: true, force: true });
cpSync("../../docs/licenses", join(DIST, "licenses"), { recursive: true });
for (const [from, to] of [["LICENSE", "GPL-3.0.txt"], ["LICENSE-EXCEPTION.md", "LICENSE-EXCEPTION.txt"], ["docs/NOTICE", "NOTICE.txt"]]) copyFileSync(join("../..", from), join(DIST, "licenses", to));

// Audio -> notes (src/import/audio.ts): a module worker of its own with ONNX Runtime Web (MIT), whose WebAssembly
// (15 MB) is copied as it ships, and the models (audio-models/). All fetched on use, none precached. The accurate model
// is not in git: a build takes it along when both its files are there, and models.json says which models it has.
const ortBytes = readFileSync("node_modules/onnxruntime-web/dist/ort-wasm-simd-threaded.wasm");
const ortWasm = `audio-ort-${createHash("sha256").update(ortBytes).digest("hex").slice(0, 8).toUpperCase()}.wasm`;
writeFileSync(join(DIST, ortWasm), ortBytes);
const wrk = await build({
  entryPoints: ["src/import/audioworker.ts"],
  bundle: true,
  format: "esm",
  target: ["es2022", "chrome91"], // WebAssembly SIMD
  minify: true,
  outdir: DIST,
  entryNames: "audio-worker-[hash]",
  metafile: true,
  logLevel: "warning",
});
const workerJs = basename(Object.keys(wrk.metafile.outputs).find((f) => f.endsWith(".js")));
rmSync(join(DIST, "audio-models"), { recursive: true, force: true });
mkdirSync(join(DIST, "audio-models"));
const models = Object.values(AUDIO_MODELS).filter((m) => m.files.every((f) => existsSync(join("audio-models", f))));
for (const f of [...readdirSync("audio-models").filter((f) => f.endsWith(".txt")), ...models.flatMap((m) => m.files)]) copyFileSync(join("audio-models", f), join(DIST, "audio-models", f));
writeFileSync(join(DIST, "audio-models", "models.json"), JSON.stringify(models.map((m) => m.id)));

// writing a long recording down as a score, beside the page (src/ui/scoreview/written.ts); fetched on use
const wrt = await build({
  entryPoints: ["src/score/writeworker.ts"],
  bundle: true,
  format: "iife",
  target: ["es2020", "chrome80"],
  minify: true,
  outdir: DIST,
  entryNames: "score-worker-[hash]",
  metafile: true,
  logLevel: "warning",
});
const writeJs = basename(Object.keys(wrt.metafile.outputs).find((f) => f.endsWith(".js")));

const res = await build({
  entryPoints: ["src/main.ts"],
  bundle: true,
  format: "esm",
  target: ["es2020", "chrome80"], // the panel's Android WebView is not current
  minify: true,
  sourcemap: true,
  outdir: DIST,
  entryNames: "app-[hash]",
  metafile: true,
  logLevel: "info",
  define: { __APP_VERSION__: JSON.stringify(pkg.version), __CATALOG_URL__: JSON.stringify(catalog), __SCORE_ENGINE__: JSON.stringify(`./${engineJs}`), __SCORE_WORKER__: JSON.stringify(`./${writeJs}`), __AUDIO_WORKER__: JSON.stringify(`./${workerJs}`), __AUDIO_WASM__: JSON.stringify(`./${ortWasm}`) },
});
const appJs = basename(Object.keys(res.metafile.outputs).find((f) => f.endsWith(".js")));

const css = sheets(APP_SHEETS);
const cssName = `styles-${createHash("sha256").update(css).digest("hex").slice(0, 8).toUpperCase()}.css`;
writeFileSync(join(DIST, cssName), css);

let html = readFileSync("index.html", "utf8");
for (const [from, to] of [['href="styles.css"', `href="${cssName}"`], ['src="app.js"', `src="${appJs}"`], ["__THEME__", THEME]]) {
  if (!html.includes(from)) throw new Error(`index.html: ${from} not found`);
  html = html.replaceAll(from, to);
}
writeFileSync(join(DIST, "index.html"), html);

const pwa = emitPwa(DIST, { version: pkg.version, assets: ["index.html", appJs, cssName], later: [engineJs, vrvJs, writeJs, catalog] });
console.log(`dist: index.html ${appJs} ${cssName} ${engineJs} ${pwa.join(" ")}`);
