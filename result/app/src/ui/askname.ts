// A name typed in the page: the desktop app has no window.prompt. ui/screens/sound.ts.
import { t } from "../i18n.ts";
import { h } from "./dom.ts";

/** Ask for a name (`def` is filled in and selected); `save` gets what was typed, and nothing happens on Cancel. */
export function askName(title: string, def: string, save: (name: string) => void): void {
  const input = h("input", { type: "text", "aria-labelledby": "ask-name", maxlength: "60", autocomplete: "off" }) as HTMLInputElement;
  input.value = def;
  const done = () => {
    if (typeof dlg.close === "function" && dlg.open) dlg.close();
    dlg.remove();
  };
  const dlg = h("dialog", { class: "sheet" },
    h("h3", { id: "ask-name" }, title),
    h("form", { class: "mu-naming", onsubmit: (e: Event) => {
      e.preventDefault();
      const name = input.value.trim();
      if (!name) return input.focus();
      done();
      save(name);
    } }, input, h("button", { type: "submit", class: "primary", "data-act": "name-save" }, t("Save"))),
    h("button", { type: "button", "data-act": "name-cancel", onclick: done }, t("Cancel"))) as HTMLDialogElement;
  dlg.addEventListener("close", done);
  document.body.append(dlg);
  if (typeof dlg.showModal === "function") dlg.showModal();
  else dlg.setAttribute("open", "");
  input.select();
  input.focus();
}
