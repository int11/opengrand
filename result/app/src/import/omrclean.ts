// Tidies what a sheet reader (homr, Audiveris) wrote, before the app opens it, and says which bars to check.
//   - joins several results (pages, movements) into one score, two one-staff parts into one piano part
//   - a time signature that is missing or that nearly every bar contradicts is worked out from the bar lengths
//   - a bar that is too long is mended when there is exactly one reading that fits: triplets printed without their "3"
//     (homr reads them as plain notes), padding between notes, rests at the end; otherwise it is reported
//   - bars are renumbered (an upbeat is bar 0, as on paper)
// Only the elements that are wrong are touched, so slurs, dynamics and fingerings stay as they were read.

export type OmrWarningKind =
  /** the notes of a bar are longer / shorter than the time signature allows */
  | "long" | "short"
  /** a note no piano has */
  | "pitch"
  /** the key signature changes without a double bar: a misread one turns a whole system wrong and every bar still adds up */
  | "key"
  /** a natural that leans on the note a semitone further on: readers take most double sharps and flats for naturals */
  | "double"
  /** an 8va line that the notes around it would fit better without: its end was missed or there is none */
  | "octave"
  /** mended: tuplets without their number, several bars in a row / anything else was changed to make the bar fit, which is right less often */
  | "triplets" | "trimmed"
  /** a final bar line in the middle: another piece or movement starts here */
  | "piece"
  /** nothing was read on a page (`page`; set by omr.ts) */
  | "page"
  /** the time signature was not read / did not fit and was worked out from the bars */
  | "time-added" | "time-changed"
  /** the whole score is on one staff / has more parts than a piano */
  | "one-staff" | "parts"
  /** a small staff with another version of a few bars was left out */
  | "aside"
  /** the results have no notes at all */
  | "empty";

export interface OmrWarning {
  kind: OmrWarningKind;
  /** 0-based index of the bar (ScoreOpen's `bar`); not set when it is about the whole score */
  bar?: number;
  /** the number printed at that bar */
  number?: number;
  /** 1 = the upper staff */
  staff?: number;
  /** where on paper: page of the file and line on it, both from 1 */
  page?: number;
  line?: number;
  /** the time signature worked out, e.g. "3/4" */
  time?: string;
}

/** Warnings that say "look here"; the others tell what was mended. */
export const SUSPECT: readonly OmrWarningKind[] = ["long", "short", "pitch", "key", "octave", "double", "trimmed"];

export interface CleanResult { xml: string; warnings: OmrWarning[]; bars: number }

/** One note with its chord notes, a rest, or a gap. Times in divisions. */
interface Item { el: Element; dur: number; start: number; staff: number; gap: boolean; rest: boolean }
/** Everything between two <backup>s: one voice, as a rule. `back` = the backup after it. */
interface Run { items: Item[]; start: number; end: number; back: Element | null }

const STEP: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const kids = (e: Element, tag: string): Element[] => Array.from(e.children).filter((c) => c.tagName === tag);
const kid = (e: Element, tag: string): Element | null => kids(e, tag)[0] ?? null;
const num = (e: Element, tag: string, d = 0): number => {
  const v = parseFloat(kid(e, tag)?.textContent ?? "");
  return isFinite(v) ? v : d;
};
const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

function make(near: Element, tag: string, text?: string, attrs: Record<string, string> = {}): Element {
  const e = near.ownerDocument.createElementNS(near.namespaceURI, tag);
  if (text !== undefined) e.textContent = text;
  for (const [k, v] of Object.entries(attrs)) e.setAttribute(k, v);
  return e;
}

/** Puts `el` before the first child named in `later` (MusicXML fixes the order of children). */
function put(parent: Element, el: Element, later: string[]): void {
  parent.insertBefore(el, Array.from(parent.children).find((c) => later.includes(c.tagName)) ?? null);
}

function setDur(el: Element, v: number): void {
  const d = kid(el, "duration");
  if (d) d.textContent = String(v);
}

/** Splits a bar into its voices. Grace notes take no time and are left out. */
function runsOf(m: Element): Run[] {
  const out: Run[] = [{ items: [], start: 0, end: 0, back: null }];
  let cur = 0;
  for (const el of Array.from(m.children)) {
    const run = out[out.length - 1];
    if (el.tagName === "backup") {
      run.back = el;
      cur = Math.max(0, cur - num(el, "duration"));
      out.push({ items: [], start: cur, end: cur, back: null });
    } else if (el.tagName === "forward" || (el.tagName === "note" && !kid(el, "grace") && !kid(el, "chord"))) {
      const dur = num(el, "duration");
      run.items.push({ el, dur, start: cur, staff: num(el, "staff", 1), gap: el.tagName === "forward", rest: !!kid(el, "rest") });
      run.end = cur += dur;
    }
  }
  return out.filter((r) => r.items.length || r.back);
}

const staffOf = (r: Run): number => (r.items.find((i) => !i.gap && !i.rest) ?? r.items.find((i) => !i.gap))?.staff ?? 0;
/** Where each staff's notes and rests end. */
function staffEnds(runs: Run[]): Map<number, number> {
  const out = new Map<number, number>();
  for (const r of runs) {
    const s = staffOf(r);
    if (s) out.set(s, Math.max(out.get(s) ?? 0, r.end));
  }
  return out;
}

// ---- joining ----

