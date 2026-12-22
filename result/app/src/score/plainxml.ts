// XML that the text searches of this folder can be trusted with. They look for "<note ...>" and then for "</note>": in
// a file made to hang the app the second is missing (or only in a comment is there a first), and every one of 100,000
// starts is searched to the end. After this every "<" is a tag's, and every tag that opens is closed.

const TAG = /<(\/?)([^\s<>\/="'!?]+)((?:\s+[^\s<>\/="']+\s*=\s*(?:"[^"<]*"|'[^'<]*'))*)\s*(\/?)>/y;
/** Longer tags and deeper nesting no score has. */
const TAG_CHARS = 10_000, DEPTH = 200;

/** `xml` without the markup that stands in comments, CDATA, processing instructions and the DOCTYPE; null when its tags
 *  are not those of an XML document (the engraver would not read it either). Mostly it is the same text. */
export function plainXml(xml: string): string | null {
  const open: string[] = [];
  let out = "", from = 0, started = false;
  const put = (at: number, end: number, text: string) => { out += xml.slice(from, at) + text; from = end; };
  /** Past `close`, or -1. What is in between goes when a tag may stand in it. */
  const skip = (at: number, begin: number, close: string, text = (_: string) => ""): number => {
    const e = xml.indexOf(close, at + begin);
    if (e < 0) return -1;
    const body = xml.slice(at + begin, e);
    if (body.includes("<")) put(at, e + close.length, text(body));
    return e + close.length;
  };
  for (let p = xml.indexOf("<"); p >= 0; p = xml.indexOf("<", p)) {
    if (xml.startsWith("<!--", p)) p = skip(p, 4, "-->");
    else if (xml.startsWith("<?", p)) p = skip(p, 2, "?>");
    else if (xml.startsWith("<![CDATA[", p)) p = skip(p, 9, "]]>", (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;"));
    else if (!started && xml.startsWith("<!DOCTYPE", p)) {
      const e = doctypeEnd(xml, p);
      if (e >= 0 && xml.slice(p + 1, e).includes("<")) put(p, e, "");
      p = e;
    } else {
      TAG.lastIndex = p;
      const end = xml.indexOf(">", p);
      const m = end < 0 || end - p > TAG_CHARS ? null : TAG.exec(xml);
      if (!m || m[0].length > TAG_CHARS) return null;
      if (m[1]) {
        if (m[3] || m[4] || open.pop() !== m[2]) return null;
      } else if (!m[4] && open.push(m[2]) > DEPTH) return null;
      if (!open.length && started && !m[1]) return null; // a second root
      started = true;
      p += m[0].length;
    }
    if (p < 0) return null;
  }
  if (open.length || !started) return null;
  return from ? out + xml.slice(from) : xml;
}

function doctypeEnd(xml: string, p: number): number {
  const part = /[^[\]<>"']+|"[^"]*"|'[^']*'|\[[^\]]*\]/y;
  part.lastIndex = p + 9;
  let e = part.lastIndex;
  while (part.test(xml)) e = part.lastIndex;
  return xml[e] === ">" ? e + 1 : -1;
}
