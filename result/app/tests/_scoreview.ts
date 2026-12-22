// Shared set-up for the full-screen score and recording views (src/ui/scoreview): a stand-in engine, a fake piano, and
// short helpers. Not a test file itself.
import { pianoPair, tick } from "./_dom.ts";
import { staffSmf } from "./fixtures/smf2.ts";

const g = globalThis as unknown as Record<string, unknown>;
g.history ??= window.history; // the views' back button
g.Element ??= (window as unknown as { Element: unknown }).Element;

const { ParamStore } = await import("../src/state/store.ts");
const { createContext } = await import("../src/ui/context.ts");
const { createFullViews } = await import("../src/ui/scoreview/index.ts");
const { _setEngineLoaderForTests } = await import("../src/score/load.ts");
const { toHex, encodeFrame, decodeFrame } = await import("../src/protocol/sysex.ts");
export type Engine = import("../src/score/load.ts").ScoreEngine;
export type Opts = import("../src/score/load.ts").LayoutOptions;
/** DOM events come from jsdom's window (_dom.ts keeps Event / CustomEvent Node's for app-level targets). */
export const W = window as unknown as { Event: typeof Event; MouseEvent: typeof MouseEvent; KeyboardEvent: typeof KeyboardEvent };

const staff = (id = "") => `<g class="staff">${id ? `<g id="${id}" class="note"/>` : ""}</g>`;
export const SVG = '<svg><g class="system">'
  + `<g id="m1" class="measure">${staff("n1")}${staff("n2")}</g>`
  + `<g id="m2" class="measure">${staff("n3")}${staff()}</g>`
  + `<g id="m3" class="measure">${staff("n4")}${staff()}</g></g></svg>`;
/** 2/4 at 120 bpm: bars at 0 / 1000 / 2000 ms. Right hand: a note every 100 ms from C5; left hand: C3 at 0. */
const RH = Array.from({ length: 30 }, (_, i) => 72 + (i % 12));

export interface Log { load: Opts[]; layout: Opts[]; xml: string[] }
export function fakeEngine(log: Log): Engine {
  return {
    load(xml, o) {
      log.load.push({ ...o });
      log.xml.push(xml);
      const tr = o.transpose ?? 0;
      return {
        pages: [SVG],
        timemap: [
          { tstamp: 0, qstamp: 0, measureOn: "m1", on: ["n1", "n2"], tempo: 120 },
          { tstamp: 1000, qstamp: 2, measureOn: "m2", on: ["n3"], off: ["n1", "n2"] },
          { tstamp: 2000, qstamp: 4, measureOn: "m3", on: ["n4"], off: ["n3"] },
          { tstamp: 3000, qstamp: 6, off: ["n4"] },
        ],
        midi: staffSmf([RH.map((k) => k + tr), [48 + tr]]),
      };
    },
    layout(o) {
      log.layout.push({ ...o });
      return o.pageHeight ? [SVG, '<svg id="p2"></svg>', '<svg id="p3"></svg>'] : [SVG];
    },
  };
}

export const xmlOf = (title = "Two staves", numbers = ["1", "2", "3"]) => '<score-partwise version="4.0"><work><work-title>' + title + '</work-title></work><part id="P1">'
  + numbers.map((n, i) => `<measure number="${n}">${i ? "" : "<attributes><time><beats>2</beats><beat-type>4</beat-type></time></attributes>"}</measure>`).join("") + "</part></score-partwise>";

/** The app's page as the shell builds it, a fake piano on the other side of the link, the views in ctx.views. `echo`: the
 *  app's channel-10 notes come back from the piano as a MIDI thru would send them. `o` may change later: `other` takes
 *  the session's place. */
export async function setup(o: { engine?: Engine; offline?: boolean; echo?: boolean; other?: unknown } = {}) {
  const p = await pianoPair();
  p.piano.onMessage((m) => {
    p.sent.push(toHex(m));
    const f = decodeFrame(m);
    if (f && f.fn === 0x10) p.piano.send(encodeFrame({ dev: 0, fn: 0x07, group: 4, machine: 0x1e, body: f.body.slice(0, 3) }));
    if (o.echo && !f && (m[0] & 0x0f) === 9) p.piano.send(m);
  });
  const store = new ParamStore();
  store.attach(p.session);
  const ctx = createContext(store, { session: () => (o.offline ? null : (o.other as typeof p.session | undefined) ?? p.session) });
  p.session.onMidi((m) => ctx.midi.dispatchEvent(new CustomEvent("midi", { detail: m }))); // as main.ts
  const log: Log = { load: [], layout: [], xml: [] };
  _setEngineLoaderForTests(async () => o.engine ?? fakeEngine(log));
  document.body.innerHTML = '<div id="app"><header><div id="notices"><button id="wake">Wake</button></div></header><main><button id="opener">Open</button></main></div>';
  const views = (ctx.views = createFullViews(ctx));
  const q = <T extends Element = HTMLElement>(s: string) => top().querySelector<T>(s)! as T;
  const act = (a: string) => q<HTMLButtonElement>(`[data-act="${a}"]`).click();
  const notes = (from = 0) => p.sent.slice(from).filter((m) => /^(8|9|B)[0-9A-F] /.test(m));
  const tap = (id: string) => q(`#${id} .staff`).dispatchEvent(new W.MouseEvent("click", { bubbles: true }));
  const open = async (xml = xmlOf()) => {
    views.openScore({ kind: "file", name: "x.musicxml", data: new TextEncoder().encode(xml) });
    await tick(30);
  };
  return { ...p, ctx, log, views, q, act, notes, tap, open };
}

/** The drawn bar that is marked. jsdom has no layout: every box is empty, the element that carries the mark is there. */
export const marked = () => top().querySelector<HTMLElement>(".fv-mark")?.dataset.id;
/** The cells of the timeline inside the repeat; all of them without one. */
export const inLoop = () => [...top().querySelectorAll(".fv-cells > *")].flatMap((c, i) => (c.classList.contains("out") ? [] : [i]));

/** The view on top. */
export function top(): HTMLElement {
  const l = document.querySelectorAll<HTMLElement>("html > .fv");
  if (!l.length) throw new Error("no full view is open");
  return l[l.length - 1];
}
export const views = () => document.querySelectorAll("html > .fv").length;
export function pick(root: ParentNode, name: string, value: string): void {
  const i = root.querySelector<HTMLInputElement>(`input[name="${name}"][value="${value}"]`)!;
  i.checked = true;
  i.dispatchEvent(new W.Event("change", { bubbles: true }));
}
export async function closeAll(): Promise<void> {
  for (let i = 0; i < 5 && views(); i++) {
    document.dispatchEvent(new W.KeyboardEvent("keydown", { key: "Escape", bubbles: true, cancelable: true }));
    await tick(15);
  }
  await tick(15);
  document.querySelectorAll(".fv-toast").forEach((x) => x.remove());
  document.body.replaceChildren();
  _setEngineLoaderForTests(null);
}