/** Same number of divisions per quarter everywhere, one that can hold 64ths and tuplets of 3, 5, 7 and 11: durations scaled to match. */
function sameDivisions(docs: Document[]): number {
  let D = 18480;
  const all = docs.flatMap((d) => Array.from(d.querySelectorAll("divisions")));
  for (const e of all) {
    const v = Math.round(parseFloat(e.textContent ?? ""));
    if (v > 0) D = (D * v) / gcd(D, v);
  }
  for (const doc of docs) for (const part of kids(doc.documentElement, "part")) {
    let k = D; // no <divisions>: 1 per quarter
    for (const m of kids(part, "measure")) for (const e of Array.from(m.children)) {
      if (e.tagName === "attributes") {
        const d = kid(e, "divisions");
        if (d) {
          k = D / (Math.round(parseFloat(d.textContent ?? "")) || 1);
          d.remove();
        }
        if (!e.children.length) e.remove();
        continue;
      }
      for (const x of [kid(e, "duration"), kid(e, "offset")]) if (x) x.textContent = String(Math.round((parseFloat(x.textContent ?? "") || 0) * k));
    }
  }
  return D;
}

const staves = (part: Element): number =>
  Math.max(1, ...Array.from(part.querySelectorAll("staves, note > staff")).map((e) => parseInt(e.textContent ?? "", 10) || 1));

/** Two parts of one staff each (some readers see the hands as two instruments) -> one part of two staves. */
function joinHands(doc: Document): void {
  const root = doc.documentElement;
  const [a, b, more] = kids(root, "part");
  if (!b || more || staves(a) > 1 || staves(b) > 1) return;
  const ma = kids(a, "measure"), mb = kids(b, "measure");
  for (let i = 0; i < Math.max(ma.length, mb.length); i++) {
    let m = ma[i];
    if (!m) a.appendChild((m = make(a, "measure", undefined, { number: String(i + 1) })));
    for (const n of kids(m, "note")) if (!kid(n, "staff")) put(n, make(n, "staff", "1"), ["beam", "notations", "lyric"]);
    let at = kid(m, "attributes");
    if (i === 0) {
      if (!at) m.insertBefore((at = make(m, "attributes")), m.firstChild);
      put(at, make(at, "staves", "2"), ["part-symbol", "instruments", "clef", "staff-details", "transpose"]);
    }
    for (const c of at ? kids(at, "clef") : []) c.setAttribute("number", "1");
    const src = mb[i];
    if (!src) continue;
    const runs = runsOf(m), end = runs.length ? runs[runs.length - 1].end : 0;
    const right = kids(m, "barline").find((x) => x.getAttribute("location") !== "left") ?? null;
    if (end) {
      const back = make(m, "backup");
      back.appendChild(make(m, "duration", String(end)));
      m.insertBefore(back, right);
    }
    for (const e of Array.from(src.children)) {
      if (e.tagName === "print" || e.tagName === "barline") continue;
      if (e.tagName === "attributes") {
        for (const c of Array.from(e.children)) if (c.tagName !== "clef") c.remove();
        for (const c of kids(e, "clef")) c.setAttribute("number", "2");
        if (!e.children.length) continue;
      }
      if (e.tagName === "note" || e.tagName === "direction" || e.tagName === "forward") {
        const v = kid(e, "voice");
        if (v) v.textContent = String((parseInt(v.textContent ?? "", 10) || 1) + 4);
        kid(e, "staff")?.remove();
        put(e, make(e, "staff", "2"), ["beam", "notations", "lyric", "sound"]);
      }
      m.insertBefore(e, right);
    }
  }
  b.remove();
  const list = kid(root, "part-list");
  if (list) {
    for (const g of kids(list, "part-group")) g.remove();
    for (const p of kids(list, "score-part").slice(1)) p.remove();
  }
}

/** Paper sometimes prints another version of a few bars on a small staff over the piano (ossia). Read as a part of its
 *  own it would sound together with the piano. A voice line has notes in most bars of the piece, such a staff in few. */
function dropAside(docs: Document[]): boolean {
  let bars = 0, sounding = 0;
  const aside: Element[] = [];
  for (const d of docs) {
    const ps = kids(d.documentElement, "part"), piano = ps.find((p) => staves(p) > 1);
    bars += kids(piano ?? ps[0] ?? d.documentElement, "measure").length;
    for (const p of ps) if (staves(p) < 2) {
      if (!piano) return false;
      aside.push(p);
      sounding += kids(p, "measure").filter((m) => m.querySelector("note > pitch")).length;
    }
  }
  if (!aside.length || sounding * 4 >= bars) return false;
  for (const p of aside) {
    const list = kid(p.parentNode as Element, "part-list");
    for (const e of list ? kids(list, "score-part") : []) if (e.getAttribute("id") === p.getAttribute("id")) e.remove();
    p.remove();
  }
  return sounding > 0;
}

/** The bars of the later results behind those of the first, the piano behind the piano also where a page has another
 *  part over it; a part one of them does not have gets empty bars. */
function joinPages(docs: Document[]): void {
  const first = docs[0].documentElement;
  for (const doc of docs.slice(1)) {
    // paper repeats the key on every line, so a page or movement read without one is in C (not in the key before it)
    for (const p of kids(doc.documentElement, "part")) {
      const m = kid(p, "measure");
      if (!m || kids(m, "attributes").some((a) => kid(a, "key"))) continue;
      let at = kid(m, "attributes");
      if (!at) m.insertBefore((at = make(m, "attributes")), m.firstChild);
      const key = make(at, "key");
      key.appendChild(make(at, "fifths", "0"));
      put(at, key, ["time", "staves", "part-symbol", "instruments", "clef", "staff-details", "transpose", "directive", "measure-style"]);
    }
    const have = kids(first, "part"), all = kids(doc.documentElement, "part"), left = [...all];
    const take = (ok: (p: Element) => boolean) => { const i = left.findIndex(ok); return i < 0 ? undefined : left.splice(i, 1)[0]; };
    // a page with a single part continues the only part there is, whatever its staves
    const next = have.map((h) => (have.length === 1 && all.length === 1 ? take(() => true) : take((p) => staves(p) > 1 === staves(h) > 1)));
    const n = Math.max(0, ...all.map((p) => kids(p, "measure").length));
    have.forEach((p, i) => {
      for (let k = 0; k < n; k++) p.appendChild(next[i] ? docs[0].importNode(kids(next[i]!, "measure")[k] ?? make(p, "measure"), true) : make(p, "measure"));
    });
    // parts only this page has: their notes would be lost silently, so they come along after empty bars
    left.forEach((p, i) => {
      const id = `P${have.length + i + 1}`, el = make(first, "part", undefined, { id });
      for (let k = kids(have[0], "measure").length - n; k > 0; k--) el.appendChild(make(first, "measure"));
      const ms = kids(p, "measure");
      for (let k = 0; k < n; k++) el.appendChild(ms[k] ? docs[0].importNode(ms[k], true) : make(first, "measure"));
      first.appendChild(el);
      const sp = make(first, "score-part", undefined, { id });
      sp.appendChild(make(first, "part-name", ""));
      kid(first, "part-list")?.appendChild(sp);
    });
  }
}

