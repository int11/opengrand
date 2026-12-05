// Turning the score's page with the piano's pedals, as Kawai's score app does (records: PiaBookPlayer analysis §0-5):
// the piano sends its pedals over MIDI as continuous controller values (CA79 over BLE MIDI: damper CC 64, sostenuto
// CC 66, soft CC 67, 0 -> 127 -> 0 in steps); a value above 64 is a press, below 32 a release (in between keeps the
// state, so the steps of one press count once).
//  - "sostenuto": one sostenuto press = next; a second press within 500 ms = previous (the first press then turns
//    nothing - "next" waits those 500 ms);
//  - "soft": sostenuto = next, soft = previous, at once;
//  - "off": nothing.
// Any channel. The screen ignores presses while the score plays (they are part of the music then). Nothing is sent.

export type PageTurnMode = "off" | "sostenuto" | "soft";
export const PAGE_TURN_MODES: readonly PageTurnMode[] = ["off", "sostenuto", "soft"];

export const CC_SOSTENUTO = 66;
export const CC_SOFT = 67;
export const PRESS_ABOVE = 64;
export const RELEASE_BELOW = 32;
export const DOUBLE_MS = 500;

export interface PageTurnerOptions {
  turn(dir: 1 | -1): void;
  setTimer?: (f: () => void, ms: number) => unknown;
  clearTimer?: (h: unknown) => void;
}

export class PageTurner {
  mode: PageTurnMode = "sostenuto";
  private down = new Map<number, boolean>();
  private pending: unknown = null; // a single sostenuto press waiting to become "next"
  private readonly o: PageTurnerOptions;
  private readonly setTimer: (f: () => void, ms: number) => unknown;
  private readonly clearTimer: (h: unknown) => void;

  constructor(o: PageTurnerOptions) {
    this.o = o;
    this.setTimer = o.setTimer ?? ((f, ms) => setTimeout(f, ms));
    this.clearTimer = o.clearTimer ?? ((h) => clearTimeout(h as ReturnType<typeof setTimeout>));
  }

  /**
   * One MIDI message from the piano. `active` false (the score plays, no score) = the pedal state is still followed
   * but nothing turns. Returns true when it was a pedal this turner reads.
   */
  feed(m: ArrayLike<number>, active = true): boolean {
    if (m.length < 3 || (m[0] & 0xf0) !== 0xb0) return false;
    const cc = m[1], v = m[2];
    if (cc !== CC_SOSTENUTO && cc !== CC_SOFT) return false;
    const was = this.down.get(cc) ?? false;
    let pressed = false;
    if (!was && v > PRESS_ABOVE) { this.down.set(cc, true); pressed = true; }
    else if (was && v < RELEASE_BELOW) this.down.set(cc, false);
    if (!pressed || !active || this.mode === "off") {
      if (!active) this.cancel();
      return true;
    }
    if (this.mode === "soft") {
      this.o.turn(cc === CC_SOSTENUTO ? 1 : -1);
      return true;
    }
    if (cc !== CC_SOSTENUTO) return true;
    if (this.pending !== null) {
      this.cancel();
      this.o.turn(-1);
    } else {
      this.pending = this.setTimer(() => {
        this.pending = null;
        this.o.turn(1);
      }, DOUBLE_MS);
    }
    return true;
  }

  /** Forget a waiting single press (the score started playing, the screen goes). */
  cancel(): void {
    if (this.pending !== null) this.clearTimer(this.pending);
    this.pending = null;
  }
}
