// Read the notes of a partwise MusicXML file back as plain data (not a test file itself): position in quarter notes
// from the start of each measure, staff, spelled pitch, written duration. For checking what transcribe + musicxml wrote.
import { JSDOM } from "jsdom";

export interface XNote {
  measure: string;
  /** index of the measure in the part (0 = first) */
  mi: number;
  /** quarters from the start of the measure */
  pos: number;
  /** quarters */
  dur: number;
  staff: number;
  rest: boolean;
  step: string;
  alter: number;
  octave: number;
  tieStop: boolean;
  tieStart: boolean;
  accidental: string | null;
  type: string | null;
  midi: number;
}

const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

export function readNotes(xml: string): { notes: XNote[]; measures: { number: string; len: number }[]; fifths: number | null; beats: string | null } {
  const doc = new JSDOM(xml, { contentType: "text/xml" }).window.document;
  let div = 1;
  const notes: XNote[] = [];
  const measures: { number: string; len: number }[] = [];
  const kids = (e: Element, tag: string) => Array.from(e.children).filter((c) => c.tagName === tag);
  const txt = (e: Element | undefined | null, tag: string) => (e ? kids(e, tag)[0]?.textContent ?? null : null);
  const fifths = doc.querySelector("key > fifths")?.textContent ?? null;
  const beats = doc.querySelector("time > beats")?.textContent ?? null;
  doc.querySelectorAll("part").forEach((part) => {
    kids(part, "measure").forEach((m, mi) => {
      let cur = 0, max = 0, lastStart = 0;
      for (const e of Array.from(m.children)) {
        if (e.tagName === "attributes") {
          const d = txt(e, "divisions");
          if (d) div = Number(d);
        } else if (e.tagName === "backup") cur -= Number(txt(e, "duration")) / div;
        else if (e.tagName === "forward") cur += Number(txt(e, "duration")) / div;
        else if (e.tagName === "note") {
          const chord = kids(e, "chord").length > 0;
          const dur = Number(txt(e, "duration") ?? 0) / div;
          const start = chord ? lastStart : cur;
          const p = kids(e, "pitch")[0];
          const step = txt(p, "step") ?? "";
          const alter = Number(txt(p, "alter") ?? 0);
          const octave = Number(txt(p, "octave") ?? 0);
          notes.push({
            measure: m.getAttribute("number") ?? "", mi, pos: start, dur,
            staff: Number(txt(e, "staff") ?? 1),
            rest: kids(e, "rest").length > 0,
            step, alter, octave,
            tieStop: kids(e, "tie").some((t) => t.getAttribute("type") === "stop"),
            tieStart: kids(e, "tie").some((t) => t.getAttribute("type") === "start"),
            accidental: txt(e, "accidental"),
            type: txt(e, "type"),
            midi: p ? (octave + 1) * 12 + PC[step] + alter : -1,
          });
          if (!chord) { lastStart = cur; cur += dur; }
        }
        max = Math.max(max, cur);
      }
      measures.push({ number: m.getAttribute("number") ?? "", len: max });
    });
  });
  return { notes, measures, fifths: fifths === null ? null : Number(fifths), beats };
}

/** Sounding notes (tied continuations merged into the note they continue): onset in quarters from the score start. */
export function soundingNotes(xml: string): { t: number; midi: number; staff: number; dur: number; step: string; alter: number }[] {
  const { notes, measures } = readNotes(xml);
  const starts: number[] = [];
  let acc = 0;
  for (const m of measures) { starts.push(acc); acc += m.len; }
  const out: { t: number; midi: number; staff: number; dur: number; step: string; alter: number }[] = [];
  const open = new Map<string, (typeof out)[number]>();
  for (const n of notes) {
    if (n.rest) continue;
    const t = starts[n.mi] + n.pos;
    const k = `${n.staff}:${n.midi}`;
    if (n.tieStop && open.has(k)) {
      open.get(k)!.dur += n.dur;
    } else {
      const s = { t, midi: n.midi, staff: n.staff, dur: n.dur, step: n.step, alter: n.alter };
      out.push(s);
      open.set(k, s);
    }
    if (!n.tieStart) open.delete(k);
  }
  return out.sort((a, b) => a.t - b.t || a.midi - b.midi);
}
