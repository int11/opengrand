// Tuplets the engraver can count. A MusicXML note says how long it lasts twice: <duration>, and the written value with
// its <time-modification>. Verovio goes by neither for a tuplet: it shortens only the notes between a <tuplet> start and
// its stop, and those marks are what a file may leave out (they only say where a "3" is drawn), stretch over several
// groups or carry across a bar line. A triplet eighth outside of them lasts a full eighth, the bar grows, and the two
// hands drift apart. So before a score is loaded, the marks of every voice whose marks do not cover its notes are
// written again, one per group. Numbers that the file does not show stay hidden.
//
// Gaps (<forward>) are filled in on the way with rests that are not drawn: the engraver rounds a gap to 1/32, leaves
// some of those before a voice's first note out, and cuts a bar that ends in one short.

interface Mark { kind: "start" | "stop"; number: string; text: string; ratio: number }
interface Note {
  at: number; end: number; // quarters from the start of the bar
  /** Sounding length / written length: 2/3 in a triplet, 1 outside. */
  ratio: number;
  actual: string; normal: string;
  beam: "" | "begin" | "continue" | "end";
  marks: Mark[];
  /** Where the note's text stands in the bar, and its chord notes' (their marks go too). */
  from: number; to: number;
  /** ... and where its grace notes start: a gap before it is filled in front of them. */
  lead: number;
  chord: [number, number][];
  chordMarks: boolean;
}
interface Voice { notes: Note[]; name: string; staff: string }
interface Edit { from: number; to: number; text: string }

const EPS = 1e-4;
const same = (a: number, b: number) => Math.abs(a - b) < EPS;
/** x is a whole number of 1/64 quarters (a plain place in the bar). */
const plain = (x: number) => Math.abs(x * 64 - Math.round(x * 64)) < 0.01;

const inside = (s: string, tag: string) => new RegExp(`<${tag}(?:\\s[^>]*)?>([^]*?)</${tag}>`).exec(s)?.[1].trim();
const TUPLET = /<tuplet\b(?!-)([^>]*?)(?:\/>|>([^]*?)<\/tuplet>)/g;
const attr = (s: string, name: string) => new RegExp(`\\b${name}\\s*=\\s*["']([^"']*)["']`).exec(s)?.[1];

function marksOf(note: string): Mark[] {
  if (!note.includes("<tuplet")) return [];
  return [...note.matchAll(TUPLET)].map((m) => {
    const num = (part: string) => Number(inside(inside(m[2] ?? "", part) ?? "", "tuplet-number") ?? 0);
    const a = num("tuplet-actual"), n = num("tuplet-normal");
    return { kind: attr(m[1], "type") === "stop" ? "stop" : "start", number: attr(m[1], "number") ?? "1", text: m[0], ratio: a > 0 && n > 0 ? n / a : 0 };
  });
}

/** Whether notes i..j can stand under one tuplet as the engraver reads it: no beam may run across either end unless
 *  the whole group stands under that one beam, and a group of one note may not start a beam (it takes the rest in). */
function beamsAllow(v: Note[], i: number, j: number): boolean {
  if (i === j) return v[i].beam !== "begin";
  let beams = 0;
  for (let k = i; k <= j; k++) if (k === i || v[k].beam === "" || v[k].beam === "begin") beams++;
  if (beams < 2) return true;
  const first = v[i].beam, last = v[j].beam;
  return (first === "" || first === "begin") && (last === "" || last === "end");
}

