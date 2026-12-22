// A song file (Standard MIDI File, or the piano recorder's own KSO) as the record the transcriber takes
// (capture.ts Recording), for 「악보로 보기」 on a piano song (ui/recscore.ts) and 「파일 열기」 of a .mid in the score view.
//
// Grid: a recorder song is played against the piano's tempo (its metronome); its SMF carries that tempo and the time
// signature (protocol/kso.ts ksoToSmf, as the piano's own "save as SMF"). With a time signature the times are laid on
// that grid - one fixed tempo, the first one, for the whole song, so ticks map 1:1 to beats whatever tempo changes the
// song has - bar 1 at the first bar that holds a note, and the transcriber follows no tempo (follow: false). A first
// note struck up to a 32nd early belongs to the bar it is early for. The silent bars around the playing (the empty lead
// bar of the piano's SMF, bars waited before the first note or before stop) are not written, so the score can have
// fewer bars than the piano shows for the song; every note is there.
// Without a time signature (an SMF from elsewhere), or when the playing does not keep to the grid (a song recorded with
// the metronome off still carries a tempo: onGrid), the times follow the file's tempo map and the transcriber estimates
// tempo and meter itself.
// Notes: note on / off on every channel but 10 (drums); pedals: CC 64 / 66 / 67.
import { ksoToSmf, parseKso, readSmf } from "../protocol/kso.ts";
import { recordingOf, type Meter, type Recording, type TimedMessage } from "./capture.ts";
import type { TranscribeOptions } from "./transcribe.ts";

export interface SongScore {
  rec: Recording;
  /** what the transcriber needs beyond the recording */
  opts: TranscribeOptions;
  /** true = laid on the song's own grid (tempo + time signature); false = tempo and meter left to the transcriber */
  grid: boolean;
  /** the song's name (KSO name, else the SMF's first track name); "" = none */
  name: string;
  /** the song as SMF (what 「MIDI 저장」 saves - the file itself, tempo changes included) */
  smf: Uint8Array;
}

export interface SongScoreOptions {
  /** true = use the song's grid (when it has a time signature), false = let the transcriber estimate tempo and meter;
   * default: the grid when the playing keeps to it */
  grid?: boolean;
}

const DRUMS = 9;

/** A tempo as written (µs per quarter) in bpm: whole bpm when it is one (the piano writes floor(60e6 / bpm)). */
function bpmOf(us: number): number {
  const bpm = 60_000_000 / us;
  return Math.abs(bpm - Math.round(bpm)) < 0.02 ? Math.round(bpm) : Math.round(bpm * 100) / 100;
}

/** Below this share the onsets have nothing to do with the song's tempo. Library pieces from a synthetic player: all 124
 * on the grid with a metronome, 1 to 10 of 124 without one against an unrelated tempo (typically 0.06). */
const ON_GRID = 0.25;
/** Fewer onsets than this can fall on a grid, or beside it, by chance. */
const ENOUGH = 30;

/** Whether onsets (in quarters) keep to a grid: how strongly they gather at one place within a quarter or an even part
 * of it. True when there are too few to tell. */
export function onGrid(quarters: number[]): boolean {
  if (quarters.length < ENOUGH) return true;
  return [1, 2, 3, 4, 5, 6, 8].some((k) => {
    let c = 0, s = 0;
    for (const q of quarters) { c += Math.cos(2 * Math.PI * k * q); s += Math.sin(2 * Math.PI * k * q); }
    return Math.hypot(c, s) / quarters.length >= ON_GRID;
  });
}

const printable = (s: string) => s.replace(/[^\x20-\x7e]/g, "").trim();

