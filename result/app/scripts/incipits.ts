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
// Verovio's SVG is ~97 KB for eight measures, mostly ids, classes and white space the app's viewer needs and a picture
// does not. shrink() keeps the shapes only.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { readScoreFile } from "../src/score/mxl.ts";

export const INCIPIT_DIR = "score-library/incipits";
/** width : height a picture has at least, where the piece is long enough: the card is about 7:1 on a wide window */
const ASPECT = 7.5;
const MAX_BARS = 16;
/** part of every picture's key: raise it when the drawing changes, so that a plain run draws all of them again */
const VERSION = 1;

/** The score with only its first n measures per part. */
export function firstBars(xml: string, n: number): string {
  return xml.replace(/(<part\s[^>]*>)([\s\S]*?)(<\/part>)/g, (_, open: string, body: string, close: string) =>
    open + (body.match(/<measure\b[\s\S]*?<\/measure>/g) ?? []).slice(0, n).join("") + close);
}

interface Node { tag: string; at: Record<string, string>; kids: (Node | string)[] }

function parse(svg: string): Node {
  const root: Node = { tag: "", at: {}, kids: [] };
  const stack = [root];
  for (const m of svg.matchAll(/<(\/?)([\w:]+)([^>]*?)(\/?)>|([^<]+)/g)) {
    const top = stack[stack.length - 1];
    if (m[5] !== undefined) {
      if (m[5].trim()) top.kids.push(m[5].trim());
    } else if (m[1]) stack.pop();
    else {
      const at: Record<string, string> = {};
      for (const a of m[3].matchAll(/([\w:-]+)="([^"]*)"/g)) at[a[1]] = a[2];
      const node: Node = { tag: m[2], at, kids: [] };
      top.kids.push(node);
      if (!m[4]) stack.push(node);
    }
  }
  return root;
}

const DROP = new Set(["label", "labelAbbr", "mNum", "placeholder"]);
const BOLD = new Set(["ending", "fing", "reh", "tempo"]);
const ITALIC = new Set(["dir", "dynam"]);

/** Verovio's page as a plain picture, cropped to the staves' width; null when it holds no staff. */
export function shrink(svg: string): { svg: string; width: number; height: number } | null {
  const glyphs = new Map<string, string>(); // Verovio's glyph id -> path
  const names = new Map<string, string>(); // -> the short id used here
  const lines = new Map<string, string[]>(); // stroke width -> straight lines
  const out: string[] = [];
  let left = Infinity;
  let view: Node | null = null;
  const attrs = (a: Record<string, string>, drop: RegExp) =>
    Object.entries(a).filter(([k]) => !drop.test(k)).map(([k, v]) => ` ${k}="${v}"`).join("");
  const text = (n: Node): string =>
    n.kids.map((k) => (typeof k === "string" ? k : text(k) ? `<tspan${attrs(k.at, /^(id|class|data-.*)$/)}>${text(k)}</tspan>` : "")).join("");
  const walk = (n: Node, font: string) => {
    for (const k of n.kids) {
      if (typeof k === "string") continue;
      const cls = (k.at.class ?? "").split(" ");
      if (cls.some((c) => DROP.has(c))) continue;
      const f = cls.some((c) => BOLD.has(c)) ? ' font-weight="bold"' : cls.some((c) => ITALIC.has(c)) ? ' font-style="italic"' : font;
      if (k.tag === "svg" && k.at.class === "definition-scale") view = k;
      if (k.tag === "defs") {
        for (const g of k.kids) if (typeof g !== "string") glyphs.set(g.at.id, (g.kids[0] as Node).at.d);
      } else if (k.tag === "use") {
        const id = (k.at["xlink:href"] ?? k.at.href).slice(1);
        if (!names.has(id)) names.set(id, `g${names.size}`);
        const tr = k.at.transform.replace(/, /g, " ").replace(/scale\(([\d.]+) \1\)/, "scale($1)").replace(/0\./g, ".");
        out.push(`<use href="#${names.get(id)}" transform="${tr}"/>`);
      } else if (k.tag === "path") {
        const straight = /^M(-?\d+) (-?\d+) L(-?\d+) (-?\d+)$/.exec(k.at.d);
        const plain = Object.keys(k.at).every((a) => a === "d" || a === "stroke-width" || a === "id" || a === "class");
        if (straight) left = Math.min(left, Number(straight[1]), Number(straight[3]));
        if (straight && plain) {
          const w = k.at["stroke-width"] ?? "0";
          if (!lines.has(w)) lines.set(w, []);
          const [, x1, y1, x2, y2] = straight;
          lines.get(w)!.push(`M${x1} ${y1}${y1 === y2 ? `H${x2}` : x1 === x2 ? `V${y2}` : `L${x2} ${y2}`}`);
        } else out.push(`<path${attrs(k.at, /^(id|class|data-.*)$/)}/>`);
      } else if (k.tag === "text") {
        const s = text(k);
        // a metronome mark: its note is a music-font letter, and a picture has no music font (it showed an empty box)
        if (s && !s.includes('font-family="Leipzig"')) out.push(`<text${attrs(k.at, /^(id|class|data-.*)$/)}${f}>${s}</text>`);
      } else if (k.tag === "g" || k.tag === "svg") {
        const keep = k.tag === "g" ? attrs(k.at, /^(id|class|data-.*)$/) : "";
        if (keep && !/page-margin/.test(k.at.class ?? "")) out.push(`<g${keep}>`);
        walk(k, f);
        if (keep && !/page-margin/.test(k.at.class ?? "")) out.push("</g>");
      } else if (k.tag !== "desc" && k.tag !== "style") out.push(`<${k.tag}${attrs(k.at, /^(id|class|data-.*)$/)}/>`);
    }
  };
  walk(parse(svg), "");
  if (!view || !lines.size) return null;
  const [, , w, h] = (view as Node).at.viewBox.split(" ").map(Number);
  const margin = 500; // Verovio's page margin in these units (the page-margin group's transform, options below)
  const x = left - 360; // the brace stands left of the staves
  const width = w - margin - x;
  const defs = [...names].map(([id, n]) => `<path id="${n}" transform="scale(1 -1)" d="${(glyphs.get(id) ?? "").replace(/ ([a-zA-Z])/g, "$1").trim()}"/>`).join("");
  const strokes = [...lines].map(([sw, d]) => `<path stroke-width="${sw}" d="${d.join("")}"/>`).join("");
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="${x} ${-margin} ${width} ${h}" width="${Math.round(width / 25)}" height="${Math.round(h / 25)}" stroke="#000" stroke-width="0" font-family="Times,serif"><defs>${defs}</defs>${strokes}${out.join("")}</svg>\n`,
    width, height: h,
  };
}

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
      let pic: ReturnType<typeof shrink> = null;
      for (let bars = 3; bars <= MAX_BARS; bars++) {
        tk.setOptions({ scale: 40, breaks: "none", pageWidth: 60000, pageHeight: 60000, adjustPageWidth: true, adjustPageHeight: true, header: "none", footer: "none", mnumInterval: 0 });
        const next = tk.loadData(firstBars(xml, bars)) ? shrink(tk.renderToSVG(1)) : null;
        if (!next || (pic && next.width === pic.width)) break; // the piece has no more measures
        pic = next;
        if (pic.width / pic.height >= ASPECT) break;
      }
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
