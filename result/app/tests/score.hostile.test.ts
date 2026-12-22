// Score and MIDI files that are broken or made to do harm: other formats posing as MusicXML, code inside the engraver's
// picture, a file that breaks the engine, and files of a few bytes that ask for endless work.
import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { tick } from "./_dom.ts";
import { closeAll, fakeEngine, setup, top, xmlOf } from "./_scoreview.ts";
import { buildSmf, note, sig } from "./fixtures/kso_cases.ts";

const { MAX_SCORE_BYTES, ScoreFileError, readScoreFile } = await import("../src/score/mxl.ts");
const { cleanSvg } = await import("../src/score/svgclean.ts");
const { createEngine } = await import("../src/score/engine.ts");
const { _setEngineLoaderForTests } = await import("../src/score/load.ts");
const { toMusicXml } = await import("../src/score/musicxml.ts");
const { ScoreTooLongError } = await import("../src/score/transcribe.ts");
const { smfToSong } = await import("../src/score/songrec.ts");
const { recordingOf } = await import("../src/score/capture.ts");
const { WRITE_LIMIT, _setWriteWorkerForTests, writeDown, writeDownAsync } = await import("../src/ui/scoreview/written.ts");

const bytes = (s: string) => new TextEncoder().encode(s);
const refused = (code: string) => (e: unknown) => e instanceof ScoreFileError && e.code === code;
const SAMPLE = readFileSync(join(import.meta.dirname, "..", "score-samples", "minuet_g.musicxml"), "utf8");

/** An MEI score with a drawing of its own that runs code, and the words "<score-partwise>" in a comment. */
const MEI = `<?xml version="1.0" encoding="UTF-8"?>
<mei xmlns="http://www.music-encoding.org/ns/mei" meiversion="5.1"><!-- <score-partwise> --><meiHead><fileDesc><titleStmt><title>t</title></titleStmt><pubStmt/></fileDesc></meiHead><music><body><mdiv><score><scoreDef meter.count="4" meter.unit="4"><symbolTable><symbolDef xml:id="sy1"><svg xmlns="http://www.w3.org/2000/svg" width="100" height="100" viewBox="0 0 100 100"><image href="x" onerror="window.PWN=1"/><rect width="100" height="100" onclick="1"/></svg></symbolDef></symbolTable><staffGrp><staffDef n="1" lines="5" clef.shape="G" clef.line="2"/></staffGrp></scoreDef><section><measure n="1" xml:id="m1"><staff n="1"><layer n="1"><note xml:id="n1" pname="c" oct="5" dur="1"/></layer></staff><trill staff="1" startid="#n1" altsym="#sy1"/></measure></section></score></mdiv></body></music></mei>`;

