// The practice settings: a window at the lower right on a wide screen, a sheet from the bottom on a phone (score.css).
// It changes nothing itself: the score view gives the values and takes the changes.
import { t } from "../../i18n.ts";
import type { PageTurnMode } from "../../score/pageturn.ts";
import { RATE_MAX, RATE_MIN } from "../../score/player.ts";
import { h } from "../dom.ts";
import { openLayer, type Layer } from "./layers.ts";
import { iconBtn, row, segmented, setText, stepper, switchRow, type Seg } from "./parts.ts";
import { ZOOM_MAX, ZOOM_MIN, type Layout, type ViewPrefs } from "./prefs.ts";

export type Hand = "left" | "both" | "right";

export interface PracticeState {
  /** quarter notes a minute at the current speed; 0 = not known */
  bpm: number;
  /** the note the tempo is counted in, in quarters */
  unit: number;
  /** what the number rests on: the score's mark, an estimate, or nothing (the usual 120) */
  from: "mark" | "estimate" | "none";
  rate: number;
  transpose: number;
  mute: readonly number[];
  staves: number;
  view: ViewPrefs;
  /** two pages fit on this screen */
  spreadFits: boolean;
}

export interface PracticeDeps {
  state(): PracticeState;
  rate(v: number): void;
  mute(list: number[]): void;
  metronome(on: boolean): void;
  countIn(on: boolean): void;
  transpose(v: number): void;
  pageTurn(m: PageTurnMode): void;
  zoom(v: number): void;
  layout(l: Layout): void;
  toggled(open: boolean): void;
}

export interface Practice {
  /** the scrim and the window */
  el: HTMLElement;
  readonly open: boolean;
  toggle(on?: boolean): void;
  sync(): void;
}

export const handOf = (mute: readonly number[]): Hand => (mute.length !== 1 ? "both" : mute[0] === 0 ? "left" : "right");
export const muteFor = (hand: Hand): number[] => (hand === "both" ? [] : hand === "right" ? [1] : [0]);
export const handName = (x: Hand): string => (x === "both" ? t("Both hands") : x === "left" ? t("Left hand") : t("Right hand"));

type Speed = Pick<PracticeState, "bpm" | "rate" | "unit" | "from">;
/** The notes a tempo is counted in: a half note is in few fonts, so it is drawn (.fv-half). */
const UNIT: Record<number, [sign: string, dot: boolean, name: string]> = {
  0.25: ["♬", false, "Sixteenth note"], 0.5: ["♪", false, "Eighth note"], 0.75: ["♪", true, "Dotted eighth note"], 1: ["♩", false, "Quarter note"],
  1.5: ["♩", true, "Dotted quarter note"], 2: ["", false, "Half note"], 3: ["", true, "Dotted half note"],
};
const unitOf = (s: Speed) => (UNIT[s.unit] ? s.unit : 1);
const beats = (s: Speed) => `${s.from === "mark" ? "" : "≈ "}${Math.round(s.bpm / unitOf(s))}`;

/** The speed in words, for a screen reader: "Dotted quarter note = 60". */
export function speedName(s: Speed): string {
  return s.bpm ? `${t(UNIT[unitOf(s)][2])} ${s.from === "mark" ? "=" : "≈"} ${Math.round(s.bpm / unitOf(s))}` : `${Math.round(s.rate * 100)}%`;
}

/** The speed in `el`: "♩. 60", "♩ ≈ 72" where the number is not the score's own, "80%" where there is none. */
export function drawSpeed(el: HTMLElement, s: Speed, more = ""): void {
  const name = speedName(s) + more;
  if (el.dataset.speed === name) return;
  el.dataset.speed = name;
  if (!s.bpm) return void (el.textContent = name);
  const [sign, dot] = UNIT[unitOf(s)];
  el.replaceChildren(sign ? sign : h("span", { class: "fv-half", "aria-hidden": "true" }), `${dot ? "." : ""} ${beats(s)}${more}`);
}

