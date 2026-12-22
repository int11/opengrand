// Wide windows: the choices of a list as buttons beside the big controls, one tap each, where the room would be empty.
// The <select> stays the one that holds the value (and is what a narrow window shows; styles.css .wide-only /
// .narrow-only show one of the two), so a chip only sets it and says "change" for it. Not in the panel's bundle:
// callers sit behind `typeof __NO_SCORE__ === "undefined"`.
import { h } from "./dom.ts";

export interface Chips { el: HTMLElement; /** the select changed by itself (its value or its options) */ sync(): void }

export function chipsFor(select: HTMLSelectElement, label: string): Chips {
  const group = h("div", { class: "pick-chips", role: "group", "aria-label": label });
  const sync = () => {
    const opts = [...select.options];
    if (group.children.length !== opts.length || opts.some((o, i) => group.children[i].textContent !== o.text)) {
      group.replaceChildren(...opts.map((o, i) => h("button", { type: "button", class: "chip", onclick: () => {
        select.selectedIndex = i;
        select.dispatchEvent(new (select.ownerDocument.defaultView!.Event)("change"));
        sync();
      } }, o.text)));
    }
    opts.forEach((_, i) => {
      group.children[i].classList.toggle("on", i === select.selectedIndex);
      group.children[i].setAttribute("aria-pressed", String(i === select.selectedIndex));
    });
  };
  sync();
  return { el: h("div", { class: "pick-group wide-only" }, h("h4", {}, label), group), sync };
}
