// The score library: the list's pure helpers, favorites / recent storage, and every listed file through the real
// engine (Verovio) - a file is listed only when it loads, has measures, and its MIDI has a note per drawn note.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

const L = await import("../src/score/library.ts");
type Piece = import("../src/score/library.ts").LibraryPiece;

const APP = join(import.meta.dirname, "..");
const INDEX = JSON.parse(readFileSync(join(APP, "score-library", "index.json"), "utf8"));

const piece = (o: Partial<Piece> & { id: string }): Piece => ({
  composer: "Bach, Johann Sebastian",
  title: o.id,
  collection: "",
  number: "",
  difficulty: 0,
  file: `score-library/${o.id}.mxl`,
  license: "PD",
  source: "",
  attribution: "",
  ...o,
});

const LIST: Piece[] = [
  piece({ id: "inv1", title: "Invention No. 1 in C major", collection: "Inventions BWV 772–786", number: "1", difficulty: 3 }),
  piece({ id: "inv10", title: "Invention No. 10 in G major", collection: "Inventions BWV 772–786", number: "10", difficulty: 3 }),
  piece({ id: "inv2", title: "Invention No. 2 in C minor", collection: "Inventions BWV 772–786", number: "2", difficulty: 3 }),
  piece({ id: "elise", composer: "Beethoven, Ludwig van", title: "Für Elise, WoO 59", difficulty: 3 }),
  piece({ id: "arab", composer: "Burgmüller, Friedrich", title: "L'Arabesque", collection: "25 Études faciles, Op. 100", number: "2", difficulty: 2 }),
  piece({ id: "cand", composer: "Burgmüller, Friedrich", title: "La Candeur", collection: "25 Études faciles, Op. 100", number: "1", difficulty: 1 }),
  piece({ id: "x", composer: "Chopin, Frédéric", title: "Prelude in E minor", collection: "Préludes, Op. 28", number: "4" }),
];

test("parseCatalog keeps well-formed entries, drops bad / duplicate / escaping files", () => {
  const ok = { id: "a", composer: "C", title: "T", file: "score-library/a.mxl" };
  const got = L.parseCatalog({
    pieces: [
      ok,
      { ...ok }, // duplicate id
      { id: "b", composer: "C", title: "T" }, // no file
      { id: "c", composer: "C", title: "T", file: "https://example.org/c.mxl" },
      { id: "d", composer: "C", title: "T", file: "../secret.xml" },
      { id: "e", composer: "C", title: "T", file: "/abs.xml" },
      { id: "f", composer: "C", title: "T", file: "javascript:alert(1)" },
      { id: "g", composer: "C", title: "T", file: "score-library/g.mxl", difficulty: 9, license: 3 },
      null,
      "x",
    ],
  });
  assert.deepEqual(got.map((p) => p.id), ["a", "g"]);
  assert.equal(got[1].difficulty, 0, "out-of-range difficulty = unrated");
  assert.equal(got[1].license, "", "non-string = empty");
  assert.deepEqual(L.parseCatalog([ok]).map((p) => p.id), ["a"], "a bare array is accepted");
  assert.deepEqual(L.parseCatalog(null), []);
  assert.deepEqual(L.parseCatalog({ pieces: 1 }), []);
});

test("optional details: kept when well formed, left out otherwise", () => {
  const base = { id: "a", composer: "C", title: "T", file: "score-library/a.mxl" };
  const [p] = L.parseCatalog([{ ...base, titleKo: " 엘리제를 위하여 ", composerKo: "베토벤", bars: 103, seconds: 175.4, key: "A minor", bpm: 72, tempo: "mark" }]);
  assert.deepEqual([p.titleKo, p.composerKo, p.bars, p.seconds, p.key, p.bpm, p.tempo], ["엘리제를 위하여", "베토벤", 103, 175, "A minor", 72, "mark"]);
  const [q] = L.parseCatalog([{ ...base, titleKo: "", composerKo: 3, bars: 0, seconds: "90", key: "H dur", bpm: 5000, tempo: "mark" }]);
  for (const k of ["titleKo", "composerKo", "bars", "seconds", "key", "bpm", "tempo"]) assert.ok(!(k in q), k);
  assert.equal(L.parseCatalog([{ ...base, bpm: 90 }])[0].tempo, "estimate", "a tempo that nothing vouches for");
});

/** As the list does it (ui/musicscores.ts). */
const find = (list: readonly Piece[], query: string) => list.filter((p) => L.searchWords(query).every((w) => L.searchText(p).includes(w))).map((p) => p.id);

