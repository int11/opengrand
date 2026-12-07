// A transcription (transcribe.ts) written as MusicXML 4.0 partwise: one part "Piano", two staves (treble / bass),
// one voice per staff. Bars, rests, ties across beats and barlines, triplets (3:2 brackets per quarter beat),
// beams per quarter beat, accidentals against the key signature, damper pedal marks under the bass staff.
// The S1 viewer (Verovio) reads it like any other score.
import type { Recording } from "./capture.ts";
import { signatureAlters, spell, type Spelled } from "./key.ts";
import { DIV, transcribe, type TranscribeOptions, type Transcription } from "./transcribe.ts";

export interface MusicXmlOptions extends TranscribeOptions {
  /** movement title (default "Recording") */
  title?: string;
}

interface Piece {
  start: number;
  dur: number;
  pitches: number[];
  type: string;
  dots: number;
  triplet: boolean;
  tieStop: boolean;
  tieStart: boolean;
}

const STRAIGHT: [number, string, number][] = [
  [48, "whole", 0], [36, "half", 1], [24, "half", 0], [18, "quarter", 1], [12, "quarter", 0], [9, "eighth", 1], [6, "eighth", 0], [3, "16th", 0],
];
const TRIPLET: [number, string][] = [[8, "quarter"], [4, "eighth"], [2, "16th"]];
const ACC: Record<number, string> = { 2: "double-sharp", 1: "sharp", 0: "natural", [-1]: "flat", [-2]: "flat-flat" };

const fdiv = (a: number, b: number) => Math.floor(a / b);

/** Note values for [start, start + dur) inside one bar: split at quarter beats where needed; inside a triplet beat
 * that is not covered whole, triplet values. */
export function noteValues(start: number, dur: number, triplet: (beat: number) => boolean): { start: number; dur: number; type: string; dots: number; triplet: boolean }[] {
  const out: { start: number; dur: number; type: string; dots: number; triplet: boolean }[] = [];
  const end = start + dur;
  let pos = start;
  const push = (d: number, type: string, dots: number, tr: boolean) => {
    out.push({ start: pos, dur: d, type, dots, triplet: tr });
    pos += d;
  };
  while (pos < end) {
    const b = fdiv(pos, DIV);
    const bEnd = (b + 1) * DIV;
    const inb = pos - b * DIV;
    let v: [number, string, number] | undefined;
    if (triplet(b) && !(inb === 0 && end >= bEnd)) {
      const L = Math.min(end, bEnd) - pos;
      const t = TRIPLET.find(([d]) => d <= L);
      if (t) { push(t[0], t[1], 0, true); continue; }
    } else if (inb === 0) {
      const rem = end - pos;
      v = STRAIGHT.find(([d]) => d <= rem && (d % DIV === 0 || !triplet(fdiv(pos + d, DIV))));
    } else {
      const L = Math.min(end, bEnd) - pos;
      v = STRAIGHT.find(([d]) => d <= L);
    }
    if (v) { push(v[0], v[1], v[2], false); continue; }
    // off the grid (not produced by transcribe): fold the rest into the last value
    if (out.length) out[out.length - 1].dur += end - pos;
    else out.push({ start: pos, dur: end - pos, type: "16th", dots: 0, triplet: false });
    pos = end;
  }
  return out;
}

