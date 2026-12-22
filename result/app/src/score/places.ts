// Where the bars are on a page of Verovio's SVG, read from its text: the view knows them without having the picture in
// the page and without measuring it. A bar is the span of its staff lines (slurs and dynamics reach over the
// neighbours); numbers are CSS px from the page's top left corner.

export interface BarPlace { id: string; x: number; y: number; w: number; h: number }
/** One system: its bars in order, and how high its staves reach (what sticks out of them is known once it is drawn). */
export interface SystemPlace { top: number; bottom: number; bars: BarPlace[] }
export interface Places { width: number; height: number; systems: SystemPlace[] }

/** px a bar's box reaches over and under its staff lines */
const OVER = 8;

const attr = (tag: string, name: string): string => new RegExp(`\\s${name}="([^"]*)"`).exec(tag)?.[1] ?? "";

/** Read the places of one page. A bar without staff lines has an empty box. */
export function places(svg: string): Places {
  const root = /<svg\b[^>]*>/.exec(svg)?.[0] ?? "";
  const width = parseFloat(attr(root, "width")) || 0, height = parseFloat(attr(root, "height")) || 0;
  const inner = /<svg\b[^>]*class="definition-scale"[^>]*>/.exec(svg)?.[0] ?? "";
  const unitsWide = Number(attr(inner, "viewBox").split(/\s+/)[2]);
  const k = unitsWide > 0 && width > 0 ? width / unitsWide : 0;
  const margin = /<g\b[^>]*class="page-margin"[^>]*?transform="translate\((-?[\d.]+)[ ,]+(-?[\d.]+)\)"/.exec(svg);
  const dx = Number(margin?.[1] ?? 0), dy = Number(margin?.[2] ?? 0);

  const systems: SystemPlace[] = [];
  let bar: BarPlace | null = null;
  // systems, bars and staves in the order they are drawn; a staff's lines come right after its tag
  const tag = /<g\b[^>]*class="(system|measure|staff)[ "][^>]*>/g;
  const line = /\s*<path\b[^>]*?\sd="M(-?[\d.]+) (-?[\d.]+) L(-?[\d.]+) (-?[\d.]+)"[^>]*\/>/y;
  for (let m = tag.exec(svg); m; m = tag.exec(svg)) {
    if (m[1] === "system") {
      systems.push({ top: 0, bottom: 0, bars: [] });
      bar = null;
      continue;
    }
    if (m[1] === "measure") {
      if (!systems.length) systems.push({ top: 0, bottom: 0, bars: [] });
      bar = { id: attr(m[0], "id"), x: 0, y: 0, w: 0, h: 0 };
      systems[systems.length - 1].bars.push(bar);
      continue;
    }
    if (!bar || !k) continue;
    line.lastIndex = tag.lastIndex;
    for (let l = line.exec(svg); l; l = line.exec(svg)) {
      const [x1, y1, x2, y2] = l.slice(1).map(Number);
      if (!bar.w) {
        bar.x = (x1 + dx) * k;
        bar.y = (y1 + dy) * k - OVER;
        bar.w = (x2 - x1) * k;
      }
      bar.h = (y2 + dy) * k + OVER - bar.y;
    }
  }
  for (const s of systems) {
    const drawn = s.bars.filter((b) => b.w);
    if (!drawn.length) continue;
    s.top = Math.min(...drawn.map((b) => b.y));
    s.bottom = Math.max(...drawn.map((b) => b.y + b.h));
  }
  return { width, height, systems };
}