test("the search finds Korean titles and composers, with or without spaces and in either Unicode form", () => {
  const list = [
    piece({ id: "elise", composer: "Beethoven, Ludwig van", title: "Für Elise", titleKo: "엘리제를 위하여", composerKo: "베토벤" }),
    piece({ id: "farmer", composer: "Schumann, Robert", title: "Le gai laboureur", titleKo: "즐거운 농부", composerKo: "슈만" }),
  ];
  const ids = (query: string) => find(list, query);
  assert.deepEqual(ids("엘리제"), ["elise"]);
  assert.deepEqual(ids("엘리제".normalize("NFD")), ["elise"]);
  assert.deepEqual(ids("즐거운농부"), ["farmer"]);
  assert.deepEqual(ids("농부 슈만"), ["farmer"]);
  assert.deepEqual(ids("베토벤 elise"), ["elise"]);
  assert.deepEqual(ids("베토벤 농부"), []);
});

test("the search takes words of any field in any order, whatever the case and the accents", () => {
  assert.deepEqual(find(LIST, "fur elise"), ["elise"], "ü folds to u");
  assert.deepEqual(find(LIST, "FRÉDÉRIC e minor"), ["x"], "every word, any field");
  assert.deepEqual(find(LIST, "op. 100 candeur"), ["cand"]);
  assert.deepEqual(find(LIST, "nothing-like-this"), []);
  assert.equal(find(LIST, " ").length, LIST.length);
});

test("composers, collections, sortPieces", () => {
  assert.deepEqual(L.composers(LIST), [
    { composer: "Bach, Johann Sebastian", count: 3 },
    { composer: "Beethoven, Ludwig van", count: 1 },
    { composer: "Burgmüller, Friedrich", count: 2 },
    { composer: "Chopin, Frédéric", count: 1 },
  ]);
  assert.deepEqual(L.collections(LIST).map((c) => [c.collection, c.count]), [
    ["Inventions BWV 772–786", 3],
    ["25 Études faciles, Op. 100", 2],
    ["Préludes, Op. 28", 1],
  ]);
  assert.deepEqual(L.collections(LIST, "Beethoven, Ludwig van"), [], "standalone pieces are not a collection");
  assert.deepEqual(L.sortPieces(LIST).map((p) => p.id), ["inv1", "inv2", "inv10", "elise", "cand", "arab", "x"], "numbers sort as numbers");
});

test("favorites / recent: pure list helpers", () => {
  assert.deepEqual(L.toggleId([], "a"), ["a"]);
  assert.deepEqual(L.toggleId(["b", "a"], "a"), ["b"]);
  assert.deepEqual(L.toggleId(["b"], "a"), ["a", "b"]);
  assert.deepEqual(L.pushRecent(["a", "b", "c"], "c"), ["c", "a", "b"]);
  assert.deepEqual(L.pushRecent(["a", "b", "c"], "d", 3), ["d", "a", "b"]);
  assert.equal(L.pushRecent([], "a").length, 1);
  assert.equal(Array.from({ length: 30 }, (_, i) => `p${i}`).reduce((r, id) => L.pushRecent(r, id), [] as string[]).length, L.RECENT_MAX);
  assert.deepEqual(L.knownIds(["x", "gone", "cand"], LIST), ["x", "cand"]);
});

test("favorites / recent storage: round trip, bad data, throwing or missing storage", () => {
  const m = new Map<string, string>();
  const store = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, v) };
  assert.deepEqual(L.loadIds(L.FAVORITES_KEY, store), []);
  assert.equal(L.saveIds(L.FAVORITES_KEY, ["a", "b"], store), true);
  assert.deepEqual(L.loadIds(L.FAVORITES_KEY, store), ["a", "b"]);
  m.set(L.RECENT_KEY, "{not json");
  assert.deepEqual(L.loadIds(L.RECENT_KEY, store), []);
  m.set(L.RECENT_KEY, JSON.stringify(["a", 3, null, "b"]));
  assert.deepEqual(L.loadIds(L.RECENT_KEY, store), ["a", "b"]);
  m.set(L.RECENT_KEY, JSON.stringify({ a: 1 }));
  assert.deepEqual(L.loadIds(L.RECENT_KEY, store), []);
  const boom = {
    getItem: () => {
      throw new Error("SecurityError");
    },
    setItem: () => {
      throw new Error("QuotaExceededError");
    },
  };
  assert.deepEqual(L.loadIds(L.FAVORITES_KEY, boom), []);
  assert.equal(L.saveIds(L.FAVORITES_KEY, ["a"], boom), false);
  assert.deepEqual(L.loadIds(L.FAVORITES_KEY, null), []);
  assert.equal(L.saveIds(L.FAVORITES_KEY, ["a"], null), false);
  assert.notEqual(L.FAVORITES_KEY, L.RECENT_KEY);
});

