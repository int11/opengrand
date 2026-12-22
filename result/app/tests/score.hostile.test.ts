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
const { shortGraces } = await import("../src/score/graces.ts");
const { markTuplets } = await import("../src/score/tuplets.ts");
const { startRepeats } = await import("../src/score/repeats.ts");
const { tempoUnit, withTempo } = await import("../src/score/tempo.ts");
const { meterOf } = await import("../src/score/timeline.ts");
const { playLength } = await import("../src/score/playlength.ts");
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

/** A ZIP of deflated entries. */
function zip(files: Record<string, Buffer | string>): Uint8Array {
  const locals: Buffer[] = [], dirs: Buffer[] = [];
  let at = 0;
  for (const [file, body] of Object.entries(files)) {
    const text = Buffer.from(body), name = Buffer.from(file), data = deflateRawSync(text);
    const head = (sign: number, central: boolean) => {
      const b = Buffer.alloc(central ? 46 : 30), o = central ? 2 : 0;
      b.writeUInt32LE(sign, 0);
      b.writeUInt16LE(8, 8 + o);
      b.writeUInt32LE(data.length, 18 + o);
      b.writeUInt32LE(text.length, 22 + o);
      b.writeUInt16LE(name.length, 26 + o);
      if (central) b.writeUInt32LE(at, 42);
      return Buffer.concat([b, name]);
    };
    dirs.push(head(0x02014b50, true));
    locals.push(head(0x04034b50, false), data);
    at += 30 + name.length + data.length;
  }
  const dir = Buffer.concat(dirs), end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(dirs.length, 8);
  end.writeUInt16LE(dirs.length, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(at, 16);
  return new Uint8Array(Buffer.concat([...locals, dir, end]));
}
const mxl = (text: Buffer) => zip({ "s.xml": text });

test("only the root element makes a MusicXML score: not a mention of one, and at any distance from the start", async () => {
  await assert.rejects(readScoreFile(bytes(MEI)), refused("notxml"));
  await assert.rejects(readScoreFile(bytes("<!-- <score-partwise> --><svg/>")), refused("notxml"));
  const far = SAMPLE.replace("<score-partwise", () => `<!-- ${"licence ".repeat(3000)} -->\n<score-partwise`);
  assert.equal(await readScoreFile(bytes(far)), far);
  const dtd = '<?xml version="1.0"?>\n<!DOCTYPE score-timewise PUBLIC "-//x > y//" "http://x/y.dtd" [ <!ENTITY a "b"> ]>\n<score-timewise/>';
  assert.equal(await readScoreFile(bytes(dtd)), '<?xml version="1.0"?>\n\n<score-timewise/>'); // (nothing reads the DOCTYPE)
});

test("a small .mxl that unpacks to more than a score can be is refused while it is unpacked", async () => {
  const text = Buffer.concat([Buffer.from("<score-partwise>"), Buffer.alloc(MAX_SCORE_BYTES, " "), Buffer.from("</score-partwise>")]);
  await assert.rejects(readScoreFile(mxl(text)), refused("big"));
  assert.equal(await readScoreFile(mxl(Buffer.from(SAMPLE))), SAMPLE);
});

test("the .mxl directory is read in one go, however its tags are written", async () => {
  const opened = async (container: string) => {
    const t0 = performance.now();
    const xml = await readScoreFile(zip({ "a.xml": "<html/>", "META-INF/container.xml": container, "b/s.xml": SAMPLE }));
    assert.ok(performance.now() - t0 < 1000, `${Math.round(performance.now() - t0)} ms`);
    return xml === SAMPLE;
  };
  assert.ok(await opened('<container><rootfiles><rootfile media-type="x" full-path="b/s.xml"/><rootfile full-path="a.xml"/></rootfiles></container>'));
  assert.ok(await opened("<container><rootfiles><rootfile\n  full-path = 'b/s.xml' ></rootfile></rootfiles></container>"));
  for (const filler of ["<rootfile ", "<rootfile full-path", "<rootfile full-path=", " full-path", " full-path=", "\n"])
    await assert.rejects(opened("<rootfile " + filler.repeat(200_000)), refused("notxml")); // no path in it: the first .xml
});

test("a DOCTYPE of any length does not break the reader", async () => {
  await assert.rejects(readScoreFile(bytes("<!DOCTYPE " + "a".repeat(10_000_000))), refused("notxml"));
});

/** `n` bars of four notes, `at` adds barlines to a bar (0-based). */
const bars = (n: number, at: (i: number) => { left?: string; right?: string; in?: string } = () => ({})) => `<score-partwise version="4.0"><part-list><score-part id="P1"><part-name>x</part-name></score-part></part-list><part id="P1">${
  Array.from({ length: n }, (_, i) => {
    const b = at(i), line = (l: string, s?: string) => (s ? `<barline location="${l}">${s}</barline>` : "");
    return `<measure number="${i + 1}">${line("left", b.left)}${b.in ?? ""}${"<note><pitch><step>C</step><octave>4</octave></pitch><duration>1</duration><type>quarter</type></note>".repeat(4)}${line("right", b.right)}</measure>`;
  }).join("")}</part></score-partwise>`;
const back = (times?: string) => `<repeat direction="backward"${times === undefined ? "" : ` times="${times}"`}/>`;
const DC = '<direction><direction-type><words>D.C.</words></direction-type><sound dacapo="yes"/></direction>';

test("a score that is endless once its repeats are played is refused before the engraver gets it", async () => {
  const bad: [string, string][] = [
    ["one bar a million times", bars(1, () => ({ right: back("1000000") }))],
    ["the number written as a reference", bars(1, () => ({ right: back("&#49;000000") }))],
    ["in single quotes", bars(1, () => ({ right: "<repeat times = '1000000' direction='backward'/>" }))],
    ["a hundred bars a thousand times", bars(100, (i) => (i === 99 ? { right: back("1000") } : {}))],
    ["every bar da capo", bars(1000, () => ({ in: DC }))],
    ["thousands of short repeats", bars(5000, () => ({ left: '<repeat direction="forward"/>', right: back() }))],
    ["no repeats, too many bars", bars(60_000)],
    ["bars full of other things than notes", bars(200, (i) => ({ in: "<direction/>".repeat(2000), right: i === 199 ? back("9") : "" }))],
  ];
  for (const [what, xml] of bad) await assert.rejects(readScoreFile(bytes(xml)), refused("long"), what);
  const good: [string, string][] = [
    ["2,000 bars, each half twice", bars(2000, (i) => ({ right: i % 1000 === 999 ? back() : "", left: i % 1000 ? "" : '<repeat direction="forward"/>' }))],
    ["every bar twice, no start signs", bars(1000, () => ({ right: back() }))],
    ["an ostinato: 4 bars, 100 times", bars(4, (i) => (i === 3 ? { right: back("100") } : {}))],
    ["a dance of 60 short repeats, then da capo", bars(240, (i) => ({ left: i % 4 ? "" : '<repeat direction="forward"/>', right: i % 4 === 3 ? back() : "", in: i === 239 ? DC : "" }))],
  ];
  for (const [what, xml] of good) assert.equal(await readScoreFile(bytes(xml)), xml, what);
});

test("the length the reader counts is the engraver's", async () => {
  const eng = await createEngine();
  const fwd = '<repeat direction="forward"/>';
  for (const xml of [
    bars(3), bars(2, (i) => (i ? { right: back("5") } : {})), bars(6, (i) => ({ left: i === 2 ? fwd : "", right: i % 3 === 2 ? back() : "" })),
    bars(5, (i) => ({ right: i ? back() : "" })), bars(4, (i) => ({ in: i === 3 ? DC : "", left: i === 1 ? fwd : "", right: i === 1 ? back() : "" })),
  ]) {
    const r = eng.load(xml.replace("<note>", "<attributes><divisions>1</divisions><time><beats>4</beats><beat-type>4</beat-type></time><clef><sign>G</sign><line>2</line></clef></attributes><note>"), { width: 800, scale: 40 })!;
    assert.equal(playLength(startRepeats(xml)).bars, r.timemap.filter((e) => e.measureOn).length);
  }
});

test("the reader is told that such a score is too long", async (t) => {
  t.after(closeAll);
  const s = await setup();
  s.views.openScore({ kind: "file", name: "x.musicxml", data: bytes(bars(1, () => ({ right: back("1000000") }))) });
  await tick(30);
  assert.match(top().textContent!, /too long to open with all its repeats/);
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

test("a rule of the picture reaches nothing beside the picture", () => {
  const css = (rule: string) => cleanSvg(`<svg xmlns="http://www.w3.org/2000/svg" id="p"><style>${rule.replace(/>/g, "&gt;")}</style></svg>`).querySelector("style")!.textContent;
  for (const s of ["#p ~ *", "#p + div", "#p ~ div button", "#p g, #p ~ g", "#p:has(g) ~ *", "#p :is(g, body)", "#p > g", "#p || g", "#p", "#p ", "#q g", "#pp g", "body #p g", "#p [x]", "#p/**/~/**/*", "#p g/**/", "#p *", "#p g +div", ""])
    assert.equal(css(`${s} {display:none}`), "", s);
  for (const s of ["#p g", "#p g.a.b, #p text", "#p .a", "#p g.x path"]) assert.equal(css(`${s} {fill:red}`), `${s} {fill:red}`, s);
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

test("a number no score has is refused before the engraver gets it", async () => {
  // each of these ran without end or took the engraver to its 2 GB
  const put = (from: RegExp, to: string) => { const x = SAMPLE.replace(from, to); assert.notEqual(x, SAMPLE); return bytes(x); };
  for (const v of ["400000", "99999999", "4294967296", "-2147483648"]) {
    await assert.rejects(readScoreFile(put(/<duration>\d+</, `<duration>${v}<`)), refused("long"), v);
  }
  for (const v of ["<![CDATA[99999999]]>", "<!-- -->99999999", "&#57;9999999"]) {
    await assert.rejects(readScoreFile(put(/<duration>\d+</, `<duration>${v}<`)), refused("broken"), v);
  }
  await assert.rejects(readScoreFile(put(/<duration>\d+</, '<duration x="a>1">99999999<')), refused("long"));
  await assert.rejects(readScoreFile(put(/<\/note>/, "</note><forward><duration>99999999</duration></forward>")), refused("long"));
  await assert.rejects(readScoreFile(put(/<beat-type>\d+</, "<beat-type>-2147483648<")), refused("broken"));
  for (const v of ["0", "-8", "0.5"]) await assert.rejects(readScoreFile(put(/<divisions>\d+</, `<divisions>${v}<`)), refused("broken"), v);
  for (const x of ["<staves>20000000</staves>", "<staff-details><staff-lines>100000</staff-lines></staff-details>", "<measure-style><multiple-rest>-2147483648</multiple-rest></measure-style>"]) {
    await assert.rejects(readScoreFile(put(/<\/attributes>/, x + "</attributes>")), refused("broken"), x);
  }
  await assert.rejects(readScoreFile(put(/<\/note>/, "<notations><technical><fret>20000000</fret></technical></notations></note>")), refused("broken"));
  // what music has: a long free bar, five-line staves, a rest of many bars, an empty element
  await readScoreFile(put(/<duration>\d+</, "<duration>200<"));
  await readScoreFile(put(/<\/attributes>/, "<staff-details><staff-lines>5</staff-lines></staff-details><measure-style><multiple-rest>120</multiple-rest></measure-style></attributes>"));
  await readScoreFile(put(/<duration>\d+<\/duration>/, "<duration/>"));
});

test("a few notes with hours between them are written down beside the page", async (t) => {
  t.after(() => { _setWriteWorkerForTests(null); WRITE_LIMIT.ms = 300_000; });
  let started = 0;
  _setWriteWorkerForTests(() => { started++; return { postMessage() {}, terminate() {} } as unknown as Worker; });
  WRITE_LIMIT.ms = 10;
  const at = (gap: number) => ({ ...smfToSong(buildSmf(0, 96, [[...note(0, 0, 40, 60), ...note(0, gap, 40, 62)]])), title: "x" });
  await writeDownAsync(at(960));
  assert.equal(started, 0); // a short one stays on the page
  await assert.rejects(writeDownAsync(at(96 * 2 * 3600)), ScoreTooLongError); // an hour at 120
  assert.equal(started, 1);
});


test("tags that do not match, or stand in a comment, do not keep the text searches busy", async () => {
  const put = (what: string) => SAMPLE.replace(/<\/note>/, `</note><forward><duration>1</duration></forward>${what}`);
  const lots = (s: string) => s.repeat(60_000);
  const read = async (s: string) => { const x = await readScoreFile(bytes(s)); meterOf(x); tempoUnit(x); withTempo(x, 90); return startRepeats(markTuplets(shortGraces(x).xml)); };
  const t0 = performance.now();
  for (const x of [lots("<note >"), lots("<beam "), lots("<grace/><note "), lots("<sound "), lots("<measure"), "</note>", "<a></b>", "<note", "<!-- ", "<![CDATA[", "<a x='<b>'/>", "a < b"]) {
    await assert.rejects(read(put(x)), refused("broken"), x.slice(0, 20));
  }
  await assert.rejects(read(SAMPLE + "<part >".repeat(60_000)), refused("broken"));
  for (const x of [lots("<attributes />"), `<!--${lots("<measure number='1'>")}-->`, lots("<!--<note >-->"), `<attributes>${lots("<time><senza-misura/></time>")}</attributes>`]) await read(put(x));
  // one bar of thousands of tuplet notes, each after a gap
  const tm = "<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>";
  await read(put(`<forward><duration>1</duration></forward><note><rest/><duration>1</duration><voice>1</voice>${tm}</note>`.repeat(15_000)));
  assert.ok(performance.now() - t0 < 15_000, `${performance.now() - t0} ms`); // (minutes, one by one)
  for (const v of ["1e300", "0xffffffffff", "3e9"]) await assert.rejects(read(put(`<forward><duration>${v}</duration></forward>`)), refused("broken"), v);
});

test("comments, CDATA, a DOCTYPE and instructions of an honest file are no obstacle", async () => {
  const x = SAMPLE.replace(/^(<\?xml[^>]*>\s*)?(<!DOCTYPE[^>]*>\s*)?/, `<?xml version="1.0"?><!DOCTYPE score-partwise [<!ENTITY a "<note>">]><!-- a --><?b <c?>`)
    .replace("</note>", "</note><!-- <note> --><!-- kept -->").replace(/<measure\b/, "$&  a = 'x>y'  ").replace(/<\/part-name>/, "<![CDATA[A <b> & c]]></part-name>");
  const y = await readScoreFile(bytes(x));
  assert.ok(y.includes("A &lt;b&gt; &amp; c</part-name>"));
  assert.ok(!y.includes("<note> -->") && y.includes("<!-- kept -->") && !y.includes("ENTITY"));
  assert.equal(await readScoreFile(bytes(SAMPLE)), SAMPLE, "an ordinary text stays as it is");
});

test("a repeat without a start sign is counted as it is played: |: A :| B :| = A A B B", async () => {
  const bar = (n: number, sign = "") => `<measure number="${n}">${n === 1 ? "<attributes><divisions>1</divisions></attributes>" : ""}<note><pitch><step>C</step><octave>4</octave></pitch><duration>4</duration><voice>1</voice><type>whole</type></note>${sign}</measure>`;
  const back = (times = 2) => `<barline location="right"><repeat direction="backward" times="${times}"/></barline>`;
  const score = (body: string) => `<score-partwise><part-list><score-part id="P1"><part-name>x</part-name></score-part></part-list><part id="P1">${body}</part></score-partwise>`;
  assert.equal(playLength(startRepeats(score(bar(1, back()) + bar(2, back()) + bar(3, back())))).bars, 6);
  // 1,500 of them are 3,000 bars; counted from the beginning each they would be a million
  await readScoreFile(bytes(score(Array.from({ length: 1500 }, (_, i) => bar(i + 1, back())).join(""))));
});
