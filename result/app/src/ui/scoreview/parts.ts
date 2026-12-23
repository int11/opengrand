// Small parts of the full views: icons, buttons, switches, steppers, the message line, the screen wake lock.
import { t } from "../../i18n.ts";
import type { AppContext } from "../context.ts";
import { h } from "../dom.ts";

const PATHS = {
  back: '<path d="M15 5l-7 7 7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
  star: '<path d="M12 3.6l2.6 5.3 5.8.8-4.2 4.1 1 5.8-5.2-2.7-5.2 2.7 1-5.8-4.2-4.1 5.8-.8z"/>',
  share: '<path d="M12 15V4M8 7.5L12 3.5l4 4M5 13v6h14v-6"/>',
  play: '<path d="M8 5.2v13.6L19 12z" fill="currentColor"/>',
  pause: '<path d="M8.5 5.5v13M15.5 5.5v13" stroke-width="3.4"/>',
  prev: '<path d="M15.5 6l-7 6 7 6"/>',
  next: '<path d="M8.5 6l7 6-7 6"/>',
  first: '<path d="M18 6l-7.5 6L18 18zM6.5 6v12"/>',
  repeat: '<path d="M4 11V9a3 3 0 0 1 3-3h11M15 3l3 3-3 3M20 13v2a3 3 0 0 1-3 3H6M9 21l-3-3 3-3"/>',
  tune: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  hands: '<path d="M7 20c-2-1.5-3-4-3-6V8.5a1.2 1.2 0 0 1 2.4 0V12M6.4 11V5.5a1.2 1.2 0 0 1 2.4 0V11M8.8 11V6.5a1.2 1.2 0 0 1 2.4 0V20M17 20c2-1.5 3-4 3-6V8.5a1.2 1.2 0 0 0-2.4 0V12M17.6 11V5.5a1.2 1.2 0 0 0-2.4 0V11M15.2 11V6.5a1.2 1.2 0 0 0-2.4 0V20"/>',
  minus: '<path d="M6 12h12"/>',
  plus: '<path d="M6 12h12M12 6v12"/>',
  pencil: '<path d="M4 20l1-4.5L16.5 4l3.5 3.5L8.5 19zM14 6.5l3.5 3.5"/>',
  undo: '<path d="M8 5L4 9l4 4M4 9h10a6 6 0 0 1 0 12H9"/>',
  redo: '<path d="M16 5l4 4-4 4M20 9H10a6 6 0 0 0 0 12h5"/>',
  bin: '<path d="M4 7h16M9 7V4h6v3M6.5 7l1 13h9l1-13M10 11v5.5M14 11v5.5"/>',
  up: '<path d="M12 19V6M6.5 11.5L12 6l5.5 5.5"/>',
  down: '<path d="M12 5v13M6.5 12.5L12 18l5.5-5.5"/>',
  up8: '<path d="M6.5 12L12 6.5l5.5 5.5M6.5 18.5L12 13l5.5 5.5"/>',
  down8: '<path d="M6.5 5.5L12 11l5.5-5.5M6.5 12l5.5 5.5 5.5-5.5"/>',
  dot: '<ellipse cx="8.5" cy="17" rx="3.6" ry="2.7" transform="rotate(-20 8.5 17)" fill="currentColor"/><path d="M12 16V4"/><circle cx="17.5" cy="17.5" r="1.6" fill="currentColor" stroke="none"/>',
} as const;
export type IconName = keyof typeof PATHS;

export function fvIcon(name: IconName): HTMLElement {
  const s = h("span", { class: "fv-ico", "aria-hidden": "true" });
  s.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" focusable="false">${PATHS[name]}</svg>`;
  return s;
}

type Attrs = Parameters<typeof h>[1];

/** A button with only an icon; `label` is its name. */
export function iconBtn(name: IconName, label: string, act: string, onclick: (e: Event) => void, attrs: Attrs = {}): HTMLButtonElement {
  return h("button", { type: "button", class: "fv-ib", "data-act": act, "aria-label": label, title: label, onclick, ...attrs }, fvIcon(name));
}

/** Another icon in a button made by iconBtn (only when it changes). */
export function setIcon(b: HTMLElement, name: IconName, label: string): void {
  if (b.dataset.icon === name && b.getAttribute("aria-label") === label) return;
  b.dataset.icon = name;
  b.setAttribute("aria-label", label);
  b.title = label;
  b.replaceChildren(fvIcon(name));
}

/** Text only when it changed (the views write their readouts many times a second). */
export function setText(el: HTMLElement, s: string): void {
  if (el.textContent !== s) el.textContent = s;
}

export interface Switch { row: HTMLElement; input: HTMLInputElement }
export function switchRow(label: string, act: string, on: boolean, change: (on: boolean) => void): Switch {
  const input = h("input", { type: "checkbox", role: "switch", "data-act": act, checked: on, onchange: () => change(input.checked) }) as HTMLInputElement;
  input.checked = on;
  return { row: h("label", { class: "fv-row" }, h("span", { class: "fv-rl" }, label), input), input };
}

