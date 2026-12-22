// One row of a thing of the user's own kept on this device - a recording (ui/musicrecs.ts), an imported score
// (ui/musicimported.ts): tap to open, and a menu under it with rename, delete and what the list adds.
import { t } from "../i18n.ts";
import { confirmTap } from "./confirm2.ts";
import { h } from "./dom.ts";
import { iconButton } from "./screens/songctl.ts";

export interface KeptRow {
  id: string;
  title: string;
  sub: string;
  picture: HTMLElement;
  /** the data-act of the row's button and of its menu */
  acts: [open: string, more: string];
  open(): void;
  rename(to: string): void;
  /** the question before deleting */
  ask: string;
  remove(): void;
  /** more buttons, between rename and delete */
  extra?: HTMLElement[];
}

/** Makes the rows of one list; `attr` holds the id. One menu is open at a time; it stays open, with the name
 *  being typed, when the list is redrawn. */
export function keptRows(list: HTMLElement, attr: string): (r: KeptRow) => HTMLElement {
  let openId = "";
  let typing: { id: string; el: HTMLInputElement } | null = null; // a new name being typed
  return (r) => {
    // the name is typed in the row: the desktop app (Electron) has no window.prompt
    const name = h("input", { type: "text", value: r.title, maxlength: 120, "aria-label": t("Name") }) as HTMLInputElement;
    const naming = h("form", { class: "mu-naming", hidden: true, onsubmit: (e: Event) => {
      e.preventDefault();
      const to = name.value.trim();
      naming.hidden = true;
      typing = null;
      if (to && to !== r.title) r.rename(to);
    } }, name, h("button", { type: "submit", "data-act": "rename-save" }, t("Save")));
    if (typing?.id === r.id) {
      const old = typing.el;
      naming.hidden = false;
      name.value = old.value;
      if (document.activeElement === old) {
        const at = [old.selectionStart, old.selectionEnd] as const;
        queueMicrotask(() => { // in the page by then
          if (!name.isConnected) return;
          name.focus({ preventScroll: true });
          name.setSelectionRange(...at);
        });
      }
      typing.el = name;
    }
    const acts = h("div", { class: "row-acts", hidden: openId !== r.id }, naming,
      h("button", { type: "button", "data-act": "rename", onclick: () => {
        naming.hidden = !naming.hidden;
        typing = naming.hidden ? null : { id: r.id, el: name };
        if (typing) { name.focus(); name.select(); }
      } }, t("Rename")),
      ...(r.extra ?? []),
      h("button", { type: "button", class: "danger", "data-act": "delete", onclick: (e: Event) => confirmTap(e.currentTarget, r.ask, () => r.remove()) }, t("Delete")));
    const more = iconButton("more", t("More"), { class: "row-more", "data-act": r.acts[1], "aria-expanded": String(openId === r.id), onclick: () => {
      const to = openId === r.id ? "" : r.id;
      openId = to;
      for (const x of Array.from(list.children) as HTMLElement[]) {
        const on = x.getAttribute(attr) === to;
        x.querySelector<HTMLElement>(".row-acts")!.hidden = !on;
        x.querySelector(".row-more")!.setAttribute("aria-expanded", String(on));
      }
    } });
    return h("div", { class: "mu-row", [attr]: r.id, "data-bare": r.picture.dataset.none },
      h("button", { type: "button", class: "mu-open", "data-act": r.acts[0], onclick: () => r.open() },
        r.picture,
        h("span", { class: "mu-txt" }, h("span", { class: "mu-name" }, r.title), h("span", { class: "mu-sub" }, r.sub))),
      more, acts);
  };
}
