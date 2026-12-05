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

/** Verovio's timemap entry (renderToTimemap with includeMeasures). */
export interface TimemapEntry { tstamp: number; qstamp?: number; on?: string[]; off?: string[]; measureOn?: string; tempo?: number }

export interface Marks {
  /** measure starts, in time order */
  measures: { t: number; id: string }[];
  /** notes starting / ending, in time order */
  notes: { t: number; on: string[]; off: string[] }[];
  /** the last entry's time (the end of the last note) */
  end: number;
}

export function timemapMarks(tm: TimemapEntry[]): Marks {
  const measures: Marks["measures"] = [];
  const notes: Marks["notes"] = [];
  let end = 0;
  for (const e of [...tm].sort((a, b) => a.tstamp - b.tstamp)) {
    if (e.measureOn) measures.push({ t: e.tstamp, id: e.measureOn });
    if (e.on?.length || e.off?.length) notes.push({ t: e.tstamp, on: e.on ?? [], off: e.off ?? [] });
    end = Math.max(end, e.tstamp);
  }
  return { measures, notes, end };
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

/**
 * The piano messages of a MIDI file (Verovio's renderToMIDI) in ms. Every channel goes to `channel`; a key struck
 * again while another part still holds it is struck again (note off, note on) and sounds until the last part lets go.
 * At one instant: note offs, then pedals, then note ons.
 */
export function smfToEvents(smf: Uint8Array, channel = LIVE_CHANNEL): ScoreEvent[] {
  const { ppq, events } = readSmf(smf);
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
  type Raw = { t: number; order: number; seq: number; kind: "on" | "off" | "cc"; d1: number; d2: number };
  const raw: Raw[] = [];
  for (const e of events) {
    const st = e.status & 0xf0;
    if (e.status === 0xff || e.status >= 0xf0) continue;
    if (st === 0x90 && e.d2 > 0) raw.push({ t: ms(e.tick), order: 2, seq: e.seq, kind: "on", d1: e.d1, d2: e.d2 });
    else if (st === 0x80 || st === 0x90) raw.push({ t: ms(e.tick), order: 0, seq: e.seq, kind: "off", d1: e.d1, d2: 0 });
    else if (st === 0xb0 && (PEDAL_CC as readonly number[]).includes(e.d1)) raw.push({ t: ms(e.tick), order: 1, seq: e.seq, kind: "cc", d1: e.d1, d2: e.d2 });
  }
  raw.sort((a, b) => a.t - b.t || a.order - b.order || a.seq - b.seq);
  const ch = channel & 0x0f;
  const held = new Map<number, number>(); // key -> parts holding it
  const out: ScoreEvent[] = [];
  for (const r of raw) {
    const t = Math.round(r.t * 10) / 10;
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

/**
 * What silences the piano after a stop, a pause or a jump: note off for each key the player still holds, the pedals
 * up, then All Notes Off (CC 123) and All Sound Off (CC 120) - nothing is left hanging.
 */
export function silence(held: Iterable<number>, channel = LIVE_CHANNEL): Uint8Array[] {
  const ch = channel & 0x0f;
  const out: Uint8Array[] = [];
  for (const k of held) out.push(Uint8Array.of(0x80 | ch, k, 0));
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
