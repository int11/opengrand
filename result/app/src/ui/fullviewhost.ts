// The shell's side of the full views (ui/fullviews.ts). A view is an element with the class `fv` (ui/scoreview) or
// `fullview`, a child of <html>, <body> or #app, there (and not [hidden]) while it is open. While one is open the tabs
// behind it cannot be used (inert) and body.fullview-open keeps the shell's notices (connection lost, standby) on top
// of it (styles.css: z-index 250, so a view stays below that).

/** Follow the full views in `doc`; `behind` = the parts of the shell they cover. Returns the stop function. */
export function fullViewHost(behind: HTMLElement[], doc: Document = document): () => void {
  const hosts = () => [doc.documentElement, doc.body, doc.getElementById("app")].filter((x): x is HTMLElement => !!x);
  const Observer = doc.defaultView?.MutationObserver;
  let open = false;
  let back: HTMLElement | null = null;
  const views = () => hosts().flatMap((x) => [...x.children]).filter((x) => x.classList.contains("fv") || x.classList.contains("fullview")) as HTMLElement[];
  const update = () => {
    const now = views().some((v) => !v.hidden);
    if (now === open) return;
    open = now;
    if (open) {
      const at = doc.activeElement as HTMLElement | null;
      if (at && behind.some((b) => b.contains(at))) back = at;
    }
    doc.body.classList.toggle("fullview-open", open);
    for (const b of behind) b.toggleAttribute("inert", open);
    // focus goes back to what opened the view, unless the closing view already put it somewhere
    if (!open) {
      if (back?.isConnected && (!doc.activeElement || doc.activeElement === doc.body)) back.focus();
      back = null;
    }
  };
  // two observers: one node takes one set of options per observer
  const added = Observer ? new Observer(update) : null;
  for (const x of hosts()) added?.observe(x, { childList: true });
  // a view that stays in the page and only toggles [hidden]
  const toggled = Observer ? new Observer(update) : null;
  toggled?.observe(doc.documentElement, { attributes: true, attributeFilter: ["hidden"], subtree: true });
  update();
  return () => { added?.disconnect(); toggled?.disconnect(); };
}