/** The marks as they stand give every note its length. */
function counted(v: Note[]): boolean {
  const open: { number: string; ratio: number; at: number }[] = [];
  for (let k = 0; k < v.length; k++) {
    const n = v[k];
    if (n.chordMarks) return false;
    const starts = n.marks.filter((m) => m.kind === "start"), stops = n.marks.filter((m) => m.kind === "stop");
    if (starts.length > 1) return false; // two groups that start on one note: the engraver keeps one of them
    if (starts.length && stops.length && n.marks[0].kind === "stop") return false; // the stop is an earlier group's
    for (const m of starts) {
      if (open.some((o) => o.number === m.number)) return false;
      open.push({ number: m.number, ratio: m.ratio || n.ratio, at: k });
    }
    // of nested groups the engraver counts the innermost alone
    const inner = open[open.length - 1];
    if (!same(inner?.ratio ?? 1, n.ratio)) return false;
    if (inner && inner.at < k && !same(v[k - 1].end, n.at)) return false; // a gap inside the group
    for (const m of stops) {
      const o = open.pop();
      if (!o || o.number !== m.number || !beamsAllow(v, o.at, k)) return false;
    }
  }
  return open.length === 0;
}

/** First and last note of each group, by the lengths alone: a group ends at the first note where the beat is whole
 *  again and no beam is cut (a dotted note may fill it alone, at the start of a beam that goes on), at the latest
 *  where the ratio changes. A group goes on over a gap only under a beam that does. */
function groups(v: Note[]): [number, number][] {
  const out: [number, number][] = [];
  let i = 0;
  while (i < v.length) {
    if (same(v[i].ratio, 1)) { i++; continue; }
    let j = i, end = i, whole = false;
    for (;; j++) {
      const ok = beamsAllow(v, i, j);
      if (ok) end = j;
      whole = ok && plain(v[j].end - v[i].at);
      if (whole || j + 1 >= v.length || !same(v[j + 1].ratio, v[i].ratio) || (!same(v[j + 1].at, v[j].end) && ok)) break;
    }
    out.push([i, end]);
    i = end + 1;
  }
  return out;
}

const BEAM = /<beam\b([^>]*)>([^<]*)<\/beam>/g;
const HIDDEN = '<tuplet type="start" bracket="no" show-number="none"/>', STOP = '<tuplet type="stop"/>';

/** A note's text with `marks` as its only tuplet marks. */
function remark(note: string, marks: string): string {
  const s = note.replace(TUPLET, "");
  if (!marks) return s;
  if (/<notations\s*\/>/.test(s)) return s.replace(/<notations\s*\/>/, `<notations>${marks}</notations>`);
  if (/<notations\b/.test(s)) return s.replace(/<notations\b[^>]*>/, (m) => m + marks);
  const at = s.search(/<(?:lyric|play|listen)\b|<\/note>/);
  return `${s.slice(0, at)}<notations>${marks}</notations>${s.slice(at)}`;
}

const TYPES: [number, string][] = [[4, "whole"], [2, "half"], [1, "quarter"], [0.5, "eighth"], [0.25, "16th"], [0.125, "32nd"], [0.0625, "64th"], [0.03125, "128th"]];

const REST_PARTS = 40;
/** Rests that are not drawn over `len` quarters, or "" when no written values make it. `within` a tuplet they take its
 *  ratio, else they get marks of their own where they need them. */
function hiddenRests(len: number, like: Note, v: Voice, divisions: number, within = false): string {
  const tuplet = within || !plain(len);
  const ratio = tuplet ? like.ratio : 1;
  let left = len / ratio, out = "", sum = 0;
  const parts: [number, string][] = [];
  for (const [q, name] of TYPES) while (left > q - EPS && parts.length <= REST_PARTS) { parts.push([q, name]); left -= q; }
  if (left > EPS || !parts.length || parts.length > REST_PARTS) return "";
  parts.forEach(([q, name], k) => {
    const from = Math.round(sum * divisions);
    sum += q * ratio;
    const marks = tuplet && !within ? (k ? "" : HIDDEN) + (k === parts.length - 1 ? STOP : "") : "";
    out += `<note print-object="no"><rest/><duration>${Math.round(sum * divisions) - from}</duration><voice>${v.name}</voice><type>${name}</type>`
      + (tuplet ? `<time-modification><actual-notes>${like.actual}</actual-notes><normal-notes>${like.normal}</normal-notes></time-modification>` : "")
      + (v.staff ? `<staff>${v.staff}</staff>` : "") + (marks ? `<notations>${marks}</notations>` : "") + "</note>";
  });
  return out;
}

