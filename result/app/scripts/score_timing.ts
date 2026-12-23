// Does the app play the score library in the right rhythm and at the listed length?
//
//   node scripts/score_timing.ts --check               every piece: the engine's bars (every pass of a repeat) are as
//                                                      long as the file's, the playing time is the list's (exit 1 if not)
//   node scripts/score_timing.ts --midi <list.tsv>     where each note sounds, against the MIDI files the scores were
//                                                      published with. list.tsv: piece id <tab> .mid path[;path...]
//                                                      (scripts/analysis/score_library.py midi-list in the notes repo);
//                                                      those files are not part of this repo.
//   --bars   also names each wrong bar / the worst bars        --part k/n   only every n-th piece, from k
//
// A bar that the engine stretches is heard as two hands drifting apart, while the count of notes stays right: that is
// what a test over the note count alone cannot see. tests/score.library.test.ts runs the first check on every piece.
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { readSmf } from "../src/protocol/kso.ts";
import { parseCatalog } from "../src/score/library.ts";
import type { Rendered } from "../src/score/load.ts";
import { readScoreFile } from "../src/score/mxl.ts";
import { type Marks, timemapMarks } from "../src/score/timeline.ts";
import { readScore } from "./score_eval.ts";

/** Quarter notes a bar may be off: the engine keeps its times in 1/64 or so. */
const BAR_TOL = 0.03;

export interface BarFault { bar: number; pass: number; written: number; played: number }

/** Bars that the engine plays longer or shorter than the file writes them, in playing order. */
export function barFaults(xml: string, r: Rendered, marks: Marks = timemapMarks(r.timemap, r.expansion, r.written)): BarFault[] {
  const at = readScore(xml).bars;
  const drawn = [...r.pages.join("").matchAll(/<g id="([^"]+)" class="measure\b/g)].map((m) => m[1]);
  const place = new Map(drawn.map((id, i) => [id, i]));
  if (drawn.length !== at.length - 1) return [{ bar: -1, pass: 0, written: at.length - 1, played: drawn.length }];
  const out: BarFault[] = [];
  marks.measures.forEach((m, i) => {
    const bar = place.get(m.id) ?? -1, written = at[bar + 1] - at[bar];
    const played = (marks.measures[i + 1]?.q ?? marks.qEnd) - m.q;
    // the timemap ends with the last note: rests after it are not in it
    if (Math.abs(played - written) > BAR_TOL && !(i === marks.measures.length - 1 && played < written)) out.push({ bar, pass: m.pass, written, played });
  });
  return out;
}

/** The list's playing time and the engine's agree within 5 % (or a second and a half: the list has whole seconds). */
export const sameLength = (listed: number, played: number) => Math.abs(listed - played) <= Math.max(1.5, 0.05 * listed);

interface Heard { q: number; key: number; len: number; bar: number }

/** The notes of a MIDI file in quarters. */
function heard(smf: Uint8Array): Heard[] {
  const { ppq, events } = readSmf(smf);
  const open = new Map<string, Heard[]>(), out: Heard[] = [];
  for (const e of [...events].sort((a, b) => a.tick - b.tick || a.seq - b.seq)) {
    const st = e.status & 0xf0;
    if ((st !== 0x90 && st !== 0x80) || e.status === 0xff) continue;
    const k = `${e.track}:${e.status & 15}:${e.d1}`;
    if (st === 0x90 && e.d2 > 0) {
      const n = { q: e.tick / ppq, key: e.d1, len: 0, bar: 0 };
      out.push(n);
      if (!open.has(k)) open.set(k, []);
      open.get(k)!.push(n);
    } else {
      const n = open.get(k)?.shift();
      if (n) n.len = e.tick / ppq - n.q;
    }
  }
  return out.sort((a, b) => a.q - b.q || a.key - b.key);
}

export interface Match { notes: number; same: number; late: number; missing: number; long: number; worst: [number, number][] }

/**
 * Our notes against the publisher's. Bar by bar: the two are laid over each other where most of a bar's notes meet
 * (the publisher may have left a repeat out, or written a pickup as a full bar), so what counts is the rhythm inside
 * the bars; their lengths are barFaults' business. `late` = the same key sounds within a beat, at another time.
 * `bpm`: a note after a grace note comes some 30 ms late whatever the tempo, which nobody hears as rhythm.
 */