// ---- time signatures ----

interface Meter { beats: number; type: number; el: Element | null }
/** Length in divisions, 0 = free time */
const meterLen = (m: Meter, D: number): number => (m.beats * 4 * D) / m.type;

function readMeter(el: Element): Meter {
  const beats = (kid(el, "beats")?.textContent ?? "").split("+").reduce((a, v) => a + (parseInt(v, 10) || 0), 0);
  return { beats, type: num(el, "beat-type", 4) || 4, el };
}

/** The usual signature for a bar this long, or null. Three-note beams tell 6/8 from 3/4. */
function meterFor(len: number, D: number, threes: boolean): Meter | null {
  const q = len / D;
  const [beats, type] = q === 3 && threes ? [6, 8] : Number.isInteger(q) && q >= 2 && q <= 7 ? (q === 6 ? [12, 8] : [q, 4]) : q === 1.5 || q === 4.5 || q === 2.5 || q === 3.5 ? [q * 2, 8] : [0, 0];
  return beats ? { beats, type, el: null } : null;
}

/** Most of the beams in these bars hold three eighth notes. */
function beamsOfThree(ms: Element[]): boolean {
  let three = 0, other = 0, n = 0;
  for (const e of ms.flatMap((m) => Array.from(m.querySelectorAll("note")))) {
    const b = kids(e, "beam").find((x) => (x.getAttribute("number") ?? "1") === "1")?.textContent;
    if (!b || kid(e, "chord") || kid(e, "time-modification")) continue;
    n = b === "begin" ? 1 : n + 1;
    if (b === "end") n === 3 ? three++ : other++;
  }
  return three > other;
}

function setMeter(m: Element, mt: Meter): void {
  let at = kid(m, "attributes");
  if (!at) m.insertBefore((at = make(m, "attributes")), kid(m, "print")?.nextSibling ?? m.firstChild);
  kid(at, "time")?.remove();
  const el = make(at, "time");
  el.append(make(at, "beats", String(mt.beats)), make(at, "beat-type", String(mt.type)));
  put(at, el, ["staves", "part-symbol", "instruments", "clef", "staff-details", "transpose", "directive", "measure-style"]);
}

/** The length both hands agree on: the shortest staff (a hand with unmarked triplets reads too long). */
function agreedLen(m: Element): number {
  const e = [...staffEnds(runsOf(m)).values()].filter((v) => v > 0);
  return e.length ? Math.min(...e) : 0;
}

/** The signature in force in every bar; missing and contradicted ones are replaced in the document. */
function meters(ms: Element[], D: number, warn: (w: OmrWarning) => void, tops: ReadonlySet<number>): Meter[] {
  const free: Meter = { beats: 0, type: 4, el: null };
  const starts: { at: number; mt: Meter }[] = [];
  ms.forEach((m, i) => {
    for (const at of kids(m, "attributes")) {
      const el = kid(at, "time");
      if (!el) continue;
      const mt = readMeter(el), old = starts[starts.length - 1]?.mt;
      // paper prints none at the top of a page that goes on; a reader that sees one page only makes one up from the
      // notes and cannot tell 3/4 from 6/8
      const madeUp = !!old && tops.has(i) && !ended(ms[i - 1]) && meterLen(old, D) === meterLen(mt, D);
      if (old && ((old.beats === mt.beats && old.type === mt.type) || madeUp)) el.remove();
      else starts.push({ at: i, mt });
    }
  });
  if (starts[0]?.at !== 0) starts.unshift({ at: 0, mt: free });
  const out: Meter[] = [];
  starts.forEach((s, k) => {
    const seg = ms.slice(s.at, starts[k + 1]?.at ?? ms.length);
    const lens = seg.map(agreedLen).filter((v) => v > 0);
    const n = new Map<number, number>();
    for (const l of lens) n.set(l, (n.get(l) ?? 0) + 1);
    const [len, most] = [...n].sort((a, b) => b[1] - a[1])[0] ?? [0, 0];
    const now = meterLen(s.mt, D), missing = !s.mt.el;
    const wrong = now > 0 && lens.length >= 4 && most >= 0.75 * lens.length && (n.get(now) ?? 0) <= 0.1 * lens.length;
    if ((missing && most > 0) || wrong) {
      const mt = meterFor(len, D, beamsOfThree(seg));
      if (mt) {
        setMeter(seg[0], mt);
        warn({ kind: missing ? "time-added" : "time-changed", bar: s.at, time: `${mt.beats}/${mt.type}` });
        s.mt = mt;
      }
    }
    for (const _ of seg) out.push(s.mt);
  });
  return out;
}

// ---- bars ----

