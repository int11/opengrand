// The score player: this device's clock plays the score's messages to the piano over the connection's send path
// (the same as the chord screen's notes). A timer wakes at the next message (or every `frameMs` for the picture) and
// sends everything due within `windowMs` of now, so a chord leaves as one burst. Messages go out when due, not early:
// our BLE-MIDI packets carry the send time (transport/ble.ts) and the piano's use of that stamp is unknown, so sending
// ahead would play early. Stop, pause and a jump silence the piano (timeline.ts silence): no key or pedal is left down.
import { type ScoreEvent, LIVE_CHANNEL, pedalsAt, silence } from "./timeline.ts";

export type PlayerState = "stopped" | "playing" | "paused";

export interface PlayerOptions {
  /** one MIDI message to the piano (nothing when not connected) */
  send(msg: Uint8Array): void;
  now?: () => number;
  setTimer?: (f: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  /** the position moved (ms) - each wake while playing, and on stop / seek */
  onPos?: (ms: number) => void;
  /** the state changed (the end of the score stops it) */
  onState?: (s: PlayerState) => void;
  channel?: number;
  windowMs?: number;
  frameMs?: number;
}

export class ScorePlayer {
  private events: ScoreEvent[] = [];
  private length = 0;
  private i = 0; // the next event
  private pos = 0; // ms, while not playing
  private t0 = 0; // clock time of position 0, while playing
  private timer: unknown = null;
  private held = new Set<number>(); // keys this player has struck and not released
  private pedalsDown = false;
  state: PlayerState = "stopped";
  private readonly now: () => number;
  private readonly setTimer: (f: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;
  private readonly ch: number;
  private readonly windowMs: number;
  private readonly frameMs: number;

  private readonly o: PlayerOptions;

  constructor(o: PlayerOptions) {
    this.o = o;
    this.now = o.now ?? (() => performance.now());
    this.setTimer = o.setTimer ?? ((f, ms) => setTimeout(f, ms));
    this.clearTimer = o.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
    this.ch = o.channel ?? LIVE_CHANNEL;
    this.windowMs = o.windowMs ?? 4;
    this.frameMs = o.frameMs ?? 30;
  }

  /** A new score (stops the old one). `length` ms = where it ends (at least its last message). */
  load(events: ScoreEvent[], length: number): void {
    this.stop();
    this.events = events;
    this.length = Math.max(length, events.length ? events[events.length - 1].t : 0);
  }

  get duration(): number { return this.length; }

  get position(): number {
    return this.state === "playing" ? Math.min(this.length, this.now() - this.t0) : this.pos;
  }

  play(): void {
    if (this.state === "playing" || !this.events.length) return;
    if (this.pos >= this.length) this.pos = 0;
    this.i = this.firstAt(this.pos);
    // pedals held at the start point go down first
    for (const [cc, v] of pedalsAt(this.events, this.pos)) if (v > 0) this.out(Uint8Array.of(0xb0 | this.ch, cc, v));
    this.t0 = this.now() - this.pos;
    this.set("playing");
    this.tick();
  }

  pause(): void {
    if (this.state !== "playing") return;
    this.pos = this.position;
    this.halt();
    this.set("paused");
  }

  stop(): void {
    const was = this.state;
    this.halt();
    this.pos = 0;
    this.i = 0;
    if (was !== "stopped") this.set("stopped");
    this.o.onPos?.(0);
  }

  /** Jump to `ms`; playing goes on from there. */
  seek(ms: number): void {
    const playing = this.state === "playing";
    if (playing) this.halt();
    this.pos = Math.max(0, Math.min(this.length, ms));
    this.o.onPos?.(this.pos);
    if (playing) {
      this.state = "paused";
      this.play();
    }
  }

  /** Silence the piano and end the timer, keeping the position. */
  private halt(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    if (this.held.size || this.pedalsDown || this.state === "playing") {
      for (const m of silence(this.held, this.ch)) this.o.send(m);
    }
    this.held.clear();
    this.pedalsDown = false;
  }

  private set(s: PlayerState): void {
    this.state = s;
    this.o.onState?.(s);
  }

  private firstAt(ms: number): number {
    let lo = 0, hi = this.events.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (this.events[m].t < ms) lo = m + 1; else hi = m;
    }
    return lo;
  }

  private out(m: Uint8Array): void {
    const st = m[0] & 0xf0;
    if (st === 0x90 && m[2] > 0) this.held.add(m[1]);
    else if (st === 0x80 || st === 0x90) this.held.delete(m[1]);
    else if (st === 0xb0 && m[2] > 0) this.pedalsDown = true;
    this.o.send(m);
  }

  private tick = (): void => {
    this.timer = null;
    if (this.state !== "playing") return;
    const pos = this.now() - this.t0;
    const ev = this.events;
    while (this.i < ev.length && ev[this.i].t <= pos + this.windowMs) this.out(ev[this.i++].msg);
    this.o.onPos?.(Math.min(pos, this.length));
    if (this.i >= ev.length && pos >= this.length) {
      this.halt();
      this.pos = 0;
      this.set("stopped");
      this.o.onPos?.(0);
      return;
    }
    const next = this.i < ev.length ? ev[this.i].t - pos : this.length - pos;
    this.timer = this.setTimer(this.tick, Math.max(1, Math.min(this.frameMs, next)));
  };
}