export function smfToSong(smf: Uint8Array, o: SongScoreOptions = {}): SongScore {
  const { ppq, events } = readSmf(smf);
  const sorted = [...events].sort((a, b) => a.tick - b.tick || a.seq - b.seq);
  const isNoteOn = (e: (typeof events)[number]) => (e.status & 0xf0) === 0x90 && e.d2 > 0 && (e.status & 0x0f) !== DRUMS;
  const firstNote = sorted.find(isNoteOn)?.tick ?? 0;

  // tempo map (tick -> µs per quarter) and the time signature in force at the first note
  const tempos: { tick: number; us: number }[] = [];
  let sig: { num: number; den: number } | null = null;
  let name = "";
  for (const e of sorted) {
    if (e.status !== 0xff || !e.data) continue;
    if (e.meta === 0x51 && e.data.length >= 3) {
      const us = (e.data[0] << 16) | (e.data[1] << 8) | e.data[2];
      if (us > 0) tempos.push({ tick: e.tick, us });
    } else if (e.meta === 0x58 && e.data.length >= 2 && e.tick <= firstNote) {
      const num = e.data[0];
      const den = 2 ** e.data[1];
      if (num >= 1 && num <= 32 && den >= 1 && den <= 32) sig = { num, den };
    } else if (e.meta === 0x03 && !name) name = printable(new TextDecoder("latin1").decode(e.data));
  }
  const us0 = (tempos.find((t) => t.tick <= firstNote) ?? tempos[0])?.us ?? 500_000;
  const onsets = () => sorted.filter(isNoteOn).map((e) => e.tick).filter((t, i, a) => !i || t > a[i - 1]).map((t) => t / ppq);
  const grid = !!sig && (o.grid ?? onGrid(onsets()));

  // tick -> ms: one tempo on the grid; else the tempo map
  let ms: (tick: number) => number;
  const bpm0 = bpmOf(us0);
  if (grid) ms = (tick) => (tick * 60000) / bpm0 / ppq;
  else {
    const map: { tick: number; us: number; at: number }[] = [{ tick: 0, us: 500_000, at: 0 }];
    for (const t of tempos) {
      const last = map[map.length - 1];
      const at = last.at + ((t.tick - last.tick) * last.us) / ppq / 1000;
      if (t.tick === last.tick) last.us = t.us;
      else map.push({ tick: t.tick, us: t.us, at });
    }
    ms = (tick) => {
      let i = 0, hi = map.length;
      while (hi - i > 1) { const m = (i + hi) >> 1; if (map[m].tick <= tick) i = m; else hi = m; }
      return map[i].at + ((tick - map[i].tick) * map[i].us) / ppq / 1000;
    };
  }

  const timed: TimedMessage[] = [];
  let end = 0;
  for (const e of sorted) {
    end = Math.max(end, e.tick);
    const st = e.status & 0xf0;
    if (e.status === 0xff || (e.status & 0x0f) === DRUMS) continue;
    if (st === 0x80 || st === 0x90 || st === 0xb0) timed.push({ t: ms(e.tick), msg: Uint8Array.of(e.status, e.d1, e.d2) });
  }

  let meter: Meter | undefined;
  let origin = 0;
  if (grid) {
    meter = { bpm: bpm0, beats: sig!.num, beatType: sig!.den };
    const barTicks = (ppq * 4 * sig!.num) / sig!.den;
    origin = ms(Math.floor((firstNote + ppq / 8) / barTicks) * barTicks);
  }
  const rec = recordingOf(timed, { meter, countIn: origin, length: ms(end) });
  const opts: TranscribeOptions = grid ? { meter, origin, follow: false } : {};
  return { rec, opts, grid, name, smf };
}

/** A KSO file (the piano recorder's format): its parts 1 and 2 as the piano's own SMF, then smfToSong. Throws KsoError. */
export function ksoToSong(kso: Uint8Array, o: SongScoreOptions = {}): SongScore {
  const song = parseKso(kso);
  const s = smfToSong(ksoToSmf(kso, { leadBar: false }), o);
  // bytes 8.. of the name carry the piano's "- SoundMode" mark; the title is the first 8
  return { ...s, name: printable(song.name.slice(0, 8)) };
}

/** A song file by its name: .kso as KSO, anything else as SMF. Throws KsoError. */
export function songFileToScore(name: string, data: Uint8Array, o: SongScoreOptions = {}): SongScore {
  return /\.kso$/i.test(name) ? ksoToSong(data, o) : smfToSong(data, o);
}