const beam1 = (i: Item): string => kids(i.el, "beam").find((b) => (b.getAttribute("number") ?? "1") === "1")?.textContent ?? "";
const marked = (i: Item): boolean => !!kid(i.el, "time-modification");
const TYPE: Record<string, number> = { whole: 4, half: 2, quarter: 1, eighth: 1 / 2, "16th": 1 / 4, "32nd": 1 / 8, "64th": 1 / 16 };
/** What the note head, flags and dots say, without any tuplet; 0 = not known. */
function printed(i: Item, D: number): number {
  const type = kid(i.el, "type");
  if (!type && !marked(i)) return i.dur;
  const v = (TYPE[type?.textContent?.trim() ?? ""] ?? 0) * D * (2 - 2 ** -kids(i.el, "dot").length);
  return Number.isInteger(v) ? v : 0;
}

/** One way to read a stretch of a voice. `n` notes in the time of `normal` (0: no tuplet, undefined: as it was read). */
interface Reading { len: number; cost: number; normal?: number; noGaps?: boolean; drop?: boolean }
interface Unit { items: Item[]; ways: Reading[] }

/** How many plain notes `n` tuplet notes may stand for. `eighth` is set in 6/8 and the like. */
function normals(n: number, isEighth: boolean, eighth: number): number[] {
  if (n === 2) return eighth && isEighth ? [3] : [];
  if (n === 3) return eighth && isEighth ? [] : [2];
  if (n === 4) return eighth ? [3] : [];
  if (n === 6) return eighth && isEighth ? [] : [4];
  const out: number[] = [];
  for (let p = 1; p < n; p *= 2) for (const v of [p, p * 3]) if (v < n && v * 2 > n) out.push(v);
  return out;
}

/** The voice in stretches that are read as one: beamed groups, a rest with the two notes beamed after it (or before),
 *  unbeamed notes with a tuplet sign, single notes, gaps. */
function unitsOf(items: Item[], D: number, eighth: number): Unit[] {
  const out: Unit[] = [];
  const len = (l: Item[]) => l.reduce((a, i) => a + i.dur, 0);
  const lastNote = items.reduce((a, i, k) => (i.gap || i.rest ? a : k), -1);
  for (let i = 0; i < items.length; ) {
    let n = 1;
    if (items[i].gap) {
      out.push({ items: [items[i]], ways: [{ len: items[i].dur, cost: 0 }, { len: 0, cost: 0.4, drop: true }] });
      i++;
      continue;
    }
    const at = (k: number) => (items[k] ? beam1(items[k]) : "");
    const closes = (k: number) => { while (items[k] && (at(k) === "continue" || (items[k].gap && k > i) || (k === i && at(k) === "begin"))) k++; return at(k) === "end" ? k : -1; };
    const end = at(i) === "begin" ? closes(i) : -1;
    if (end > 0) n = end - i + 1;
    else if (items[i].rest && at(i + 1) === "begin" && at(i + 2) === "end") n = 3;
    else if (marked(items[i]) && !at(i)) while (items[i + n] && !items[i + n].gap && marked(items[i + n]) && !at(i + n)) n++;
    if (n === 2 && !eighth && items[i + 2]?.rest) n = 3;
    const g = items.slice(i, i + n), notes = g.filter((x) => !x.gap), base = notes.map((x) => printed(x, D));
    const asRead = len(notes), gaps = len(g) - asRead;
    const ways: Reading[] = [{ len: asRead, cost: 0, noGaps: true }];
    // a gap inside a beam is the reader's clock waiting for the other hand
    if (gaps) ways.push({ len: asRead + gaps, cost: 0.2 });
    if (base.every((b) => b > 0)) {
      if (notes.some(marked)) ways.push({ len: base.reduce((a, b) => a + b, 0), cost: 1, normal: 0, noGaps: true });
      const same = base.every((b) => b === base[0]) && notes.every((x) => !kid(x.el, "dot"));
      if (same) for (const normal of normals(notes.length, base[0] === D / 2, eighth)) ways.push({ len: base[0] * normal, cost: 1, normal, noGaps: true });
    }
    if (i > lastNote && lastNote >= 0) ways.push({ len: 0, cost: 0.6, drop: true }); // a rest at the end that fills up
    out.push({ items: g, ways: ways.filter((w, k) => ways.findIndex((o) => o.len === w.len) === k) });
    i += n;
  }
  return out;
}

/** The cheapest way to read the voice so that it lasts `len`; null when there is none or two are equally good. */
function fit(units: Unit[], len: number): Reading[] | null {
  interface Best { cost: number; ways: Reading[]; tie: boolean }
  let sums = new Map<number, Best>([[0, { cost: 0, ways: [], tie: false }]]);
  for (const u of units) {
    const next = new Map<number, Best>();
    for (const [sum, b] of sums) for (const w of u.ways) {
      const v = sum + w.len, cost = b.cost + w.cost, o = next.get(v);
      if (v > len) continue;
      if (o && Math.abs(o.cost - cost) < 1e-6) o.tie = true;
      else if (!o || cost < o.cost) next.set(v, { cost, ways: [...b.ways, w], tie: b.tie });
    }
    sums = next;
  }
  const r = sums.get(len);
  return r && !r.tie ? r.ways : null;
}

/** The chord a note starts: itself and the notes marked <chord>. */
function chordOf(el: Element): Element[] {
  const out = [el];
  for (let n = el.nextElementSibling; n && n.tagName === "note" && kid(n, "chord"); n = n.nextElementSibling) out.push(n);
  return out;
}

