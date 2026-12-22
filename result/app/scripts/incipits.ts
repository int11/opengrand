// The pictures of the score library: one small SVG per piece with its first measures on one line, for the Music tab
// (ui/screens/music.ts): a row shows the left end of it, the 「continue」 card more of it.
//
//   node scripts/incipits.ts          draw the pictures that are missing or whose score changed; delete those without a piece
//   node scripts/incipits.ts --all    draw every picture again (after a change here or a new Verovio)
//   node scripts/incipits.ts --check  only say what a run would do (exit 1 when something is out of date)
//
// Run it after score-library/index.json or a score file changes. The pictures are part of the library folder
// (score-library/incipits/<id>.svg), so scripts/build.mjs ships them with it; index.json is only read.
//
// Why drawn here and not in the app (measured 2026-12-22, 125 pieces, desktop): drawing a piece's opening takes
// 6 ms (longest 25 ms) with the score cut to its first measures, 27 ms (164 ms) uncut, after the 7 MB engine is
// loaded - on the page's own thread, several times that on a tablet. A picture file costs the page no script at all and
// the browser reads it only when its row comes near the screen (<img loading="lazy">).
//
// src/score/incipit.ts makes the picture; the app uses it for imported scores.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { firstLine } from "../src/score/incipit.ts";
import { readScoreFile } from "../src/score/mxl.ts";

export const INCIPIT_DIR = "score-library/incipits";
/** part of every picture's key: raise it when the drawing changes, so that a plain run draws all of them again */
const VERSION = 1;

/** What the picture was made from, kept in its first line: a run skips pictures whose key still holds. */
const keyOf = (score: Uint8Array) => createHash("sha256").update(`${VERSION}:`).update(score).digest("hex").slice(0, 16);
const keyIn = (file: string) => (existsSync(file) ? /<!--(\w+)-->/.exec(readFileSync(file, "utf8").slice(0, 60))?.[1] : undefined);

async function main(): Promise<void> {
  process.chdir(fileURLToPath(new URL("..", import.meta.url)));
  const check = process.argv.includes("--check");
  const all = process.argv.includes("--all");
  const pieces = (JSON.parse(readFileSync("score-library/index.json", "utf8")).pieces as { id: string; file: string }[]);
  mkdirSync(INCIPIT_DIR, { recursive: true });
  const todo = pieces.map((p) => ({ ...p, out: join(INCIPIT_DIR, `${p.id}.svg`), score: new Uint8Array(readFileSync(p.file)) }))
    .filter((p) => all || keyIn(p.out) !== keyOf(p.score));
  const ids = new Set(pieces.map((p) => `${p.id}.svg`));
  const stale = readdirSync(INCIPIT_DIR).filter((f) => !ids.has(f));
  if (check) {
    console.log(`${todo.length} to draw, ${stale.length} to delete`);
    process.exit(todo.length || stale.length ? 1 : 0);
  }
  for (const f of stale) rmSync(join(INCIPIT_DIR, f));
  if (todo.length) {
    const { default: createVerovioModule } = await import("verovio/wasm");
    const { VerovioToolkit } = await import("verovio/esm");
    const tk = new VerovioToolkit(await createVerovioModule());
    // the cut leaves slurs and ties open: Verovio's warnings about them say nothing here
    const warn = console.warn, error = console.error;
    console.warn = console.error = () => {};
    const failed: string[] = [];
    let bytes = 0;
    for (const p of todo) {
      const xml = await readScoreFile(p.score);
      const pic = await firstLine(xml, (cut) => {
        tk.setOptions({ scale: 40, breaks: "none", pageWidth: 60000, pageHeight: 60000, adjustPageWidth: true, adjustPageHeight: true, header: "none", footer: "none", mnumInterval: 0 });
        return tk.loadData(cut) ? tk.renderToSVG(1) : null;
      });
      if (!pic) {
        failed.push(p.id);
        continue;
      }
      const file = pic.svg.replace(/^<svg /, `<!--${keyOf(p.score)}--><svg `);
      bytes += file.length;
      writeFileSync(p.out, file);
    }
    console.warn = warn;
    console.error = error;
    if (todo.length > failed.length) console.log(`${todo.length - failed.length} pictures, ${Math.round(bytes / (todo.length - failed.length) / 102.4) / 10} KB each`);
    if (failed.length) console.log(`no picture (the app shows the row without one): ${failed.join(", ")}`);
  }
  if (stale.length) console.log(`${stale.length} deleted`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
