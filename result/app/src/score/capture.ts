// Recording what the player plays (S4): the piano's MIDI out - note on/off and the pedals (CC 64 damper, 66
// sostenuto, 67 soft; the CA79 sends them as continuous values) - kept as received with a millisecond float time.
// The recording is the master; toSmf writes it losslessly enough (960 ticks per quarter, 0.52 ms at 120 bpm) and the
// score (transcribe.ts -> musicxml.ts) is made from it. Nothing goes through the piano's own recorder (96 PPQ).
//
// Time: the app sees incoming MIDI as CustomEvent<Uint8Array> "midi" on ctx.midi without the BLE packet timestamp,
// so the default time is performance.now() at arrival. A transport that has a better clock passes `at` to feed();
// BleClock turns BLE-MIDI 13-bit timestamps into that clock.
import { readSmf } from "../protocol/kso.ts";
import { keySigMeta, meta, tempoMeta, textMeta, timeSigMeta, writeSmf, type SmfEvent } from "./smfwrite.ts";

export const CAPTURE_CC = [64, 66, 67] as const;

export interface TimedMessage { t: number; msg: Uint8Array }
export interface PerfNote { pitch: number; vel: number; on: number; off: number; ch: number }
export interface PerfPedal { t: number; cc: number; v: number; ch: number }

export interface Meter { bpm: number; beats: number; beatType: number }

/** A finished recording; every time is ms from the start of capture. */
export interface Recording {
  /** what was kept, in arrival order (note on/off, CC 64/66/67) - the master */
  events: TimedMessage[];
  notes: PerfNote[];
  pedals: PerfPedal[];
  /** where bar 1 begins (the end of the count-in); 0 without a count-in */
  countIn: number;
  /** the tempo and meter the player was given (metronome / count-in), when known */
  meter?: Meter;
  /** when capture stopped */
  length: number;
}

export interface CaptureOptions {
  meter?: Meter;
  /** count-in in bars of `meter` (bar 1 starts after it) */
  countInBars?: number;
  /** count-in in ms (instead of countInBars) */
  countInMs?: number;
  /** clock (tests); default performance.now */
  now?: () => number;
}

/** One quarter note in ms. */
export function quarterMs(m: Meter): number {
  return 60000 / m.bpm;
}
/** One bar in ms (bpm counts quarter notes). */
export function barMs(m: Meter): number {
  return (quarterMs(m) * m.beats * 4) / m.beatType;
}

function kept(msg: Uint8Array): boolean {
  const st = msg[0] & 0xf0;
  if (st === 0x80 || st === 0x90) return msg.length >= 3;
  return st === 0xb0 && msg.length >= 3 && (CAPTURE_CC as readonly number[]).includes(msg[1]);
}

/** Notes (on paired with off by channel and key - two parts of a song may hold the same key) and pedal values of a
 * message list; notes still held end at `end`. */
export function notesOf(events: TimedMessage[], end: number): { notes: PerfNote[]; pedals: PerfPedal[] } {
  const notes: PerfNote[] = [];
  const pedals: PerfPedal[] = [];
  const open = new Map<number, PerfNote>();
  const close = (k: number, t: number) => {
    const n = open.get(k);
    if (!n) return;
    n.off = Math.max(t, n.on);
    open.delete(k);
  };
  for (const { t, msg } of events) {
    const st = msg[0] & 0xf0;
    const ch = msg[0] & 0x0f;
    const k = (ch << 7) | msg[1];
    if (st === 0x90 && msg[2] > 0) {
      close(k, t); // struck again without a note off
      const n = { pitch: msg[1], vel: msg[2], on: t, off: t, ch };
      notes.push(n);
      open.set(k, n);
    } else if (st === 0x80 || st === 0x90) close(k, t);
    else if (st === 0xb0) pedals.push({ t, cc: msg[1], v: msg[2], ch });
  }
  for (const k of [...open.keys()]) close(k, end);
  return { notes, pedals };
}