export interface Seg<T extends string> { el: HTMLElement; set(v: T): void }
/** One of a few choices: a radio group drawn as joined buttons. */
export function segmented<T extends string>(label: string, name: string, options: readonly (readonly [T, string])[], value: T, pick: (v: T) => void): Seg<T> {
  const inputs = options.map(([v]) => {
    const i = h("input", { type: "radio", name, value: v, onchange: () => { if (i.checked) pick(v); } }) as HTMLInputElement;
    i.checked = v === value;
    return i;
  });
  const el = h("div", { class: "fv-seg", role: "radiogroup", "aria-label": label },
    ...options.map(([v, text], k) => h("label", { "data-v": v }, inputs[k], h("span", {}, text))));
  return { el, set: (v) => inputs.forEach((i) => { i.checked = i.value === v; }) };
}

export interface Stepper { el: HTMLElement; out: HTMLElement; down: HTMLButtonElement; up: HTMLButtonElement }
export function stepper(names: { down: string; up: string }, act: string, step: (d: -1 | 1) => void): Stepper {
  const out = h("output", { class: "fv-num", "aria-live": "polite", "data-out": act });
  const down = iconBtn("minus", names.down, `${act}-down`, () => step(-1));
  const up = iconBtn("plus", names.up, `${act}-up`, () => step(1));
  return { el: h("div", { class: "fv-step" }, down, out, up), out, down, up };
}

export function row(label: string, ...kids: (Node | false | null)[]): HTMLElement {
  return h("div", { class: "fv-row" }, h("span", { class: "fv-rl" }, label), ...kids);
}

/** A short message over the page; it outlives the view that said it. `act`: a button in it that does something about it. */
export function toast(text: string, ms = 3500, act?: { label: string; run(): void }): HTMLElement | null {
  document.querySelectorAll("html > .fv-toast").forEach((x) => x.remove());
  if (!text) return null;
  const el = h("div", { class: "fv-toast", role: "status" }, text,
    act && h("button", { type: "button", "data-act": "toast-act", onclick: () => { el.remove(); act.run(); } }, act.label));
  document.documentElement.append(el);
  setTimeout(() => el.remove(), ms);
  return el;
}

/** Take this message away at the user's next tap elsewhere: it is about what he did before, and may cover what that opens. */
export function untilNext(el: HTMLElement | null): void {
  if (!el) return;
  const tap = (e: Event) => {
    if (el.isConnected && el.contains(e.target as Node)) return;
    el.remove();
    window.removeEventListener("click", tap, true);
  };
  window.addEventListener("click", tap, true);
}

/** While the piano's own recorder records (or waits to), nothing starts here: what this app plays would go into that
 *  recording. Says so until it ends, with a button that ends it. true = refused. */
export function pianoRecords(ctx: AppContext): boolean {
  const r = ctx.pianoRec?.();
  if (!r) return false;
  const el = toast(t("Not now: the piano is recording. Stop the recording first."), 8000, { label: t("Stop recording"), run: () => r.stop() });
  const timer = setInterval(() => {
    if (!ctx.pianoRec?.()) el?.remove();
    if (!el?.isConnected) clearInterval(timer);
  }, 200);
  return true;
}

export const reducedMotion = (): boolean => {
  try {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  } catch {
    return false;
  }
};

interface Sentinel { released?: boolean; release(): Promise<void> }
export interface KeepAwake { set(on: boolean): void; dispose(): void }
/** Keep the screen on while wanted. The browser drops the lock when the page is hidden: it is asked for again. */
export function keepAwake(): KeepAwake {
  let want = false;
  let lock: Sentinel | null = null;
  let asking = false;
  const api = () => (navigator as unknown as { wakeLock?: { request(k: "screen"): Promise<Sentinel> } }).wakeLock;
  const sync = async () => {
    if (want && !document.hidden && (!lock || lock.released) && !asking) {
      const w = api();
      if (!w) return;
      asking = true;
      try {
        lock = await w.request("screen");
      } catch {
        lock = null; // battery saver, no permission: the screen's own timeout stays
      }
      asking = false;
    }
    if (!want && lock) {
      const l = lock;
      lock = null;
      void l.release().catch(() => {});
    }
  };
  const vis = () => void sync();
  document.addEventListener("visibilitychange", vis);
  return {
    set(on) {
      if (want === on) return;
      want = on;
      void sync();
    },
    dispose() {
      want = false;
      void sync();
      document.removeEventListener("visibilitychange", vis);
    },
  };
}

/** "G major" (score/key.ts keyName) in the UI language. */
export function keyLabel(name: string): string {
  const [tonic = "C", mode] = name.split(" ");
  return mode === "minor" ? t("{tonic} minor", { tonic }) : t("{tonic} major", { tonic });
}
