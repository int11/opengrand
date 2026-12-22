// The live picture of a recording: what is played flows from the "now" line to the left, with the beats and bars of
// the metronome behind it. It keeps its own list of notes, so nothing is copied from the recording at each frame.
import { barMs, quarterMs, type Meter } from "../../score/capture.ts";
import { beatQ } from "../../score/timeline.ts";

interface RollNote { key: number; vel: number; on: number; off: number }

export interface Roll {
  el: HTMLCanvasElement;
  /** `t0`: performance.now() at the start; bar 1 begins `lead` ms later */
  start(m: Meter, t0: number, lead: number): void;
  feed(msg: Uint8Array, at: number): void;
  readonly count: number;
  stop(): void;
}

/** beats shown left of and right of the now line */
const BEATS = 10;
const NOW = 0.72;

export function roll(): Roll {
  const el = document.createElement("canvas");
  el.className = "fv-roll";
  el.setAttribute("aria-hidden", "true");
  let notes: RollNote[] = [];
  let held = new Map<number, RollNote>();
  let first = 0; // notes before this one have left the picture
  let lo = 43, hi = 84;
  let raf = 0;
  let m: Meter = { bpm: 100, beats: 4, beatType: 4 };
  let t0 = 0, lead = 0;

  const draw = () => {
    raf = requestAnimationFrame(draw);
    const g = el.getContext("2d");
    const cw = el.clientWidth, ch = el.clientHeight;
    if (!g || !cw || !ch) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const W = Math.round(cw * dpr), H = Math.round(ch * dpr);
    if (el.width !== W || el.height !== H) { el.width = W; el.height = H; }
    g.setTransform(dpr, 0, 0, dpr, 0, 0);
    g.clearRect(0, 0, cw, ch);
    const now = performance.now() - t0;
    const beat = quarterMs(m) * beatQ(m), bar = barMs(m);
    const x0 = cw * NOW, px = cw / (BEATS * beat);
    const x = (ms: number) => x0 + (ms - now) * px;
    const from = now - x0 / px, to = now + (cw - x0) / px;
    const row = ch / (hi - lo + 3);
    const y = (key: number) => ch - (key - lo + 2) * row;
    // octaves (C) as faint lines
    g.fillStyle = "#1b1b1b";
    for (let c = Math.ceil(lo / 12) * 12; c <= hi; c += 12) g.fillRect(0, y(c) + row, cw, 1);
    for (let k = Math.ceil((from - lead) / beat); lead + k * beat <= to; k++) {
      const at = lead + k * beat;
      const isBar = Math.abs((k * beat) / bar - Math.round((k * beat) / bar)) < 1e-4;
      g.fillStyle = isBar ? "#3d3d3d" : "#1f1f1f";
      g.fillRect(Math.round(x(at)), 0, isBar ? 2 : 1, ch);
    }
    while (first < notes.length && notes[first].off < from) first++;
    for (let i = first; i < notes.length; i++) {
      const n = notes[i];
      const a = x(n.on), b = x(Math.min(n.off, now));
      if (b < 0) continue;
      g.globalAlpha = 0.45 + 0.55 * (n.vel / 127);
      g.fillStyle = n.off > now ? "#7fe3ec" : "#35b5c1";
      g.fillRect(a, y(n.key) + 1, Math.max(3, b - a), Math.max(3, row - 2));
    }
    g.globalAlpha = 1;
    g.fillStyle = "#d93538";
    g.fillRect(Math.round(x0), 0, 2, ch);
  };

  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };
  return {
    el,
    get count() { return notes.length; },
    start(meter, at, ms) {
      stop();
      m = meter;
      t0 = at;
      lead = ms;
      notes = [];
      held = new Map();
      first = 0;
      lo = 43;
      hi = 84;
      raf = requestAnimationFrame(draw);
    },
    feed(msg, at) {
      const st = msg[0] & 0xf0;
      if ((st !== 0x80 && st !== 0x90) || msg.length < 3) return;
      const id = ((msg[0] & 15) << 7) | msg[1];
      const was = held.get(id);
      if (was) {
        was.off = at - t0;
        held.delete(id);
      }
      if (st === 0x90 && msg[2]) {
        const n = { key: msg[1], vel: msg[2], on: at - t0, off: Infinity };
        lo = Math.min(lo, n.key);
        hi = Math.max(hi, n.key);
        notes.push(n);
        held.set(id, n);
      }
    },
    stop,
  };
}

export interface TakeRoll {
  el: HTMLCanvasElement;
  /** Draw at each frame until stop(). `at`: the place (ms of the take); `marks`: the taps so far. */
  start(notes: readonly { pitch: number; vel: number; on: number; off: number }[], at: () => number, marks: () => readonly { t: number; beat: number }[]): void;
  stop(): void;
}
/** ms shown, and the now line: what comes is on its right */
const SPAN = 6000, NEAR = 0.4;

/** A take that is known, moving past the now line, with the beats tapped into it (ui/scoreview/taps.ts). */
export function takeRoll(): TakeRoll {
  const el = document.createElement("canvas");
  el.className = "fv-roll";
  el.setAttribute("aria-hidden", "true");
  let raf = 0;
  const stop = () => {
    if (raf) cancelAnimationFrame(raf);
    raf = 0;
  };
  return {
    el,
    stop,
    start(notes, at, marks) {
      stop();
      const lo = notes.reduce((a, n) => Math.min(a, n.pitch), 48), hi = notes.reduce((a, n) => Math.max(a, n.pitch), 79);
      const draw = () => {
        raf = requestAnimationFrame(draw);
        const g = el.getContext("2d");
        const cw = el.clientWidth, ch = el.clientHeight;
        if (!g || !cw || !ch) return;
        const dpr = Math.min(2, window.devicePixelRatio || 1);
        const W = Math.round(cw * dpr), H = Math.round(ch * dpr);
        if (el.width !== W || el.height !== H) { el.width = W; el.height = H; }
        g.setTransform(dpr, 0, 0, dpr, 0, 0);
        g.clearRect(0, 0, cw, ch);
        const now = at(), px = cw / SPAN, x0 = cw * NEAR;
        const x = (ms: number) => x0 + (ms - now) * px;
        const row = ch / (hi - lo + 3);
        g.font = "600 14px sans-serif";
        for (const m of marks()) {
          const a = Math.round(x(m.t));
          if (a < -20 || a > cw) continue;
          g.fillStyle = m.beat === 1 ? "#c9c9c9" : "#5a5a5a";
          g.fillRect(a, 0, m.beat === 1 ? 2 : 1, ch);
          g.fillText(String(m.beat), a + 5, ch - 8);
        }
        for (const n of notes) {
          const a = x(n.on), b = x(n.off);
          if (b < 0 || a > cw) continue;
          g.globalAlpha = 0.45 + 0.55 * (n.vel / 127);
          g.fillStyle = n.on <= now && n.off > now ? "#7fe3ec" : "#35b5c1";
          g.fillRect(a, ch - (n.pitch - lo + 2) * row + 1, Math.max(3, b - a), Math.max(3, row - 2));
        }
        g.globalAlpha = 1;
        g.fillStyle = "#d93538";
        g.fillRect(Math.round(x0), 0, 2, ch);
      };
      raf = requestAnimationFrame(draw);
    },
  };
}
