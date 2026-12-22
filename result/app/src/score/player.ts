// The score player: this device's clock plays the score's messages to the piano over the connection's send path
// (the same as the chord screen's notes). A timer wakes at the next message (or every `frameMs` for the picture) and
// sends everything due within `windowMs` of now, so a chord leaves as one burst - through `sendMany` when the
// connection can put several messages in one write (one BLE-MIDI packet, transport/ble.ts). Messages go out when due,
// not early: our BLE-MIDI packets carry the send time and the piano's use of that stamp is unknown, so sending ahead
// would play early. Stop, pause, a jump and a loop's wrap silence the piano (timeline.ts silence): no key or pedal is
// left down.
//  - positions are the score's own ms (Verovio's timemap); `rate` plays them faster or slower (0.5 = half speed);
//  - a loop [a, b) jumps back to a when b is reached; messages at b and after are not sent in the loop. It may have
//    several stretches (score/repeat.ts): the end of one goes on at the start of the next, the last one's at the first;
//  - a count-in plays given messages (clicks) for a span before the start point.
import { type ScoreEvent, LIVE_CHANNEL, heldKey, pedalsAt, silence } from "./timeline.ts";

export type PlayerState = "stopped" | "playing" | "paused";

export interface PlayerOptions {
  /** one MIDI message to the piano (nothing when not connected) */
  send(msg: Uint8Array): void;
  /** several messages due at one instant, in order - one write where the connection can; default: send() each */
  sendMany?(msgs: Uint8Array[]): void;
  now?: () => number;
  setTimer?: (f: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
  /** the position moved (score ms) - each wake while playing, and on stop / seek */
  onPos?: (ms: number) => void;
  /** the state changed (the end of the score stops it) */
  onState?: (s: PlayerState) => void;
  channel?: number;
  windowMs?: number;
  frameMs?: number;
}

export interface Loop { a: number; b: number }
export interface CountIn { ms: number; events: ScoreEvent[] }

export const RATE_MIN = 0.5;
export const RATE_MAX = 2;

export class ScorePlayer {
  private events: ScoreEvent[] = [];
  private length = 0;
  private i = 0; // the next event
  private pre: ScoreEvent[] = []; // count-in and the start point's pedals, in score ms (before the start point)
  private preI = 0;
  private count: CountIn | null = null; // the count-in of this start
  private floor = 0; // the start point while a count-in plays (the position shown does not go below it)
  private sentUpTo = -Infinity; // every event at or before this score ms has gone out
  private pos = 0; // score ms, while not playing
  private t0 = 0; // clock time of score position 0, while playing (at the current rate)
  private timer: unknown = null;
  private held = new Set<number>(); // keys this player has struck and not released (timeline.ts heldKey)
  private pedalsDown = false;
  private rateV = 1;
  private parts: Loop[] = []; // the loop's stretches
  private part = 0; // the one being played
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
    this.parts = [];
    this.events = events;
    this.length = Math.max(length, events.length ? events[events.length - 1].t : 0);
  }

  /**
   * Other messages for the same score (a staff muted, the metronome on), keeping the place. `restart` silences the
   * piano and goes on from here (a key the new messages never release must not ring); without it the change only
   * applies to what has not gone out yet. A count-in still playing starts over (restart) or goes on to its start point.
   */
  setEvents(events: ScoreEvent[], restart: boolean): void {
    if (this.state !== "playing") {
      this.events = events;
      return;
    }
    if (restart) {
      const raw = this.rawPos();
      this.pos = Math.max(this.floor, raw);
      this.halt();
      this.events = events;
      this.state = "paused";
      this.start(raw < this.floor ? this.count : null);
      return;
    }
    this.events = events;
    this.i = this.sentUpTo < this.floor ? this.startIndex(this.floor) : this.firstAfter(this.sentUpTo);
  }

  get duration(): number { return this.length; }

  get rate(): number { return this.rateV; }

  /** Play `r` times as fast (0.5-2); while playing the place is kept. */
  setRate(r: number): void {
    const v = Math.max(RATE_MIN, Math.min(RATE_MAX, r));
    if (this.state !== "playing") {
      this.rateV = v;
      return;
    }
    const pos = this.rawPos();
    this.rateV = v;
    this.t0 = this.now() - pos / v;
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    this.tick();
  }

  get loop(): Loop | null { return this.parts[this.part] ?? null; }

  /** Repeat [a, b) (score ms), or several of them one after the other; null for none. Playing outside it goes on until
   *  the next stretch's end is reached. */
  setLoop(l: Loop | readonly Loop[] | null): void {
    const list = l ? (Array.isArray(l) ? l as readonly Loop[] : [l as Loop]) : [];
    this.parts = list.filter((x) => x.b > x.a).map((x) => ({ a: Math.max(0, x.a), b: Math.min(this.length, x.b) }));
    this.pickPart(this.position);
  }

  /** The stretch `ms` is in, or else the next one after it. */
  private pickPart(ms: number): void {
    let k = this.parts.findIndex((p) => ms >= p.a && ms < p.b);
    if (k < 0) this.parts.forEach((p, i) => { if (p.a > ms && (k < 0 || p.a < this.parts[k].a)) k = i; });
    this.part = k < 0 ? Math.max(0, this.parts.length - 1) : k;
  }

  get position(): number {
    return this.state === "playing" ? Math.max(this.floor, Math.min(this.length, this.rawPos())) : this.pos;
  }

