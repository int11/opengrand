// The picture of a score's first bars on one line: small, with the shapes only. scripts/incipits.ts draws the library's
// beforehand, ui/importpictures.ts one for each imported score. Verovio's SVG is ~97 KB for eight measures, mostly ids,
// classes and white space the score view needs and a picture does not.
// What comes out is shown in an <img>: nothing in it can run or be fetched there.

/** width : height a picture has at least, where the piece is long enough: the card is about 7:1 on a wide window */
const ASPECT = 7.5;
export const MAX_BARS = 16;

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
export function shrink(svg: string): Picture | null {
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

export interface Picture { svg: string; width: number; height: number }

/** The first bars of `xml`, as many as make a wide enough strip; null when there is nothing to show. `draw` engraves a
 *  score on one line, without header and footer, the page as large as what is on it (LayoutOptions.strip). */
export async function firstLine(xml: string, draw: (xml: string) => string | null | undefined | Promise<string | null | undefined>): Promise<Picture | null> {
  let pic: Picture | null = null;
  for (let bars = 3; bars <= MAX_BARS; bars++) {
    const svg = await draw(firstBars(xml, bars));
    const next = svg ? shrink(svg) : null;
    if (!next || (pic && next.width === pic.width)) break; // the piece has no more measures
    pic = next;
    if (pic.width / pic.height >= ASPECT) break;
  }
  return pic;
}