/** A recording from messages already timed (a file, a test). */
export function recordingOf(events: TimedMessage[], o: { countIn?: number; meter?: Meter; length?: number } = {}): Recording {
  const ev = events.filter((e) => kept(e.msg)).sort((a, b) => a.t - b.t);
  const length = Math.max(o.length ?? 0, ev.length ? ev[ev.length - 1].t : 0);
  return { events: ev, ...notesOf(ev, length), countIn: o.countIn ?? 0, meter: o.meter, length };
}

export class PerformanceCapture {
  private events: TimedMessage[] = [];
  private t0 = 0;
  private on = false;
  private opts: CaptureOptions = {};
  private now: () => number = () => performance.now();

  get running(): boolean {
    return this.on;
  }

  /** Start a new recording now (the count-in, if any, starts now too). */
  start(o: CaptureOptions = {}): void {
    this.opts = o;
    this.now = o.now ?? (() => performance.now());
    this.events = [];
    this.t0 = this.now();
    this.on = true;
  }

  /** A message from the piano; `at` = its time on the same clock as `now` (default: now). */
  feed(msg: Uint8Array, at?: number): void {
    if (!this.on || !kept(msg)) return;
    this.events.push({ t: (at ?? this.now()) - this.t0, msg: Uint8Array.from(msg) });
  }

  /** The recording so far (capture goes on). */
  snapshot(): Recording {
    const o = this.opts;
    const countIn = o.countInMs ?? (o.countInBars && o.meter ? o.countInBars * barMs(o.meter) : 0);
    return recordingOf(this.events, { countIn, meter: o.meter, length: this.now() - this.t0 });
  }

  stop(): Recording {
    const r = this.snapshot();
    this.on = false;
    return r;
  }
}

/** Feed `cap` from the app's incoming MIDI (ctx.midi "midi" events); returns the function that stops listening. */
export function listenMidi(target: EventTarget, cap: PerformanceCapture): () => void {
  const f = (e: Event) => cap.feed((e as CustomEvent<Uint8Array>).detail);
  target.addEventListener("midi", f);
  return () => target.removeEventListener("midi", f);
}

/**
 * BLE-MIDI timestamps (13 bits of the sender's ms clock, wrapping every 8.192 s) on the local clock: the sender's
 * clock is unwrapped and placed at the smallest arrival delay seen so far, so messages that came in one connection
 * event keep their own spacing instead of all getting the packet's arrival time.
 */
export class BleClock {
  private offset: number | null = null; // local - sender
  private last = 0; // last unwrapped sender time
  at(ts13: number, arrival: number): number {
    if (this.offset === null) {
      this.last = ts13;
      this.offset = arrival - ts13;
      return arrival;
    }
    // the sender time nearest to what arrival suggests, among ts13 + k * 8192
    const guess = arrival - this.offset;
    let u = ts13 + Math.round((guess - ts13) / 8192) * 8192;
    if (u < this.last - 4096) u += 8192;
    this.last = u;
    if (arrival - u < this.offset) this.offset = arrival - u; // a faster delivery: the delay is smaller than thought
    return u + this.offset;
  }
}

export interface SmfOptions {
  /** ticks per quarter (default 960) */
  ppq?: number;
  /** key signature to write (from transcribe's key estimate) */
  key?: { fifths: number; minor: boolean };
}

const BAR1 = "bar 1";

/**
 * The recording as SMF format 1: track 0 = tempo (the given one, else 120), time signature, a "bar 1" marker at the
 * end of the count-in; track 1 = the messages as received, at ppq ticks per quarter. Tick 0 = start of capture.
 */
