// A tab whose controls are the piano's, while no piano answers: the controls are disabled (what is moved then would look
// set and be lost) and a line above them says so with the button that connects. What only looks around - categories,
// parts, favorites, the app's own settings - keeps working. Not in the panel's bundle: it is always at its piano.
import { t } from "../i18n.ts";
import { connView, type ConnState } from "../state/connection.ts";
import type { TabId } from "../state/settings.ts";
import { h } from "./dom.ts";

/** What stays usable per gated tab; a tab that is not here is not gated (Music and Information say it themselves). */
const KEEP: Partial<Record<TabId, string>> = {
  sound: ".chips,.segmented,.star",
  metronome: ":not(*)",
  technician: "summary",
  chords: "select",
  bluetooth: "button,summary",
  settings: "#app-settings,.app-own,[data-reset=favorites],[data-reset=recent],[data-reset=user],summary",
};
type Ctl = HTMLButtonElement | HTMLInputElement | HTMLSelectElement;
const CTL = "button,input,select,textarea";
const MARK = "data-offline";

export interface ConnectGate {
  /** the line above the screen; hidden when there is nothing to say */
  el: HTMLElement;
  /** the screen now shown */
  screen(id: TabId, el: HTMLElement): void;
  /** the connection changed */
  set(s: ConnState): void;
}

export function connectGate(connect: () => void): ConnectGate {
  const text = h("p", {});
  const btn = h("button", { class: "primary", "data-act": "gate-connect", onclick: connect });
  const el = h("div", { class: "connect-gate", role: "status", hidden: true }, text, btn);
  let shown: { id: TabId; el: HTMLElement } | null = null;
  let locked = true;
  let state: ConnState | null = null;

  const paint = () => {
    const keep = shown ? KEEP[shown.id] : undefined;
    // lost / failed / taken over: the notice at the top has the text and the button already
    const say = !!state && keep !== undefined && locked && !connView(state).banner;
    el.hidden = !say;
    if (!say) return;
    const idle = state!.phase === "idle";
    text.textContent = idle ? t("Connect to the piano to use these controls. You can look around without it.") : t(...connView(state!).status);
    btn.textContent = t("Connect");
    btn.hidden = !idle;
  };
  const lock = () => {
    const keep = shown ? KEEP[shown.id] : undefined;
    if (!shown || keep === undefined) return;
    for (const c of shown.el.querySelectorAll<Ctl>(CTL)) if (!c.disabled && !c.closest(keep)) {
      c.disabled = true;
      c.setAttribute(MARK, "");
    }
  };
  const unlock = () => {
    for (const c of shown?.el.querySelectorAll<Ctl>(`[${MARK}]`) ?? []) {
      c.disabled = false;
      c.removeAttribute(MARK);
    }
  };
  // lists are filled again while they are looked at, and a screen may enable a control of its own
  const Watch = globalThis.MutationObserver ?? document.defaultView!.MutationObserver; // tests: only the window has it
  const seen = new Watch(() => locked && lock());
  const watch = () => {
    seen.disconnect();
    if (shown && locked) seen.observe(shown.el, { childList: true, subtree: true, attributes: true, attributeFilter: ["disabled"] });
  };
  return {
    el,
    screen(id, node) {
      shown = { id, el: node };
      if (locked) lock();
      watch();
      paint();
    },
    set(s) {
      state = s;
      // syncing / retaking keep what was: a re-sync of a live piano must not take the control out of the finger
      const now = s.phase === "ready" || s.phase === "waking" ? false
        : s.phase === "syncing" || (s.phase === "retaking" && s.rejoin) ? locked : true;
      if (now !== locked) {
        locked = now;
        seen.disconnect();
        if (locked) lock();
        else unlock();
        watch();
      }
      paint();
    },
  };
}
