// Tab icons (24×24 line drawings, drawn for this app — no images or glyphs taken from the original UI).
// Strokes use currentColor (styles.css `nav button .ico svg`); paths with class "f" are filled.
// Plain SVG markup: the panel's Chrome 71 parses it through innerHTML like any other element.
import type { TabId } from "../state/settings.ts";
import { h } from "./dom.ts";

const SVG: Record<TabId, string> = {
  sound: '<path d="M3 12h3l3-7 4 14 3-7h5"/>',
  music: '<path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/>',
  metronome: '<path d="M8 4h8l3 16H5zM12 14l5-8"/>',
  technician: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>',
  chords: '<path d="M7 4v16M12 4v16M17 4v16M4 9h16M4 15h16"/>',
  settings: '<circle cx="12" cy="12" r="3.2"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>',
  info: '<circle cx="12" cy="12" r="9"/><path d="M12 11v6"/><circle class="f" cx="12" cy="7.6" r="1.2"/>',
  bluetooth: '<path d="M7 7.5l10 9-5 4.5V3l5 4.5-10 9"/>',
};

/** `<span class="ico">` holding the tab's icon (aria-hidden: the label next to it names the tab). */
export function tabIcon(id: TabId): HTMLElement {
  const el = h("span", { class: "ico", "aria-hidden": "true" });
  el.innerHTML = `<svg viewBox="0 0 24 24" focusable="false">${SVG[id]}</svg>`;
  return el;
}