const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function transcriptionToMusicXml(tr: Transcription, o: { title?: string } = {}): string {
  const { meter, key, pickup, measureTicks } = tr;
  const triplet = (b: number) => tr.tripletBeats.has(b);
  // bars
  let lastEnd = 0;
  for (const s of tr.staves) for (const c of s) lastEnd = Math.max(lastEnd, c.start + c.dur);
  for (const p of tr.pedals) lastEnd = Math.max(lastEnd, p.tick);
  const bars: { start: number; len: number; number: string; implicit: boolean }[] = [];
  if (pickup > 0) bars.push({ start: -pickup, len: pickup, number: "0", implicit: true });
  for (let s = 0, n = 1; s < lastEnd || n === 1; s += measureTicks, n++) bars.push({ start: s, len: measureTicks, number: String(n), implicit: false });
  const scoreEnd = bars[bars.length - 1].start + bars[bars.length - 1].len;

  // per staff: chords and rests filling the time, cut at barlines, then into note values
  const staffBars: Piece[][][] = tr.staves.map((chords) => {
    const elems: { start: number; dur: number; pitches: number[] }[] = [];
    let cur = bars[0].start;
    for (const c of chords) {
      if (c.start > cur) elems.push({ start: cur, dur: c.start - cur, pitches: [] });
      elems.push(c);
      cur = c.start + c.dur;
    }
    if (cur < scoreEnd) elems.push({ start: cur, dur: scoreEnd - cur, pitches: [] });
    return bars.map((bar) => {
      const bEnd = bar.start + bar.len;
      const pieces: Piece[] = [];
      for (const e of elems) {
        const s = Math.max(e.start, bar.start), t = Math.min(e.start + e.dur, bEnd);
        if (t <= s) continue;
        const vals = noteValues(s, t - s, triplet);
        vals.forEach((v, i) => {
          const rest = e.pitches.length === 0;
          pieces.push({
            ...v,
            pitches: e.pitches,
            tieStop: !rest && (i > 0 || s > e.start),
            tieStart: !rest && (i < vals.length - 1 || t < e.start + e.dur),
          });
        });
      }
      return pieces;
    });
  });

  const sig = signatureAlters(key.fifths);
  const lines: string[] = [];
  const L = (s: string) => lines.push(s);
  L('<?xml version="1.0" encoding="UTF-8" standalone="no"?>');
  L('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  L('<score-partwise version="4.0">');
  L(`  <movement-title>${esc(o.title ?? "Recording")}</movement-title>`);
  L("  <identification><encoding><software>OpenGrand</software></encoding></identification>");
  L('  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>');
  L('  <part id="P1">');
  bars.forEach((bar, bi) => {
    L(`    <measure number="${bar.number}"${bar.implicit ? ' implicit="yes"' : ""}>`);
    if (bi === 0) {
      L(`      <attributes><divisions>${DIV}</divisions><key><fifths>${key.fifths}</fifths><mode>${key.minor ? "minor" : "major"}</mode></key>` +
        `<time><beats>${meter.beats}</beats><beat-type>${meter.beatType}</beat-type></time><staves>2</staves>` +
        '<clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>');
      L(`      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit><per-minute>${Math.round(meter.bpm)}</per-minute></metronome></direction-type><staff>1</staff><sound tempo="${Math.round(meter.bpm * 100) / 100}"/></direction>`);
    }
    for (const st of [0, 1]) {
      if (st === 1) L(`      <backup><duration>${bar.len}</duration></backup>`);
      const pieces = staffBars[st][bi];
      const voice = st === 0 ? 1 : 5;
      const staff = st + 1;
      const pedals = st === 1 ? tr.pedals.filter((p) => p.tick >= bar.start && (p.tick < bar.start + bar.len || (bi === bars.length - 1 && p.tick === bar.start + bar.len))) : [];
      let pi = 0;
      const pedalsBefore = (limit: number, at: number, inclusive = false) => {
        while (pi < pedals.length && (pedals[pi].tick < limit || (inclusive && pedals[pi].tick === limit))) {
          const off = pedals[pi].tick - at;
          L(`      <direction placement="below"><direction-type><pedal type="${pedals[pi].down ? "start" : "stop"}" line="no" sign="yes"/></direction-type>${off ? `<offset>${off}</offset>` : ""}<staff>2</staff></direction>`);
          pi++;
        }
      };
      if (!bar.implicit && pieces.every((p) => p.pitches.length === 0)) {
        pedalsBefore(bar.start + bar.len, bar.start);
        L(`      <note><rest measure="yes"/><duration>${bar.len}</duration><voice>${voice}</voice><staff>${staff}</staff></note>`);
        pedalsBefore(bar.start + bar.len, bar.start + bar.len, true);
        continue;
      }
      // beams: runs of eighths or shorter inside one quarter beat
      const beams: string[][] = pieces.map(() => []);
      const beamable = (p: Piece) => p.pitches.length > 0 && (p.type === "eighth" || p.type === "16th");
      for (let i = 0; i < pieces.length; ) {
        const b = fdiv(pieces[i].start, DIV);
        let j = i;
        while (j < pieces.length && beamable(pieces[j]) && fdiv(pieces[j].start, DIV) === b) j++;
        if (j - i >= 2) {
          for (let k = i; k < j; k++) beams[k].push(`<beam number="1">${k === i ? "begin" : k === j - 1 ? "end" : "continue"}</beam>`);
          for (let k = i; k < j; ) {
            if (pieces[k].type !== "16th") { k++; continue; }
            let m = k;
            while (m < j && pieces[m].type === "16th") m++;
            if (m - k === 1) beams[k].push(`<beam number="2">${k === i ? "forward hook" : "backward hook"}</beam>`);
            else for (let q = k; q < m; q++) beams[q].push(`<beam number="2">${q === k ? "begin" : q === m - 1 ? "end" : "continue"}</beam>`);
            k = m;
          }
        }
        i = Math.max(j, i + 1);
      }
      // tuplet brackets: first / last triplet value of each triplet beat
      const tupStart = new Set<number>(), tupStop = new Set<number>();
      pieces.forEach((p, i) => {
        if (!p.triplet) return;
        const b = fdiv(p.start, DIV);
        if (i === 0 || !pieces[i - 1].triplet || fdiv(pieces[i - 1].start, DIV) !== b) tupStart.add(i);
        if (i === pieces.length - 1 || !pieces[i + 1].triplet || fdiv(pieces[i + 1].start, DIV) !== b) tupStop.add(i);
      });
      const state = new Map<string, number>();
      pieces.forEach((p, i) => {
        pedalsBefore(p.start + p.dur, p.start);
        const tm = p.triplet ? "<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>" : "";
        const dots = "<dot/>".repeat(p.dots);
        if (p.pitches.length === 0) {
          const tup = (tupStart.has(i) ? '<tuplet type="start" bracket="yes"/>' : "") + (tupStop.has(i) ? '<tuplet type="stop"/>' : "");
          L(`      <note><rest/><duration>${p.dur}</duration><voice>${voice}</voice><type>${p.type}</type>${dots}${tm}<staff>${staff}</staff>${tup ? `<notations>${tup}</notations>` : ""}</note>`);
          return;
        }
        p.pitches.forEach((midi, k) => {
          const sp: Spelled = spell(midi, key);
          const id = `${sp.step}${sp.octave}`;
          const cur = state.get(id) ?? sig[sp.step];
          let acc = "";
          if (!p.tieStop && cur !== sp.alter) acc = `<accidental>${ACC[sp.alter]}</accidental>`;
          state.set(id, sp.alter);
          const ties = (p.tieStop ? '<tie type="stop"/>' : "") + (p.tieStart ? '<tie type="start"/>' : "");
          let nots = (p.tieStop ? '<tied type="stop"/>' : "") + (p.tieStart ? '<tied type="start"/>' : "");
          if (k === 0) nots += (tupStart.has(i) ? '<tuplet type="start" bracket="yes"/>' : "") + (tupStop.has(i) ? '<tuplet type="stop"/>' : "");
          L(`      <note>${k ? "<chord/>" : ""}<pitch><step>${sp.step}</step>${sp.alter ? `<alter>${sp.alter}</alter>` : ""}<octave>${sp.octave}</octave></pitch>` +
            `<duration>${p.dur}</duration>${ties}<voice>${voice}</voice><type>${p.type}</type>${dots}${acc}${tm}<staff>${staff}</staff>` +
            `${k === 0 ? beams[i].join("") : ""}${nots ? `<notations>${nots}</notations>` : ""}</note>`);
        });
      });
      pedalsBefore(bar.start + bar.len, bar.start + bar.len, true);
    }
    if (bi === bars.length - 1) L('      <barline location="right"><bar-style>light-heavy</bar-style></barline>');
    L("    </measure>");
  });
  L("  </part>");
  L("</score-partwise>");
  return lines.join("\n") + "\n";
}

/** Recording -> MusicXML in one call (what the UI uses). */
export function toMusicXml(rec: Recording, o: MusicXmlOptions = {}): { xml: string; transcription: Transcription } {
  const tr = transcribe(rec, o);
  return { xml: transcriptionToMusicXml(tr, { title: o.title }), transcription: tr };
}
