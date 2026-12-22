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
  /** mended: triplets without a number, padding or rests taken out */
  | "triplets" | "trimmed"
  /** the time signature was not read / did not fit and was worked out from the bars */
  | "time-added" | "time-changed"
  /** the whole score is on one staff / has more parts than a piano */
  | "one-staff" | "parts"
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
  /** the time signature worked out, e.g. "3/4" */
  time?: string;
}

/** Warnings that say "look here"; the others tell what was mended. */
export const SUSPECT: readonly OmrWarningKind[] = ["long", "short", "pitch", "key"];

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

/** Same number of divisions per quarter everywhere, one that can hold triplets: durations scaled to match. */
function sameDivisions(docs: Document[]): number {
  let D = 24;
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

/** The bars of the later results behind those of the first; a part one of them does not have gets empty bars. */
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
    const have = kids(first, "part"), next = kids(doc.documentElement, "part");
    const n = Math.max(0, ...next.map((p) => kids(p, "measure").length));
    have.forEach((p, i) => {
      for (let k = 0; k < n; k++) p.appendChild(next[i] ? docs[0].importNode(kids(next[i], "measure")[k] ?? make(p, "measure"), true) : make(p, "measure"));
    });
    // parts only this page has: their notes would be lost silently, so they come along after empty bars
    next.slice(have.length).forEach((p, i) => {
      const id = `P${have.length + i + 1}`, el = make(first, "part", undefined, { id });
      for (let k = kids(have[0], "measure").length - n; k > 0; k--) el.appendChild(make(first, "measure"));
      for (const m of kids(p, "measure")) el.appendChild(docs[0].importNode(m, true));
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
function meters(ms: Element[], D: number, warn: (w: OmrWarning) => void): Meter[] {
  const free: Meter = { beats: 0, type: 4, el: null };
  const starts: { at: number; mt: Meter }[] = [];
  ms.forEach((m, i) => {
    for (const at of kids(m, "attributes")) {
      const el = kid(at, "time");
      if (!el) continue;
      const mt = readMeter(el), old = starts[starts.length - 1]?.mt;
      if (old && old.beats === mt.beats && old.type === mt.type) el.remove();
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
const plain = (i: Item): boolean => !i.gap && !kid(i.el, "time-modification") && !kid(i.el, "dot");

/** Groups that may be triplets (3 in the time of 2) or sextuplets printed without a number. */
function tripletGroups(items: Item[]): Item[][] {
  const out: Item[][] = [];
  for (let i = 0; i < items.length; i++) {
    for (const n of [6, 3]) {
      const g = items.slice(i, i + n);
      if (g.length < n || !g.every((x) => plain(x) && x.dur === g[0].dur) || g[0].dur % 3) continue;
      const b = g.map(beam1);
      const whole = b[0] === "begin" && b[n - 1] === "end" && b.slice(1, -1).every((x) => x === "continue");
      const restFirst = n === 3 && g[0].rest && b[1] === "begin" && b[2] === "end";
      const restLast = n === 3 && g[2].rest && b[0] === "begin" && b[1] === "end";
      if (!whole && !restFirst && !restLast) continue;
      out.push(g);
      i += n - 1;
      break;
    }
  }
  return out;
}

const saves = (g: Item[]): number => (g.length * g[0].dur) / 3;

/** The groups that together save exactly `over`: all of them, or the only choice there is. */
function pick(groups: Item[][], over: number): Item[][] | null {
  if (!groups.length || groups.length > 12) return null;
  if (groups.reduce((a, g) => a + saves(g), 0) === over) return groups;
  let found: Item[][] | null = null;
  for (let bits = 1; bits < 1 << groups.length; bits++) {
    const g = groups.filter((_, i) => (bits >> i) & 1);
    if (g.reduce((a, x) => a + saves(x), 0) !== over) continue;
    if (found) return null;
    found = g;
  }
  return found;
}

function makeTriplet(g: Item[]): void {
  g.forEach((it, k) => {
    // the chord's other notes follow their first one
    for (let n: Element | null = it.el; n && (n === it.el || (n.tagName === "note" && kid(n, "chord"))); n = n.nextElementSibling) {
      setDur(n, (it.dur * 2) / 3);
      const tm = make(n, "time-modification");
      tm.append(make(n, "actual-notes", String(g.length)), make(n, "normal-notes", String((g.length * 2) / 3)));
      put(n, tm, ["stem", "notehead", "notehead-text", "staff", "beam", "notations", "lyric", "play"]);
    }
    if (k && k < g.length - 1) return;
    let no = kid(it.el, "notations");
    if (!no) put(it.el, (no = make(it.el, "notations")), ["lyric", "play"]);
    no.appendChild(make(it.el, "tuplet", undefined, k ? { type: "stop" } : { type: "start", bracket: "no", "show-number": "none" }));
  });
  for (const it of g) it.dur = (it.dur * 2) / 3;
}

/** Mends a voice that is longer than the bar when only one reading fits. */
function shorten(run: Run, len: number): "triplets" | "trimmed" | null {
  const over = run.end - len;
  const gaps = run.items.filter((i) => i.gap), padded = gaps.reduce((a, i) => a + i.dur, 0);
  const groups = tripletGroups(run.items);
  const drop = (list: Item[]) => {
    for (const i of list) i.el.remove();
    run.items = run.items.filter((i) => !list.includes(i));
  };
  let g = pick(groups, over);
  if (!g && padded && padded < over && (g = pick(groups, over - padded))) drop(gaps);
  // a run of equal notes that fills the bar exactly as triplets, however its beams were read
  const same = run.items;
  if (!g && same.length % 3 === 0 && over * 3 === run.end && same.every((i) => plain(i) && i.dur === same[0].dur && i.dur % 3 === 0)) {
    g = [];
    for (let i = 0; i < same.length; i += 3) g.push(same.slice(i, i + 3));
  }
  if (g) {
    g.forEach(makeTriplet);
    return "triplets";
  }
  if (padded === over) {
    drop(gaps);
    return "trimmed";
  }
  const tail: Item[] = [];
  for (let k = run.items.length - 1, sum = 0; k > 0 && (run.items[k].rest || run.items[k].gap); k--) {
    tail.push(run.items[k]);
    if ((sum += run.items[k].dur) === over) {
      drop(tail);
      return "trimmed";
    }
    if (sum > over) break;
  }
  return null;
}

/** A repeat sign, a double bar or a volta edge on this side of the bar. */
function edge(m: Element | undefined, side: "left" | "right"): boolean {
  return !!m && kids(m, "barline").some((b) => (b.getAttribute("location") ?? "right") === side && (kid(b, "repeat") || kid(b, "ending") || /^(light-light|light-heavy|heavy-light|heavy-heavy)$/.test(kid(b, "bar-style")?.textContent ?? "")));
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
    const runs = runsOf(m);
    let end = 0;
    runs.forEach((r, k) => {
      const staff = staffOf(r) || 1;
      if (r.end > len) {
        // a voice that does not start with the bar follows from what stands before it: not touched
        const how = r.start === 0 && (!r.back || (runs[k + 1]?.start ?? 0) === 0) ? shorten(r, len) : null;
        if (how) {
          r.end = len;
          if (r.back) setDur(r.back, len);
        }
        warn({ kind: how ?? "long", bar, staff });
      }
      end = Math.max(end, r.end);
    });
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

/** Joins and tidies the readers' results (in page order). Throws when one is not a MusicXML score. */
export function cleanScore(xmls: string[], title = ""): CleanResult {
  const docs = xmls.map((x) => {
    const d = new DOMParser().parseFromString(x, "text/xml");
    if (d.documentElement.tagName !== "score-partwise") throw new Error("not a MusicXML score");
    return d;
  });
  if (!docs.length) throw new Error("no score");
  const warnings: OmrWarning[] = [];
  const warn = (w: OmrWarning) => { if (!warnings.some((o) => o.kind === w.kind && o.bar === w.bar)) warnings.push(w); };
  const D = sameDivisions(docs);
  docs.forEach(joinHands);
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
    let at = kid(ms[0], "attributes");
    if (!at) ms[0].insertBefore((at = make(ms[0], "attributes")), kid(ms[0], "print")?.nextSibling ?? ms[0].firstChild);
    at.insertBefore(make(at, "divisions", String(D)), at.firstChild);
    checkBars(ms, meters(ms, D, warn), D, warn);
    const up = ms[0].getAttribute("implicit") === "yes" ? 0 : 1;
    ms.forEach((m, i) => m.setAttribute("number", String(i + up)));
    for (const w of warnings) if (w.bar !== undefined) w.number ??= w.bar + up;
  });
  if (title) {
    kid(root, "work")?.remove();
    kid(root, "movement-title")?.remove();
    put(root, make(root, "movement-title", title), ["identification", "defaults", "credit", "part-list", "part"]);
  }
  warnings.sort((a, b) => (a.bar ?? -1) - (b.bar ?? -1));
  const xml = new XMLSerializer().serializeToString(docs[0]).replace(/^<\?xml[^>]*\?>\s*/, "");
  return { xml: `<?xml version="1.0" encoding="UTF-8"?>\n${xml}`, warnings, bars: kids(parts[0] ?? root, "measure").length };
}
