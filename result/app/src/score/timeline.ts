// What a score plays and shows, in milliseconds from its start - both from the one engine (Verovio) that drew it:
//  - the sound: Verovio's MIDI file of the score, reduced to what goes to the piano - note on/off and the pedals
//    (CC 64 damper, 66 sostenuto, 67 soft) on the channel the app plays live notes on (1, as ui/chords.ts);
//  - the picture: Verovio's timemap (measure starts, notes starting and ending), so the playing measure and notes are
//    found without a hand-made bar table.
import { readSmf } from "../protocol/kso.ts";

/** One message for the piano at `t` ms. */
export interface ScoreEvent { t: number; msg: Uint8Array }

/** The pedal controllers a score may play (others in the MIDI file are left out). */
export const PEDAL_CC = [64, 66, 67] as const;
/** The channel (0-based) the app's own notes use: channel 1, as the chord screen plays. */
export const LIVE_CHANNEL = 0;

/** Metronome clicks (as the stock shell: channel 10, the first beat of a bar A#0, the others A0 - the piano plays its
 *  metronome sound for them, 261125-app record). */
export const CLICK_CHANNEL = 9;
export const CLICK_ACCENT = 0x22;
export const CLICK_BEAT = 0x21;
/** how long a click note is held before its note off */
export const CLICK_MS = 40;
/** Count-in click (GM claves on the click channel): a different sound from the metronome clicks, so the bar before
 *  the music is heard apart from the clicks inside it (user pick 12-06 on the CA79 from seven candidates). */
export const COUNTIN_KEY = 0x4b;

/** Verovio's timemap entry (renderToTimemap with includeMeasures). */
export interface TimemapEntry { tstamp: number; qstamp?: number; on?: string[]; off?: string[]; measureOn?: string; tempo?: number }

/** Verovio's expansion map (renderToExpansionMap): an element of a repeated passage -> every id it has in the
 *  expanded score, the drawn one first. */
export type ExpansionMap = Record<string, string[]>;

/**
 * The drawn element for a timemap id. Verovio plays repeats (repeat barlines, 1st / 2nd endings, D.C. / D.S. / Fine /
 * Coda) by copying the repeated measures with new ids (`<id>-rend2`, `-rend3`, ...) that are not in the SVG: the
 * expansion map names the drawn original; without one the suffix is cut off.
 */
export function drawnId(id: string, exp?: ExpansionMap): string {
  return exp?.[id]?.[0] ?? id.replace(/-rend\d+$/, "");
}

/** The bars as written (0-based, those of the first part) in the order they are played, and how many are written. */
export interface Written { order: number[]; bars: number }

export interface Marks {
  /** measure starts, in time order = playing order (q = quarter notes from the start). `id` is the drawn measure (a
   *  repeated measure appears once per pass with the same id); `bar` = its place in the score as written
   *  (0-based); `pass` = 1 the first time it is played, 2 the second... */
  measures: { t: number; id: string; q: number; bar: number; pass: number }[];
  /** how many bars are written; one that is never played is not in `measures` */
  bars: number;
  /** notes starting / ending, in time order (drawn note ids: a repeated note is the drawn one again) */
  notes: { t: number; on: string[]; off: string[] }[];
  /** the last entry's time (the end of the last note) */
  end: number;
  /** the last entry's quarter-note stamp */
  qEnd: number;
  /** quarter-note stamp -> ms pairs in time order (for beats) */
  qt: { q: number; t: number }[];
  /** the score's first tempo (bpm), 0 when unknown */
  tempo: number;
}

/** Without `written` the bars count in the order they are first played. */
export function timemapMarks(tm: TimemapEntry[], exp?: ExpansionMap, written?: Written): Marks {
  const measures: Marks["measures"] = [];
  const barOf = new Map<string, number>(), passes = new Map<string, number>();
  const d = (id: string) => drawnId(id, exp);
  const notes: Marks["notes"] = [];
  const qt: Marks["qt"] = [];
  let end = 0, qEnd = 0, tempo = 0;
  for (const e of [...tm].sort((a, b) => a.tstamp - b.tstamp)) {
    const q = e.qstamp ?? 0;
    if (e.measureOn) {
      const id = d(e.measureOn);
      if (!barOf.has(id)) barOf.set(id, barOf.size);
      const pass = (passes.get(id) ?? 0) + 1;
      passes.set(id, pass);
      measures.push({ t: e.tstamp, id, q, bar: written?.order[measures.length] ?? barOf.get(id)!, pass });
    }
    if (e.on?.length || e.off?.length) notes.push({ t: e.tstamp, on: (e.on ?? []).map(d), off: (e.off ?? []).map(d) });
    if (e.qstamp !== undefined) qt.push({ q, t: e.tstamp });
    if (!tempo && e.tempo) tempo = e.tempo;
    end = Math.max(end, e.tstamp);
    qEnd = Math.max(qEnd, q);
  }
  return { measures, bars: written?.bars ?? barOf.size, notes, end, qEnd, qt, tempo };
}

