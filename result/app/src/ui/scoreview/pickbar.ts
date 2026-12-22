// Choosing the part to repeat on the paper itself: the first bar, then the last one. A cell of the timeline
// (strip.ts) is 2-5 px wide on a phone, a bar of the score is as wide as a thumb. The line over the timeline says which
// one is asked for; 「8 bars from here」 is the quick way, also without a pointer (the timeline's ends move it after).
import { t } from "../../i18n.ts";
import type { Marks } from "../../score/timeline.ts";
import { h } from "../dom.ts";
import { type Layer, openLayer } from "./layers.ts";
import { setText } from "./parts.ts";
import { barLabel } from "./strip.ts";

export interface PickOptions {
  bars(): Marks["measures"];
  names(): readonly string[];
  /** the bar at the playing position (playing order) */
  at(): number;
  /** the first bar is chosen: show it (null: nothing chosen any more) */
  first(id: string | null): void;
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

/** Where a drawn bar is played: of its passes the one nearest to `from`. -1: it is not played. */
export function placeNear(ms: Marks["measures"], id: string, from: number): number {
  let best = -1;
  ms.forEach((m, k) => { if (m.id === id && (best < 0 || Math.abs(k - from) < Math.abs(best - from))) best = k; });
  return best;
}

export function pickBar(o: PickOptions): PickBar {
  let layer: Layer | null = null;
  let a = -1;
  const text = h("span", { class: "fv-picktext", role: "status" });
  const quick = h("button", { type: "button", "data-act": "pick-quick", onclick: () => {
    const n = o.bars().length, from = a >= 0 ? a : Math.max(0, Math.min(n - 1, o.at()));
    finish(from, Math.min(n - 1, from + QUICK - 1));
  } }, t("{n} bars from here", { n: QUICK }));
  const el = h("div", { class: "fv-pick", hidden: true }, text, quick,
    h("button", { type: "button", "data-act": "pick-cancel", onclick: () => me.stop() }, t("Cancel")));
  const finish = (x: number, y: number) => {
    me.stop();
    o.done(Math.min(x, y), Math.max(x, y));
  };
  const me: PickBar = {
    el,
    get on() { return !!layer; },
    start() {
      if (layer || !o.bars().length) return;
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
      const ms = o.bars();
      const i = placeNear(ms, id, a >= 0 ? a : o.at());
      if (i < 0) return;
      if (a >= 0) return finish(a, i);
      a = i;
      o.first(id);
      setText(text, t("From {bar}. Now tap the last bar.", { bar: barLabel(ms[i], o.names()) }));
    },
  };
  return me;
}
