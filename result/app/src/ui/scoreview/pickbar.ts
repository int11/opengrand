// Choosing the part to repeat on the paper itself: the first bar, then the last one. A cell of the timeline
// (strip.ts) is 2-5 px wide on a phone, a bar of the score is as wide as a thumb. The line over the timeline says which
// one is asked for; 「8 bars from here」 is the quick way, also without a pointer (the timeline's ends move it after).
import { t } from "../../i18n.ts";
import { h } from "../dom.ts";
import { type Layer, openLayer } from "./layers.ts";
import { setText } from "./parts.ts";
import { barLabel } from "./strip.ts";

export interface PickOptions {
  /** how many bars are drawn */
  bars(): number;
  names(): readonly string[];
  /** the drawn bar at the playing position */
  at(): number;
  /** the drawn bar with that id (-1: it is not played) */
  barOf(id: string): number;
  /** the last of the `n` bars that are played from drawn bar `x` */
  last(x: number, n: number): number;
  /** the first bar is chosen: show it (null: nothing chosen any more) */
  first(bar: number | null): void;
  /** the drawn bars, in either order */
  done(a: number, b: number): void;
  /** opened or closed */
  toggled(on: boolean): void;
}
export interface PickBar {
  el: HTMLElement;
  readonly on: boolean;
  start(): void;
  stop(): void;
  /** a drawn bar was tapped */
  tap(id: string): void;
}

const QUICK = 8;

export function pickBar(o: PickOptions): PickBar {
  let layer: Layer | null = null;
  let a = -1;
  const text = h("span", { class: "fv-picktext", role: "status" });
  const quick = h("button", { type: "button", "data-act": "pick-quick", onclick: () => {
    const from = a >= 0 ? a : Math.max(0, o.at());
    finish(from, o.last(from, QUICK));
  } }, t("{n} bars from here", { n: QUICK }));
  const el = h("div", { class: "fv-pick", hidden: true }, text, quick,
    h("button", { type: "button", "data-act": "pick-cancel", onclick: () => me.stop() }, t("Cancel")));
  const finish = (x: number, y: number) => {
    me.stop();
    o.done(x, y);
  };
  const me: PickBar = {
    el,
    get on() { return !!layer; },
    start() {
      if (layer || !o.bars()) return;
      a = -1;
      el.hidden = false;
      setText(text, t("Tap the first bar to repeat."));
      layer = openLayer(() => {
        layer = null;
        a = -1;
        el.hidden = true;
        o.first(null);
        o.toggled(false);
      });
      o.toggled(true);
    },
    stop: () => layer?.close(),
    tap(id) {
      const i = o.barOf(id);
      if (i < 0) return;
      if (a >= 0) return finish(a, i);
      a = i;
      o.first(i);
      setText(text, t("From {bar}. Now tap the last bar.", { bar: barLabel({ bar: i, pass: 1 }, o.names()) }));
    },
  };
  return me;
}
