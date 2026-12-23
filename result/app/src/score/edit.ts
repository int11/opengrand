// Corrections to a score, on its MusicXML: a note to the other hand, up or down, longer or shorter, away, or a new one.
// Only the bars that a correction touches are taken apart and written again; everything else keeps its text. A bar is
// read into voices whose events know their time, so what the notes do not say themselves (backup, forward, rests, beams,
// accidentals, tuplet marks) is written anew where the correction needs it.
//
// Every <note> carries an id, which the engraver gives to the drawing: a tapped note is found by it, whatever the engine
// does to the text before it draws (tuplets.ts, graces.ts, repeats.ts). savedXml() leaves the ids out again.
import { signatureAlters, spell } from "./key.ts";

export interface EditScore {
  readonly pre: string;
  readonly post: string;
  readonly parts: readonly { readonly open: string; readonly bars: readonly string[]; readonly ctx: readonly Ctx[] }[];
  /** ticks of a quarter, the same in every part and bar */
  readonly div: number;
  readonly nextId: number;
  /** bars (0-based) whose length the import doubts: only these get shorter by a correction */
  readonly doubt?: ReadonlySet<number>;
}
/** What is in force where a bar starts. */
interface Ctx { beats: number; beatType: number; staves: number; keys: Record<number, Sig>; clefs: Record<number, Clef>; free: boolean }
interface Sig { fifths: number; minor: boolean }
interface Clef { sign: string; line: number; octave: number }

/** Why a correction is not possible: no room in the bar, off the keyboard, no other staff, nothing it applies to, the
 *  value does not get shorter or longer. */
export type Why = "room" | "range" | "staff" | "none" | "value";
export interface Edited { score: EditScore; /** the notes to select now */ ids: string[]; /** keys to sound */ keys: number[]; /** bars that changed (0-based) */ bars: number[] }
export type Outcome = Edited | { why: Why };

// ---- a <note> ----

const ORDER = ["grace", "cue", "chord", "pitch", "unpitched", "rest", "duration", "tie", "instrument", "footnote", "level", "voice", "type", "dot", "accidental", "time-modification",
  "stem", "notehead", "notehead-text", "staff", "beam", "notations", "lyric", "play", "listen"];
const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const STEPS = "CDEFGAB";
const ACC: Record<string, string> = { "-2": "flat-flat", "-1": "flat", 0: "natural", 1: "sharp", 2: "double-sharp" };
const TYPES = ["breve", "whole", "half", "quarter", "eighth", "16th", "32nd", "64th", "128th"];
/** quarters of a written value */
const valueOf = (type: string) => 8 / 2 ** TYPES.indexOf(type);
const SHORTEST = "64th";