test("fetchCatalog / fetchPiece: relative URLs, HTTP errors, MusicXML check", async () => {
  const files: Record<string, Uint8Array> = {
    "base/score-library/index.json": new TextEncoder().encode(JSON.stringify(INDEX)),
    "base/score-samples/minuet_g.musicxml": readFileSync(join(APP, "score-samples", "minuet_g.musicxml")),
    "base/not-a-score.xml": new TextEncoder().encode("<html/>"),
  };
  const asked: string[] = [];
  const fetchFn = async (url: string) => {
    asked.push(url);
    const b = files[url];
    return {
      ok: !!b,
      status: b ? 200 : 404,
      json: async () => JSON.parse(new TextDecoder().decode(b)),
      arrayBuffer: async () => b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer,
    };
  };
  const list = await L.fetchCatalog(fetchFn, "base/");
  assert.equal(asked[0], `base/${L.CATALOG_URL}`);
  assert.ok(list.length >= 1);
  const xml = await L.fetchPiece(list[0], fetchFn, "base/");
  assert.match(xml, /<score-partwise/);
  await assert.rejects(L.fetchPiece({ file: "missing.mxl" }, fetchFn, "base/"), /HTTP 404/);
  await assert.rejects(L.fetchPiece({ file: "not-a-score.xml" }, fetchFn, "base/"), /not a MusicXML/);
  await assert.rejects(L.fetchCatalog(fetchFn, "nowhere/"), /HTTP 404/);
});

test("index.json: every entry is well formed, its file exists, its license is accepted and in SOURCES.md", () => {
  const list = L.parseCatalog(INDEX);
  assert.equal(list.length, INDEX.pieces.length, "no entry dropped by parseCatalog");
  const sources = readFileSync(join(APP, "score-library", "SOURCES.md"), "utf8");
  const ACCEPTED = /^(PD|CC0-1\.0|CC-BY-[234]\.\d|CC-BY-SA-[234]\.\d)$/;
  for (const p of list) {
    assert.ok(existsSync(join(APP, p.file)), `${p.id}: ${p.file} exists`);
    assert.match(p.license, ACCEPTED, `${p.id}: license ${p.license}`);
    if (/^CC-BY/.test(p.license)) assert.ok(p.attribution, `${p.id}: attribution text for ${p.license}`);
    assert.ok(sources.includes(`| ${p.id} |`), `${p.id}: row in SOURCES.md`);
  }
});