/** Writes a stretch of notes as `notes.length` in the time of `normal`, or as plain notes (0). */
function retune(notes: Item[], normal: number, D: number): void {
  const n = notes.length, base = printed(notes[0], D);
  notes.forEach((it, k) => {
    it.dur = normal ? Math.round(((k + 1) * base * normal) / n) - Math.round((k * base * normal) / n) : printed(it, D);
    for (const e of chordOf(it.el)) {
      setDur(e, it.dur);
      kid(e, "time-modification")?.remove();
      for (const no of kids(e, "notations")) {
        for (const t of kids(no, "tuplet")) t.remove();
        if (!no.children.length) no.remove();
      }
      if (!normal) continue;
      const tm = make(e, "time-modification");
      tm.append(make(e, "actual-notes", String(n)), make(e, "normal-notes", String(normal)));
      put(e, tm, ["stem", "notehead", "notehead-text", "staff", "beam", "notations", "lyric", "play"]);
    }
    if (!normal || (k && k < n - 1)) return;
    let no = kid(it.el, "notations");
    if (!no) put(it.el, (no = make(it.el, "notations")), ["lyric", "play"]);
    no.appendChild(make(it.el, "tuplet", undefined, k ? { type: "stop" } : { type: "start", bracket: "no", "show-number": n === 3 || n === 6 ? "none" : "actual" }));
  });
}

/** Mends a voice that is longer or shorter than the bar when one reading fits better than all others. */
function refit(run: Run, len: number, D: number, eighth: number): "triplets" | "trimmed" | null {
  const units = unitsOf(run.items, D, eighth);
  const ways = fit(units, len);
  const drop = (list: Item[]) => {
    for (const i of list) i.el.remove();
    run.items = run.items.filter((i) => !list.includes(i));
  };
  if (ways) {
    let how: "triplets" | "trimmed" = "trimmed", moved = run.items.some((i) => i.gap);
    units.forEach((u, k) => {
      const w = ways[k];
      if (w.drop) { moved = true; return drop(u.items); }
      if (w.noGaps) drop(u.items.filter((i) => i.gap));
      if (w.normal === undefined) return;
      retune(u.items.filter((i) => !i.gap), w.normal, D);
      how = "triplets";
    });
    return moved ? "trimmed" : how;
  }
  const over = run.end - len;
  if (over <= 0) return null;
  // a run of equal notes that fills the bar exactly as triplets, however its beams were read
  const same = run.items;
  if (same.length % 3 === 0 && over * 3 === run.end && same.every((i) => !i.gap && !marked(i) && !kid(i.el, "dot") && i.dur === same[0].dur && i.dur === printed(i, D))) {
    for (let i = 0; i < same.length; i += 3) retune(same.slice(i, i + 3), 2, D);
    return "triplets";
  }
  // the only gap, longer than what is too much
  const gaps = same.filter((i) => i.gap);
  if (gaps.length === 1 && gaps[0].dur > over) {
    setDur(gaps[0].el, (gaps[0].dur -= over));
    return "trimmed";
  }
  return null;
}

/** Writes the voices anew after items were moved: gaps from the start times, every voice from the start of the bar. What
 *  stands before a note (clef, dynamics, grace notes) stays before it. Only for bars where every voice starts at 0. */
function relay(m: Element, runs: Run[]): void {
  const lead = new Map<Item, Element[]>(), last = runs.flatMap((r) => r.items.filter((i) => !i.gap));
  const owner = new Map(last.map((i) => [i.el, i]));
  const tail: Element[] = [];
  let wait: Element[] = [], head: Element[] | null = [], cur: Item | null = null;
  const front: Element[] = [];
  for (const el of Array.from(m.children)) {
    const it = owner.get(el);
    if (it) {
      if (head) { front.push(...head); head = null; }
      lead.set(it, [...wait, ...chordOf(el)]);
      wait = [];
      cur = it;
    } else if (el.tagName === "backup" || el.tagName === "forward") {
      if (cur && wait.length) lead.get(cur)!.push(...wait);
      if (!cur) wait = wait.concat();
      else wait = [];
    } else if (el.tagName === "barline" && el.getAttribute("location") !== "left") tail.push(el);
    else if (el.tagName === "note" && kid(el, "chord")) continue;
    else if (head && el.tagName !== "note") head.push(el);
    else wait.push(el);
  }
  tail.unshift(...wait);
  const order = [...front, ...(head ?? [])];
  const say = (tag: string, dur: number) => {
    const e = make(m, tag);
    e.appendChild(make(m, "duration", String(dur)));
    order.push(e);
    return e;
  };
  const kept = runs.filter((r) => r.items.some((i) => !i.gap));
  kept.forEach((r, k) => {
    let t = 0;
    const items: Item[] = [];
    for (const i of r.items.filter((x) => !x.gap)) {
      if (i.start > t) items.push({ el: say("forward", i.start - t), dur: i.start - t, start: t, staff: i.staff, gap: true, rest: false });
      order.push(...lead.get(i)!);
      items.push(i);
      t = i.start + i.dur;
    }
    r.items = items;
    r.start = 0;
    r.end = t;
    r.back = k < kept.length - 1 ? say("backup", t) : null;
  });
  runs.splice(0, runs.length, ...kept);
  m.replaceChildren(...order, ...tail);
}

/** A reader that has two voices on one staff sometimes gives part of a beam to the other voice: such notes (a beam that
 *  goes on or ends without having begun) go back where the beam was left. */