export function compareNotes(ours: Heard[], theirs: Heard[], bars: number, bpm = 120): Match {
  const TOL = Math.max(0.07, (0.035 * bpm) / 60), NEAR = 1;
  const byKey = new Map<number, Heard[]>();
  for (const n of theirs) { if (!byKey.has(n.key)) byKey.set(n.key, []); byKey.get(n.key)!.push(n); }
  const near = (key: number, q: number): Heard | null => {
    const l = byKey.get(key);
    if (!l) return null;
    let lo = 0, hi = l.length;
    while (lo < hi) { const m = (lo + hi) >> 1; if (l[m].q < q) lo = m + 1; else hi = m; }
    const a = l[lo - 1], b = l[lo];
    return !a ? b : !b ? a : q - a.q <= b.q - q ? a : b;
  };
  const list: Heard[][] = Array.from({ length: bars }, () => []);
  for (const n of ours) list[n.bar]?.push(n);
  const m: Match = { notes: ours.length, same: 0, late: 0, missing: 0, long: 0, worst: [] };
  let off = ours.length && theirs.length ? theirs[0].q - ours[0].q : 0;
  list.forEach((l, bar) => {
    if (!l.length) return;
    const meet = (o: number) => l.reduce((n, x) => n + (Math.abs((near(x.key, x.q + o)?.q ?? 1e9) - x.q - o) <= TOL ? 1 : 0), 0);
    let best = meet(off);
    if (best < 0.9 * l.length) {
      const tried = new Set<number>();
      for (const x of l.slice(0, 12)) for (const y of byKey.get(x.key) ?? []) {
        const o = Math.round((y.q - x.q) * 48) / 48;
        if (tried.has(o)) continue;
        tried.add(o);
        const n = meet(o);
        if (n > best + 0.5 || (n === best && Math.abs(o - off) < 0.02)) { best = n; off = o; }
      }
    }
    let late = 0;
    for (const x of l) {
      const y = near(x.key, x.q + off), d = y ? Math.abs(y.q - x.q - off) : 1e9;
      if (d <= TOL) { m.same++; if (Math.abs(y!.len - x.len) > Math.max(0.13, 0.3 * y!.len)) m.long++; }
      else if (d <= NEAR) late++;
      else m.missing++;
    }
    m.late += late;
    if (late) m.worst.push([bar + 1, late]);
  });
  m.worst.sort((a, b) => b[1] - a[1]);
  return m;
}

/** What the engine plays: its MIDI, each note with the place of its bar in playing order. */
function played(r: Rendered, marks: Marks): Heard[] {
  const notes = heard(r.midi);
  let i = 0;
  for (const n of notes) {
    while (i + 1 < marks.measures.length && marks.measures[i + 1].q <= n.q + 0.02) i++;
    n.bar = i;
  }
  return notes;
}

async function main(): Promise<void> {
  const args = process.argv.slice(2), after = (k: string) => (args.includes(k) ? args[args.indexOf(k) + 1] : undefined);
  const app = new URL("..", import.meta.url), midiList = after("--midi"), show = args.includes("--bars");
  const [k, n] = (after("--part") ?? "0/1").split("/").map(Number);
  const { createEngine } = await import("../src/score/engine.ts");
  const engine = await createEngine();
  console.warn = console.error = () => {}; // Verovio's
  const mids = new Map(midiList ? readFileSync(midiList, "utf8").split("\n").filter((l) => /\t/.test(l) && !l.startsWith("#")).map((l) => l.split("\t") as [string, string]) : []);
  const pieces = parseCatalog(JSON.parse(readFileSync(new URL("score-library/index.json", app), "utf8"))).filter((p, i) => i % n === k && (!midiList || mids.has(p.id)));
  let bad = 0;
  const sum = { notes: 0, same: 0, late: 0, missing: 0, long: 0 };
  for (const p of pieces) {
    const xml = await readScoreFile(new Uint8Array(readFileSync(new URL(p.file, app))));
    const r = engine.load(xml, { width: 800, scale: 40, bpm: p.bpm });
    if (!r) { console.log(`${p.id}\tnot loaded`); bad++; continue; }
    const marks = timemapMarks(r.timemap, r.expansion, r.written);
    if (!midiList) {
      const f = barFaults(xml, r, marks), sec = marks.end / 1000, off = !sameLength(p.seconds ?? 0, sec);
      if (!f.length && !off) continue;
      bad++;
      console.log(`${p.id}\t${f.length} bars\tlisted ${p.seconds} s, played ${sec.toFixed(1)} s`);
      if (show) for (const x of f.slice(0, 20)) console.log(`  bar ${x.bar + 1} (pass ${x.pass}): written ${x.written.toFixed(3)}, played ${x.played.toFixed(3)}`);
      continue;
    }
    const theirs: Heard[] = [];
    for (const path of mids.get(p.id)!.split(";")) { // one file after another (theme and variations, movements)
      const end = theirs.reduce((e, x) => Math.max(e, x.q + x.len), 0);
      for (const x of heard(new Uint8Array(readFileSync(path)))) theirs.push({ ...x, q: x.q + (end && end + 4) });
    }
    const m = compareNotes(played(r, marks), theirs, marks.measures.length, marks.tempo);
    for (const key of Object.keys(sum) as (keyof typeof sum)[]) sum[key] += m[key];
    const pc = (x: number) => ((100 * x) / m.notes).toFixed(2);
    console.log([p.id, m.notes, pc(m.same), pc(m.late), pc(m.missing), pc(m.long), show ? m.worst.slice(0, 6).map(([b, c]) => `${b}:${c}`).join(" ") : ""].join("\t"));
  }
  if (midiList) console.log(`# ${JSON.stringify(sum)}`);
  else console.log(`# ${pieces.length} pieces, ${bad} wrong`);
  if (!midiList && bad) process.exit(1);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) await main();
