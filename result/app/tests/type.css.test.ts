// Letter sizes: the app uses seven steps (:root --fs-* in styles.css), and the score view the same numbers times its own
// unit. A size of its own, a pixel or two off a step, is how eleven of them came to stand side by side.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { rules } from "./css71.test.ts";

const app = new URL("../", import.meta.url);
const STEPS = ["13", "14", "16", "18", "20", "26", "32", "56"];
/** selector → why it may */
const OWN: Record<string, string> = {
  "header .status[data-brief]": "0: the long line gives its place to the short one",
  "body.panel": "17px: the piano's panel is read from the bench",
  ".tempo": "the metronome's number",
  ".tempo-row > .tempo": "the metronome's number, phone",
  ".song-row .song-info": "1em: as the line it stands in",
  ".fv-count": "the count-in's number, over the whole screen",
};

test("letter sizes: only the seven steps, in every stylesheet", () => {
  const files = ["styles.css", ...readdirSync(new URL("styles/", app)).filter((f) => f.endsWith(".css")).map((f) => `styles/${f}`)];
  const bad: string[] = [];
  let seen = 0;
  for (const f of files) {
    for (const r of rules(readFileSync(new URL(f, app), "utf8"), f)) {
      const size = /(?:^|[;\s])font-size\s*:\s*([^;]+)/.exec(r.body)?.[1].trim();
      if (!size) continue;
      seen++;
      if (/^var\(--fs-(cap|sub|body|lg|h2|h1|hero)\)$/.test(size) || size === "inherit") continue;
      if (f === "styles/score.css" && STEPS.includes(/^calc\((\d+) \* var\(--u\)\)$/.exec(size)?.[1] ?? "")) continue;
      if (Object.keys(OWN).some((s) => r.selector.split(/\s*,\s*/).includes(s))) continue;
      bad.push(`${f} ${r.selector}: ${size}`);
    }
  }
  assert.ok(seen > 60, `${seen} sizes read`);
  assert.deepEqual(bad, []);
});
