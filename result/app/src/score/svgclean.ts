// The engraver's SVG as elements of the page. What is drawn comes from a file somebody made, and an engraver may copy
// parts of a file into its picture (Verovio does with the symbols of an MEI file), so the text never goes to innerHTML:
// it is parsed aside and only the elements and attributes a score is drawn with are built again.

const SVG = "http://www.w3.org/2000/svg";
const XLINK = "http://www.w3.org/1999/xlink";

const ELEMENTS = new Set(["svg", "g", "defs", "symbol", "use", "path", "rect", "circle", "ellipse", "line", "polyline", "polygon", "text", "tspan", "title", "desc", "style"]);
const ATTRIBUTES = new Set([
  "id", "class", "version", "viewBox", "preserveAspectRatio", "overflow", "transform",
  "x", "y", "x1", "y1", "x2", "y2", "dx", "dy", "cx", "cy", "r", "rx", "ry", "width", "height", "d", "points",
  "color", "fill", "fill-opacity", "fill-rule", "opacity", "visibility", "display",
  "stroke", "stroke-width", "stroke-opacity", "stroke-dasharray", "stroke-dashoffset", "stroke-linecap", "stroke-linejoin", "stroke-miterlimit",
  "font-family", "font-size", "font-style", "font-weight", "letter-spacing", "text-anchor", "text-decoration", "dominant-baseline", "baseline-shift",
]);

const FONT_FACE = /@font-face\s*\{([^{}]*)\}/g;
const FONT_DATA = /url\(data:(?:application|font)\/[\w+.-]+;(?:charset=[\w-]+;)?base64,[\w+/=\s]*\)/g;

/** Only steps down from the picture's root, to elements, classes and ids: `~`, `+` and `:has()` would leave it. */
function inside(selector: string, id: string): boolean {
  const [root, ...steps] = selector.trim().split(/\s+/);
  return root === `#${id}` && steps.length > 0 && steps.every((s) => /^(?:[A-Za-z]|[.#][\w-])[\w-]*(?:[.#][\w-]+)*$/.test(s));
}

/** The picture's own style sheet: rules for what is inside this picture, and fonts it carries with it; else "". */
function cleanCss(css: string, id: string): string {
  let ok = true;
  const rules = css.replace(FONT_FACE, (_, body: string) => {
    if (/[\\@]|url|image/i.test(body.replace(FONT_DATA, ""))) ok = false;
    return "";
  });
  if (/[\\@<]|url|image/i.test(rules)) ok = false;
  for (const m of rules.matchAll(/([^{}]*)(\{[^{}]*\}|$)/g)) {
    if (m[0].trim() && !(id && m[1].split(",").every((x) => inside(x, id)))) ok = false;
  }
  return ok ? css : "";
}

/** One page of the engraver's SVG, only its drawing. Throws when it is not an SVG. */
export function cleanSvg(text: string): SVGSVGElement {
  const root = new DOMParser().parseFromString(text, "image/svg+xml").documentElement;
  if (root.localName !== "svg") throw new Error("the engraver gave no picture");
  const id = root.getAttribute("id") ?? "";
  const copy = (from: Element): Element | null => {
    if (!ELEMENTS.has(from.localName) || (from.namespaceURI && from.namespaceURI !== SVG)) return null;
    const to = document.createElementNS(SVG, from.localName);
    for (const a of from.attributes) {
      if (a.localName === "href") {
        if (from.localName === "use" && a.value.startsWith("#")) to.setAttributeNS(XLINK, "xlink:href", a.value);
      } else if (!a.prefix && ATTRIBUTES.has(a.name) && !/url\s*\(|\\/i.test(a.value)) to.setAttribute(a.name, a.value);
      else if (a.name === "xml:space") to.setAttribute(a.name, a.value);
    }
    if (from.localName === "style") {
      to.textContent = cleanCss(from.textContent ?? "", id);
      return to;
    }
    for (const c of from.childNodes) {
      if (c.nodeType === 1) {
        const x = copy(c as Element);
        if (x) to.append(x);
      } else if (c.nodeType === 3 || c.nodeType === 4) to.append(c.nodeValue ?? "");
    }
    return to;
  };
  return copy(root) as SVGSVGElement;
}