/** A ZIP of one deflated entry. */
function mxl(text: Buffer): Uint8Array {
  const name = Buffer.from("s.xml"), data = deflateRawSync(text);
  const head = (sign: number, central: boolean) => {
    const b = Buffer.alloc(central ? 46 : 30), o = central ? 2 : 0;
    b.writeUInt32LE(sign, 0);
    b.writeUInt16LE(8, 8 + o);
    b.writeUInt32LE(data.length, 18 + o);
    b.writeUInt32LE(text.length, 22 + o);
    b.writeUInt16LE(name.length, 26 + o);
    return Buffer.concat([b, name]);
  };
  const local = Buffer.concat([head(0x04034b50, false), data]), dir = head(0x02014b50, true), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(1, 8);
  end.writeUInt16LE(1, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(local.length, 16);
  return new Uint8Array(Buffer.concat([local, dir, end]));
}

test("only the root element makes a MusicXML score: not a mention of one, and at any distance from the start", async () => {
  await assert.rejects(readScoreFile(bytes(MEI)), refused("notxml"));
  await assert.rejects(readScoreFile(bytes("<!-- <score-partwise> --><svg/>")), refused("notxml"));
  const far = SAMPLE.replace("<score-partwise", () => `<!-- ${"licence ".repeat(3000)} -->\n<score-partwise`);
  assert.equal(await readScoreFile(bytes(far)), far);
  const dtd = '<?xml version="1.0"?>\n<!DOCTYPE score-timewise PUBLIC "-//x > y//" "http://x/y.dtd" [ <!ENTITY a "b"> ]>\n<score-timewise/>';
  assert.equal(await readScoreFile(bytes(dtd)), dtd);
});

test("a small .mxl that unpacks to more than a score can be is refused while it is unpacked", async () => {
  const text = Buffer.concat([Buffer.from("<score-partwise>"), Buffer.alloc(MAX_SCORE_BYTES, " "), Buffer.from("</score-partwise>")]);
  await assert.rejects(readScoreFile(mxl(text)), refused("big"));
  assert.equal(await readScoreFile(mxl(Buffer.from(SAMPLE))), SAMPLE);
});

test("the engraver reads MusicXML and nothing else", async () => {
  const eng = await createEngine();
  let r = null;
  try { r = eng.load(MEI, { width: 800, scale: 40 }); } catch { /* refused */ }
  assert.ok(!r?.pages.join("").includes("onerror"));
});

test("the picture is built from what scores are drawn with: no code, no other files, no foreign content", () => {
  const pic = cleanSvg(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink" id="p" viewBox="0 0 9 9" onload="x()">
<style type="text/css">#p g.a, #p text {font-weight:bold}</style><style>body {display:none}</style><style>#p g {fill:url(http://x/)}</style><style>@import "x";</style>
<script>x()</script><image href="x" onerror="x()"/><foreignObject><p xmlns="http://www.w3.org/1999/xhtml">x</p></foreignObject><a href="javascript:x()"><rect/></a><animate attributeName="href"/>
<g id="n1" class="note" onclick="x()" style="background:url(x)"><use xlink:href="#E0A4" x="1"/><use xlink:href="http://x/#a"/><path d="M0 0" fill="url(http://x/#a)"/></g><text>A &lt;b&gt;</text></svg>`);
  const out = pic.outerHTML;
  assert.doesNotMatch(out, /script|image|foreign|onerror|onclick|onload|javascript|http:\/\/x|animate|import|body|style=/);
  assert.equal(pic.getAttribute("viewBox"), "0 0 9 9");
  assert.deepEqual([...pic.querySelectorAll("use")].map((u) => u.getAttribute("xlink:href")), ["#E0A4", null]);
  assert.deepEqual([...pic.querySelectorAll("style")].map((s) => s.textContent), ["#p g.a, #p text {font-weight:bold}", "", "", ""]);
  assert.equal(pic.querySelector("#n1.note path")!.getAttribute("d"), "M0 0");
  assert.equal(pic.querySelector("text")!.textContent, "A <b>");
});

test("a real score's picture comes through whole", async () => {
  const page = (await createEngine()).load(SAMPLE, { width: 800, scale: 40 })!.pages[0];
  const plain = (e: Element): unknown => [e.localName, [...e.attributes].filter((a) => !a.name.startsWith("xmlns") && a.name !== "type").map((a) => `${a.localName}=${a.value}`), e.children.length ? [...e.children].map(plain) : e.textContent];
  assert.deepEqual(plain(cleanSvg(page)), plain(new DOMParser().parseFromString(page, "image/svg+xml").documentElement));
});

test("a score that breaks the engine is reported and the next one opens in a new engine", async (t) => {
  t.after(closeAll);
  const s = await setup();
  let made = 0;
  _setEngineLoaderForTests(async () => {
    let broken = false;
    made++;
    const e = fakeEngine(s.log);
    const run = <T>(bad: boolean, f: () => T) => { if ((broken ||= bad)) throw new Error("memory access out of bounds"); return f(); };
    return { load: (x, o) => run(x.includes("BOMB"), () => e.load(x, o)), layout: (o) => run(o.pageHeight !== undefined, () => e.layout(o)) };
  });
  await s.open(xmlOf("BOMB"));
  assert.match(top().textContent!, /could not be read/);
  await s.open(xmlOf("Fine"));
  assert.ok(top().querySelector("#m1.measure"));
  assert.equal(made, 2);
});

// ---- endless scores ----

/** Two notes with the longest pause a MIDI file has between them, and nothing else. */
const pause = (withSig: boolean, ppq = 1) => buildSmf(0, ppq, [[...(withSig ? [sig(0, 4, 4)] : []), ...note(0, 0, 1, 60), ...note(0, 0x0fffffff, 1, 64)]]);

test("a MIDI file of two notes a year apart is refused, at once, with its own error", () => {
  for (const [withSig, ppq] of [[false, 1], [true, 1], [true, 480]] as const) {
    const s = smfToSong(pause(withSig, ppq));
    const t0 = performance.now();
    assert.throws(() => toMusicXml(s.rec, s.opts), ScoreTooLongError);
    assert.throws(() => writeDown({ ...s, title: "x" }), ScoreTooLongError);
    assert.ok(performance.now() - t0 < 1000);
  }
});

test("the reader is told what is wrong with such a file", async (t) => {
  t.after(closeAll);
  const s = await setup();
  s.views.openScore({ kind: "file", name: "late.mid", data: pause(true) });
  await tick(30);
  assert.match(top().textContent!, /lasts too long to be written as a score/);
});

test("a long concert is not too long: half an hour, 10,000 notes", () => {
  const ev = [];
  for (let i = 0; i < 10_000; i++) ev.push({ t: i * 175, msg: Uint8Array.of(0x90, 48 + (i * 7) % 30, 70) }, { t: i * 175 + 150, msg: Uint8Array.of(0x80, 48 + (i * 7) % 30, 0) });
  const r = toMusicXml(recordingOf(ev, { meter: { bpm: 208, beats: 2, beatType: 4 } }), { follow: false });
  assert.ok((r.xml.match(/<measure /g) ?? []).length > 3000);
});

test("a recording left running overnight is still written, without the silence; the MIDI keeps every time", () => {
  const night = 40 * 3600_000;
  const at = (t: number, k: number) => [{ t, msg: Uint8Array.of(0x90, k, 70) }, { t: t + 400, msg: Uint8Array.of(0x80, k, 0) }];
  const meter = { bpm: 120, beats: 4, beatType: 4 };
  const rec = recordingOf([...at(0, 60), ...at(500, 62), ...at(night, 64), ...at(night + 500, 65)], { meter });
  const w = writeDown({ rec, title: "x", opts: { meter, origin: 0 } });
  assert.equal((w.xml.match(/<pitch>/g) ?? []).length, 4);
  assert.ok(w.info.bars < 10, `${w.info.bars} bars`);
  assert.equal(w.info.durationMs, night + 900);
  // the third note was on beat 1 of its bar and stays there
  const bar = w.xml.split("<measure ").find((m) => /<step>E<\/step>\s*<octave>4/.test(m))!;
  assert.ok(bar.indexOf("<step>E") < bar.indexOf("<rest"));
});

test("a file the worker cannot finish in time is given up, not begun again on the page", async (t) => {
  t.after(() => { _setWriteWorkerForTests(null); WRITE_LIMIT.ms = 300_000; });
  let ended = false;
  _setWriteWorkerForTests(() => ({ postMessage() {}, terminate() { ended = true; } }) as unknown as Worker);
  WRITE_LIMIT.ms = 10;
  const s = smfToSong(buildSmf(0, 96, [Array.from({ length: 200 }, (_, i) => note(0, i * 48, 40, 60 + (i % 12))).flat()]));
  await assert.rejects(writeDownAsync({ ...s, title: "x" }), ScoreTooLongError);
  assert.ok(ended);
});