export function toSmf(rec: Recording, o: SmfOptions = {}): Uint8Array {
  const ppq = o.ppq ?? 960;
  const bpm = rec.meter?.bpm ?? 120;
  const tick = (ms: number) => Math.max(0, Math.round((ms * ppq * bpm) / 60000));
  const conductor: SmfEvent[] = [{ tick: 0, bytes: tempoMeta(bpm) }];
  if (rec.meter) conductor.push({ tick: 0, bytes: timeSigMeta(rec.meter.beats, rec.meter.beatType) });
  if (o.key) conductor.push({ tick: 0, bytes: keySigMeta(o.key.fifths, o.key.minor) });
  if (rec.countIn > 0) conductor.push({ tick: tick(rec.countIn), bytes: textMeta(0x06, BAR1) });
  const notes: SmfEvent[] = [{ tick: 0, bytes: textMeta(0x03, "Piano") }];
  for (const e of rec.events) notes.push({ tick: tick(e.t), bytes: e.msg });
  // keys still held at stop end there
  const held = new Set<number>();
  for (const e of rec.events) {
    const st = e.msg[0] & 0xf0;
    if (st === 0x90 && e.msg[2] > 0) held.add(((e.msg[0] & 0x0f) << 7) | e.msg[1]);
    else if (st === 0x80 || st === 0x90) held.delete(((e.msg[0] & 0x0f) << 7) | e.msg[1]);
  }
  for (const k of held) notes.push({ tick: tick(rec.length), bytes: Uint8Array.of(0x80 | (k >> 7), k & 0x7f, 0) });
  return writeSmf(ppq, [conductor, notes], 1);
}

/**
 * A recording's SMF (toSmf) without its count-in, for a piano song: tick 0 = bar 1. Whole bars go, and only those no
 * note begins in: an upbeat keeps the bar it is in. A key struck up to a 32nd early (as songrec.ts) and still down at
 * bar 1 is struck there. A pedal has at the new start the value it had. Any other SMF comes back as it is.
 */
export function fromBar1(smf: Uint8Array): Uint8Array {
  const { ppq, events } = readSmf(smf);
  const isMeta = (e: (typeof events)[number], type: number) => e.status === 0xff && e.meta === type;
  const bar1 = events.find((e) => isMeta(e, 0x06) && new TextDecoder().decode(e.data) === BAR1)?.tick ?? 0;
  // toSmf writes one tempo and one meter, at tick 0
  if (!bar1 || events.some((e) => e.tick > 0 && (isMeta(e, 0x51) || isMeta(e, 0x58)))) return smf;
  const sig = events.find((e) => isMeta(e, 0x58))?.data;
  const bar = sig ? (ppq * 4 * sig[0]) / 2 ** sig[1] : ppq * 4;
  const sorted = [...events].sort((a, b) => a.tick - b.tick || a.seq - b.seq);
  const played = sorted.filter((e) => e.status < 0xf0).map((e) => ({ t: e.tick, msg: Uint8Array.of(e.status, e.d1, e.d2) }));
  const { notes } = notesOf(played, played.length ? played[played.length - 1].t : 0);
  const first = notes.filter((n) => n.on < bar1 - ppq / 8 || n.off <= bar1).reduce((a, n) => Math.min(a, n.on), bar1);
  const start = bar1 - Math.ceil((bar1 - first) / bar) * bar;

  const tracks: SmfEvent[][] = [];
  const pedals = new Map<number, (typeof events)[number]>(); // the last value of each before the start
  for (const e of sorted) if (e.tick < start && (e.status & 0xf0) === 0xb0) pedals.set((e.status << 8) | e.d1, e);
  const before = new Set(pedals.values());
  for (const e of sorted) {
    const track = (tracks[e.track] ??= []);
    if (isMeta(e, 0x2f)) continue; // writeSmf's own
    if (e.status < 0xf0 && e.tick < start && (e.status & 0xf0) !== 0x90 && !before.has(e)) continue;
    track.push({ tick: Math.max(0, e.tick - start), bytes: e.status === 0xff ? meta(e.meta!, e.data!) : Uint8Array.of(e.status, e.d1, e.d2) });
  }
  return writeSmf(ppq, Array.from(tracks, (t) => t ?? []), 1);
}
