// What a transcription model hears, whatever the model: notes and pedal moves in seconds. Made into the app's own
// recording (score/capture.ts) so the score view, the transcriber and 「MIDI 저장」 take it like a performance.
import { recordingOf, type Recording, type TimedMessage } from "../score/capture.ts";

export interface HeardNote { on: number; off: number; pitch: number; vel: number }
export interface HeardPedal { t: number; cc: 64 | 67; v: number }
export interface Heard { notes: HeardNote[]; pedals: HeardPedal[] }

const clamp = (v: number) => Math.min(127, Math.max(1, Math.round(v)));

/** The same key twice at once cannot be played: the earlier note ends where the next one starts. */
export function untangle(notes: HeardNote[]): HeardNote[] {
  const last = new Map<number, HeardNote>();
  const out: HeardNote[] = [];
  for (const n of [...notes].sort((a, b) => a.on - b.on || a.off - b.off)) {
    const p = last.get(n.pitch);
    if (p && p.off > n.on) p.off = n.on;
    const m = { ...n };
    last.set(n.pitch, m);
    out.push(m);
  }
  return out.filter((n) => n.off > n.on);
}

export function heardToRecording(h: Heard, seconds: number): Recording {
  const ev: (TimedMessage & { o: number })[] = [];
  for (const n of untangle(h.notes)) {
    ev.push({ t: n.on * 1000, msg: Uint8Array.of(0x90, n.pitch, clamp(n.vel)), o: 2 });
    ev.push({ t: n.off * 1000, msg: Uint8Array.of(0x80, n.pitch, 64), o: 0 });
  }
  for (const p of h.pedals) ev.push({ t: p.t * 1000, msg: Uint8Array.of(0xb0, p.cc, p.v), o: p.v ? 1 : 0 });
  ev.sort((a, b) => a.t - b.t || a.o - b.o); // at one moment: releases first
  return recordingOf(ev.map(({ t, msg }) => ({ t, msg })), { length: seconds * 1000 });
}