/** More notes than any bar has (the library's fullest has 263). What follows takes the square of their number. */
const BAR_NOTES = 1000;

/** One bar's text with its tuplets marked. `state.divisions` runs on from bar to bar. */
function bar(s: string, state: { divisions: number }): string {
  if (!s.includes("<time-modification") && !s.includes("<forward")) {
    for (const d of s.matchAll(/<divisions>\s*([\d.]+)\s*<\/divisions>/g)) state.divisions = Number(d[1]) || state.divisions;
    return s;
  }
  const voices = new Map<string, Voice>();
  let cur = 0, far = 0, sounding = 0, last: Note | null = null, lead = -1;
  for (const m of s.matchAll(/<(attributes|note|backup|forward)(?:\s[^>]*[^/>]|\s)?>([^]*?)<\/\1>/g)) {
    const [, tag, b] = m;
    if (tag === "attributes") { state.divisions = Number(inside(b, "divisions")) || state.divisions; continue; }
    const len = (Number(inside(b, "duration")) || 0) / state.divisions;
    if (tag !== "note") lead = -1;
    if (tag === "backup") { cur = Math.max(0, cur - len); continue; }
    if (tag === "forward") { cur += len; far = Math.max(far, cur); continue; }
    if (/<grace\b/.test(b)) { if (lead < 0) lead = m.index; continue; }
    const from = m.index, to = from + m[0].length;
    if (/<chord\b/.test(b)) {
      if (last) { last.chord.push([from, to]); last.chordMarks ||= b.includes("<tuplet"); }
      continue;
    }
    // the two notes of a tremolo carry a <time-modification> of their own kind
    const tm = b.includes("<time-modification") && !/<tremolo\b[^>]*type\s*=\s*["'](?:start|stop)/.test(b);
    const actual = (tm && inside(b, "actual-notes")) || "1", normal = (tm && inside(b, "normal-notes")) || "1";
    const name = inside(b, "voice") ?? "1";
    let v = voices.get(name);
    if (!v) voices.set(name, v = { notes: [], name, staff: "" });
    v.staff = inside(b, "staff") ?? "";
    let beam = "";
    for (const x of b.matchAll(/<beam\b([^>]*)>\s*(begin|continue|end)/g)) if ((attr(x[1], "number") ?? "1") === "1") beam = x[2];
    last = { at: cur, end: cur + len, ratio: Number(normal) / Number(actual) || 1, actual, normal, beam: beam as Note["beam"], marks: marksOf(b), from, to, lead: lead < 0 ? from : lead, chord: [], chordMarks: false };
    v.notes.push(last);
    lead = -1;
    cur += len;
    far = Math.max(far, cur);
    sounding = Math.max(sounding, cur);
  }
  if ([...voices.values()].reduce((n, v) => n + v.notes.length, 0) > BAR_NOTES) return s;
  const edits: Edit[] = [];
  const tuplets = [...voices.values()].flatMap((v) => v.notes.filter((n) => !same(n.ratio, 1)));
  /** The note after a gap, the ones before it from the nearest on, then all others: one of each ratio, a few of them. */
  const likes = (n: Note, voice: Note[], k: number): Iterable<Note> => {
    const out = new Map<string, Note>();
    const add = (x: Note) => { const key = `${x.actual}:${x.normal}`; if (!out.has(key)) out.set(key, x); return out.size < 8; };
    if (add(n)) { for (let i = k - 1; i >= 0 && add(voice[i]); i--); tuplets.every(add); }
    return out.values();
  };
  for (const v of voices.values()) {
    const good = counted(v.notes), list = good ? [] : groups(v.notes);
    const within = new Set(list.flatMap(([i, j]) => v.notes.slice(i + 1, j + 1)));
    v.notes.forEach((n, k) => {
      const gap = n.at - (v.notes[k - 1]?.end ?? 0);
      if (gap < EPS) return;
      let rests = "";
      if (within.has(n)) rests = hiddenRests(gap, n, v, state.divisions, true);
      else for (const like of plain(gap) ? [n] : likes(n, v.notes, k)) if (rests ||= hiddenRests(gap, like, v, state.divisions)) break;
      if (rests) edits.push({ from: n.lead, to: n.lead, text: `<backup><duration>${Math.round(gap * state.divisions)}</duration></backup>${rests}` });
    });
    if (good) continue;
    const starts = new Map<Note, string>(), stops = new Set<Note>(), unbeam = new Set<Note>(), rebeam = new Set<Note>();
    for (const [i, j] of list) {
      // the number the file shows at this group's first note stays, unless it counts something else (nested groups)
      const n = v.notes[i], shown = n.marks.filter((m) => m.kind === "start");
      const keep = shown.length === 1 && (!shown[0].ratio || same(shown[0].ratio, n.ratio));
      starts.set(n, keep ? shown[0].text.replace(/(<tuplet\b[^>]*?)\snumber\s*=\s*["'][^"']*["']/, "$1") : HIDDEN);
      stops.add(v.notes[j]);
      if (i === j && n.beam === "begin") { // the beam starts at the next note instead
        unbeam.add(n);
        const next = v.notes[i + 1];
        if (next?.beam === "end") unbeam.add(next);
        else if (next?.beam === "continue") { rebeam.add(next); next.beam = "begin"; }
      }
    }
    for (const n of v.notes) {
      const marks = (starts.get(n) ?? "") + (stops.has(n) ? STOP : "");
      if (n.chordMarks) for (const [from, to] of n.chord) edits.push({ from, to, text: remark(s.slice(from, to), "") });
      if (!marks && !n.marks.length && !unbeam.has(n) && !rebeam.has(n)) continue;
      let own = remark(s.slice(n.from, n.to), marks);
      if (unbeam.has(n)) own = own.replace(BEAM, "");
      else if (rebeam.has(n)) own = own.replace(BEAM, (_, a, is) => { const to = is.trim(); return `<beam${a}>${to === "continue" ? "begin" : to === "end" ? "forward hook" : to}</beam>`; });
      edits.push({ from: n.from, to: n.to, text: own });
    }
  }
  // the bar goes on after its last note
  if (last && far - sounding > EPS && plain(far - sounding)) {
    const v = [...voices.values()].find((x) => same(x.notes[x.notes.length - 1].end, sounding));
    const rests = v ? hiddenRests(far - sounding, last, v, state.divisions) : "";
    const right = s.search(/<barline\b[^>]*location\s*=\s*["']right["']/), at = right >= 0 ? right : s.lastIndexOf("</measure>");
    const back = Math.round((cur - sounding) * state.divisions);
    const move = back > 0 ? `<backup><duration>${back}</duration></backup>` : back < 0 ? `<forward><duration>${-back}</duration></forward>` : "";
    if (rests) edits.push({ from: at, to: at, text: move + rests });
  }
  if (!edits.length) return s;
  let out = "", p = 0;
  edits.sort((a, b) => a.from - b.from || a.to - b.to); // (stable: a gap's rests go before the note they lead to)
  for (const e of edits) {
    out += s.slice(p, e.from) + e.text;
    p = e.to;
  }
  return out + s.slice(p);
}

/** `xml` with a <tuplet> around every group of notes that needs one to last as long as the file says. */
export function markTuplets(xml: string): string {
  if (!xml.includes("<time-modification") && !xml.includes("<forward")) return xml;
  const state = { divisions: 1 };
  return xml.replace(/<measure\b(?:[^>]*[^/>])?>[^]*?<\/measure>/g, (m) => bar(m, state));
}
