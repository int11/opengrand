// Clicks while recording a performance (S4, ui/scoreview/record.ts): an optional count-in (claves, COUNTIN_KEY) and an
// optional metronome (CLICK_ACCENT on the first beat of a bar, CLICK_BEAT on the others) on the click channel - the
// same sounds the score player uses. Time 0 = the start of capture, so the count-in ends where the recording's bar 1
// begins (capture.ts countIn). The metronome goes on until stop.
import { barMs, quarterMs, type Meter } from "./capture.ts";
import { CLICK_ACCENT, CLICK_BEAT, CLICK_CHANNEL, CLICK_MS, COUNTIN_KEY, beatQ } from "./timeline.ts";

export interface RecClickOptions {
  /** bars of count-in before bar 1 */
  countInBars: number;
  /** clicks from bar 1 on */
  metronome: boolean;
}

/** Beats in one bar of `m` (dotted quarters in 6/8, 9/8, 12/8). */
export function beatsPerBar(m: Meter): number {
  return Math.max(1, Math.round((m.beats * 4) / m.beatType / beatQ(m)));
}

/** The k-th click (0-based) from the start of capture: its time (ms) and key; null = no more clicks. */
export function recClickAt(m: Meter, o: RecClickOptions, k: number): { t: number; key: number } | null {
  const beat = quarterMs(m) * beatQ(m);
  const per = beatsPerBar(m);
  const pre = Math.max(0, Math.round(o.countInBars)) * per;
  if (k < pre) return { t: k * beat, key: COUNTIN_KEY };
  if (!o.metronome) return null;
  const j = k - pre;
  return { t: Math.max(0, o.countInBars) * barMs(m) + j * beat, key: j % per === 0 ? CLICK_ACCENT : CLICK_BEAT };
}

export interface RecClickerOptions {
  /** messages due at one instant (one write where the connection can) */
  send(msgs: Uint8Array[]): void;
  now?: () => number;
  setTimer?: (f: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  vel?: number;
}

/** Plays recClickAt's clicks against a clock from `t0` until stop(). */
export class RecClicker {
  private k = 0;
  private offs: { t: number; key: number }[] = [];
  private timer: unknown = null;
  private t0 = 0;
  private m: Meter | null = null;
  private opts: RecClickOptions = { countInBars: 0, metronome: false };
  private readonly now: () => number;
  private readonly setTimer: (f: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;
  private readonly o: RecClickerOptions;

  constructor(o: RecClickerOptions) {
    this.o = o;
    this.now = o.now ?? (() => performance.now());
    this.setTimer = o.setTimer ?? ((f, ms) => setTimeout(f, ms));
    this.clearTimer = o.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  get running(): boolean {
    return this.m !== null;
  }

  start(m: Meter, opts: RecClickOptions, t0 = this.now()): void {
    this.stop();
    this.m = m;
    this.opts = opts;
    this.t0 = t0;
    this.k = 0;
    this.tick();
  }

  /** End the clicks (a click still sounding gets its note off). */
  stop(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    const offs = this.offs.map((x) => Uint8Array.of(0x80 | CLICK_CHANNEL, x.key, 0));
    this.offs = [];
    this.m = null;
    if (offs.length) this.o.send(offs);
  }

  private tick = (): void => {
    this.timer = null;
    const m = this.m;
    if (!m) return;
    const pos = this.now() - this.t0;
    const until = pos + 4;
    const out: { t: number; msg: Uint8Array }[] = [];
    for (;;) {
      const c = recClickAt(m, this.opts, this.k);
      if (!c || c.t > until) break;
      this.k++;
      out.push({ t: c.t, msg: Uint8Array.of(0x90 | CLICK_CHANNEL, c.key, (this.o.vel ?? 100) & 0x7f) });
      this.offs.push({ t: c.t + CLICK_MS, key: c.key });
    }
    const due = this.offs.filter((x) => x.t <= until);
    this.offs = this.offs.filter((x) => x.t > until);
    for (const x of due) out.push({ t: x.t, msg: Uint8Array.of(0x80 | CLICK_CHANNEL, x.key, 0) });
    out.sort((a, b) => a.t - b.t);
    if (out.length) this.o.send(out.map((e) => e.msg));
    const nextOn = recClickAt(m, this.opts, this.k);
    let next = nextOn ? nextOn.t : Infinity;
    for (const x of this.offs) next = Math.min(next, x.t);
    if (next === Infinity) return; // count-in over, no metronome: nothing more to play
    this.timer = this.setTimer(this.tick, Math.max(1, next - pos));
  };
}

/** A channel message the app sends itself while recording (a click): not the player's. */
export function isClick(msg: Uint8Array): boolean {
  const st = msg[0] & 0xf0;
  return (st === 0x80 || st === 0x90) && (msg[0] & 0x0f) === CLICK_CHANNEL;
}
