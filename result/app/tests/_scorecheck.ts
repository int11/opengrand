// What a corrected score has to keep (src/score/edit.ts), read from its MusicXML by a reader of its own: voices that do
// not run over themselves, values that make their durations, beams, ties, tuplets and accidentals in order. Not a test
// file itself.
export interface Sound { t: number; midi: number; dur: number; id: string }
export interface Checked {
  /** one line for each thing that is wrong, "bar: what" */
  faults: string[];
  /** length of each bar in quarters, part by part */
  bars: number[][];
  /** the notes as heard (ties joined), in time order; grace notes have no length */
  sound: Sound[];
  /** each written note by its id: "start key length ties", grace notes as long as 0 */
  notes: Map<string, string>;
}
const PC: Record<string, number> = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };
const Q: Record<string, number> = { long: 16, breve: 8, whole: 4, half: 2, quarter: 1, eighth: 0.5, "16th": 0.25, "32nd": 0.125, "64th": 1 / 16, "128th": 1 / 32, "256th": 1 / 64 };
const ACC: Record<string, number> = { natural: 0, sharp: 1, flat: -1, "double-sharp": 2, "sharp-sharp": 2, "flat-flat": -2, "natural-sharp": 1, "natural-flat": -1 };
const get = (s: string, tag: string) => new RegExp(`<${tag}(?:\\s[^>]*)?>([^<]*)</${tag}>`).exec(s)?.[1].trim();
const r6 = (x: number) => Math.round(x * 1e5) / 1e5;

