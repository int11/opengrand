// Standard MIDI File writer (format 0/1, ticks per quarter). The reader is protocol/kso.ts readSmf.

/** One event of a track: `bytes` is a complete channel message or a meta event `FF type len data`. */
export interface SmfEvent { tick: number; bytes: Uint8Array }

function vlq(v: number, out: number[]): void {
  v = Math.max(0, Math.floor(v));
  const b = [v & 0x7f];
  while ((v >>= 7) > 0) b.unshift((v & 0x7f) | 0x80);
  out.push(...b);
}

/** A meta event `FF type len data`. */
export function meta(type: number, data: ArrayLike<number>): Uint8Array {
  const out = [0xff, type];
  vlq(data.length, out);
  for (let i = 0; i < data.length; i++) out.push(data[i] & 0xff);
  return Uint8Array.from(out);
}

export function tempoMeta(bpm: number): Uint8Array {
  const us = Math.round(60_000_000 / bpm);
  return meta(0x51, [(us >> 16) & 0xff, (us >> 8) & 0xff, us & 0xff]);
}

export function timeSigMeta(beats: number, beatType: number): Uint8Array {
  return meta(0x58, [beats, Math.round(Math.log2(beatType)), 24, 8]);
}

/** Key signature: fifths -7..7, minor or major. */
export function keySigMeta(fifths: number, minor = false): Uint8Array {
  return meta(0x59, [fifths & 0xff, minor ? 1 : 0]);
}

export function textMeta(type: number, s: string): Uint8Array {
  return meta(type, new TextEncoder().encode(s));
}

/**
 * Write an SMF. Events of a track are sorted by tick (stable: events at one tick keep their order); each track ends
 * with End of Track after its last event. Running status is not used.
 */
export function writeSmf(ppq: number, tracks: SmfEvent[][], format: 0 | 1 = 1): Uint8Array {
  const out: number[] = [];
  const u32 = (v: number) => out.push((v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff);
  out.push(0x4d, 0x54, 0x68, 0x64);
  u32(6);
  out.push(0, format, (tracks.length >> 8) & 0xff, tracks.length & 0xff, (ppq >> 8) & 0x7f, ppq & 0xff);
  for (const tr of tracks) {
    const body: number[] = [];
    let last = 0;
    const sorted = tr.map((e, i) => ({ e, i })).sort((a, b) => a.e.tick - b.e.tick || a.i - b.i);
    for (const { e } of sorted) {
      const tick = Math.max(last, Math.round(e.tick));
      vlq(tick - last, body);
      last = tick;
      for (const b of e.bytes) body.push(b);
    }
    vlq(0, body);
    body.push(0xff, 0x2f, 0x00);
    out.push(0x4d, 0x54, 0x72, 0x6b);
    u32(body.length);
    for (const b of body) out.push(b);
  }
  return Uint8Array.from(out);
}