export function practice(d: PracticeDeps): Practice {
  let layer: Layer | null = null;
  const s0 = d.state();
  const STEP = 0.05;
  const fixRate = (v: number) => Math.max(RATE_MIN, Math.min(RATE_MAX, Math.round(v * 100) / 100));

  const tempo = stepper({ down: t("Slower"), up: t("Faster") }, "tempo", (k) => d.rate(fixRate(d.state().rate + k * STEP)));
  const slide = h("input", { type: "range", min: String(RATE_MIN * 100), max: String(RATE_MAX * 100), step: "5", "aria-label": t("Tempo"), "data-act": "tempo-slide",
    oninput: () => d.rate(fixRate(Number(slide.value) / 100)) }) as HTMLInputElement;
  const reset = h("button", { type: "button", class: "fv-link", "data-act": "tempo-reset", onclick: () => d.rate(1) }, t("Original tempo"));

  const basis = h("p", { class: "fv-basis" });

  const hands: Seg<Hand> = segmented(t("Hands"), "fv-hands", [["left", t("Left hand")], ["both", t("Both hands")], ["right", t("Right hand")]], handOf(s0.mute), (v) => d.mute(muteFor(v)));
  const handBox = h("div", { class: "fv-hands" });
  let staffBtns: HTMLElement[] = [];
  let builtFor = -1;
  const buildHands = (n: number) => {
    if (n === builtFor) return;
    builtFor = n;
    staffBtns = n > 2 ? Array.from({ length: n }, (_, i) => h("button", { type: "button", class: "fv-chip", "data-staff": String(i), onclick: () => {
      const m = d.state().mute;
      d.mute(m.includes(i) ? m.filter((x) => x !== i) : [...m, i].sort((a, b) => a - b));
    } }, t("Staff {n}", { n: i + 1 }))) : [];
    handBox.replaceChildren(...(n > 2 ? staffBtns : [hands.el]));
  };
  const handRow = row(t("Hands"), handBox);

  const metro = switchRow(t("Metronome"), "metronome", s0.view.metronome, (on) => d.metronome(on));
  const count = switchRow(t("Count-in"), "countin", s0.view.countIn, (on) => d.countIn(on));
  const trans = stepper({ down: t("Down a semitone"), up: t("Up a semitone") }, "transpose", (k) => d.transpose(d.state().transpose + k));
  const pedal = h("select", { "data-act": "pageturn", "aria-label": t("Pedal page turn"), onchange: () => d.pageTurn(pedal.value as PageTurnMode) },
    h("option", { value: "off" }, t("Off")),
    h("option", { value: "sostenuto" }, t("Middle pedal: once next, twice back")),
    h("option", { value: "soft" }, t("Middle pedal next, left pedal back"))) as HTMLSelectElement;
  const size = stepper({ down: t("Smaller"), up: t("Larger") }, "zoom", (k) => d.zoom(k > 0 ? d.state().view.zoom * 1.15 : d.state().view.zoom / 1.15));
  const lay: Seg<Layout> = segmented<Layout>(t("Layout"), "fv-layout", [["scroll", t("Continuous")], ["pages", t("One page")], ["spread", t("Two pages")]], s0.view.layout, (v) => d.layout(v));

  const head = h("div", { class: "fv-ph" }, h("h2", { id: "fv-prac-h" }, t("Practice settings")), iconBtn("close", t("Close"), "practice-close", () => p.toggle(false)));
  const win = h("section", { class: "fv-prac", role: "dialog", "aria-labelledby": "fv-prac-h", tabindex: "-1" },
    head,
    h("div", { class: "fv-row tall" }, h("span", { class: "fv-rl" }, t("Tempo"), reset), tempo.el, h("div", { class: "slider fv-slide" }, slide), basis),
    handRow,
    metro.row,
    count.row,
    row(t("Transpose"), trans.el),
    row(t("Pedal page turn"), pedal),
    row(t("Note size"), size.el),
    row(t("Layout"), lay.el));
  const scrim = h("div", { class: "fv-scrim", onclick: () => p.toggle(false) });
  const el = h("div", { class: "fv-pracbox", hidden: true }, scrim, win);

  const p: Practice = {
    el,
    get open() { return !!layer; },
    toggle(on = !layer) {
      if (on === !!layer) return;
      if (!on) return layer!.close();
      const back = document.activeElement as HTMLElement | null;
      p.sync();
      el.hidden = false;
      layer = openLayer(() => {
        layer = null;
        el.hidden = true;
        d.toggled(false);
        if (win.contains(document.activeElement) || document.activeElement === document.body || !document.activeElement) back?.focus?.({ preventScroll: true });
      });
      win.focus({ preventScroll: true });
      d.toggled(true);
    },
    sync() {
      const s = d.state();
      drawSpeed(tempo.out, s, s.bpm ? ` · ${Math.round(s.rate * 100)}%` : "");
      basis.hidden = s.from === "mark" || !s.bpm;
      setText(basis, s.from === "none" ? t("The score has no tempo mark: it plays at the usual ♩ = 120.") : t("The score has no tempo mark: this is an estimate."));
      tempo.down.disabled = s.rate <= RATE_MIN;
      tempo.up.disabled = s.rate >= RATE_MAX;
      slide.value = String(Math.round(s.rate * 100));
      slide.setAttribute("aria-valuetext", tempo.out.dataset.speed ?? "");
      reset.hidden = s.rate === 1;
      handRow.hidden = s.staves < 2;
      buildHands(s.staves);
      hands.set(handOf(s.mute));
      staffBtns.forEach((b, i) => b.setAttribute("aria-pressed", String(!s.mute.includes(i))));
      metro.input.checked = s.view.metronome;
      count.input.checked = s.view.countIn;
      setText(trans.out, s.transpose > 0 ? `+${s.transpose}` : String(s.transpose));
      trans.down.disabled = s.transpose <= -12;
      trans.up.disabled = s.transpose >= 12;
      pedal.value = s.view.pageTurn;
      setText(size.out, `${Math.round(s.view.zoom * 100)}%`);
      size.down.disabled = s.view.zoom <= ZOOM_MIN;
      size.up.disabled = s.view.zoom >= ZOOM_MAX;
      lay.set(s.view.layout === "spread" && !s.spreadFits ? "pages" : s.view.layout);
      lay.el.querySelector<HTMLElement>("[data-v=spread]")!.hidden = !s.spreadFits;
    },
  };
  return p;
}