  /** Start (or go on); `countIn` plays its messages for `ms` before the start point. */
  play(countIn: CountIn | null = null): void {
    if (this.state === "playing" || !this.events.length) return;
    if (this.pos >= this.length) this.pos = 0;
    if (this.parts.length && !this.parts.some((l) => this.pos >= l.a && this.pos < l.b)) this.pos = this.parts[0].a;
    this.start(countIn);
  }

  pause(): void {
    if (this.state !== "playing") return;
    this.pos = this.position;
    this.halt();
    this.set("paused");
  }

  /** What releases the keys and pedals now down, for a piano that did not hear the pause (none: nothing is down). */
  down(): Uint8Array[] {
    return this.held.size || this.pedalsDown ? silence(this.held, this.ch) : [];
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
      this.start(null);
    }
  }

  private rawPos(): number {
    return (this.now() - this.t0) * this.rateV;
  }

  private start(countIn: CountIn | null): void {
    const pos = this.pos;
    this.count = countIn;
    this.pickPart(pos);
    this.i = this.startIndex(pos);
    const lead = countIn ? Math.max(0, countIn.ms) : 0;
    this.pre = (countIn?.events ?? []).map((e) => ({ t: pos - lead + e.t, msg: e.msg }));
    // pedals held at the start point go down first (just before it, after any count-in)
    for (const [cc, v] of pedalsAt(this.events, pos)) if (v > 0) this.pre.push({ t: pos - 0.01, msg: Uint8Array.of(0xb0 | this.ch, cc, v) });
    this.pre.sort((a, b) => a.t - b.t);
    this.preI = 0;
    this.floor = pos;
    this.sentUpTo = pos - lead - 1;
    this.t0 = this.now() - (pos - lead) / this.rateV;
    this.set("playing");
    this.tick();
  }

  /** Silence the piano and end the timer, keeping the position. */
  private halt(): void {
    if (this.timer !== null) this.clearTimer(this.timer);
    this.timer = null;
    if (this.held.size || this.pedalsDown || this.state === "playing") this.many(silence(this.held, this.ch));
    this.held.clear();
    this.pedalsDown = false;
    this.pre = [];
    this.preI = 0;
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

  /** The first event to play from `ms`: note offs right at it end notes struck before it and are not sent. */
  private startIndex(ms: number): number {
    let i = this.firstAt(ms);
    while (i < this.events.length && this.events[i].t === ms && (this.events[i].msg[0] & 0xf0) === 0x80) i++;
    return i;
  }

  private firstAfter(ms: number): number {
    let lo = 0, hi = this.events.length;
    while (lo < hi) {
      const m = (lo + hi) >> 1;
      if (this.events[m].t <= ms) lo = m + 1; else hi = m;
    }
    return lo;
  }

  private track(m: Uint8Array): void {
    const st = m[0] & 0xf0;
    const k = heldKey(m[0] & 0x0f, m[1], this.ch);
    if (st === 0x90 && m[2] > 0) this.held.add(k);
    else if (st === 0x80 || st === 0x90) this.held.delete(k);
    else if (st === 0xb0 && m[2] > 0) this.pedalsDown = true;
  }

  private many(msgs: Uint8Array[]): void {
    if (!msgs.length) return;
    if (this.o.sendMany && msgs.length > 1) this.o.sendMany(msgs);
    else for (const m of msgs) this.o.send(m);
  }

  /** The end of the loop's stretch was reached: silence, on to the next one's start, the pedals held there down. */
  private wrap(): void {
    this.part = (this.part + 1) % this.parts.length;
    const l = this.parts[this.part];
    const out = silence(this.held, this.ch);
    this.held.clear();
    this.pedalsDown = false;
    for (const [cc, v] of pedalsAt(this.events, l.a)) if (v > 0) { out.push(Uint8Array.of(0xb0 | this.ch, cc, v)); this.pedalsDown = true; }
    this.many(out);
    this.i = this.startIndex(l.a);
    this.pre = [];
    this.preI = 0;
    this.floor = l.a;
    this.sentUpTo = l.a - 1;
    this.t0 = this.now() - l.a / this.rateV;
  }

  private tick = (): void => {
    this.timer = null;
    if (this.state !== "playing") return;
    let pos = this.rawPos();
    let l = this.loop;
    const looping = l !== null && this.floor < l.b;
    if (l && looping && pos >= l.b) {
      this.wrap();
      l = this.parts[this.part];
      pos = this.rawPos();
    }
    const until = pos + this.windowMs * this.rateV;
    const ev = this.events;
    const batch: Uint8Array[] = [];
    while (this.preI < this.pre.length && this.pre[this.preI].t <= until) batch.push(this.pre[this.preI++].msg);
    const stopAt = l && looping ? l.b : Infinity;
    while (this.i < ev.length && ev[this.i].t <= until && ev[this.i].t < stopAt) batch.push(ev[this.i++].msg);
    for (const m of batch) this.track(m);
    this.many(batch);
    this.sentUpTo = until;
    this.o.onPos?.(Math.max(this.floor, Math.min(pos, this.length)));
    if (!looping && this.i >= ev.length && this.preI >= this.pre.length && pos >= this.length) {
      this.halt();
      this.pos = 0;
      this.set("stopped");
      this.o.onPos?.(0);
      return;
    }
    let next = this.length;
    if (this.preI < this.pre.length) next = Math.min(next, this.pre[this.preI].t);
    if (this.i < ev.length && ev[this.i].t < stopAt) next = Math.min(next, ev[this.i].t);
    if (stopAt !== Infinity) next = Math.min(next, stopAt);
    const wait = (next - pos) / this.rateV;
    this.timer = this.setTimer(this.tick, Math.max(1, Math.min(this.frameMs, wait)));
  };
}
