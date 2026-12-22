// The score library's pictures (scripts/incipits.ts): every piece has a current one, and they are plain pictures.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { firstBars, shrink } from "../src/score/incipit.ts";

test("firstBars keeps the first measures of every part", () => {
  const m = (n: number) => `<measure number="${n}"><note/></measure>`;
  const xml = `<a><part id="P1">${m(1)}${m(2)}${m(3)}</part>\n<part id="P2">${m(1)}${m(2)}${m(3)}</part></a>`;
  assert.equal(firstBars(xml, 2), `<a><part id="P1">${m(1)}${m(2)}</part>\n<part id="P2">${m(1)}${m(2)}</part></a>`);
});

test("shrink drops the ids, labels and white space and keeps the shapes", () => {
  const r = shrink(`<svg><defs><g id="E0-x"><path transform="scale(1,-1)" d="M1 2c3 4 z" /></g></defs>
    <svg class="definition-scale" viewBox="0 0 9000 3000"><g class="page-margin" transform="translate(500, 500)">
    <g class="label"><text>Piano</text></g><g id="a" class="staff"><path d="M1000 0 L8000 0" stroke-width="13" /><path d="M1000 180 L8000 180" stroke-width="13" />
    <use xlink:href="#E0-x" transform="translate(5, 6) scale(0.72, 0.72)" /></g></g></svg></svg>`)!;
  assert.match(r.svg, /<path stroke-width="13" d="M1000 0H8000M1000 180H8000"\/>/);
  assert.match(r.svg, /<use href="#g0" transform="translate\(5 6\) scale\(.72\)"\/>/);
  assert.doesNotMatch(r.svg, /Piano|class=|E0-x/);
  assert.equal(shrink("<svg></svg>"), null);
});

test("every piece of the library has a current picture (else: node scripts/incipits.ts)", () => {
  assert.match(execFileSync("node", ["scripts/incipits.ts", "--check"], { encoding: "utf8" }), /^0 to draw, 0 to delete/);
  for (const f of readdirSync("score-library/incipits")) {
    const s = readFileSync(`score-library/incipits/${f}`, "utf8");
    assert.match(s, /^<!--\w{16}--><svg [^>]*viewBox="/, f);
    assert.doesNotMatch(s, /<script|<image|https?:\/\/(?!www\.w3\.org)/, f);
    assert.doesNotMatch(s, /font-family="Leipzig"/, f); // no music font inside a picture
  }
});
