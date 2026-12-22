// Full-screen views and the windows over them, each closed by the browser's or Android's back, by Esc and by its own
// button. Every open layer is one entry of the browser history, so back closes the top one and the page itself stays.
// history.go() is asynchronous: entries are taken back once per turn, and a layer opened meanwhile gets its entry after
// the pending step.
const KEY = "ogLayer";
interface Entry { closed(): void }
/** A view that fails while it closes is still closed, and so is what is under it. */
const end = (l: Entry): void => {
  try {
    l.closed();
  } catch (e) {
    console.error("[layer]", e);
  }
};
const stack: Entry[] = [];
let depth = -1; // layer entries behind the current history position (-1 = not read yet)
let going = false;
let listening = false;
let settling = false;

const depthOf = (s: unknown): number => {
  const v = (s as Record<string, unknown> | null)?.[KEY];
  return typeof v === "number" && v > 0 ? v : 0;
};

function push(): void {
  while (!going && depth < stack.length) {
    try {
      history.pushState({ [KEY]: depth + 1 }, "");
    } catch {
      return; // no history here: the buttons and Esc still close
    }
    depth++;
  }
}

function settle(): void {
  settling = false;
  if (going || depth <= stack.length) return;
  going = true;
  history.go(stack.length - depth);
}

function later(): void {
  if (settling) return;
  settling = true;
  setTimeout(settle, 0);
}

function onPop(e: PopStateEvent): void {
  const wasOurs = going;
  going = false;
  depth = depthOf(e.state);
  if (!wasOurs) while (stack.length > depth) end(stack.pop()!);
  push();
  if (depth > stack.length) later();
}

/** At the start of the app: a page reloaded with a view open still stands on that view's history entry, and the first
 *  back would only leave it. */
export function dropOldEntries(): void {
  if (stack.length) return;
  if (!listening) {
    listening = true;
    window.addEventListener("popstate", onPop);
  }
  depth = depthOf(window.history.state);
  if (depth) later();
}

export interface Layer {
  /** Close it (and what is above it); `closed` runs at once. */
  close(): void;
  readonly open: boolean;
  readonly top: boolean;
}

/** Open a layer; `closed` runs once, however it is closed (it may not refuse). */
export function openLayer(closed: () => void): Layer {
  if (!listening) {
    listening = true;
    window.addEventListener("popstate", onPop);
  }
  if (depth < 0) depth = depthOf(history.state);
  const me: Entry = { closed };
  stack.push(me);
  push();
  return {
    close() {
      const i = stack.indexOf(me);
      if (i < 0) return;
      for (const l of stack.splice(i).reverse()) end(l);
      later();
    },
    get open() { return stack.includes(me); },
    get top() { return stack[stack.length - 1] === me; },
  };
}

export interface Mounted extends Layer { root: HTMLElement }

/** What a view covers: the parts of the page beside the shell's notices (main.ts #notices: connection lost, standby,
 *  taken over), which stay on top of it (styles.css) with buttons that work. */
function behind(x: Element = document.body): HTMLElement[] {
  return ([...x.children] as HTMLElement[]).flatMap((c) =>
    c.id === "notices" || c.tagName === "SCRIPT" ? [] : c.querySelector("#notices") ? behind(c) : [c]);
}

/**
 * Show `root` over the whole page: outside <body>, which the tablet layout zooms (styles.css), with the page behind it
 * inert and the focus moved in and given back.
 */
export function mountView(root: HTMLElement, closed: () => void): Mounted {
  const back = document.activeElement as HTMLElement | null;
  const under = [...behind(), ...document.querySelectorAll<HTMLElement>("html > .fv")].filter((x) => !x.hasAttribute("inert"));
  for (const u of under) {
    u.setAttribute("inert", "");
    u.setAttribute("aria-hidden", "true");
  }
  // WebViews without `inert` (before Chrome 102): focus that lands outside comes back
  const keep = (e: FocusEvent) => {
    const x = e.target as Node | null;
    if (layer.top && x instanceof Element && under.some((u) => u.contains(x))) root.focus();
  };
  const onKey = (e: KeyboardEvent) => {
    // the view on top answers, for its own menu or window as well: the last layer opened closes first
    if (e.key !== "Escape" || e.defaultPrevented || !layer.open || [...document.querySelectorAll("html > .fv")].pop() !== root) return;
    e.preventDefault();
    e.stopPropagation();
    stackTop()?.();
  };
  const layer = openLayer(() => {
    document.removeEventListener("focusin", keep);
    document.removeEventListener("keydown", onKey);
    ro?.disconnect();
    try {
      closed();
    } finally {
      root.remove();
      for (const u of under) {
        u.removeAttribute("inert");
        u.removeAttribute("aria-hidden");
      }
      if (back && back.isConnected && typeof back.focus === "function") back.focus({ preventScroll: true });
    }
  });
  const stackTop = () => {
    const top = stack[stack.length - 1];
    return top ? () => { stack.pop(); end(top); later(); } : null;
  };
  root.classList.add("fv");
  root.tabIndex = -1;
  document.documentElement.append(root);
  // a notice (or two) at the top: the view begins under it, so its own top bar stays in reach
  const notices = document.getElementById("notices");
  const place = () => { root.style.top = notices?.offsetHeight ? `${Math.round(notices.getBoundingClientRect().bottom)}px` : ""; };
  const ro = notices && typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
  if (notices) ro?.observe(notices);
  document.addEventListener("focusin", keep);
  document.addEventListener("keydown", onKey); // not the view's own: the focus may be on a notice over it
  root.focus({ preventScroll: true });
  return { root, close: () => layer.close(), get open() { return layer.open; }, get top() { return layer.top; } };
}
