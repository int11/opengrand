// Tiny DOM helper — no framework, so the bundle stays small enough for the
// instrument's built-in Android WebView.
type Attrs = Record<string, string | number | boolean | EventListener | undefined>;
type Child = Node | string | number | null | undefined | false;

export function h<K extends keyof HTMLElementTagNameMap>(tag: K, attrs: Attrs = {}, ...children: Child[]): HTMLElementTagNameMap[K] {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    if (k.startsWith("on") && typeof v === "function") el.addEventListener(k.slice(2).toLowerCase(), v as EventListener);
    else if (k === "class") el.className = String(v);
    else if (v === true) el.setAttribute(k, "");
    else el.setAttribute(k, String(v));
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) el.append(c instanceof Node ? c : String(c));
  return el;
}

/** Draw a list of rows (told apart by `attr`) again without losing the focused button: the same one of the same row. */
export function keepFocus(list: HTMLElement, attr: string, draw: () => void): void {
  const a = document.activeElement as HTMLElement | null;
  const row = a && list.contains(a) ? a.closest(`[${attr}]`)?.getAttribute(attr) : null;
  draw();
  if (row == null || a!.isConnected) return;
  const now = [...list.querySelectorAll(`[${attr}]`)].find((r) => r.getAttribute(attr) === row);
  now?.querySelector<HTMLElement>(`[data-act="${a!.getAttribute("data-act")}"]`)?.focus({ preventScroll: true });
}

export function clear(el: Element): void {
  while (el.firstChild) el.firstChild.remove();
}

export function section(title: string, ...children: Child[]): HTMLElement {
  return h("section", { class: "card" }, h("h3", {}, title), ...children);
}
