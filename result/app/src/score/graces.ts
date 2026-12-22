// Grace notes as they are played. The engraver gives a grace note without a stroke half of the note it leans on (two
// beats before a whole note), and only a moment to one with a stroke. Most files write no stroke and mean an ornament,
// and the hand that has the ornament would fall behind the other one. So every grace note is loaded as one with a
// stroke, and the strokes that the file does not have are taken out of the drawing again.

/** `xml` with every grace note short, and the ids of the notes whose stroke is not the file's. */
export function shortGraces(xml: string): { xml: string; plain: Set<string> } {
  const plain = new Set<string>();
  if (!xml.includes("<grace")) return { xml, plain };
  let n = 0;
  const out = xml.replace(/<note\b([^>]*)>(\s*)<grace\b([^>]*?)(\/?)>/g, (m, note: string, gap: string, grace: string, end: string) => {
    if (/\bslash\s*=\s*["']yes["']/.test(grace)) return m;
    let id = /\sid\s*=\s*["']([^"']+)["']/.exec(note)?.[1];
    if (!id) note += ` id="${id = `plain-grace-${++n}`}"`;
    plain.add(id);
    return `<note${note}>${gap}<grace${grace.replace(/\s*\bslash\s*=\s*["'][^"']*["']/, "")} slash="yes"${end}>`;
  });
  return { xml: out, plain };
}

/** A page's SVG without the strokes of the grace notes in `plain`: a stem's second line (a beamed one has none). */
export function dropStrokes(svg: string, plain: ReadonlySet<string>): string {
  if (!plain.size) return svg;
  let owner = ""; // the note or the chord that the stem belongs to
  return svg.replace(/<g id="([^"]+)" class="(note|chord)\b|(<g [^>]*class="stem\b[^>]*>\s*<path [^>]*\/>\s*)<path [^>]*\/>/g, (m, id: string, kind: string, stem: string, at: number) => {
    if (kind) { owner = kind === "note" ? id : ""; return m; }
    const note = owner || /<g id="([^"]+)" class="note\b/.exec(svg.slice(at, at + 20000))?.[1] || "";
    return plain.has(note) ? stem : m;
  });
}