function joinBeams(runs: Run[]): boolean {
  let moved = false;
  for (const b of runs) {
    let open = false;
    for (const it of b.items.slice()) {
      if (it.gap) continue;
      const s = beam1(it);
      if (s === "begin") open = true;
      if ((s !== "continue" && s !== "end") || open) { if (s === "end") open = false; continue; }
      const staff = staffOf(b);
      const free = (a: Run) => {
        if (a === b || a.start || staffOf(a) !== staff) return false;
        const notes = a.items.filter((i) => !i.gap);
        const before = notes.filter((i) => i.start < it.start).pop(), after = notes.find((i) => i.start >= it.start);
        return !!before && !!beam1(before) && before.start + before.dur <= it.start && (!after || (after.start >= it.start + it.dur && after.start > it.start));
      };
      const to = runs.find(free);
      if (!to) continue;
      const list = to.items.filter((i) => !i.gap), at = list.filter((i) => i.start < it.start).length;
      const set = (i: Item, v: string) => { const e = kids(i.el, "beam").find((x) => (x.getAttribute("number") ?? "1") === "1"); if (e) e.textContent = v; };
      if (beam1(list[at - 1]) === "end") set(list[at - 1], "continue");
      if (s === "continue" && !/continue|end/.test(list[at] ? beam1(list[at]) : "")) set(it, "end");
      if (s === "end" && list[at] && /continue|end/.test(beam1(list[at]))) set(it, "continue");
      const voice = kid(list[0].el, "voice")?.textContent;
      if (voice) for (const e of chordOf(it.el)) { const v = kid(e, "voice"); if (v) v.textContent = voice; }
      list.splice(at, 0, it);
      to.items = list;
      to.end = Math.max(to.end, it.start + it.dur);
      b.items = b.items.filter((i) => i !== it);
      moved = true;
    }
  }
  return moved;
}

/** Takes out time in which no voice goes on: the reader's clock ran along a long note because the short one that starts
 *  with it (one head, two stems) was not seen. True when the bar then has its right length. */
function closeUp(runs: Run[], over: number): boolean {
  const notes = runs.map((r) => r.items.filter((i) => !i.gap));
  const at = [...new Set(notes.flat().map((i) => i.start))].sort((a, b) => a - b);
  const slack: { t: number; by: number }[] = [];
  for (let k = 0; k + 1 < at.length; k++) {
    let by = at[k + 1] - at[k] - Math.min(...notes.flat().map((i) => i.dur));
    for (const v of notes) {
      const n = v.findIndex((i) => i.start > at[k]);
      if (n > 0) by = Math.min(by, v[n].start - v[n - 1].start - v[n - 1].dur);
      else if (n < 0 && v.length && v[v.length - 1].start + v[v.length - 1].dur > at[k + 1]) by = 0;
    }
    if (by > 0) slack.push({ t: at[k], by });
  }
  const all = slack.reduce((a, s) => a + s.by, 0), fits = slack.filter((s) => s.by >= over);
  const cuts = all === over ? slack : fits.length === 1 ? [{ t: fits[0].t, by: over }] : [];
  if (!cuts.length) return false;
  for (const i of notes.flat()) i.start -= cuts.reduce((a, c) => a + (c.t < i.start ? c.by : 0), 0);
  runs.forEach((r, k) => { r.items = notes[k]; });
  return true;
}

/** In 9/8 and the like: two beamed eighths on a beat with an eighth's time open behind them are a duplet whose "2" was
 *  not read (a rest would be printed). */
function duplets(runs: Run[], D: number): boolean {
  let any = false;
  for (const r of runs) {
    for (let k = 0; k + 2 < r.items.length; k++) {
      const [a, b, g] = r.items.slice(k, k + 3);
      if (!g.gap || g.dur !== D / 2 || a.start % (1.5 * D) || beam1(a) !== "begin" || beam1(b) !== "end") continue;
      if ([a, b].some((i) => i.gap || marked(i) || i.dur !== D / 2 || printed(i, D) !== D / 2)) continue;
      retune([a, b], 3, D);
      b.start = a.start + a.dur;
      g.el.remove();
      r.items.splice(k + 2, 1);
      any = true;
    }
  }
  return any;
}

/** In the only voice of a staff a gap is a misread length (a rest would be printed): the note before it lasts longer. */
function fillGaps(runs: Run[], D: number): void {
  for (const r of runs) {
    if (runs.some((o) => o !== r && staffOf(o) === staffOf(r))) continue;
    for (let k = 0; k + 1 < r.items.length; k++) {
      const a = r.items[k], g = r.items[k + 1];
      if (!g.gap || a.gap || a.rest || marked(a) || kid(a.el, "dot") || a.dur !== printed(a, D) || (g.dur !== a.dur && g.dur * 2 !== a.dur)) continue;
      const type = Object.keys(TYPE).find((t) => TYPE[t] * D === (g.dur === a.dur ? 2 : 1) * a.dur);
      if (!type) continue;
      a.dur += g.dur;
      for (const e of chordOf(a.el)) {
        setDur(e, a.dur);
        const t = kid(e, "type");
        if (t) t.textContent = type;
        if (g.dur * 2 === a.dur - g.dur) put(e, make(e, "dot"), ["accidental", "time-modification", "stem", "notehead", "notehead-text", "staff", "beam", "notations", "lyric", "play"]);
      }
      if (kids(a.el, "beam").length > 1) kids(a.el, "beam").slice(1).forEach((b) => b.remove());
      g.el.remove();
      r.items.splice(k + 1, 1);
    }
  }
}

/** A repeat sign, a double bar or a volta edge on this side of the bar. */
function edge(m: Element | undefined, side: "left" | "right"): boolean {
  return !!m && kids(m, "barline").some((b) => (b.getAttribute("location") ?? "right") === side && (kid(b, "repeat") || kid(b, "ending") || /^(light-light|light-heavy|heavy-light|heavy-heavy)$/.test(kid(b, "bar-style")?.textContent ?? "")));
}

/** A bar closed by a final bar line that is no repeat. */
function ended(m: Element): boolean {
  return kids(m, "barline").some((b) => b.getAttribute("location") !== "left" && /^(light-heavy|heavy-heavy)$/.test(kid(b, "bar-style")?.textContent?.trim() ?? "") && !kid(b, "repeat"));
}

function midiOf(n: Element): number | null {
  const p = kid(n, "pitch");
  return p ? (STEP[kid(p, "step")?.textContent?.trim() ?? ""] ?? 0) + num(p, "alter") + 12 * (num(p, "octave", 4) + 1) : null;
}

