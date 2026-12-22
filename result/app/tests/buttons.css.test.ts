// The main answer of a question (button.primary: dark text on teal) inside a row that makes its buttons transparent lost
// its background and kept the dark text: 1.3 : 1 on the black page (review 2026-12: 「Read the piano's songs」 under the
// player bar could not be seen). Every place that puts such a button into .tp-row is held here by the cascade itself.
import { dom } from "./_dom.ts";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";

const css = readFileSync(join(import.meta.dirname, "..", "styles.css"), "utf8");
const colors = new Map([...css.matchAll(/(--[\w-]+):\s*(#[0-9a-f]{3,6})\b/gi)].map((m) => [m[1]!, m[2]!] as const));
const lum = (hex: string): number => {
  const h = hex.length === 4 ? [...hex.slice(1)].map((c) => c + c).join("") : hex.slice(1);
  const [r, g, b] = [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16) / 255).map((c) => (c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
};
/** The value of `prop` that wins on `el` (specificity, then order; this sheet's flat rules only). */
function wins(el: Element, props: string[]): string {
  let best = [-1, ""] as [number, string];
  for (const m of css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{}]*)\{([^{}]*)\}/g)) {
    for (const sel of m[1]!.split(",").map((s) => s.trim())) {
      if (!sel || sel.startsWith("@") || /:(active|disabled|hover|focus)|::/.test(sel)) continue;
      try {
        if (!el.matches(sel)) continue;
      } catch { continue; }
      const w = (sel.match(/#/g)?.length ?? 0) * 100 + (sel.match(/[.[:]/g)?.length ?? 0) * 10 + (sel.match(/(^|[\s>+~])[a-z]/gi)?.length ?? 0);
      for (const d of m[2]!.split(";")) {
        const at = d.indexOf(":");
        if (props.includes(d.slice(0, at).trim()) && w >= best[0]) best = [w, d.slice(at + 1).trim()];
      }
    }
  }
  return best[1].replace(/var\((--[\w-]+)\)/, (_, v: string) => colors.get(v) ?? v);
}

test("a question's main button can be read: its text against its own background", () => {
  const doc = dom.window.document;
  doc.body.innerHTML = '<div class="confirm-ask"><div class="tp-row"><button class="primary">Read</button><button>Cancel</button></div></div>';
  const b = doc.querySelector("button.primary")!;
  const [ink, bg] = [wins(b, ["color"]), wins(b, ["background", "background-color"])];
  assert.match(bg, /^#/, `a background of its own, not ${bg}`);
  const [hi, lo] = [lum(ink), lum(bg)].sort((x, y) => y - x) as [number, number];
  assert.ok((hi + 0.05) / (lo + 0.05) >= 4.5, `${ink} on ${bg}`);
  doc.body.innerHTML = "";
});