/** ms at quarter-note stamp `q` (straight lines between the timemap's entries). */
export function qToMs(qt: Marks["qt"], q: number): number {
  if (!qt.length) return 0;
  let i = 0;
  while (i + 1 < qt.length && qt[i + 1].q <= q) i++;
  const a = qt[i], b = qt[i + 1];
  if (!b || b.q === a.q) {
    // past the last entry: on at the last stretch's speed (or 120 bpm)
    const p = qt[i - 1];
    const msPerQ = p && a.q > p.q ? (a.t - p.t) / (a.q - p.q) : 500;
    return a.t + (q - a.q) * msPerQ;
  }
  return a.t + ((q - a.q) * (b.t - a.t)) / (b.q - a.q);
}

/** The time signature: the first <time> of a MusicXML score (4/4 when none). */
export function meterOf(xml: string): { beats: number; beatType: number } {
  let beats = 4, beatType = 4;
  // each <time> by itself (not <time-modification>): one without beats must not have the rest of the score searched
  for (const t of xml.matchAll(/<time(?:\s[^>]*[^/>]|\s)?>([\s\S]*?)<\/time>/g)) {
    const n = /<beats>\s*(\d+)/.exec(t[1]), of = n && /<beat-type>\s*(\d+)/.exec(t[1].slice(n.index)); // one after the other: many beats, no type
    if (!of) continue;
    beats = Number(n[1]);
    beatType = Number(of[1]);
    break;
  }
  return beats > 0 && beatType > 0 ? { beats, beatType } : { beats: 4, beatType: 4 };
}

export type Meter = { beats: number; beatType: number };

/** The time signature in force in each drawn bar (`Marks.measures[].bar`), from the score's first part. */
export function barMeters(xml: string, bars: number): Meter[] {
  const first = meterOf(xml);
  const part = /<part\b[\s\S]*?<\/part>/.exec(xml)?.[0] ?? "";
  const list = part.split(/<measure\s/).slice(1);
  if (list.length !== bars) return Array.from({ length: bars }, () => first);
  let now = first;
  return list.map((m) => (now = /<time[\s>]/.test(m) ? meterOf(m) : now)); // not <time-modification>
}

export interface Click { t: number; accent: boolean }

/** A beat's length in quarter notes: three of them in 6/8, 9/8, 12/8 (and with 16ths), else the beat type. */
export function beatQ(m: { beats: number; beatType: number }): number {
  return (m.beatType >= 8 && m.beats % 3 === 0 && m.beats > 3 ? 12 : 4) / m.beatType;
}

/**
 * The metronome's beats through the score: the first beat of each bar accented. A short bar (a pickup) is counted
 * back from its end, with no accent. `meter` = one for the whole score, or one per drawn bar (barMeters).
 */
export function clickTimes(marks: Marks, meter: Meter | Meter[]): Click[] {
  const out: Click[] = [];
  marks.measures.forEach((m, i) => {
    const mt = Array.isArray(meter) ? meter[m.bar] ?? { beats: 4, beatType: 4 } : meter;
    const bq = beatQ(mt), full = (mt.beats * 4) / mt.beatType;
    const q1 = i + 1 < marks.measures.length ? marks.measures[i + 1].q : Math.max(marks.qEnd, m.q + full);
    const len = q1 - m.q;
    const n = Math.max(0, Math.round(len / bq));
    if (len < full - 1e-6) {
      for (let k = n; k >= 1; k--) out.push({ t: qToMs(marks.qt, q1 - k * bq), accent: false });
    } else {
      for (let k = 0; k < n; k++) out.push({ t: k ? qToMs(marks.qt, m.q + k * bq) : m.t, accent: k === 0 });
    }
  });
  return out;
}