type Kid = { tag: string; xml: string };
/** The elements directly in `xml`. */
function kids(xml: string): Kid[] {
  const out: Kid[] = [];
  const TAG = /<(\/?)([^\s<>\/]+)(?:"[^"]*"|'[^']*'|[^<>"'])*?(\/?)>/g;
  let depth = 0, from = 0;
  for (let m = TAG.exec(xml); m; m = TAG.exec(xml)) {
    if (m[2][0] === "!" || m[2][0] === "?") continue;
    if (m[1]) depth--;
    else if (!depth) from = m.index;
    if (!m[1] && !m[3]) depth++;
    if (!depth) out.push({ tag: m[2], xml: xml.slice(from, TAG.lastIndex) });
  }
  return out;
}
const inner = (xml: string) => (/\/>$/.test(xml) && !xml.includes("</") ? "" : xml.slice(xml.indexOf(">") + 1, xml.lastIndexOf("</")));
const attr = (tag: string, name: string) => new RegExp(`\\s${name}\\s*=\\s*["']([^"']*)["']`).exec(tag.slice(0, tag.indexOf(">")))?.[1];
const child = (xml: string, tag: string) => new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`).exec(xml)?.[1].trim();

class Note {
  attrs: string;
  list: Kid[];
  /** changed by this correction */
  fresh = false;
  constructor(attrs: string, list: Kid[]) { this.attrs = attrs; this.list = list; }
  static read(xml: string): Note {
    const end = xml.indexOf(">");
    return new Note(xml.slice(5, xml[end - 1] === "/" ? end - 1 : end), kids(inner(xml)));
  }
  get id(): string { return attr(`<n${this.attrs}>`, "id") ?? ""; }
  has(tag: string): boolean { return this.list.some((k) => k.tag === tag); }
  all(tag: string): string[] { return this.list.filter((k) => k.tag === tag).map((k) => k.xml); }
  text(tag: string): string { const k = this.list.find((x) => x.tag === tag); return k ? inner(k.xml).trim() : ""; }
  drop(...tags: string[]): this { this.list = this.list.filter((k) => !tags.includes(k.tag)); return this; }
  /** Put these in place of all `tag` elements, where the schema has them. */
  set(tag: string, ...xml: string[]): this {
    this.drop(tag);
    const o = ORDER.indexOf(tag);
    let i = this.list.findIndex((k) => ORDER.indexOf(k.tag) > o);
    if (i < 0) i = this.list.length;
    this.list.splice(i, 0, ...xml.map((x) => ({ tag, xml: x })));
    return this;
  }
  copy(): Note { return new Note(this.attrs, [...this.list]); }
  toString(): string { return `<note${this.attrs}>${this.list.map((k) => k.xml).join("")}</note>`; }

  get pitched(): boolean { return this.has("pitch"); }
  get step(): string { return child(this.all("pitch")[0] ?? "", "step") ?? "C"; }
  get alter(): number { return Number(child(this.all("pitch")[0] ?? "", "alter") ?? 0) || 0; }
  get octave(): number { return Number(child(this.all("pitch")[0] ?? "", "octave") ?? 4); }
  get midi(): number { return 12 * (this.octave + 1) + PC[this.step] + this.alter; }
  pitch(p: { step: string; alter: number; octave: number }): this {
    this.fresh = true;
    return this.set("pitch", `<pitch><step>${p.step}</step>${p.alter ? `<alter>${p.alter}</alter>` : ""}<octave>${p.octave}</octave></pitch>`);
  }
  get staff(): number { return Number(this.text("staff")) || 1; }
  /** Marks in <notations> by tag; keeps those `f` says. */
  marks(f?: (tag: string, xml: string) => boolean): string[] {
    const all = this.all("notations").flatMap((n) => kids(inner(n)));
    if (f) {
      const keep = all.filter((k) => f(k.tag, k.xml));
      if (keep.length !== all.length || !keep.length) this.setMarks(keep.map((k) => k.xml));
    }
    return all.map((k) => k.xml);
  }
  setMarks(xml: string[]): void { this.set("notations", ...(xml.length ? [`<notations>${xml.join("")}</notations>`] : [])); }
  tied(type: "start" | "stop"): boolean {
    const is = (x: string) => attr(x, "type") === type;
    return this.all("tie").some(is) || this.marks().some((x) => x.startsWith("<tied") && is(x));
  }
  tie(type: "start" | "stop"): void {
    this.set("tie", ...[...this.all("tie"), `<tie type="${type}"/>`].sort().reverse());
    this.setMarks([...this.marks(), `<tied type="${type}"/>`]);
  }
  untie(type: "start" | "stop"): void {
    const left = this.all("tie").filter((x) => attr(x, "type") !== type);
    this.set("tie", ...left);
    this.marks((tag, x) => tag !== "tied" || attr(x, "type") !== type);
  }
}

// ---- a bar ----

/** Notes that start together in one voice, or a rest. */
interface Event {
  at: number; dur: number;
  notes: Note[];
  voice: Voice;
  grace: boolean;
  fresh: boolean;
}
interface Voice { name: string; staff: number; list: Event[]; fresh: boolean; /** made by this correction */ made?: boolean }
type Item = { at: number; ev: Event } | { at: number; xml: string; still: boolean };

const isRest = (e: Event) => !e.grace && e.notes[0].has("rest");
const end = (e: Event) => e.at + e.dur;
const ratioOf = (e: Event): string => { const t = e.notes[0].all("time-modification")[0]; return t && !/<tremolo[^>]*type\s*=\s*["'](?:start|stop)/.test(e.notes[0].toString()) ? `${child(t, "actual-notes")}:${child(t, "normal-notes")}` : ""; };
const tuplets = (e: Event, type: string) => e.notes[0].marks().filter((x) => /^<tuplet[\s>\/]/.test(x) && attr(x, "type") === type);

interface Bar {
  open: string;
  items: Item[];
  voices: Voice[];
  /** the last time anything reaches */
  far: number;
  ctx: Ctx;
}

function readBar(xml: string, ctx: Ctx): Bar {
  const head = xml.slice(0, xml.indexOf(">") + 1);
  const bar: Bar = { open: head.replace(/\/>$/, ">"), items: [], voices: [], far: 0, ctx };
  let cur = 0, last: Event | null = null;
  for (const k of kids(inner(xml))) {
    if (k.tag === "backup" || k.tag === "forward") {
      cur = Math.max(0, cur + (Number(child(k.xml, "duration")) || 0) * (k.tag === "backup" ? -1 : 1));
      bar.far = Math.max(bar.far, cur);
    } else if (k.tag !== "note") {
      bar.items.push({ at: cur, xml: k.xml, still: k.tag === "barline" || k.tag === "print" });
    } else {
      const n = Note.read(k.xml);
      if (n.has("chord") && last) { last.notes.push(n); continue; }
      const grace = n.has("grace"), dur = grace ? 0 : Number(n.text("duration")) || 0;
      const name = n.text("voice") || "1";
      // some files use one name for a voice of each staff
      let v = bar.voices.find((x) => x.name === name && (!x.list.length || end(x.list[x.list.length - 1]) <= cur));
      if (!v) bar.voices.push(v = { name, staff: n.staff, list: [], fresh: false });
      last = { at: cur, dur, notes: [n], voice: v, grace, fresh: false };
      v.list.push(last);
      bar.items.push({ at: cur, ev: last });
      cur += dur;
      bar.far = Math.max(bar.far, cur);
    }
  }
  for (const v of bar.voices) { // the staff most of its notes stand on
    const on = v.list.flatMap((e) => e.notes.map((n) => n.staff)), two = on.filter((s) => s === 2).length;
    if (Math.max(...on, 1) <= 2) v.staff = two * 2 > on.length ? 2 : 1;
  }
  return bar;
}

const D = (n: number) => `<duration>${n}</duration>`;
function writeBar(b: Bar): string {
  let out = b.open, cur = 0;
  const go = (at: number) => {
    if (at < cur) out += `<backup>${D(cur - at)}</backup>`;
    else if (at > cur) out += `<forward>${D(at - cur)}</forward>`;
    cur = at;
  };
  const right = b.items.findIndex((i) => "xml" in i && /^<barline\b[^>]*location\s*=\s*["']right["']/.test(i.xml));
  b.items.forEach((i, k) => {
    if ("xml" in i) {
      if (k === right) go(b.far);
      if (!i.still) go(i.at);
      out += i.xml;
      return;
    }
    go(i.at);
    i.ev.notes.forEach((n, j) => {
      if (j) { if (!n.has("chord")) n.set("chord", "<chord/>"); } else n.drop("chord");
      if (!i.ev.grace) n.set("duration", D(i.ev.dur));
      out += n;
    });
    cur += i.ev.dur;
  });
  if (right < 0) go(b.far);
  return `${out}</measure>`;
}

// ---- the score as text ----

const BARS = /<measure\b[^>]*\/>|<measure\b[^>]*>[^]*?<\/measure>/g;
const ID = /(\sid\s*=\s*)["']([^"']*)["']/;
const OWN = "og-";
const ATTRIBUTES = /<attributes(?:\s[^>]*)?>[^]*?<\/attributes>/g;

const gcd = (a: number, b: number): number => (b ? gcd(b, a % b) : a);

function attributes(c: Ctx, xml: string): Ctx {
  const out: Ctx = { ...c, keys: { ...c.keys }, clefs: { ...c.clefs } };
  for (const k of kids(inner(xml))) {
    const staff = Number(attr(k.xml, "number") ?? 0);
    if (k.tag === "staves") out.staves = Number(inner(k.xml)) || 1;
    else if (k.tag === "time") {
      const beats = Number(child(k.xml, "beats")), type = Number(child(k.xml, "beat-type"));
      out.free = !(beats > 0 && type > 0);
      if (!out.free) { out.beats = beats; out.beatType = type; }
    } else if (k.tag === "key") {
      const sig = { fifths: Number(child(k.xml, "fifths")) || 0, minor: child(k.xml, "mode") === "minor" };
      if (staff) out.keys[staff] = sig;
      else out.keys = { 0: sig };
    } else if (k.tag === "clef") out.clefs[staff || 1] = { sign: child(k.xml, "sign") ?? "G", line: Number(child(k.xml, "line")) || 0, octave: Number(child(k.xml, "clef-octave-change")) || 0 };
  }
  return out;
}

/** Take a score apart. null when it is not one this can correct. */
export function openEdit(xml: string, doubt?: ReadonlySet<number>): EditScore | null {
  const found = [...xml.matchAll(/<part\s[^>]*[^>\/]>[^]*?<\/part>/g)];
  if (!found.length) return null;
  let div = 96; // a triplet 64th and a dotted 32nd are whole numbers of it
  for (const m of xml.matchAll(/<divisions>\s*([\d.]+)\s*<\/divisions>/g)) {
    const d = Number(m[1]);
    if (!(d > 0) || !Number.isInteger(d)) return null;
    div = (div / gcd(div, d)) * d;
    if (div > 1e7) return null;
  }
  const ids = new Set<string>();
  let nextId = 1;
  const parts = found.map((m) => {
    const open = m[0].slice(0, m[0].indexOf(">") + 1);
    let scale = div; // <divisions> are 1 until they are said
    let ctx: Ctx = { beats: 4, beatType: 4, staves: 1, keys: {}, clefs: {}, free: false };
    const ctxs: Ctx[] = [];
    const bars = (m[0].match(BARS) ?? []).map((b) => {
      ctxs.push(ctx);
      for (const a of b.matchAll(ATTRIBUTES)) ctx = attributes(ctx, a[0]);
      // the signatures a bar starts with are its own
      const lead = /^[^]*?(?=<note\b|<backup\b|<forward\b|<\/measure>|$)/.exec(b)![0];
      for (const a of lead.matchAll(ATTRIBUTES)) ctxs[ctxs.length - 1] = attributes(ctxs[ctxs.length - 1], a[0]);
      return b.replace(/<divisions>\s*(\d+)\s*<\/divisions>|<(duration|offset)\b([^>]*)>\s*(-?[\d.]+)\s*<\/\2>|<note\b([^>]*)>/g, (_, d, tag, rest, n, note) => {
        if (d) { scale = div / Number(d); return `<divisions>${div}</divisions>`; }
        if (tag) return `<${tag}${rest}>${Math.round(Number(n) * scale)}</${tag}>`;
        const own = ID.exec(note)?.[2];
        if (own && /^[A-Za-z_][\w.-]*$/.test(own) && !own.startsWith(OWN) && !ids.has(own)) { ids.add(own); return `<note${note}>`; }
        return `<note${note.replace(ID, "")} id="${OWN}${nextId++}">`;
      });
    });
    return { open, bars, ctx: ctxs };
  });
  if (!parts[0].bars.length) return null;
  const first = found[0], last = found[found.length - 1];
  return { pre: xml.slice(0, first.index), post: xml.slice(last.index! + last[0].length), parts, div, nextId, doubt };
}

/** The text for the engraver: each note with its id. */
export const editXml = (s: EditScore): string => s.pre + s.parts.map((p) => `${p.open}\n${p.bars.join("\n")}\n</part>`).join("\n") + s.post;
/** The text to keep: without the ids openEdit() gave. */
export const savedXml = (xml: string): string => xml.replace(new RegExp(`(<note\\b[^>]*?) id="${OWN}\\d+"`, "g"), "$1");

// ---- one correction ----

interface At { p: number; b: number; ev: Event; note: Note }

class Work {
  s: EditScore;
  nextId: number;
  bars = new Map<string, Bar>();
  touched = new Set<string>();
  div: number;
  constructor(s: EditScore) { this.s = s; this.nextId = s.nextId; this.div = s.div; }

  bar(p: number, b: number): Bar | null {
    const k = `${p}:${b}`, text = this.s.parts[p]?.bars[b];
    if (text === undefined) return null;
    let bar = this.bars.get(k);
    if (!bar) this.bars.set(k, bar = readBar(text, this.s.parts[p].ctx[b]));
    return bar;
  }
  touch(p: number, b: number, v?: Voice): void { this.touched.add(`${p}:${b}`); if (v) v.fresh = true; }
  id(): string { return ` id="${OWN}${this.nextId++}"`; }

  /** The notes (and rests) with these ids, in the order of the score. */
  find(ids: Iterable<string>): At[] {
    const left = new Set(ids), out: At[] = [];
    this.s.parts.forEach((part, p) => part.bars.forEach((text, b) => {
      if (!left.size) return;
      const here = [...text.matchAll(/<note\b[^>]*?\sid\s*=\s*["']([^"']*)["']/g)].some((m) => left.has(m[1]));
      if (!here) return;
      for (const v of this.bar(p, b)!.voices) for (const ev of v.list) for (const note of ev.notes) if (left.delete(note.id)) out.push({ p, b, ev, note });
    }));
    return out.sort((x, y) => x.b - y.b || x.ev.at - y.ev.at);
  }

  /** The note a tie goes on to, or comes from. Two voices can tie the same key over the same time: each start has one stop. */
  mate(x: At, way: "next" | "prev"): At | null {
    if (!x.note.tied(way === "next" ? "start" : "stop")) return null;
    const bar = this.bar(x.p, x.b)!, t = way === "next" ? end(x.ev) : x.ev.at;
    const ends = (b: number, at: number, type: "start" | "stop"): At[] => (this.bar(x.p, b)?.voices ?? []).flatMap((v) => v.list.flatMap((ev) =>
      (type === "start" ? end(ev) : ev.at) !== at ? [] : ev.notes.filter((n) => n.pitched && n.midi === x.note.midi && n.tied(type)).map((note) => ({ p: x.p, b, ev, note }))));
    // the bar line stands between the last time of a bar and the first of the next
    const over = way === "next" ? t >= bar.far : t <= 0, left = over && way === "prev" ? x.b - 1 : x.b;
    const starts = ends(left, over ? this.bar(x.p, left)?.far ?? 0 : t, "start"), stops = ends(over ? left + 1 : x.b, over ? 0 : t, "stop");
    if (over) for (const s of ends(left + 1, 0, "start")) if (s.ev.grace) starts.push(s); // a grace note on the first beat
    const pairs = new Map<Note, At>();
    for (const near of [(a: At, z: At) => a.ev.voice.name === z.ev.voice.name, (a: At, z: At) => a.note.staff === z.note.staff, () => true]) {
      for (const a of starts) for (const z of stops) {
        if (pairs.has(a.note) || pairs.has(z.note) || a.note === z.note || !near(a, z)) continue;
        if (a.ev.grace && a.ev.at === z.ev.at && a.b === z.b && (a.ev.voice !== z.ev.voice || a.ev.voice.list.indexOf(a.ev) > z.ev.voice.list.indexOf(z.ev))) continue;
        pairs.set(a.note, z); pairs.set(z.note, a);
      }
    }
    return pairs.get(x.note) ?? null;
  }
  /** Each note with all it is tied to. */
  chains(list: At[], ways: ("next" | "prev")[] = ["prev", "next"]): At[] {
    const seen = new Map<Note, At>();
    for (const x of list) {
      seen.set(x.note, x);
      for (const way of ways) for (let y = this.mate(x, way); y && !seen.has(y.note); y = this.mate(y, way)) seen.set(y.note, y);
    }
    return [...seen.values()].sort((x, y) => x.b - y.b || x.ev.at - y.ev.at);
  }
  /** Nothing is tied to this note from `way` any more. */
  cut(x: At, way: "next" | "prev"): void {
    const y = this.mate(x, way);
    x.note.untie(way === "next" ? "start" : "stop");
    if (y) { y.note.untie(way === "next" ? "stop" : "start"); y.note.fresh = true; this.touch(y.p, y.b); }
  }

  meter(bar: Bar): number { return Math.round((bar.ctx.beats * 4 * this.div) / bar.ctx.beatType); }
  far(b: number): number { return Math.max(...this.s.parts.flatMap((_, p) => this.bar(p, b)?.voices.map(lastEnd) ?? []), 0) || (this.bar(0, b)?.far ?? 0); }
  /** How long the bar should be: its time signature, unless it is a pickup, the last one, one half of a bar, or free. */
  full(p: number, b: number): number {
    const bar = this.bar(p, b)!, far = this.far(b), m = this.meter(bar);
    const odd = /\simplicit\s*=\s*["']yes/.test(bar.open) || bar.ctx.free || b === 0 || b === this.s.parts[p].bars.length - 1;
    const half = () => this.far(b - 1) + far === m || far + this.far(b + 1) === m;
    return far < m && (odd || half()) ? far : bar.ctx.free ? far : m;
  }
  /** Ticks a voice of a doubtful bar is too long by, where another one shows how long the bar is (or there is no other).
   *  Any other bar that is longer than its time signature was written so (cadenzas, runs of small notes). */
  excess(p: number, b: number, v: Voice): number {
    if (!this.s.doubt?.has(b)) return 0;
    const full = this.full(p, b), stop = lastEnd(v);
    if (stop <= full) return 0;
    const others = this.s.parts.flatMap((_, q) => this.bar(q, b)?.voices ?? []).filter((x) => x !== v && x.list.length);
    return !others.length || others.some((x) => lastEnd(x) === full) ? stop - full : 0;
  }
  main(bar: Bar, v: Voice): boolean { return bar.voices.find((x) => x.staff === v.staff && !x.made) === v; }

  rest(voice: Voice, at: number, dur: number, like: { type: string; dots: number; tm: string; marks?: string[]; hidden?: boolean }): Event {
    const n = new Note(this.id() + (like.hidden ? ' print-object="no"' : ""), []);
    n.set("rest", "<rest/>").set("voice", `<voice>${voice.name}</voice>`).set("type", `<type>${like.type}</type>`);
    n.set("dot", ...Array<string>(like.dots).fill("<dot/>"));
    if (like.tm) n.set("time-modification", like.tm);
    n.set("staff", `<staff>${voice.staff}</staff>`);
    n.setMarks(like.marks ?? []);
    return { at, dur, notes: [n], voice, grace: false, fresh: true };
  }
  /** Rests over [from, to), one for each part of the bar it is counted in; null when no written values make it. */
  rests(bar: Bar, v: Voice, from: number, to: number, hidden = false): Event[] | null {
    const out: Event[] = [], q = this.div, beat = compound(bar.ctx) ? (12 * q) / bar.ctx.beatType : 0;
    const sizes = TYPES.slice(1).flatMap((type) => {
      const d = valueOf(type) * q;
      return d * 1.5 === beat ? [{ d: beat, type, dots: 1 }, { d, type, dots: 0 }] : [{ d, type, dots: 0 }];
    });
    for (let t = from; t < to;) {
      const s = sizes.find(({ d }) => t + d <= to && (beat ? (t % beat) + d <= beat && (d === beat || t % d === 0)
        : t % d === 0 && (d < 2 * q || (bar.ctx.beats % 2 === 0 && bar.ctx.beatType <= 4))));
      if (!s) return null;
      out.push(this.rest(v, t, s.d, { type: s.type, dots: s.dots, tm: "", hidden }));
      t += s.d;
    }
    return out;
  }

  /** Put events where others of the voice were (or, without any, where their time is). */
  swap(bar: Bar, v: Voice, out: Event[], put: Event[]): void {
    const gone = new Set(out);
    let i = bar.items.findIndex((x) => "ev" in x && gone.has(x.ev));
    if (i < 0) {
      const t = put[0]?.at ?? 0, before = v.list.filter((e) => end(e) <= t && !(e.grace && e.at >= t)).pop();
      if (before) i = bar.items.findIndex((x) => "ev" in x && x.ev === before) + 1;
      else if (v.list.length) i = bar.items.findIndex((x) => "ev" in x && x.ev === v.list[0]);
      else { i = bar.items.findIndex((x) => "xml" in x && /^<barline\b[^>]*location\s*=\s*["']right["']/.test(x.xml)); if (i < 0) i = bar.items.length; }
    }
    const lead = bar.items.slice(0, i).filter((x) => !("ev" in x && gone.has(x.ev)));
    bar.items = [...lead, ...put.map((ev) => ({ at: ev.at, ev })), ...bar.items.slice(i).filter((x) => !("ev" in x && gone.has(x.ev)))];
    v.list = bar.items.flatMap((x) => ("ev" in x && x.ev.voice === v ? [x.ev] : []));
    if (!bar.voices.includes(v)) bar.voices.push(v);
  }
  shift(bar: Bar, v: Voice, from: number, by: number): void {
    const more = bar.voices.every((x) => lastEnd(x) < bar.far) ? bar.far : 0; // time no voice fills stays
    for (const e of v.list) if (e.at >= from) e.at += by;
    for (const i of bar.items) if ("ev" in i) i.at = i.ev.at;
    bar.far = Math.max(...bar.voices.map(lastEnd), more);
  }

  /** The tuplet `e` belongs to, as [first, last] of its voice: by its marks, else as many notes as fill a beat. */
  group(e: Event): Event[] {
    const l = e.voice.list.filter((x) => !x.grace), i = l.indexOf(e), r = ratioOf(e);
    if (!r) return [e];
    const same = (k: number) => !!l[k] && ratioOf(l[k]) === r;
    let a = i, z = i;
    while (!tuplets(l[a], "start").length && same(a - 1) && !tuplets(l[a - 1], "stop").length && end(l[a - 1]) === l[a].at) a--;
    if (tuplets(l[a], "start").length) {
      while (!tuplets(l[z], "stop").length && same(z + 1) && end(l[z]) === l[z + 1].at) z++;
      if (tuplets(l[z], "stop").length) return l.slice(a, z + 1);
    }
    for (let from = a; from <= i; from = z + 1) {
      for (z = from; same(z + 1) && end(l[z]) === l[z + 1].at && (end(l[z]) - l[from].at) % (this.div / 2); z++);
      if (z >= i) return l.slice(from, z + 1);
    }
    return [e];
  }

  /** One note out of its chord; the first one leaves what belongs to them all to the next. */
  pick(ev: Event, n: Note): void {
    const i = ev.notes.indexOf(n);
    ev.notes.splice(i, 1);
    if (i || !ev.notes.length) return;
    const next = ev.notes[0].drop("chord");
    if (!ev.grace) next.set("beam", ...n.all("beam"));
    else if (n.has("beam")) next.set("beam", ...n.all("beam"));
    const shared = n.marks().filter((x) => !x.startsWith("<tied"));
    if (shared.length) next.setMarks([...next.marks(), ...shared.filter((x) => !next.marks().includes(x))]);
    if (n.has("lyric") && !next.has("lyric")) next.set("lyric", ...n.all("lyric"));
  }
  /** The grace notes that lead to `e`. */
  graces(e: Event): Event[] {
    const l = e.voice.list, i = l.indexOf(e);
    let k = i;
    while (k > 0 && l[k - 1].grace) k--;
    return l.slice(k, i);
  }
  /** The grace notes behind `e` when it is the last note of its voice. */
  after(e: Event): Event[] {
    const l = e.voice.list, more = l.slice(l.indexOf(e) + 1);
    return more.every((x) => x.grace) ? more : [];
  }
  /** What spans several notes (slurs) goes over to the neighbours that stay. */
  slurs(e: Event): void {
    const l = e.voice.list.filter((x) => !x.grace && !isRest(x)), i = l.indexOf(e);
    for (const x of e.notes[0].marks().filter((m) => m.startsWith("<slur"))) {
      const start = attr(x, "type") === "start", to = l[start ? i + 1 : i - 1];
      if (!to || attr(x, "type") === "continue") continue;
      const over = to.notes[0].marks().find((m) => m.startsWith("<slur") && attr(m, "type") === (start ? "stop" : "start") && (attr(m, "number") ?? "1") === (attr(x, "number") ?? "1"));
      if (over) to.notes[0].marks((_, m) => m !== over);
      else to.notes[0].setMarks([...to.notes[0].marks(), x]);
    }
  }
  /** Nothing sounds here any more: a rest, or less time where the voice is too long (never when the note only `moves`). */
  free(p: number, b: number, e: Event, moves = false): void {
    const bar = this.bar(p, b)!, v = e.voice;
    this.touch(p, b, v);
    const n = e.notes[0], r = ratioOf(e);
    if (n.pitched) this.slurs(e);
    const lead = this.graces(e);
    for (const ev of lead) for (const note of ev.notes) for (const way of ["prev", "next"] as const) if (note.tied(way === "prev" ? "stop" : "start")) this.cut({ p, b, ev, note }, way);
    if (lead.length) this.swap(bar, v, lead, []);
    const less = r || moves ? 0 : Math.min(e.dur, this.excess(p, b, v));
    const from = e.at, stop = end(e), left = e.dur - less;
    let put: Event[] | null = null;
    if (!less && n.has("type")) {
      put = [this.rest(v, from, left, { type: n.text("type"), dots: n.all("dot").length, tm: n.all("time-modification")[0] ?? "", marks: [...tuplets(e, "start"), ...tuplets(e, "stop")] })];
    } else if (left) put = this.rests(bar, v, from, from + left);
    for (const x of put ?? []) x.notes[0].set("staff", `<staff>${n.staff}</staff>`);
    this.swap(bar, v, [e], put ?? []);
    if (less) this.shift(bar, v, stop, -less);
  }

  /** One note away: out of its chord, or with all of it. */
  away(x: At): void {
    this.touch(x.p, x.b);
    if (x.ev.notes.length > 1) { this.pick(x.ev, x.note); x.ev.fresh = x.ev.voice.fresh = true; return; }
    if (!x.ev.grace) { this.free(x.p, x.b, x.ev); return; }
    graceBeam(x.ev.voice.list, x.ev.voice.list.indexOf(x.ev));
    this.swap(this.bar(x.p, x.b)!, x.ev.voice, [x.ev], []);
  }

  /** Remaining time of a rest that a note takes part of. */
  leftOver(bar: Bar, v: Voice, r: Event, from: number, to: number): Event[] {
    if (to <= from) return [];
    const n = r.notes[0], tm = n.all("time-modification")[0] ?? "", hidden = /print-object\s*=\s*["']no/.test(n.attrs);
    if (!tm) return this.rests(bar, v, from, to, hidden) ?? [];
    return this.pieces(v, from, to, tm, hidden);
  }
  /** Rests of a tuplet's own values over [from, to). */
  pieces(v: Voice, from: number, to: number, tm: string, hidden: boolean): Event[] {
    const ratio = Number(child(tm, "normal-notes")) / Number(child(tm, "actual-notes"));
    const out: Event[] = [];
    let t = from;
    for (const type of TYPES) for (const dots of [0]) {
      const d = Math.round(valueOf(type) * ratio * this.div);
      while (d > 0 && t + d <= to) { out.push(this.rest(v, t, d, { type, dots, tm, hidden })); t += d; }
    }
    return out;
  }

  /** Beams, rests and accidentals of the bars that changed; the new score. */
  done(ids: string[], keys: number[]): Edited {
    const texts = this.s.parts.map((p) => [...p.bars]);
    const bars = new Set<number>();
    for (const k of this.touched) {
      const [p, b] = k.split(":").map(Number), bar = this.bars.get(k)!;
      for (const v of [...bar.voices]) if (v.fresh) this.tidy(p, b, bar, v);
      const was = readBar(this.s.parts[p].bars[b], bar.ctx);
      this.holes(bar, was);
      for (const v of bar.voices) if (v.fresh) beam(bar, v, this.div);
      accidentals(bar, was);
      const text = writeBar(bar);
      if (text !== texts[p][b]) bars.add(b);
      texts[p][b] = text;
    }
    return {
      score: { ...this.s, nextId: this.nextId, parts: this.s.parts.map((p, i) => ({ ...p, bars: texts[i] })) },
      ids, keys: [...new Set(keys)].sort((a, b) => a - b), bars: [...bars].sort((a, b) => a - b),
    };
  }

  /** Rests where a staff has nothing now and had something before: its voice went over to the other staff there. */
  holes(bar: Bar, was: Bar): void {
    for (const staff of new Set(was.voices.flatMap((v) => v.list.flatMap((e) => e.notes.map((n) => n.staff))))) {
      const old = open(was, staff);
      for (const [from, to] of open(bar, staff)) {
        const cuts = [from, ...old.flat().filter((t) => t > from && t < to), to];
        for (let i = 0; i + 1 < cuts.length; i++) {
          const [a, z] = [cuts[i], cuts[i + 1]];
          if (old.some(([x, y]) => x <= a && y >= z)) continue;
          const v = bar.voices.find((x) => x.staff === staff && x.list.every((e) => end(e) <= a || e.at >= z)), put = v && this.rests(bar, v, a, z);
          if (!put) continue;
          for (const e of put) e.notes[0].set("staff", `<staff>${staff}</staff>`);
          this.swap(bar, v, [], put);
        }
      }
    }
  }

  /** Rests as they are written: none in a second voice, one for a whole bar, else one for each beat. */
  tidy(p: number, b: number, bar: Bar, v: Voice): void {
    const main = this.main(bar, v);
    // a tuplet of rests is a rest
    for (const e of [...v.list]) {
      if (!e.fresh || !isRest(e) || !ratioOf(e) || !v.list.includes(e)) continue;
      const g = this.group(e);
      if (!g.every(isRest)) continue;
      const put = this.rests(bar, v, g[0].at, end(g[g.length - 1]));
      if (put) this.swap(bar, v, g, put);
    }
    const plain = (e: Event | undefined) => !!e && isRest(e) && !ratioOf(e) && !e.notes[0].has("notations");
    if (v.list.every(isRest)) {
      const alone = !bar.voices.some((x) => x !== v && x.list.some((e) => e.notes.some((n) => n.staff === v.staff)));
      if (alone && main) {
        const r = this.rest(v, 0, bar.far || this.full(p, b), { type: "whole", dots: 0, tm: "" });
        r.notes[0].drop("type").set("rest", '<rest measure="yes"/>');
        this.swap(bar, v, [...v.list], [r]);
        return;
      }
      if (covered(bar, v, 0, bar.far, v.staff)) {
        this.swap(bar, v, [...v.list], []);
        bar.voices = bar.voices.filter((x) => x !== v);
        return;
      }
    }
    if (!main) this.swap(bar, v, v.list.filter((e) => e.fresh && plain(e) && covered(bar, v, e.at, end(e), e.notes[0].staff)), []);
    const runs: Event[][] = [];
    let last: Event | null = null;
    for (const e of v.list) {
      if (plain(e)) { if (last && end(last) === e.at && last.notes[0].staff === e.notes[0].staff) runs[runs.length - 1].push(e); else runs.push([e]); }
      last = plain(e) ? e : null;
    }
    for (const run of runs) {
      if (run.length < 2 || !run.some((e) => e.fresh)) continue;
      const put = this.rests(bar, v, run[0].at, end(run[run.length - 1]), run.every((e) => /print-object\s*=\s*["']no/.test(e.notes[0].attrs)));
      if (put) this.swap(bar, v, run, put);
    }
  }
}

const lastEnd = (v: Voice) => (v.list.length ? end(v.list[v.list.length - 1]) : 0);
/** Without gaps from the start of the bar. */
const solid = (v: Voice) => { let t = 0; return v.list.every((e) => { const ok = e.at === t; t = end(e); return ok; }); };
/** The other voices leave no gap on the staff between two times. */
function covered(bar: Bar, v: Voice, from: number, to: number, staff: number): boolean {
  const l = bar.voices.filter((x) => x !== v).flatMap((x) => x.list.filter((e) => !e.grace && e.notes.some((n) => n.staff === staff))).sort((a, c) => a.at - c.at);
  for (const e of l) if (e.at <= from) from = Math.max(from, end(e));
  return from >= to;
}
/** The times when a staff has neither note nor rest. */
function open(bar: Bar, staff: number): [number, number][] {
  const out: [number, number][] = [];
  let t = 0;
  for (const e of bar.voices.flatMap((x) => x.list.filter((k) => !k.grace && k.notes.some((n) => n.staff === staff))).sort((a, c) => a.at - c.at)) {
    if (e.at > t) out.push([t, e.at]);
    t = Math.max(t, end(e));
  }
  if (t < bar.far) out.push([t, bar.far]);
  return out;
}
const compound = (c: Ctx) => c.beatType >= 8 && c.beats % 3 === 0 && c.beats > 3;

// ---- beams and accidentals ----

const beamAt = (e: Event, level = 1) => { const x = e.notes[0].all("beam").find((k) => (attr(k, "number") ?? "1") === String(level)); return x ? inner(x).trim() : ""; };

/** Beams again around what changed: in its beat, or over the beam it stood in. */
function beam(bar: Bar, v: Voice, div: number): void {
  const l = v.list.filter((e) => !e.grace), unit = ((compound(bar.ctx) ? 12 : 4) / bar.ctx.beatType) * div;
  const spans: [number, number][] = [];
  let run: Event[] = [];
  // a beam that lost its first or last note is made again too
  const close = (whole: boolean) => { if (run.length) spans.push([run[0].at, end(run[run.length - 1])]); if (!whole) for (const e of run) e.fresh = true; run = []; };
  for (const e of l) {
    const is = beamAt(e);
    if (!is && isRest(e)) continue;
    if (is === "begin" || !is) close(false);
    if (is) run.push(e);
    if (is === "end") close(beamAt(run[0]) === "begin");
  }
  close(false);
  const done = new Set<Event>();
  for (const e of l) {
    if (!e.fresh || done.has(e)) continue;
    let a = Math.floor(e.at / unit) * unit, z = Math.max(a + unit, end(e));
    for (let grew = true; grew;) {
      grew = false;
      for (const [x, y] of spans) if (x < z && y > a && (x < a || y > z)) { a = Math.min(a, x); z = Math.max(z, y); grew = true; }
    }
    const here = l.filter((x) => x.at >= a && x.at < z && !done.has(x));
    run = [];
    const flush = () => { beamRun(run); run = []; };
    for (const x of here) {
      done.add(x);
      const n = x.notes[0], tails = TYPES.indexOf(n.text("type")) - 3;
      if (isRest(x) || !(tails > 0)) { if (n.has("beam")) x.notes.forEach((k) => k.drop("beam")); flush(); continue; }
      if (run.length && (end(run[run.length - 1]) !== x.at || tuplets(x, "start").length)) flush();
      run.push(x);
      if (tuplets(x, "stop").length) flush();
    }
    flush();
  }
}
function beamRun(run: Event[]): void {
  const tails = run.map((e) => TYPES.indexOf(e.notes[0].text("type")) - 3);
  run.forEach((e, i) => {
    const out: string[] = [];
    if (run.length > 1) for (let k = 1; k <= tails[i]; k++) {
      const a = tails[i - 1] >= k, z = tails[i + 1] >= k;
      out.push(`<beam number="${k}">${a && z ? "continue" : a ? "end" : z ? "begin" : i ? "backward hook" : "forward hook"}</beam>`);
    }
    e.notes.forEach((n, j) => { n.drop("stem"); n.set("beam", ...(j ? [] : out)); });
  });
}

/** Which notes of a bar need their accidental written. */
function needs(bar: Bar): Map<string, boolean> {
  const out = new Map<string, boolean>();
  const now = new Map<string, number>();
  let ctx = bar.ctx;
  const items = bar.items.map((i, k) => ({ i, k })).sort((a, b) => a.i.at - b.i.at || a.k - b.k);
  for (const { i } of items) {
    if ("xml" in i) { if (i.at && i.xml.startsWith("<attributes")) ctx = attributes(ctx, i.xml); continue; }
    for (const n of i.ev.notes) {
      if (!n.pitched) continue;
      const k = `${n.staff} ${n.step}${n.octave}`, sig = (ctx.keys[n.staff] ?? ctx.keys[0])?.fifths ?? 0;
      const held = i.at === 0 && !i.ev.grace && n.tied("stop");
      const need = !held && (now.get(k) ?? signatureAlters(sig)[n.step]) !== n.alter;
      out.set(n.id, need);
      if (!held) now.set(k, n.alter);
    }
  }
  return out;
}
function accidentals(bar: Bar, was: Bar): void {
  const old = needs(was), now = needs(bar);
  for (const v of bar.voices) for (const e of v.list) for (const n of e.notes) {
    if (!n.pitched) continue;
    const need = now.get(n.id)!;
    if (!n.fresh && old.get(n.id) === need) continue;
    n.drop("accidental");
    if (need && ACC[n.alter]) n.set("accidental", `<accidental>${ACC[n.alter]}</accidental>`);
  }
}

// ---- the corrections ----

const sigOf = (c: Ctx, staff: number): Sig => c.keys[staff] ?? c.keys[0] ?? { fifths: 0, minor: false };

/** The selected notes up (or down) by semitones, with all they are tied to. */
export function shiftNotes(s: EditScore, ids: Iterable<string>, by: number): Outcome {
  const w = new Work(s), want = [...ids], list = w.chains(w.find(want).filter((x) => x.note.pitched));
  if (!list.length) return { why: "none" };
  if (list.some((x) => x.note.midi + by < 21 || x.note.midi + by > 108)) return { why: "range" };
  const keys: number[] = [], sel = new Set(want);
  const moving = new Set(list.map((x) => x.note));
  const to = list.map((x) => {
    const midi = x.note.midi + by;
    if (by % 12 === 0) return { step: x.note.step, alter: x.note.alter, octave: x.note.octave + by / 12 };
    const bar = w.bar(x.p, x.b)!, sig = sigOf(bar.ctx, x.note.staff), alters = signatureAlters(sig.fifths);
    // as the scale has it, else as the bar writes that note already, else as the key would
    for (const step of STEPS) if ((((PC[step] + alters[step] - midi) % 12) + 12) % 12 === 0) return named(step, alters[step], midi);
    const same = bar.voices.flatMap((v) => v.list.flatMap((e) => e.notes)).find((n) => n.pitched && !moving.has(n) && (n.midi - midi) % 12 === 0);
    return same ? named(same.step, same.alter, midi) : spell(midi, sig);
  });
  list.forEach((x, i) => {
    x.note.pitch(to[i]).drop("stem");
    w.touch(x.p, x.b);
    if (sel.has(x.note.id)) keys.push(x.note.midi);
  });
  return w.done(want, keys);
}
const named = (step: string, alter: number, midi: number) => ({ step, alter, octave: Math.round((midi - PC[step] - alter) / 12) - 1 });

/** The selected notes away: rests where nothing else sounds in the voice. What a note was tied to ends with it. */
export function removeNotes(s: EditScore, ids: Iterable<string>): Outcome {
  const w = new Work(s), found = w.find(ids);
  const rests = found.filter((x) => isRest(x.ev) && w.excess(x.p, x.b, x.ev.voice) > 0); // a rest too many
  const list = w.chains(found.filter((x) => !isRest(x.ev)), ["next"]);
  if (!list.length && !rests.length) return { why: "none" };
  for (const x of list) w.cut(x, "prev");
  for (const x of [...list, ...rests].reverse()) {
    if (x.ev.voice.list.includes(x.ev)) w.away(x); // else a grace note that went with its note
  }
  return w.done([], []);
}
/** The beam of grace notes goes on without the i-th. */
function graceBeam(l: Event[], i: number): void {
  const is = beamAt(l[i]);
  const next = l[i + 1]?.grace ? l[i + 1] : null, prev = l[i - 1]?.grace ? l[i - 1] : null;
  const put = (e: Event, from: string, to: string) => { const n = e.notes[0]; n.set("beam", ...(to ? n.all("beam").map((x) => x.replace(new RegExp(`>\\s*${from}\\s*<`), `>${to}<`)) : [])); };
  if (is === "begin" && next) put(next, "continue", beamAt(next) === "end" ? "" : "begin");
  else if (is === "end" && prev) put(prev, "continue", beamAt(prev) === "begin" ? "" : "end");
}

export type Stretch = "half" | "double" | "dot";

/** The selected notes shorter or longer, a chord as one; "dot" puts one on or takes it off. All of them or none. */
export function stretchNotes(s: EditScore, ids: Iterable<string>, how: Stretch): Outcome {
  const w = new Work(s), want = [...ids], found = w.find(want).filter((x) => x.note.pitched && !x.ev.grace);
  const evs = [...new Map(found.map((x) => [x.ev, x])).values()];
  if (!evs.length) return { why: "none" };
  for (const x of evs) {
    const { ev, p, b } = x, bar = w.bar(p, b)!, v = ev.voice, n = ev.notes[0];
    if (!v.list.includes(ev)) continue; // went with the note it was tied to
    const tm = n.all("time-modification")[0] ?? "";
    const ratio = tm ? Number(child(tm, "normal-notes")) / Number(child(tm, "actual-notes")) : 1;
    let type = n.text("type"), dots = n.all("dot").length;
    if (!TYPES.includes(type)) {
      const q = ev.dur / w.div / ratio;
      const hit = TYPES.flatMap((t) => [0, 1, 2].map((d) => ({ t, d }))).find(({ t, d }) => Math.abs(valueOf(t) * (2 - 0.5 ** d) - q) < 1e-6);
      if (!hit) return { why: "value" };
      type = hit.t; dots = hit.d;
    }
    if (how === "dot") dots = dots ? 0 : 1;
    else type = TYPES[TYPES.indexOf(type) + (how === "half" ? 1 : -1)];
    const dur = type ? Math.round(valueOf(type) * (2 - 0.5 ** dots) * ratio * w.div) : 0;
    if (!type || TYPES.indexOf(type) > TYPES.indexOf(SHORTEST) || dur === ev.dur) return { why: "value" };
    const stop = end(ev), more = dur - ev.dur;
    const last = tuplets(ev, "stop");
    if (more < 0) {
      // it ends here: what it was tied to goes with it
      for (const note of ev.notes) {
        const tail = w.chains([{ p, b, ev, note }], ["next"]).slice(1);
        for (const y of tail.reverse()) if (y.ev.voice.list.includes(y.ev)) w.away(y);
        note.untie("start");
      }
      const less = tm ? 0 : Math.min(-more, w.excess(p, b, v));
      ev.dur = dur;
      const from = ev.at + dur;
      const rest = less === -more ? [] : tm ? w.pieces(v, from, stop, tm, false) : w.rests(bar, v, from, stop - less) ?? [];
      for (const y of rest) y.notes[0].set("staff", `<staff>${n.staff}</staff>`);
      if (tm && last.length && rest.length) {
        n.marks((_, m) => !last.includes(m));
        const z = rest[rest.length - 1].notes[0];
        z.setMarks(last);
      }
      if (rest.length) w.swap(bar, v, [ev], [ev, ...rest]);
      if (less) w.shift(bar, v, stop, -less);
    } else {
      if (ev.notes.some((k) => w.mate({ p, b, ev, note: k }, "next"))) return { why: "room" };
      const need = ev.at + dur, l = v.list, group = tm ? w.group(ev) : null;
      const limit = group ? end(group[group.length - 1]) : s.doubt?.has(b) ? w.full(p, b) : w.far(b);
      const eaten: Event[] = [];
      let t = stop, i = l.indexOf(ev) + 1;
      for (; t < need; i++) {
        const e = l[i];
        if (!e) { t = tm ? t : Math.max(t, limit); break; }
        if (e.at >= need) { t = need; break; }
        if (!isRest(e) || ratioOf(e) !== ratioOf(ev)) { t = e.at; break; }
        t = end(e);
        eaten.push(e);
      }
      if (need > limit) return { why: "room" };
      if (t < need) {
        // the voice is shorter than its bar: the notes behind move on
        const short = limit - lastEnd(v), others = s.parts.flatMap((_, q) => w.bar(q, b)?.voices ?? []).filter((o) => o !== v);
        const missing = !bar.voices.some((o) => o !== v && o.staff === v.staff) && solid(v) && (w.far(b) < limit || others.some((o) => solid(o) && lastEnd(o) === limit));
        if (tm || !missing || short < need - t) return { why: "room" };
        const by = need - t;
        w.swap(bar, v, eaten, []);
        ev.dur = dur;
        w.shift(bar, v, t, by);
      } else {
        const z = eaten[eaten.length - 1], left = z ? w.leftOver(bar, v, z, need, end(z)) : [];
        if (z && end(z) > need && !left.length) return { why: "room" };
        const marks = eaten.flatMap((e) => tuplets(e, "stop"));
        if (marks.length) { const to = left.length ? left[left.length - 1].notes[0] : n; to.setMarks([...to.marks(), ...marks]); }
        ev.dur = dur;
        w.swap(bar, v, [ev, ...eaten], [ev, ...left]);
        bar.far = Math.max(bar.far, need);
      }
    }
    for (const k of ev.notes) { k.set("type", `<type>${type}</type>`).set("dot", ...Array<string>(dots).fill("<dot/>")).drop("stem"); }
    ev.fresh = true;
    w.touch(p, b, v);
  }
  const left = evs.filter((x) => x.ev.voice.list.includes(x.ev));
  return w.done(left.flatMap((x) => x.ev.notes.map((n) => n.id)).filter((id) => want.includes(id)), left.flatMap((x) => x.ev.notes.filter((n) => want.includes(n.id)).map((n) => n.midi)));
}

/** Where the other hand's notes stand: 0 = the right hand (upper staff), 1 = the left. null: the score has no two staves. */
function hands(s: EditScore): ((hand: 0 | 1) => { p: number; staff: number }) | null {
  const two = s.parts.findIndex((p) => p.ctx.some((c) => c.staves >= 2));
  if (two >= 0) return (h) => ({ p: two, staff: h + 1 });
  if (s.parts.length === 2) return (h) => ({ p: h, staff: 1 });
  return null;
}
export const hasHands = (s: EditScore): boolean => !!hands(s);

/** The selected notes to a hand, with all they are tied to: into the chord that sounds there as long, into rests, or as
 *  a voice of their own. */
export function toHand(s: EditScore, ids: Iterable<string>, hand: 0 | 1): Outcome {
  const w = new Work(s), place = hands(s), want = [...ids];
  if (!place) return { why: "staff" };
  const { p: tp, staff } = place(hand), both = new Set([place(0).p, place(1).p]);
  const list = w.chains(w.find(want).filter((x) => x.note.pitched && !x.ev.grace && both.has(x.p) && (x.p !== tp || x.note.staff !== staff))).filter((x) => !x.ev.grace && (x.p !== tp || x.note.staff !== staff));
  if (!list.length) return { why: "none" };
  const groups = new Map<Event, At[]>();
  for (const x of list) groups.set(x.ev, [...(groups.get(x.ev) ?? []), x]);
  const keys: number[] = [];
  for (const [ev, xs] of groups) {
    const { p, b } = xs[0], to = w.bar(tp, b);
    if (!to) return { why: "staff" };
    const notes = ev.notes.filter((n) => xs.some((x) => x.note === n)); // in the order of the chord
    for (const n of notes) if (want.includes(n.id)) keys.push(n.midi);
    w.touch(p, b, ev.voice);
    if (p === tp && ev.voice.staff === staff) { // it stood on the other staff only on the way
      for (const n of notes) { n.set("staff", `<staff>${staff}</staff>`).drop("stem"); n.fresh = true; }
      ev.fresh = true;
      continue;
    }
    const whole = notes.length === ev.notes.length;
    const g = w.group(ev), span: [number, number] = [g[0].at, end(g[g.length - 1])];
    const first = ev.notes[0], tm = first.all("time-modification")[0] ?? "";
    const own = first.marks().filter((m) => !/^<(tied|slur|tuplet)\b(?!-)/.test(m));
    const lead = whole ? w.graces(ev) : [], tail = whole ? w.after(ev) : [];
    const from = { at: ev.at, dur: ev.dur };
    if (whole) {
      const hull = notes[0].copy();
      ev.notes = [hull];
      if (lead.length + tail.length) w.swap(w.bar(p, b)!, ev.voice, [...lead, ...tail], []);
      w.free(p, b, ev, true);
    } else {
      for (const n of notes) w.pick(ev, n);
      ev.fresh = true;
    }
    for (const n of notes) {
      n.drop("chord", "beam", "stem").set("staff", `<staff>${staff}</staff>`);
      n.marks((tag, m) => tag === "tied" || (whole && own.includes(m)));
      n.fresh = true;
    }
    w.touch(tp, b);
    put(w, tp, b, staff, { ...from, tm, span, notes, lead, tail });
  }
  return w.done(want, keys);
}

interface Load { at: number; dur: number; tm: string; span: [number, number]; notes: Note[]; lead: Event[]; /** grace notes before and behind it */ tail: Event[] }

/** Notes into a staff, as long as they were. */
function put(w: Work, p: number, b: number, staff: number, x: Load): void {
  const bar = w.bar(p, b)!, ratio = x.tm ? `${child(x.tm, "actual-notes")}:${child(x.tm, "normal-notes")}` : "";
  const comes = (v: Voice) => v.list.some((e) => !e.grace && end(e) === x.at && e.notes.some((n) => n.tied("start") && x.notes.some((k) => k.pitched && k.midi === n.midi && k.tied("stop"))));
  // first the voice it is tied from: the engraver reads the start of a tie before its end
  const voices = bar.voices.filter((v) => v.staff === staff);
  const at = (v: Voice) => v.list.find((e) => !e.grace && e.at === x.at && !isRest(e) && e.notes[0].pitched);
  const adopt = (v: Voice) => {
    for (const g of [...x.lead, ...x.tail]) { g.voice = v; for (const n of g.notes) { n.set("voice", `<voice>${v.name}</voice>`).set("staff", `<staff>${staff}</staff>`).drop("stem"); n.fresh = true; } }
  };
  const join = (v: Voice, host: Event): void => {
    const h = host.notes[0];
    for (const n of x.notes) n.set("voice", `<voice>${v.name}</voice>`).set("type", ...h.all("type")).set("dot", ...h.all("dot")).set("time-modification", ...h.all("time-modification"));
    host.notes.push(...x.notes);
    host.notes.forEach((n) => n.drop("stem"));
    if (x.lead.length + x.tail.length) { adopt(v); w.swap(bar, v, [host], [...x.lead, host, ...x.tail]); }
    host.fresh = true;
    w.touch(p, b, v);
  };
  const place = (v: Voice, out: Event[], events: Event[]) => {
    const ev = events.find((e) => e.at === x.at)!;
    adopt(v);
    const i = events.indexOf(ev);
    w.swap(bar, v, out, [...events.slice(0, i), ...x.lead, ev, ...x.tail, ...events.slice(i + 1)]);
    bar.far = Math.max(bar.far, x.at + x.dur);
    w.touch(p, b, v);
  };
  const event = (v: Voice): Event => {
    for (const n of x.notes) n.set("voice", `<voice>${v.name}</voice>`);
    return { at: x.at, dur: x.dur, notes: x.notes, voice: v, grace: false, fresh: true };
  };
  /** rests of the voice over [from, to), null when something else is there */
  const room = (v: Voice, from: number, to: number, r: string): Event[] | null => {
    const l = v.list.filter((e) => (e.grace ? e.at > from && e.at < to : e.at < to && end(e) > from));
    return l.every((e) => isRest(e) && ratioOf(e) === r && !e.notes[0].marks().some((m) => !/^<tuplet\b/.test(m))) ? l : null;
  };
  /** the note alone, or with the rest of its tuplet around it */
  const fill = (v: Voice, hidden: boolean): Event[] => {
    const ev = event(v);
    if (!x.tm) return [ev];
    const all = [...w.pieces(v, x.span[0], x.at, x.tm, hidden), ev, ...w.pieces(v, x.at + x.dur, x.span[1], x.tm, hidden)];
    if (all.length > 1) {
      const a = all[0].notes[0], z = all[all.length - 1].notes[0];
      a.setMarks([...a.marks(), '<tuplet type="start" bracket="no"/>']);
      z.setMarks([...z.marks(), '<tuplet type="stop"/>']);
    }
    return all;
  };
  const free = (v: Voice): boolean => {
    if (x.tm) { // a rest of the same tuplet
      const r = room(v, x.at, x.at + x.dur, ratio);
      if (r?.length && r[0].at <= x.at && end(r[r.length - 1]) >= x.at + x.dur && r.every((e, i) => !i || e.at === end(r[i - 1]))) {
        const ev = event(v), a = r[0], z = r[r.length - 1];
        const all = [...w.leftOver(bar, v, a, a.at, x.at), ev, ...w.leftOver(bar, v, z, x.at + x.dur, end(z))];
        const f = all[0].notes[0], l = all[all.length - 1].notes[0];
        f.setMarks([...r.flatMap((e) => tuplets(e, "start")), ...f.marks()]);
        l.setMarks([...l.marks(), ...r.flatMap((e) => tuplets(e, "stop"))]);
        place(v, r, all);
        return true;
      }
    }
    const [from, to] = x.tm ? x.span : [x.at, x.at + x.dur];
    const r = room(v, from, to, "");
    if (!r) return false;
    const a = r[0], z = r[r.length - 1];
    const before = a && a.at < from ? w.rests(bar, v, a.at, from) : [], after = z && end(z) > to ? w.rests(bar, v, to, end(z)) : [];
    if (!before || !after) return false;
    place(v, r, [...before, ...fill(v, false), ...after]);
    return true;
  };
  for (const some of [voices.filter(comes), voices.filter((v) => !comes(v))]) {
    for (const v of some) { const h = at(v); if (h && h.dur === x.dur && ratioOf(h) === ratio && !h.notes.some((n) => x.notes.some((k) => k.midi === n.midi))) return join(v, h); }
    if (some.some(free)) return;
  }
  const used = new Set(bar.voices.map((v) => v.name));
  let n = (staff - 1) * 4 + 1;
  while (used.has(String(n))) n++;
  const v: Voice = { name: String(n), staff, list: [], fresh: true, made: voices.length > 0 };
  const own = fill(v, voices.length > 0), start = own[0].at, stop = end(own[own.length - 1]);
  const gap = (a: number, z: number) => (z <= a || covered(bar, v, a, z, staff) ? [] : w.rests(bar, v, a, z) ?? []);
  place(v, [], [...gap(0, start), ...own, ...gap(stop, bar.far)]);
}

/** A new note where `id` stands: into its chord, or in place of the rest, as long as the note next to it. */
export function addNote(s: EditScore, id: string, at: { step: string; octave: number }): Outcome {
  const w = new Work(s), x = w.find([id])[0];
  if (!x || x.ev.grace) return { why: "none" };
  const { p, b, ev } = x, bar = w.bar(p, b)!, staff = x.note.staff;
  const key = `${staff} ${at.step}${at.octave}`;
  let alter = signatureAlters(sigOf(bar.ctx, staff).fifths)[at.step]; // as it would sound with nothing written
  for (const i of [...bar.items].sort((a, c) => a.at - c.at)) if ("ev" in i && i.at < ev.at) for (const n of i.ev.notes) if (n.pitched && `${n.staff} ${n.step}${n.octave}` === key) alter = n.alter;
  const midi = 12 * (at.octave + 1) + PC[at.step] + alter;
  if (midi < 21 || midi > 108) return { why: "range" };
  const n = new Note(w.id(), []).pitch({ ...at, alter }).set("staff", `<staff>${staff}</staff>`);
  const h = ev.notes[0], tm = h.all("time-modification")[0] ?? "";
  if (!isRest(ev)) {
    const same = ev.notes.find((k) => k.pitched && k.midi === midi);
    if (same) return { why: "none" };
    n.set("voice", ...h.all("voice")).set("type", ...h.all("type")).set("dot", ...h.all("dot")).set("time-modification", ...h.all("time-modification"));
    ev.notes.push(n);
    ev.notes.forEach((k) => k.drop("stem"));
    ev.fresh = true;
    w.touch(p, b, ev.voice);
    return w.done([n.id], [midi]);
  }
  let dur = ev.dur, type = h.text("type"), dots = h.all("dot").length;
  if (!tm) {
    const l = ev.voice.list.filter((e) => !e.grace), i = l.indexOf(ev);
    const near = [...l.slice(0, i).reverse(), ...l.slice(i + 1)].find((e) => !isRest(e) && !ratioOf(e) && TYPES.includes(e.notes[0].text("type")));
    if (near && near.dur <= ev.dur) { dur = near.dur; type = near.notes[0].text("type"); dots = near.notes[0].all("dot").length; }
    else if (!type || (!near && ev.dur > w.div)) { dur = Math.min(w.div, ev.dur); type = "quarter"; dots = 0; }
    if (dur !== Math.round(valueOf(type) * (2 - 0.5 ** dots) * w.div)) return { why: "room" };
    if (ev.at + dur < end(ev) && !w.rests(bar, ev.voice, ev.at + dur, end(ev))) { dur = ev.dur; type = h.text("type"); dots = h.all("dot").length; if (!type) return { why: "room" }; }
  }
  n.set("type", `<type>${type}</type>`).set("dot", ...Array<string>(dots).fill("<dot/>"));
  if (tm) n.set("time-modification", tm);
  n.set("voice", `<voice>${ev.voice.name}</voice>`);
  const fresh: Event = { at: ev.at, dur, notes: [n], voice: ev.voice, grace: false, fresh: true };
  const after = tm ? [] : dur < ev.dur ? w.rests(bar, ev.voice, ev.at + dur, end(ev))! : [];
  if (tm) n.setMarks([...tuplets(ev, "start"), ...tuplets(ev, "stop")]);
  w.touch(p, b, ev.voice);
  w.swap(bar, ev.voice, [ev], [fresh, ...after]);
  return w.done([n.id], [midi]);
}

// ---- what the view asks ----

export interface NoteInfo { id: string; bar: number; hand: 0 | 1; rest: boolean; key: number }

/** Every note of some bars (0-based, both ends included), or of one hand of them. */
export function notesIn(s: EditScore, from: number, to: number, hand?: 0 | 1): string[] {
  const place = hands(s), w = new Work(s), out: string[] = [];
  s.parts.forEach((part, p) => {
    for (let b = from; b <= to && b < part.bars.length; b++) for (const v of w.bar(p, b)!.voices) for (const e of v.list) for (const n of e.notes) {
      if (!n.pitched) continue;
      if (hand !== undefined && place) { const h = place(hand); if (h.p !== p || h.staff !== n.staff) continue; }
      out.push(n.id);
    }
  });
  return out;
}
export function noteInfo(s: EditScore, ids: Iterable<string>): NoteInfo[] {
  const place = hands(s);
  return new Work(s).find(ids).map((x) => {
    const left = place?.(1);
    return { id: x.note.id, bar: x.b, hand: left && left.p === x.p && left.staff === x.note.staff ? 1 : 0, rest: !x.note.pitched, key: x.note.pitched ? x.note.midi : -1 };
  });
}

/** The note a place on the staff stands for: `line` = steps below the top line (0 = on it, 1 = the space under it). */
export function staffPitch(s: EditScore, id: string, line: number): { step: string; octave: number } | null {
  const w = new Work(s), x = w.find([id])[0];
  if (!x) return null;
  const bar = w.bar(x.p, x.b)!;
  let ctx = bar.ctx;
  for (const i of bar.items) if ("xml" in i && i.at && i.at <= x.ev.at && i.xml.startsWith("<attributes")) ctx = attributes(ctx, i.xml);
  const c = ctx.clefs[x.note.staff] ?? { sign: x.note.staff === 2 ? "F" : "G", line: 0, octave: 0 };
  const base: Record<string, [number, number]> = { G: [4 * 7 + 4, 2], F: [3 * 7 + 3, 4], C: [4 * 7, 3] };
  const [pos, on] = base[c.sign] ?? base.G;
  const step = pos + 7 * c.octave + (5 - (c.line || on)) * 2 - line;
  return { step: STEPS[((step % 7) + 7) % 7], octave: Math.floor(step / 7) };
}

/** The note before or after `id` on its staff, in the same voice where that goes on: the highest of its chord. */
export function nextNote(s: EditScore, id: string, dir: -1 | 1): string | null {
  const w = new Work(s), x = w.find([id])[0];
  if (!x) return null;
  const { staff } = x.note;
  for (let b = x.b; ; b += dir) {
    const bar = w.bar(x.p, b);
    if (!bar) return null;
    const list = bar.voices.flatMap((v) => v.list).filter((e) => !e.grace && (b !== x.b || (e.at - x.ev.at) * dir > 0) && e.notes.some((n) => n.pitched && n.staff === staff));
    if (!list.length) continue;
    const at = list.reduce((a, e) => (dir * (e.at - a) < 0 ? e.at : a), list[0].at), here = list.filter((e) => e.at === at);
    const e = here.find((k) => k.voice.name === x.ev.voice.name) ?? here[0];
    return e.notes.filter((n) => n.pitched && n.staff === staff).reduce((a, n) => (n.midi > a.midi ? n : a)).id;
  }
}
