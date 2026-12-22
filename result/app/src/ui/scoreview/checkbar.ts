// 「Bars to check」: the bars a converted PDF or photo was probably read wrong at (import/omrclean.ts), kept with the
// score and gone through one by one while it is on the screen, against the paper.
import { addOmrStrings } from "../../import/omr.strings.ts";
import { t } from "../../i18n.ts";
import { h } from "../dom.ts";
import type { BarCheck } from "../fullviews.ts";
import { iconBtn, setText } from "./parts.ts";

export function whyText(w: BarCheck["why"]): string {
  return w === "long" ? t("too long") : w === "short" ? t("too short") : w === "key" ? t("key signature changes") : t("impossible note");
}

export interface CheckBar {
  el: HTMLElement;
  /** the score's own; `bar`: the one it is opened at */
  set(list: readonly BarCheck[], bar?: number): void;
}

/** `go`: to that drawn bar. `hidden`: it was put away. */
export function checkBar(go: (bar: number) => void, hidden: () => void): CheckBar {
  addOmrStrings();
  let list: readonly BarCheck[] = [];
  let i = -1;
  const text = h("span", { class: "fv-checktext", role: "status" });
  const step = (d: -1 | 1) => {
    i = i < 0 ? (d > 0 ? 0 : list.length - 1) : (i + d + list.length) % list.length;
    draw();
    go(list[i].bar);
  };
  const el = h("div", { class: "fv-check", role: "group", "aria-label": t("Bars to check"), hidden: true }, text,
    iconBtn("prev", t("Previous bar to check"), "check-prev", () => step(-1)),
    iconBtn("next", t("Next bar to check"), "check-next", () => step(1)),
    iconBtn("close", t("Hide the bars to check"), "check-hide", () => { el.hidden = true; hidden(); }));
  const draw = () => {
    const c = list[i];
    setText(text, c ? `${i + 1}/${list.length} · ${t("Bar {n}", { n: c.number })} · ${whyText(c.why)}` : t("{n} bars to check against the paper", { n: list.length }));
  };
  return {
    el,
    set(l, bar) {
      list = l;
      i = l.findIndex((x) => x.bar === bar);
      el.hidden = !l.length;
      draw();
    },
  };
}