function checkBars(ms: Element[], mt: Meter[], D: number, warn: (w: OmrWarning) => void): void {
  const n = ms.length;
  /** bars where every staff ends early: fine for an upbeat and for the two halves of a bar cut by a repeat sign */
  const cut: { bar: number; len: number }[] = [];
  ms.forEach((m, bar) => {
    for (const note of kids(m, "note")) {
      const k = midiOf(note);
      if (k !== null && (k < 21 || k > 108)) { warn({ kind: "pitch", bar, staff: num(note, "staff", 1) }); break; }
    }
    const len = meterLen(mt[bar], D);
    if (!len) return;
    const runs = runsOf(m), eighth = mt[bar].type === 8 && mt[bar].beats % 3 === 0 ? D / 2 : 0;
    const straight = runs.every((r) => r.start === 0);
    if (straight && joinBeams(runs)) relay(m, runs);
    const over = Math.max(0, ...runs.map((r) => r.end)) - len;
    if (straight && over > 0 && closeUp(runs, over)) {
      relay(m, runs);
      warn({ kind: "trimmed", bar });
    }
    const was = staffEnds(runs), full = [...was.values()].some((e) => e >= len);
    let end = 0;
    runs.forEach((r, k) => {
      const staff = staffOf(r) || 1;
      // a hand that ends early while the other does not, or that waits inside a beam (an upbeat does neither)
      const early = r.end < len && r.end === was.get(staff) && (full || r.items.some((i) => i.gap));
      if (r.end > len || early) {
        // a voice that does not start with the bar follows from what stands before it: not touched
        const how = r.start === 0 && (!r.back || (runs[k + 1]?.start ?? 0) === 0) ? refit(r, len, D, eighth) : null;
        if (how) {
          r.end = len;
          if (r.back) setDur(r.back, len);
        }
        if (how || !early) warn({ kind: how ?? "long", bar, staff });
      }
      end = Math.max(end, r.end);
    });
    if (end === len) {
      if (eighth && duplets(runs, D)) warn({ kind: "triplets", bar });
      fillGaps(runs, D);
    }
    const ends = [...staffEnds(runs)].filter(([, e]) => e > 0);
    if (ends.length && ends.every(([, e]) => e === ends[0][1]) && end < len) cut.push({ bar, len: end / len });
    else for (const [staff, e] of ends) if (e < len) warn({ kind: "short", bar, staff });
  });
  for (const c of cut) {
    if (c.bar === 0) { ms[0].setAttribute("implicit", "yes"); continue; }
    const m = ms[c.bar];
    const atEdge = c.bar === n - 1 || edge(m, "right") || edge(m, "left") || edge(ms[c.bar - 1], "right") || edge(ms[c.bar + 1], "left");
    if (!atEdge || !cut.some((o) => o !== c && Math.abs(o.len + c.len - 1) < 1e-6)) warn({ kind: "short", bar: c.bar });
  }
}

/** Drops key signatures that repeat the one in force (readers write one per page) and reports doubtful changes. */
function checkKeys(ms: Element[], warn: (w: OmrWarning) => void): void {
  let old = "";
  ms.forEach((m, bar) => {
    for (const at of kids(m, "attributes")) for (const k of kids(at, "key")) {
      const v = `${k.getAttribute("number") ?? ""}:${kid(k, "fifths")?.textContent?.trim()}`;
      if (v === old) k.remove();
      else if (old && !edge(m, "left") && !edge(ms[bar - 1], "right")) warn({ kind: "key", bar });
      old = v;
    }
  });
}

const PLACE = "data-place";
/** Notes on every bar which page and line it is on: the lines are known from the breaks the reader wrote. */
function markPlaces(doc: Document, page: number): void {
  for (const p of kids(doc.documentElement, "part")) {
    let line = 1, on = page;
    kids(p, "measure").forEach((m, i) => {
      const br = kid(m, "print");
      if (i && br?.getAttribute("new-page") === "yes") { on++; line = 1; }
      else if (i && br?.getAttribute("new-system") === "yes") line++;
      m.setAttribute(PLACE, `${on} ${line}`);
    });
  }
}

const LETTERS = "CDEFGAB", SHARPS = "FCGDAEB";
/** The step of a note counted in white keys, and its alteration; null for a rest. */
function stepOf(n: Element): { step: number; alter: number; letter: string } | null {
  const p = kid(n, "pitch"), letter = p && kid(p, "step")?.textContent?.trim();
  return p && letter ? { step: LETTERS.indexOf(letter) + 7 * num(p, "octave", 4), alter: num(p, "alter"), letter } : null;
}

/** Naturals that are probably double sharps or flats: the key alters the step, and the voice goes on to the next step in
 *  that direction (F natural to G sharp is hardly written, F double sharp to G sharp is). Two naturals do that by rights:
 *  the leading note of a minor key with flats and the lowered sixth of a major key with sharps. */
function checkDoubles(ms: Element[], warn: (w: OmrWarning) => void): void {
  let key = 0;
  ms.forEach((m, bar) => {
    for (const at of kids(m, "attributes")) { const k = kid(at, "key"); if (k) key = num(k, "fifths"); }
    if (!key) return;
    const dir = Math.sign(key), altered = (dir > 0 ? SHARPS.slice(0, key) : SHARPS.slice(key)).replace(SHARPS[dir > 0 ? key - 3 : key + 9] ?? "", "");
    for (const r of runsOf(m)) {
      const chords = r.items.filter((i) => !i.gap).map((i) => (i.rest ? [] : chordOf(i.el).map(stepOf)));
      chords.forEach((c, k) => {
        const near = [...(chords[k - 1] ?? []), ...(chords[k + 1] ?? [])];
        for (const n of c) {
          if (!n || n.alter || !altered.includes(n.letter)) continue;
          if (near.some((o) => o && o.step === n.step + dir && o.alter === dir) && !near.some((o) => o && (o.step === n.step - dir || (o.step === n.step && o.alter)))) warn({ kind: "double", bar, staff: staffOf(r) || 1 });
        }
      });
    }
  });
}

