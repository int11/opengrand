// How well a take is written when its beats are tapped afterwards (src/score/taps.ts), against the two ways without
// taps: read by the metronome's grid, and free. The player is score_eval.ts's; the tapper has a constant delay, scatter,
// and misses some taps.
//   node scripts/taps_eval.ts [--scenario f1,f2] [--set tune|eval|all] [--sd 20,40,60] [--delay 0,50,100,150]
//                             [--miss 0.02] [--double 0] [--piece id] [--rows] [--unit ticks] [--every 8: one piece in 8]
import { library, mean, play, SCENARIOS, compare, type Scores, type Take } from "./score_eval.ts";
import { toMusicXml, type MusicXmlOptions } from "../src/score/musicxml.ts";
import { tapUnits } from "../src/score/taps.ts";

export function rng(seed: number) {
  let a = seed >>> 0;
  const u = () => { a = (a + 0x6d2b79f5) >>> 0; let t = Math.imul(a ^ (a >>> 15), a | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
  return { u, g: () => Math.sqrt(-2 * Math.log(1 - u())) * Math.cos(2 * Math.PI * u()) };
}
export interface Tapper { delay: number; sd: number; miss: number; double?: number }

/** The options a tapped take is written with. The unit: the first one a hand can tap (330 ms - 1.1 s apart). */
export function tapped(take: Take, who: Tapper, seed: number, unit?: number): MusicXmlOptions {
  const r = rng(seed * 7919 + 13), t = take.truth, m = take.meter;
  const full = (m.beats * 4) / m.beatType, one = t.bars.length > 2 && t.bars[1] - t.bars[0] < full - 1e-6 ? t.bars[1] : 0;
  const units = tapUnits(m.beats, m.beatType), ms = 60000 / m.bpm / 12;
  const u = unit ?? units.find((x) => x * ms >= 330 && x * ms <= 1100) ?? units[0];
  const last = Math.max(...t.notes.map((n) => n.on));
  const times: number[] = [];
  let down = 0;
  for (let k = -Math.floor((one * 12) / u + 1e-6); one + (k * u) / 12 <= last + 1e-6; k++) {
    if (k === 0) down = times.length;
    if (r.u() < who.miss && k !== 0) continue;
    const at = take.beatAt(one + (k * u) / 12) + who.delay + who.sd * r.g();
    times.push(at);
    if (r.u() < (who.double ?? 0)) times.push(at + 90 + 40 * r.u());
  }
  const d = times[down];
  times.sort((a, b) => a - b);
  return { meter: m, beatTimes: times, beatUnit: u, downbeat: times.indexOf(d) };
}

if (process.argv[1] === import.meta.filename) {
  const argv = process.argv.slice(2);
  const arg = (n: string, d: string) => { const i = argv.indexOf(`--${n}`); return i < 0 ? d : argv[i + 1]; };
  const nums = (n: string, d: string) => arg(n, d).split(",").map(Number);
  const set = arg("set", "all"), only = arg("piece", "");
  const pieces = (await library()).filter((p, i) => (set === "all" || (i % 2 === 0) === (set === "tune")) && p.id.includes(only))
    .filter((_, i) => i % Number(arg("every", "1")) === 0);
  const cols = ["rhythm", "pos", "bar", "place", "dur", "hand"];
  const line = (l: string, rows: Scores[], more = "") => console.log(l.padEnd(34) + cols.map((c) => mean(rows, c).toFixed(1).padStart(8)).join("") + more);
  console.log("".padEnd(34) + cols.map((c) => c.padStart(8)).join(""));
  const every = argv.includes("--rows");
  for (const sc of SCENARIOS.filter((s) => arg("scenario", "f1,f2").split(",").includes(s.name))) {
    const takes = pieces.map((p) => ({ p, take: play(p.truth, p.id, sc, 1) }));
    const run = (take: Take, o: MusicXmlOptions) => {
      const { xml, transcription: tr } = toMusicXml(take.rec, o);
      return { s: compare(take, xml, (tr.placed ?? []).map((x) => ({ note: x.note, on: (x.tick + tr.pickup) / 12, staff: x.staff + 1, midi: take.rec.notes[x.note].pitch }))), tr };
    };
    const base = (name: string, o: (t: Take) => MusicXmlOptions) => line(`${sc.name} ${name}`, takes.map(({ take }) => run(take, o(take)).s));
    if (!argv.includes("--taps")) {
      base("metronome's grid", (t) => {
        const full = (t.meter.beats * 4) / t.meter.beatType, b = t.truth.bars;
        return { meter: t.meter, origin: t.beatAt(b.length > 2 && b[1] - b[0] < full - 1e-6 ? b[1] : 0) };
      });
      base("free, time signature given", (t) => ({ meter: t.meter, free: true, origin: 0 }));
    }
    for (const sd of nums("sd", "20,40,60")) {
      const rows: Scores[] = [], off: number[] = [];
      for (const delay of nums("delay", "0,50,100,150")) takes.forEach(({ p, take }, i) => {
        const { s, tr } = run(take, tapped(take, { delay, sd, miss: Number(arg("miss", "0.02")), double: Number(arg("double", "0")) }, i + 1000 * delay, argv.includes("--unit") ? Number(arg("unit", "12")) : undefined));
        rows.push(s);
        off.push(Math.abs((tr.taps?.delay ?? 999) - delay));
        if (every) line(`${sc.name} ${p.id} ${delay}`.slice(0, 33), [s], `  delay ${tr.taps?.delay} +${tr.taps?.added} -${tr.taps?.removed} ${tr.report.meter} ${tr.report.bpm}`);
      });
      line(`${sc.name} taps sd ${sd}`, rows, `  delay off ${(off.reduce((a, b) => a + b, 0) / off.length).toFixed(0)} ms, >60: ${off.filter((x) => x > 60).length}/${off.length}`);
    }
  }
}
