// A transcription (transcribe.ts) written as MusicXML 4.0 partwise: one part "Piano", two staves (treble / bass),
// one or two voices per staff (the gaps of the second one are not written as rests). Bars, rests, ties across beats and
// barlines, triplets (3:2 brackets per quarter beat), beams per beat, accidentals against the key signature, grace notes,
// ornament signs, staccato dots, damper pedal marks under the bass staff.
// The S1 viewer (Verovio) reads it like any other score.
import type { Recording } from "./capture.ts";
import { signatureAlters, spell, type Spelled } from "./key.ts";
import { DIV, noteValues, onTriplet, type NoteValue } from "./notevalues.ts";
import { transcribe, type QChord, type TranscribeOptions, type Transcription } from "./transcribe.ts";

export { noteValues };

export interface MusicXmlOptions extends TranscribeOptions {
  /** movement title (default "Recording") */
  title?: string;
}

interface Piece extends NoteValue {
  chord: QChord | null;
  /** first / last piece of its chord */
  first: boolean;
  tieStop: boolean;
  tieStart: boolean;
}

const ACC: Record<number, string> = { 2: "double-sharp", 1: "sharp", 0: "natural", [-1]: "flat", [-2]: "flat-flat" };
const BEAMS: Record<string, number> = { eighth: 1, "16th": 2, "32nd": 3 };
const MARK = { trill: "<trill-mark/>", mordent: "<mordent/>", "inverted-mordent": "<inverted-mordent/>", turn: "<turn/>" };

const fdiv = (a: number, b: number) => Math.floor(a / b);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