/** 8va lines with a jump of about an octave at both ends that go away without the line. */
function checkOctaves(ms: Element[], warn: (w: OmrWarning) => void): void {
  for (const staff of [1, 2]) {
    let last: number | null = null, open: { bar: number; into: number; first: boolean } | null = null, leave: { bar: number; into: number } | null = null, sign = 0;
    ms.forEach((m, bar) => {
      // in the order of the document, the first voice of the staff: directions stand where they take effect
      let voice = "";
      for (const el of Array.from(m.children)) {
        if (el.tagName === "direction" && num(el, "staff", 1) === staff) {
          for (const o of Array.from(el.querySelectorAll("octave-shift"))) {
            const type = o.getAttribute("type");
            if (type === "stop") { if (open && !open.first) leave = open; open = null; }
            else if (last !== null) { sign = type === "down" ? 1 : -1; open = { bar, into: last, first: true }; leave = null; }
          }
        }
        if (el.tagName !== "note" || num(el, "staff", 1) !== staff || kid(el, "chord") || kid(el, "grace") || kid(el, "rest")) continue;
        const v = kid(el, "voice")?.textContent ?? "";
        if (voice && v !== voice) continue;
        voice = v;
        const all = chordOf(el).map(midiOf).filter((x): x is number => x !== null);
        if (!all.length) continue;
        const p = staff === 1 ? Math.max(...all) : Math.min(...all);
        if (open?.first) { open.into = (p - open.into) * sign; open.first = false; }
        if (leave) {
          if (leave.into >= 10 && ((last ?? p) - p) * sign >= 10) warn({ kind: "octave", bar: leave.bar, staff });
          leave = null;
        }
        last = p;
      }
    });
  }
}

/** Joins and tidies the readers' results (in page order). `pages`: the page each of them is of, when it is one page
 *  each. Throws when one is not a MusicXML score. */
export function cleanScore(xmls: string[], title = "", pages?: readonly number[]): CleanResult {
  const docs = xmls.map((x) => {
    const d = new DOMParser().parseFromString(x, "text/xml");
    if (d.documentElement.tagName !== "score-partwise") throw new Error("not a MusicXML score");
    return d;
  });
  if (!docs.length) throw new Error("no score");
  const warnings: OmrWarning[] = [];
  const warn = (w: OmrWarning) => { if (!warnings.some((o) => o.kind === w.kind && o.bar === w.bar)) warnings.push(w); };
  const D = sameDivisions(docs);
  if (pages) docs.forEach((d, i) => markPlaces(d, pages[i]));
  docs.forEach(joinHands);
  if (dropAside(docs)) warn({ kind: "aside" });
  /** the first bars of the results */
  const starts = new Set<number>();
  docs.reduce((n, d) => { starts.add(n); return n + Math.max(0, ...kids(d.documentElement, "part").map((p) => kids(p, "measure").length)); }, 0);
  joinPages(docs);
  const root = docs[0].documentElement;
  const parts = kids(root, "part");
  if (!root.querySelector("note > pitch")) warn({ kind: "empty" });
  else if (parts.length > 1) warn({ kind: "parts" });
  else if (parts[0] && staves(parts[0]) < 2) warn({ kind: "one-staff" });
  parts.forEach((p) => {
    const ms = kids(p, "measure");
    if (!ms.length) return;
    checkKeys(ms, warn);
    // inside a page a piece starts with a time signature; without one the final bar line was misread
    ms.forEach((m, i) => { if (i && !edge(m, "left") && ended(ms[i - 1]) && (starts.has(i) || kids(m, "attributes").some((a) => kid(a, "time")))) warn({ kind: "piece", bar: i }); });
    let at = kid(ms[0], "attributes");
    if (!at) ms[0].insertBefore((at = make(ms[0], "attributes")), kid(ms[0], "print")?.nextSibling ?? ms[0].firstChild);
    at.insertBefore(make(at, "divisions", String(D)), at.firstChild);
    checkBars(ms, meters(ms, D, warn, starts), D, warn);
    checkDoubles(ms, warn);
    checkOctaves(ms, warn);
    const up = ms[0].getAttribute("implicit") === "yes" ? 0 : 1;
    ms.forEach((m, i) => m.setAttribute("number", String(i + up)));
    for (const w of warnings) if (w.bar !== undefined) {
      w.number ??= w.bar + up;
      const at = ms[w.bar]?.getAttribute(PLACE)?.split(" ");
      if (at) [w.page, w.line] = at.map(Number);
    }
    for (const m of ms) m.removeAttribute(PLACE);
  });
  if (title) {
    kid(root, "work")?.remove();
    kid(root, "movement-title")?.remove();
    put(root, make(root, "movement-title", title), ["identification", "defaults", "credit", "part-list", "part"]);
  }
  // a figure in tuplets goes on for bars; one bar that only fits that way was as often misread in another place
  const figure = new Set(warnings.filter((w) => w.kind === "triplets").map((w) => w.bar!));
  for (const w of warnings) if (w.kind === "triplets" && !figure.has(w.bar! - 1) && !figure.has(w.bar! + 1)) w.kind = "trimmed";
  for (let i = warnings.length - 1; i > 0; i--) if (warnings.findIndex((o) => o.kind === warnings[i].kind && o.bar === warnings[i].bar) < i) warnings.splice(i, 1);
  warnings.sort((a, b) => (a.bar ?? -1) - (b.bar ?? -1));
  const xml = new XMLSerializer().serializeToString(docs[0]).replace(/^<\?xml[^>]*\?>\s*/, "");
  return { xml: `<?xml version="1.0" encoding="UTF-8"?>\n${xml}`, warnings, bars: kids(parts[0] ?? root, "measure").length };
}