/** Click notes for `clicks` at velocity `vel`: note on, and note off CLICK_MS later. `key` = one note for every click
 *  (count-in) instead of the metronome's accent / beat pair. */
export function clickEvents(clicks: Click[], vel = 100, key?: number): ScoreEvent[] {
  const st = 0x90 | CLICK_CHANNEL, off = 0x80 | CLICK_CHANNEL;
  const out: ScoreEvent[] = [];
  for (const c of clicks) {
    const k = key ?? (c.accent ? CLICK_ACCENT : CLICK_BEAT);
    out.push({ t: c.t, msg: Uint8Array.of(st, k, vel & 0x7f) }, { t: c.t + CLICK_MS, msg: Uint8Array.of(off, k, 0) });
  }
  return out.sort((a, b) => a.t - b.t);
}

/** Merge two time-ordered event lists (at one instant, `a`'s first). */
export function mergeEvents(a: ScoreEvent[], b: ScoreEvent[]): ScoreEvent[] {
  const out: ScoreEvent[] = [];
  let i = 0, j = 0;
  while (i < a.length || j < b.length) {
    if (j >= b.length || (i < a.length && a[i].t <= b[j].t)) out.push(a[i++]);
    else out.push(b[j++]);
  }
  return out;
}

/** Index of the last item with t <= ms (-1 when none). */
export function lastAt<T extends { t: number }>(list: T[], ms: number): number {
  let lo = 0, hi = list.length - 1, r = -1;
  while (lo <= hi) {
    const m = (lo + hi) >> 1;
    if (list[m].t <= ms) { r = m; lo = m + 1; } else hi = m - 1;
  }
  return r;
}

export interface EventOptions {
  channel?: number;
  /** staves left out (0 = the top staff): Verovio writes one track per staff, track 1 first */
  mute?: ReadonlySet<number>;
  /** the timemap's times (Marks.qt, in time order): the file's ticks are up to a tick off them, and a note struck
   *  "just before" its bar would be left out of a start or a loop there - so notes and pedals get these times */
  at?: readonly { t: number }[];
}

/** The staff (0 = top) a message of a Verovio MIDI file belongs to: its track less the tempo track (format 1). */
function staffOf(format: number, e: { track: number; status: number }): number {
  return format === 1 ? Math.max(0, e.track - 1) : e.status & 0x0f;
}

/** How many staves a score's MIDI file plays notes on (the highest staff with a note, plus one). */
export function smfStaves(smf: Uint8Array): number {
  const { format, events } = readSmf(smf);
  let n = 0;
  for (const e of events) if ((e.status & 0xf0) === 0x90 && e.d2 > 0) n = Math.max(n, staffOf(format, e) + 1);
  return n;
}

/**
 * The piano messages of a MIDI file (Verovio's renderToMIDI) in ms. Every channel goes to `channel`; a key struck
 * again while another part still holds it is struck again (note off, note on) and sounds until the last part lets go.
 * At one instant: note offs, then pedals, then note ons. Muted staves' notes are left out (their pedals stay).
 */