test("the pictures of the first bars carry their score's license: said in NOTICE and SOURCES.md", () => {
  assert.match(readFileSync(join(APP, "score-library", "NOTICE"), "utf8"), /incipits\/<id>\.svg[\s\S]*same license and the same credit/);
  assert.match(readFileSync(join(APP, "score-library", "SOURCES.md"), "utf8"), /## Pictures of the first bars/);
});

test("a Mutopia link names a piece number (a date in its place leads to an error page)", () => {
  for (const p of L.parseCatalog(INDEX)) if (p.source.includes("piece-info.cgi")) assert.match(p.source, /\?id=\d+$/, p.id);
});

test("CC BY and CC BY-SA files: full credit in index.json, SOURCES.md, NOTICE and the file itself", async () => {
  const { readScoreFile } = await import("../src/score/mxl.ts");
  const sources = readFileSync(join(APP, "score-library", "SOURCES.md"), "utf8");
  const notice = readFileSync(join(APP, "score-library", "NOTICE"), "utf8");
  const by = L.parseCatalog(INDEX).filter((p) => /^CC-BY-/.test(p.license));
  assert.ok(by.length > 0);
  for (const p of by) {
    const sa = p.license.startsWith("CC-BY-SA-");
    const nifc = p.id.startsWith("nifc-"); // the Chopin Institute's own credit line: the institute and the file name
    const label = L.licenseLabel(p.license);
    assert.match(label, sa ? /^CC BY-SA \d\.\d$/ : /^CC BY \d\.\d$/, p.id);
    // title, author of the edition, license with link, source, and that it was changed
    assert.ok(p.attribution.includes(p.title), `${p.id}: title in the credit`);
    assert.match(p.attribution, nifc ? /Fryderyk Chopin Institute/ : /typeset by \S/, `${p.id}: typesetter in the credit`);
    assert.ok(p.attribution.includes(label) && p.attribution.includes(`creativecommons.org/licenses/${sa ? "by-sa" : "by"}/${p.license.slice(-3)}`), `${p.id}: license and link`);
    assert.ok(p.source && (nifc ? /file \S+\.krn/.test(p.attribution) : p.attribution.includes(p.source)), `${p.id}: source link`);
    assert.match(p.attribution, /\(modified\)/, `${p.id}: marked as changed`);
    assert.doesNotMatch(p.attribution, /@/, `${p.id}: no e-mail address`);
    const row = sources.split("\n").find((l) => l.startsWith(`| ${p.id} |`)) ?? "";
    assert.ok(row.includes(`| ${p.license} |`) && /\| yes/.test(row), `${p.id}: SOURCES.md row with license and credit`);
    assert.ok(notice.includes(p.file) && notice.includes(p.attribution), `${p.id}: credit in NOTICE`);
    const xml = await readScoreFile(new Uint8Array(readFileSync(join(APP, p.file))));
    assert.ok(xml.includes(label), `${p.id}: license in the file's <rights>`);
    if (!nifc) assert.ok(xml.includes(p.source), `${p.id}: source link in the file's <rights>`);
  }
  assert.equal(L.licenseLabel("PD"), "");
  assert.equal(L.licenseLabel("CC0-1.0"), "");
  assert.equal(L.licenseLabel("CC-BY-4.0"), "CC BY 4.0");
});

test("index.json: every piece has bars, a length, a tempo and a key; Korean names are Korean", () => {
  for (const p of L.parseCatalog(INDEX)) {
    assert.ok(p.bars && p.bars > 0 && p.seconds && p.seconds > 0 && p.bpm && p.tempo && p.key, `${p.id}: ${p.bars} ${p.seconds} ${p.bpm} ${p.tempo} ${p.key}`);
    for (const t of [p.titleKo, p.composerKo]) if (t !== undefined) assert.match(t, /[가-힣]/, `${p.id}: ${t}`);
  }
});

test("every library file renders in the real engine: measures and notes drawn (repeats mapped to the drawn bars), a MIDI note per played note, every bar and the piece as long as written", async () => {
  const { createEngine } = await import("../src/score/engine.ts");
  const { readScoreFile } = await import("../src/score/mxl.ts");
  const { smfToEvents, timemapMarks } = await import("../src/score/timeline.ts");
  const { barFaults, sameLength } = await import("../scripts/score_timing.ts");
  const eng = await createEngine();
  for (const p of L.parseCatalog(INDEX)) {
    const xml = await readScoreFile(new Uint8Array(readFileSync(join(APP, p.file))));
    const r = eng.load(xml, { width: 800, scale: 40, bpm: p.bpm });
    assert.ok(r, `${p.id}: loaded`);
    const marks = timemapMarks(r.timemap, r.expansion);
    assert.ok(marks.measures.length > 0, `${p.id}: has measures`);
    const drawn = new Set(Array.from(r.pages.join("").matchAll(/ id="([^"]+)"/g), (m) => m[1]));
    for (const m of marks.measures) assert.ok(drawn.has(m.id), `${p.id}: measure ${m.id} drawn`);
    const played = marks.notes.flatMap((n) => n.on); // a repeated note once per pass
    for (const id of played) assert.ok(drawn.has(id), `${p.id}: note ${id} drawn`);
    const ons = smfToEvents(r.midi).filter((e) => (e.msg[0] & 0xf0) === 0x90);
    assert.ok(ons.length > 0, `${p.id}: sounds`);
    assert.ok(ons.length <= played.length, `${p.id}: ${ons.length} note ons for ${played.length} played notes`);
    // the hands stay together, and the list says how long it plays
    assert.deepEqual(barFaults(xml, r, marks), [], `${p.id}: bars as long as written`);
    assert.ok(sameLength(p.seconds!, marks.end / 1000), `${p.id}: listed ${p.seconds} s, plays ${Math.round(marks.end / 1000)} s`);
  }
});

test("the starters are in the library, once each, easy ones first: the first eight are level 1 to 3", () => {
  const all = new Map(L.parseCatalog(JSON.parse(readFileSync(join(import.meta.dirname, "..", "score-library", "index.json"), "utf8"))).map((p) => [p.id, p]));
  assert.equal(new Set(L.STARTERS).size, L.STARTERS.length);
  for (const id of L.STARTERS) assert.ok(all.has(id), id);
  const first = L.STARTERS.slice(0, 8).map((id) => all.get(id)!.difficulty);
  assert.deepEqual(first, [...first].sort());
  assert.ok(first[0] === 1 && first[7] <= 3);
});