export function checkEdit(xml: string): Checked {
  const faults: string[] = [], bars: number[][] = [], sound: Sound[] = [], written = new Map<string, string>();
  const ids = new Set<string>();
  [...xml.matchAll(/<part\s[^>]*>([^]*?)<\/part>/g)].forEach((part, p) => {
    let div = 1, t0 = 0;
    const keys: Record<string, number> = { 0: 0 };
    const lens: number[] = [];
    const heard: (Sound & { start: boolean; stop: boolean; bar: number })[] = [];
    [...part[1].matchAll(/<measure\b[^>]*\/>|<measure\b[^>]*>([^]*?)<\/measure>/g)].forEach((m, b) => {
      const bad = (what: string) => faults.push(`${p}/${b}: ${what}`);
      let cur = 0, far = 0, at = 0, lead: { dur: number } | null = null;
      const filled = new Map<string, [number, number][]>();
      const ends = new Map<string, number>(), beams = new Map<string, string>(), tup = new Map<string, number>();
      const notes: { at: number; staff: string; step: string; oct: string; alter: number; acc: number | null; held: boolean; k: number }[] = [];
      const sigs: { at: number; staff: string; fifths: number }[] = [];
      let k = 0;
      for (const e of (m[1] ?? "").matchAll(/<(note|backup|forward|attributes)\b([^>]*[^\/>])?>([^]*?)<\/\1>/g)) {
        const [, tag, attrs = "", s] = e;
        k++;
        if (tag === "attributes") {
          div = Number(get(s, "divisions")) || div;
          for (const x of s.matchAll(/<key\b([^>]*)>([^]*?)<\/key>/g)) {
            const staff = /number="(\d+)"/.exec(x[1])?.[1] ?? "0";
            sigs.push({ at: cur, staff, fifths: Number(get(x[2], "fifths")) || 0 });
          }
          continue;
        }
        const dur = (Number(get(s, "duration")) || 0) / div;
        if (tag === "backup") { cur -= dur; if (cur < -1e-4) bad("before the bar"); continue; }
        if (tag === "forward") { cur += dur; far = Math.max(far, cur); continue; }
        const id = /\sid="([^"]*)"/.exec(attrs)?.[1] ?? "";
        if (id && ids.has(id)) bad(`id ${id} twice`);
        ids.add(id);
        const grace = /<grace\b/.test(s), chord = /<chord\b/.test(s), rest = /<rest\b/.test(s), staff = get(s, "staff") ?? "1", voice = get(s, "voice") ?? "1";
        if (chord) { if (!lead) bad("chord without a note"); else if (!grace && Math.abs(lead.dur - dur) > 1e-4) bad("chord of two lengths"); }
        else {
          at = cur;
          lead = { dur };
          if (!grace) {
            const before = Math.min(...["", "'"].map((x) => ends.get(voice + x) ?? 0));
            if (at < before - 1e-3) bad(`voice ${voice} over itself`);
            const slot = (ends.get(voice) ?? 0) <= at + 1e-3 ? voice : voice + "'";
            ends.set(slot, at + dur);
            cur += dur;
            far = Math.max(far, cur);
          }
        }
        if (!grace) filled.set(staff, [...(filled.get(staff) ?? []), [at, at + dur]]);
        const type = get(s, "type"), tm = s.includes("<time-modification") ? Number(get(s, "normal-notes")) / Number(get(s, "actual-notes")) : 1;
        if (type && !grace && Q[type]) {
          const dots = (s.match(/<dot\b/g) ?? []).length, want = Q[type] * (2 - 0.5 ** dots) * tm;
          if (Math.abs(want - dur) > 0.011) bad(`${type} ${dots} dots lasts ${dur}`);
        }
        if (!grace) {
          if (!chord) {
            const bm = /<beam(?:\s+number="1")?>\s*(begin|continue|end)/.exec(s)?.[1] ?? "", was = beams.get(voice) ?? "";
            if (bm && type && Q[type] > 0.5) bad("beam on a long note");
            if ((bm === "begin" && was) || ((bm === "continue" || bm === "end") && !was)) bad(`beam ${bm} after ${was || "none"}`);
            if (!bm && was && !rest) bad("beam left open");
            beams.set(voice, bm === "begin" || bm === "continue" ? bm : bm === "end" ? "" : was);
          }
          for (const x of s.matchAll(/<tuplet\b(?!-)([^>]*)>/g)) {
            const n = (tup.get(voice) ?? 0) + (x[1].includes('"start"') ? 1 : -1);
            if (n < 0 || n > 2) bad("tuplet marks");
            tup.set(voice, n);
          }
        }
        const step = get(s, "step");
        if (rest || !step) continue;
        const oct = get(s, "octave")!, alter = Number(get(s, "alter") ?? 0), midi = 12 * (Number(oct) + 1) + PC[step] + alter;
        const accName = get(s, "accidental"), start = /<tie\b[^>]*type="start"/.test(s), stop = /<tie\b[^>]*type="stop"/.test(s);
        notes.push({ at, staff, step, oct, alter, acc: accName === undefined ? null : ACC[accName] ?? alter, held: stop && at < 1e-6, k });
        const t = t0 + at;
        written.set(id, `${r6(t)} ${midi} ${grace ? 0 : r6(dur)}${stop ? " stop" : ""}${start ? " start" : ""}`);
        heard.push({ t, midi, dur: grace ? 0 : dur, id, start: start && !grace, stop, bar: b });
      }
      for (const [staff, l] of filled) {
        let to = 0;
        for (const [a, z] of l.sort((x, y) => x[0] - y[0])) { if (a > to + 1e-3) break; to = Math.max(to, z); }
        if (to < far - 1e-3) bad(`staff ${staff} has a gap`);
      }
      for (const [v, x] of beams) if (x) bad(`beam of voice ${v} not ended`);
      for (const [, x] of tup) if (x) bad("tuplet not ended");
      const now = new Map<string, number>();
      for (const g of sigs) if (g.at === 0) { if (g.staff === "0") for (const s of Object.keys(keys)) delete keys[s]; keys[g.staff] = g.fifths; }
      for (const n of notes.sort((a, c) => r6(a.at) - r6(c.at) || a.k - c.k)) {
        for (const g of sigs) if (g.at && g.at <= n.at) keys[g.staff] = g.fifths;
        const key = `${n.staff}${n.step}${n.oct}`, f = keys[n.staff] ?? keys[0] ?? 0;
        const sig = f > 0 && "FCGDAEB".indexOf(n.step) < f ? 1 : f < 0 && "BEADGCF".indexOf(n.step) < -f ? -1 : 0;
        const reads = n.acc ?? (n.held ? n.alter : now.get(key) ?? sig);
        if (reads !== n.alter) bad(`${n.step}${n.oct} reads ${reads}, is ${n.alter}`);
        if (!n.held || n.acc !== null) now.set(key, n.alter);
      }
      lens.push(Math.round(far * 1000) / 1000);
      t0 += far;
    });
    bars.push(lens);
    let open: { midi: number; end: number; s: Sound; bar: number }[] = [];
    const lost = (now: number) => { for (const o of open.filter((x) => x.end < now - 1e-3)) faults.push(`${p}/${o.bar}: tie to nothing`); open = open.filter((x) => x.end >= now - 1e-3); };
    for (const n of heard.sort((a, c) => (Math.abs(a.t - c.t) > 1e-3 ? a.t - c.t : a.dur - c.dur))) {
      lost(n.t);
      const from = n.stop ? open.find((o) => o.midi === n.midi && Math.abs(o.end - n.t) < 1e-3) : undefined;
      if (n.stop && !from) faults.push(`${p}/${n.bar}: tie from nothing`);
      const snd: Sound = from?.s ?? { t: r6(n.t), midi: n.midi, dur: 0, id: n.id };
      if (!from) sound.push(snd);
      snd.dur = r6(snd.dur + n.dur);
      open = open.filter((o) => o !== from);
      if (n.start) open.push({ midi: n.midi, end: n.t + n.dur, s: snd, bar: n.bar });
    }
    lost(Infinity);
  });
  return { faults, bars, sound: sound.sort((a, b) => a.t - b.t || a.midi - b.midi || a.dur - b.dur), notes: written };
}