export function smfToEvents(smf: Uint8Array, opts: number | EventOptions = {}): ScoreEvent[] {
  const o: EventOptions = typeof opts === "number" ? { channel: opts } : opts;
  const channel = o.channel ?? LIVE_CHANNEL;
  const { format, ppq, events } = readSmf(smf);
  const tempos = events
    .filter((e) => e.status === 0xff && e.meta === 0x51 && e.data && e.data.length >= 3)
    .map((e) => ({ tick: e.tick, us: (e.data![0] << 16) | (e.data![1] << 8) | e.data![2] }))
    .sort((a, b) => a.tick - b.tick);
  // tick -> ms through the tempo map (120 bpm until the first tempo)
  const ms = (tick: number) => {
    let t = 0, last = 0, us = 500000;
    for (const tp of tempos) {
      if (tp.tick >= tick) break;
      t += ((tp.tick - last) * us) / ppq;
      last = tp.tick;
      us = tp.us;
    }
    return (t + ((tick - last) * us) / ppq) / 1000;
  };
  const at = o.at?.length ? o.at : null;
  /** the timemap's time for one of the file's, when they are the same instant */
  const snap = (t: number, tick: number): number => {
    const i = lastAt(at as { t: number }[], t);
    const a = at![i]?.t ?? -Infinity, b = at![i + 1]?.t ?? Infinity;
    const near = t - a <= b - t ? a : b;
    return Math.abs(near - t) <= ms(tick + 1) - t + 1 ? near : t;
  };
  type Raw = { t: number; order: number; seq: number; kind: "on" | "off" | "cc"; d1: number; d2: number };
  const time = (tick: number) => (at ? snap(ms(tick), tick) : ms(tick));
  const raw: Raw[] = [];
  for (const e of events) {
    const st = e.status & 0xf0;
    if (e.status === 0xff || e.status >= 0xf0) continue;
    if ((st === 0x80 || st === 0x90) && o.mute?.has(staffOf(format, e))) continue;
    if (st === 0x90 && e.d2 > 0) raw.push({ t: time(e.tick), order: 2, seq: e.seq, kind: "on", d1: e.d1, d2: e.d2 });
    else if (st === 0x80 || st === 0x90) raw.push({ t: ms(e.tick), order: 0, seq: e.seq, kind: "off", d1: e.d1, d2: 0 });
    else if (st === 0xb0 && (PEDAL_CC as readonly number[]).includes(e.d1)) raw.push({ t: time(e.tick), order: 1, seq: e.seq, kind: "cc", d1: e.d1, d2: e.d2 });
  }
  const inTime = (a: Raw, b: Raw) => a.t - b.t || a.order - b.order || a.seq - b.seq;
  raw.sort(inTime);
  if (at) {
    // the note offs keep their own times, but never pass the strikes around them that moved
    const next = new Map<number, number>();
    for (const r of [...raw].reverse()) {
      if (r.kind === "on") next.set(r.d1, r.t);
      else if (r.kind === "off") r.t = Math.min(r.t, next.get(r.d1) ?? Infinity);
    }
    raw.sort(inTime);
  }
  const ch = channel & 0x0f;
  const held = new Map<number, number>(); // key -> parts holding it
  const out: ScoreEvent[] = [];
  for (const r of raw) {
    const t = at ? r.t : Math.round(r.t * 10) / 10;
    if (r.kind === "cc") out.push({ t, msg: Uint8Array.of(0xb0 | ch, r.d1, r.d2) });
    else if (r.kind === "on") {
      const n = held.get(r.d1) ?? 0;
      if (n > 0) out.push({ t, msg: Uint8Array.of(0x80 | ch, r.d1, 0) });
      held.set(r.d1, n + 1);
      out.push({ t, msg: Uint8Array.of(0x90 | ch, r.d1, r.d2) });
    } else {
      const n = held.get(r.d1) ?? 0;
      if (n <= 0) continue; // an off without its on
      held.set(r.d1, n - 1);
      if (n === 1) out.push({ t, msg: Uint8Array.of(0x80 | ch, r.d1, 0) });
    }
  }
  return out;
}

/** A held key on another channel than the player's: (channel << 8) | key (a plain key = the player's channel). */
export const heldKey = (ch: number, key: number, playerCh = LIVE_CHANNEL) => ((ch & 0x0f) === (playerCh & 0x0f) ? key : ((ch & 0x0f) << 8) | 0x80 | key);

/**
 * What silences the piano after a stop, a pause or a jump: note off for each key the player still holds, the pedals
 * up, then All Notes Off (CC 123) and All Sound Off (CC 120) - nothing is left hanging.
 */
export function silence(held: Iterable<number>, channel = LIVE_CHANNEL): Uint8Array[] {
  const ch = channel & 0x0f;
  const out: Uint8Array[] = [];
  for (const k of held) out.push(k > 0x7f ? Uint8Array.of(0x80 | ((k >> 8) & 0x0f), k & 0x7f, 0) : Uint8Array.of(0x80 | ch, k, 0));
  for (const cc of PEDAL_CC) out.push(Uint8Array.of(0xb0 | ch, cc, 0));
  out.push(Uint8Array.of(0xb0 | ch, 123, 0), Uint8Array.of(0xb0 | ch, 120, 0));
  return out;
}

/** The pedal values in force at `ms` (the last change before it), so a start in the middle presses what is held there. */
export function pedalsAt(events: ScoreEvent[], ms: number): Map<number, number> {
  const out = new Map<number, number>();
  for (const e of events) {
    if (e.t >= ms) break;
    if ((e.msg[0] & 0xf0) === 0xb0) out.set(e.msg[1], e.msg[2]);
  }
  return out;
}
