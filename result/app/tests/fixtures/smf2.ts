// Format-1 SMF builder for tests shaped like Verovio's renderToMIDI: track 0 = tempo (120 bpm), then one track per
// staff. `staves[i]` = the keys of staff i, one after another, 0x60 ticks (100 ms at 480 ppq / 120 bpm) each.
export function staffSmf(staves: number[][]): Uint8Array {
  const trk = (ev: number[]) => {
    const body = [...ev, 0x00, 0xff, 0x2f, 0x00];
    const n = body.length;
    return [0x4d, 0x54, 0x72, 0x6b, (n >> 24) & 255, (n >> 16) & 255, (n >> 8) & 255, n & 255, ...body];
  };
  const tracks = [trk([0x00, 0xff, 0x51, 0x03, 0x07, 0xa1, 0x20])];
  for (const keys of staves) {
    const ev: number[] = [];
    for (const k of keys) ev.push(0x00, 0x90, k, 80, 0x60, 0x80, k, 0);
    tracks.push(trk(ev));
  }
  const n = tracks.length;
  return Uint8Array.from([0x4d, 0x54, 0x68, 0x64, 0, 0, 0, 6, 0, 1, (n >> 8) & 255, n & 255, 0x01, 0xe0, ...tracks.flat()]);
}