export function transcriptionToMusicXml(tr: Transcription, o: { title?: string } = {}): string {
  const { meter, pickup, measureTicks } = tr;
  const keys = tr.keys ?? [{ tick: -pickup, key: tr.key }];
  let key = keys[0].key;
  const beat = tr.beatTicks;
  // bars
  let lastEnd = 0;
  let halves = false; // half ticks (32nds): twice the divisions
  for (const s of tr.staves) for (const c of s) {
    lastEnd = Math.max(lastEnd, c.start + c.dur);
    if (c.start % 1 || c.dur % 1) halves = true;
  }
  for (const p of tr.pedals) {
    lastEnd = Math.max(lastEnd, p.tick);
    if (p.tick % 1) halves = true;
  }
  const D = halves ? 2 : 1;
  const bars: { start: number; len: number; number: string; implicit: boolean }[] = [];
  if (pickup > 0) bars.push({ start: -pickup, len: pickup, number: "0", implicit: true });
  for (let s = 0, n = 1; s < lastEnd || n === 1; s += measureTicks, n++) bars.push({ start: s, len: measureTicks, number: String(n), implicit: false });
  const scoreEnd = bars[bars.length - 1].start + bars[bars.length - 1].len;

  // per voice: chords and the gaps between them, cut at barlines, then into note values
  const cut = (chords: QChord[]): Piece[][] => {
    // a beat is written in triplets where the voice has a boundary only triplets have
    const tri = new Set<number>();
    const elems: { start: number; dur: number; chord: QChord | null }[] = [];
    let cur = bars[0].start;
    for (const c of chords) {
      if (beat === DIV) for (const x of [c.start, c.start + c.dur]) if (onTriplet(x)) tri.add(Math.floor(x / DIV));
      if (c.start > cur) elems.push({ start: cur, dur: c.start - cur, chord: null });
      elems.push({ start: c.start, dur: c.dur, chord: c });
      cur = c.start + c.dur;
    }
    if (cur < scoreEnd) elems.push({ start: cur, dur: scoreEnd - cur, chord: null });
    let k = 0;
    return bars.map((bar) => {
      const bEnd = bar.start + bar.len;
      const pieces: Piece[] = [];
      while (k < elems.length && elems[k].start + elems[k].dur <= bar.start) k++;
      for (let j = k; j < elems.length && elems[j].start < bEnd; j++) {
        const e = elems[j];
        const s = Math.max(e.start, bar.start), t = Math.min(e.start + e.dur, bEnd);
        const vals = noteValues(s, t - s, (b) => tri.has(b), { beat, bar: measureTicks, rest: !e.chord });
        vals.forEach((v, i) => pieces.push({
          ...v,
          chord: e.chord,
          first: i === 0 && s === e.start,
          tieStop: !!e.chord && (i > 0 || s > e.start),
          tieStart: !!e.chord && (i < vals.length - 1 || t < e.start + e.dur),
        }));
      }
      return pieces;
    });
  };
  const voices = tr.staves.map((s) => [cut(s.filter((c) => c.voice !== 2)), s.some((c) => c.voice === 2) ? cut(s.filter((c) => c.voice === 2)) : null]);

  // pedal marks of each bar; one on the last bar line belongs to the last bar
  const barPedals: Transcription["pedals"][] = bars.map(() => []);
  let pb = 0;
  for (const p of tr.pedals) {
    while (pb < bars.length - 1 && p.tick >= bars[pb].start + bars[pb].len) pb++;
    if (p.tick >= bars[pb].start && p.tick <= bars[pb].start + bars[pb].len) barPedals[pb].push(p);
  }

  // beats that were tapped: the tempo that was played, bar by bar (Verovio keeps one tempo a bar). The first bar has the
  // mark, the average of the piece
  let playing = Math.round(meter.bpm * 10) / 10, ti = 0;
  const barTempo = (bar: (typeof bars)[number]): number | null => {
    const ts = tr.tempos ?? [], end = bar.start + bar.len;
    while (ti + 1 < ts.length && ts[ti + 1].tick <= bar.start) ti++;
    let took = 0;
    for (let i = ti, at = bar.start; i < ts.length && at < end; i++) {
      const to = i + 1 < ts.length ? Math.min(end, ts[i + 1].tick) : end;
      took += Math.max(0, to - at) / ts[i].bpm;
      at = Math.max(at, to);
    }
    if (!took) return null;
    const bpm = Math.round(Math.min(400, Math.max(10, bar.len / took)) * 10) / 10;
    if (Math.abs(bpm / playing - 1) < 0.01) return null;
    return (playing = bpm);
  };

  let sig = signatureAlters(key.fifths);
  const lines: string[] = [];
  const L = (s: string) => lines.push(s);
  const voiceBar = (bar: (typeof bars)[number], bi: number, pieces: Piece[], st: number, v: number, alterAt: (at: number, id: string, step: string) => number, mark: (at: number, id: string, alter: number) => void) => {
    const voice = st * 4 + 1 + v;
    const staff = st + 1;
    const pedals = st === 1 && v === 0 ? barPedals[bi] : [];
    let pi = 0;
    const pedalsBefore = (limit: number, at: number, inclusive = false) => {
      while (pi < pedals.length && (pedals[pi].tick < limit || (inclusive && pedals[pi].tick === limit))) {
        const off = pedals[pi].tick - at;
        // a bracket line, not Ped. and * signs: a recording changes the pedal at almost every chord, and the signs of
        // a release and the next press run into each other. Each press is its own line: Verovio draws nothing after
        // the first type="change" of a line.
        const type = pedals[pi].down ? "start" : "stop";
        L(`      <direction placement="below"><direction-type><pedal type="${type}" line="yes" sign="no"/></direction-type>${off ? `<offset>${off * D}</offset>` : ""}<staff>2</staff></direction>`);
        pi++;
      }
    };
    if (!bar.implicit && pieces.every((p) => !p.chord)) {
      pedalsBefore(bar.start + bar.len, bar.start);
      L(`      <note><rest measure="yes"/><duration>${bar.len * D}</duration><voice>${voice}</voice><staff>${staff}</staff></note>`);
      pedalsBefore(bar.start + bar.len, bar.start + bar.len, true);
      return;
    }
    // beams: runs of eighths or shorter inside one beat
    const beams: string[][] = pieces.map(() => []);
    const level = (p: Piece) => (p.chord ? (BEAMS[p.type] ?? 0) : 0);
    const run = (from: number, to: number, n: number) => {
      for (let k = from; k < to; ) {
        if (level(pieces[k]) < n) { k++; continue; }
        let m = k;
        while (m < to && level(pieces[m]) >= n) m++;
        if (m - k === 1) { if (n > 1) beams[k].push(`<beam number="${n}">${k === from ? "forward hook" : "backward hook"}</beam>`); }
        else for (let q = k; q < m; q++) beams[q].push(`<beam number="${n}">${q === k ? "begin" : q === m - 1 ? "end" : "continue"}</beam>`);
        k = m;
      }
    };
    for (let i = 0; i < pieces.length; ) {
      const b = fdiv(pieces[i].start, beat);
      let j = i;
      while (j < pieces.length && level(pieces[j]) && fdiv(pieces[j].start, beat) === b) j++;
      if (j - i >= 2) for (const n of [1, 2, 3]) run(i, j, n);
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
    const accidental = (at: number, sp: Spelled): string => {
      const id = `${sp.step}${sp.octave}`;
      const acc = alterAt(at, id, sp.step) !== sp.alter ? `<accidental>${ACC[sp.alter]}</accidental>` : "";
      mark(at, id, sp.alter);
      return acc;
    };
    const pitchXml = (sp: Spelled) => `<pitch><step>${sp.step}</step>${sp.alter ? `<alter>${sp.alter}</alter>` : ""}<octave>${sp.octave}</octave></pitch>`;
    pieces.forEach((p, i) => {
      pedalsBefore(p.start + p.dur, p.start);
      const tm = p.triplet ? "<time-modification><actual-notes>3</actual-notes><normal-notes>2</normal-notes></time-modification>" : "";
      const dots = "<dot/>".repeat(p.dots);
      const tup = (tupStart.has(i) ? '<tuplet type="start" bracket="yes"/>' : "") + (tupStop.has(i) ? '<tuplet type="stop"/>' : "");
      if (!p.chord) {
        if (v === 1 && !tm) L(`      <forward><duration>${p.dur * D}</duration><voice>${voice}</voice><staff>${staff}</staff></forward>`);
        else L(`      <note${v ? ' print-object="no"' : ""}><rest/><duration>${p.dur * D}</duration><voice>${voice}</voice><type>${p.type}</type>${dots}${tm}<staff>${staff}</staff>${tup ? `<notations>${tup}</notations>` : ""}</note>`);
        return;
      }
      const g = (p.first && p.chord.graces) || [];
      g.forEach((midi, k) => {
        const sp = spell(midi, key), one = g.length === 1;
        const beam = one ? "" : [1, 2].map((n) => `<beam number="${n}">${k === 0 ? "begin" : k === g.length - 1 ? "end" : "continue"}</beam>`).join("");
        L(`      <note><grace${one ? ' slash="yes"' : ""}/>${pitchXml(sp)}<voice>${voice}</voice><type>${one ? "eighth" : "16th"}</type>${accidental(p.start, sp)}<staff>${staff}</staff>${beam}</note>`);
      });
      p.chord.pitches.forEach((midi, k) => {
        const sp = spell(midi, key);
        const acc = p.tieStop ? "" : accidental(p.start, sp);
        const ties = (p.tieStop ? '<tie type="stop"/>' : "") + (p.tieStart ? '<tie type="start"/>' : "");
        let nots = (p.tieStop ? '<tied type="stop"/>' : "") + (p.tieStart ? '<tied type="start"/>' : "");
        if (k === 0) {
          nots += tup;
          if (p.first && p.chord!.mark) nots += `<ornaments>${MARK[p.chord!.mark]}</ornaments>`;
          if (p.first && p.chord!.staccato) nots += "<articulations><staccato/></articulations>";
        }
        L(`      <note>${k ? "<chord/>" : ""}${pitchXml(sp)}` +
          `<duration>${p.dur * D}</duration>${ties}<voice>${voice}</voice><type>${p.type}</type>${dots}${acc}${tm}<staff>${staff}</staff>` +
          `${k === 0 ? beams[i].join("") : ""}${nots ? `<notations>${nots}</notations>` : ""}</note>`);
      });
    });
    pedalsBefore(bar.start + bar.len, bar.start + bar.len, true);
  };

  L('<?xml version="1.0" encoding="UTF-8" standalone="no"?>');
  L('<!DOCTYPE score-partwise PUBLIC "-//Recordare//DTD MusicXML 4.0 Partwise//EN" "http://www.musicxml.org/dtds/partwise.dtd">');
  L('<score-partwise version="4.0">');
  L(`  <movement-title>${esc(o.title ?? "Recording")}</movement-title>`);
  L("  <identification><encoding><software>OpenGrand</software></encoding></identification>");
  L('  <part-list><score-part id="P1"><part-name>Piano</part-name></score-part></part-list>');
  L('  <part id="P1">');
  bars.forEach((bar, bi) => {
    L(`    <measure number="${bar.number}"${bar.implicit ? ' implicit="yes"' : ""}>`);
    const change = bi > 0 && keys.find((k) => k.tick === bar.start);
    if (change) {
      key = change.key;
      sig = signatureAlters(key.fifths);
      L(`      <attributes><key><fifths>${key.fifths}</fifths><mode>${key.minor ? "minor" : "major"}</mode></key></attributes>`);
    }
    if (bi === 0) {
      L(`      <attributes><divisions>${DIV * D}</divisions><key><fifths>${key.fifths}</fifths><mode>${key.minor ? "minor" : "major"}</mode></key>` +
        `<time><beats>${meter.beats}</beats><beat-type>${meter.beatType}</beat-type></time><staves>2</staves>` +
        '<clef number="1"><sign>G</sign><line>2</line></clef><clef number="2"><sign>F</sign><line>4</line></clef></attributes>');
      L(`      <direction placement="above"><direction-type><metronome><beat-unit>quarter</beat-unit>${beat === DIV ? "" : "<beat-unit-dot/>"}<per-minute>${Math.round((meter.bpm * DIV) / beat)}</per-minute></metronome></direction-type><staff>1</staff><sound tempo="${Math.round(meter.bpm * 100) / 100}"/></direction>`);
    }
    else {
      const bpm = barTempo(bar);
      if (bpm) L(`      <sound tempo="${bpm}"/>`);
    }
    for (const st of [0, 1]) {
      // accidentals hold for the staff: later voices see what the earlier ones wrote at that time or before
      const written: { at: number; id: string; alter: number }[] = [];
      const alterAt = (at: number, id: string, step: string) => {
        let best = -Infinity, a = sig[step];
        for (const w of written) if (w.id === id && w.at <= at && w.at >= best) { best = w.at; a = w.alter; }
        return a;
      };
      const mark = (at: number, id: string, alter: number) => written.push({ at, id, alter });
      for (const v of [0, 1]) {
        const pieces = voices[st][v]?.[bi];
        if (!pieces || (v === 1 && pieces.every((p) => !p.chord))) continue;
        if (st || v) L(`      <backup><duration>${bar.len * D}</duration></backup>`);
        voiceBar(bar, bi, pieces, st, v, alterAt, mark);
      }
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
