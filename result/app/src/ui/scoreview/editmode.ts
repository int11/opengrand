// 「Correct the score」 in the score view: tap the notes that are wrong, then say what is wrong with them. The corrections
// are made on the score's text (score/edit.ts); the view draws it again (view.ts), and every step is kept at once
// (edited.ts), so there is nothing to save and nothing to lose. Not a notation program.
import { t } from "../../i18n.ts";
import {
  type EditScore, type Outcome, type Stretch, type Why, addNote, editXml, hasHands, nextNote, noteInfo, notesIn, openEdit, removeNotes, savedXml, shiftNotes, staffPitch, stretchNotes, toHand,
} from "../../score/edit.ts";
import { h } from "../dom.ts";
import { type Keeper, keeper } from "./edited.ts";
import { type Layer, openLayer } from "./layers.ts";
import { type IconName, fvIcon, iconBtn, setIcon, setText, toast } from "./parts.ts";
import type { Sheet } from "./sheet.ts";
import type { ScoreDoc } from "./view.ts";

export interface EditHost {
  pic: Sheet;
  /** the names of these drawn bars, in order */
  bars(l: readonly number[]): string;
  /** draw this text (each note with its id); `ids` are marked with it */
  draw(xml: string): void;
  /** the bars stay clear of drawn bar `i` */
  reveal(i: number): void;
  /** sound these keys for a moment */
  hear(keys: readonly number[]): void;
  pause(): void;
  play(): void;
  /** the score has another text now, or an entry of its own */
  changed(): void;
  /** its entry holds another score now: show that one */
  reload(): void;
  /** on or off */
  toggled(on: boolean): void;
}
export interface EditMode {
  el: HTMLElement;
  readonly on: boolean;
  /** the drawn bar worked on last (-1: none yet) */
  readonly bar: number;
  start(doc: ScoreDoc): void;
  stop(): void;
  /** nothing is selected any more */
  clear(): void;
  tap(x: number, y: number, target: EventTarget | null): void;
  /** true: the key was for this */
  key(e: KeyboardEvent): boolean;
  /** what draw() asked for is on the screen */
  drawn(): void;
  /** it could not be drawn */
  failed(): void;
  playing(on: boolean): void;
}

const STEPS = 100;
interface Step { score: EditScore; ids: readonly string[] }

export function editMode(o: EditHost): EditMode {
  let layer: Layer | null = null;
  let doc: ScoreDoc | null = null;
  let kept: Keeper | null = null;
  let score: EditScore | null = null;
  let first: EditScore | null = null; // the original
  let picked = new Set<string>();
  let more = false; // the next tap adds to what is selected
  let adding = false;
  let bar = -1;
  let past: Step[] = [], later: Step[] = [];

  const text = h("span", { class: "fv-edittext", role: "status" });
  const undoBtn = iconBtn("undo", t("Undo"), "undo", () => back(past, later));
  const redoBtn = iconBtn("redo", t("Redo"), "redo", () => back(later, past));
  const playBtn = iconBtn("play", t("Play"), "edit-play", () => o.play());
  const pill = (act: string, label: string, run: () => void) => h("button", { type: "button", class: "fv-pill", "data-act": act, onclick: run }, label);
  const clear = pill("edit-clear", t("Deselect"), () => pick([]));
  const hands = [pill("hand-right", t("Right hand"), () => apply((s) => toHand(s, picked, 0))), pill("hand-left", t("Left hand"), () => apply((s) => toHand(s, picked, 1)))];
  const whole = pill("whole-bars", t("Whole bars"), () => wholeBars());
  const revert = pill("revert", t("Back to the original"), () => {
    if (!score || !first) return;
    step({ score: first, ids: [] }, [], bar);
    toast(t("This is the score as it was at first. Undo brings your corrections back."));
  });
  /** `under`: the word below it on a wide screen */
  const tool = (icon: IconName | string, act: string, label: string, under: string, run: () => void, isIcon = true) =>
    h("button", { type: "button", class: "fv-tool", "data-act": act, "aria-label": label, title: label, onclick: run },
      isIcon ? fvIcon(icon as IconName) : h("b", { "aria-hidden": "true" }, icon), h("small", { "aria-hidden": "true" }, under));
  const shift = (by: number) => apply((s) => shiftNotes(s, picked, by));
  const stretch = (how: Stretch) => apply((s) => stretchNotes(s, picked, how));
  const remove = () => apply((s) => removeNotes(s, picked));
  const tools = [
    tool("down8", "octave-down", t("An octave down"), t("Octave"), () => shift(-12)),
    tool("down", "semitone-down", t("A semitone down"), t("Semitone"), () => shift(-1)),
    tool("up", "semitone-up", t("A semitone up"), t("Semitone"), () => shift(1)),
    tool("up8", "octave-up", t("An octave up"), t("Octave"), () => shift(12)),
    tool("½", "half", t("Half as long"), t("Half"), () => stretch("half"), false),
    tool("×2", "double", t("Twice as long"), t("Double"), () => stretch("double"), false),
    tool("dot", "dot", t("Dot"), t("Dot"), () => stretch("dot")),
    tool("bin", "remove", t("Delete"), t("Delete"), remove),
  ];
  const addBtn = pill("add-note", t("Add a note"), () => { adding = !adding; draw(); });
  const el = h("div", { class: "fv-edit", role: "group", "aria-label": t("Correct the score"), hidden: true, tabindex: "-1" },
    h("div", { class: "fv-ehead" }, text, clear, undoBtn, redoBtn, playBtn,
      h("button", { type: "button", class: "fv-pill on", "data-act": "edit-done", onclick: () => me.stop() }, t("Done"))),
    // left: what is selected and what is new; right: what is done to the selected notes
    h("div", { class: "fv-eacts" }, h("div", { class: "fv-egroup" }, addBtn, whole, revert),
      h("div", { class: "fv-egroup fv-echange" }, h("div", { class: "fv-egroup" }, ...hands), h("div", { class: "fv-egroup fv-tools" }, ...tools))));

  function draw(): void {
    if (!score) return;
    const info = noteInfo(score, picked), n = picked.size;
    setText(text, adding ? t("Tap the place for the new note.") : n ? t("{n} selected · {bar}", { n, bar: o.bars(info.length ? info.map((x) => x.bar) : [bar]) }) : t("Tap a note to correct it."));
    clear.hidden = !n;
    undoBtn.disabled = !past.length;
    redoBtn.disabled = !later.length;
    const two = hasHands(score);
    hands.forEach((b, i) => {
      b.hidden = !two;
      b.disabled = !n;
      b.setAttribute("aria-pressed", String(!!info.length && info.every((x) => x.hand === i)));
    });
    whole.hidden = !n;
    revert.hidden = !!n || score === first;
    for (const b of tools) b.disabled = !n;
    addBtn.setAttribute("aria-pressed", String(adding));
    // the focus stays here when its button goes, for the keys
    const at = document.activeElement as HTMLButtonElement | null;
    if (at && el.contains(at) && (at.disabled === true || at.hidden)) el.focus({ preventScroll: true });
  }
  function pick(ids: Iterable<string>): void {
    picked = new Set(ids);
    more = picked.size > 0;
    o.pic.setPicked(picked);
    draw();
  }
  const WHY: Record<Why, () => string> = {
    room: () => t("There is no room for that in the bar."),
    range: () => t("That is beyond the 88 keys."),
    staff: () => t("This score has no staff for the other hand."),
    none: () => t("This cannot be done with what is selected."),
    value: () => t("A note cannot have that length here."),
  };
  function apply(how: (s: EditScore) => Outcome): boolean {
    if (!score) return false;
    o.pause();
    const r = how(score);
    if ("why" in r) { toast(WHY[r.why]()); return false; }
    step({ score: r.score, ids: r.ids }, r.keys, r.bars[0] ?? bar);
    return true;
  }
  /** One correction further. */
  function step(to: Step, keys: readonly number[], at: number): void {
    past.push({ score: score!, ids: [...picked] });
    if (past.length > STEPS) past.shift();
    later = [];
    show(to, at);
    o.hear(keys);
  }
  function back(a: Step[], b: Step[]): void {
    const to = a.pop();
    if (!to || !score) return;
    o.pause();
    b.push({ score, ids: [...picked] });
    const were = score;
    show(to, bar);
    const i = to.score.parts[0].bars.findIndex((x, k) => to.score.parts.some((p, q) => p.bars[k] !== were.parts[q].bars[k]) || x !== were.parts[0].bars[k]);
    if (i >= 0) { bar = i; o.reveal(i); }
  }
  function show(to: Step, at: number): void {
    score = to.score;
    bar = at;
    picked = new Set(to.ids);
    more = false;
    adding = false;
    // the picture follows; until then the notes at work are pale
    o.pic.el.classList.add("changing");
    const xml = editXml(score);
    doc!.of ??= doc!.xml;
    if (score === first) {
      doc!.xml = doc!.of;
      doc!.of = undefined;
      kept!.save(null);
    } else kept!.save((doc!.xml = savedXml(xml)));
    o.changed();
    o.draw(xml);
    draw();
  }
  /** Everything of the selected hands from the first to the last selected bar. */
  function wholeBars(): void {
    if (!score) return;
    const info = noteInfo(score, picked), bars = info.map((x) => x.bar);
    if (!info.length) return;
    const a = Math.min(...bars), b = Math.max(...bars), hand = info.every((x) => x.hand === info[0].hand) ? info[0].hand : undefined;
    pick(notesIn(score, a, b, hand));
  }
  function choose(id: string, add: boolean): void {
    const x = noteInfo(score!, [id])[0];
    if (!x) return; // not in the score any more: its picture is on its way
    const next = add ? new Set(picked) : new Set<string>();
    if (next.has(id)) next.delete(id);
    else { next.add(id); if (!x.rest) o.hear([x.key]); }
    pick(next);
    bar = x.bar;
    if (next.size) o.reveal(bar);
  }
  function add(x: number, y: number): void {
    const at = o.pic.placeAt(x, y), p = at && staffPitch(score!, at.id, at.line);
    if (at && p) apply((s) => addNote(s, at.id, p));
  }

  const me: EditMode = {
    el,
    get on() { return !!layer; },
    get bar() { return bar; },
    start(d) {
      if (layer) return;
      const doubt = new Set(d.check?.map((c) => c.bar)), s = openEdit(d.xml, doubt);
      if (!s) return toast(t("This score cannot be corrected here."));
      first = d.of === undefined ? s : openEdit(d.of, doubt);
      doc = d;
      kept = keeper(d, {
        adopted: () => o.changed(),
        failed: (e) => toast(t("The corrections could not be saved: {why}", { why: e.message }), 8000, { label: t("Try again"), run: () => k.again() }),
        changed: () => { layer?.close(); o.reload(); },
      });
      const k = kept;
      score = s;
      picked = new Set();
      past = [];
      later = [];
      more = adding = false;
      bar = -1;
      el.hidden = false;
      layer = openLayer(() => {
        layer = null;
        el.hidden = true;
        adding = false;
        pick([]);
        o.pic.el.classList.remove("changing");
        k.end();
        score = null;
        o.toggled(false);
      });
      o.toggled(true);
      o.draw(editXml(s));
      draw();
      el.focus({ preventScroll: true });
    },
    stop: () => layer?.close(),
    clear: () => { if (layer) pick([]); },
    tap(x, y, target) {
      if (!score) return;
      o.pause();
      if (adding) return add(x, y);
      const id = o.pic.noteAt(x, y, target);
      if (id) choose(id, more);
    },
    key(e) {
      if (!score || e.altKey) return false;
      const mod = e.ctrlKey || e.metaKey, k = e.key.toLowerCase();
      if (mod && k === "z") { back(...(e.shiftKey ? [later, past] as const : [past, later] as const)); return true; }
      if (mod && k === "y") { back(later, past); return true; }
      if (e.key === "ArrowUp" || e.key === "ArrowDown") {
        if (!picked.size) return false;
        shift((e.key === "ArrowUp" ? 1 : -1) * (mod || e.shiftKey ? 12 : 1));
        return true;
      }
      if (mod) return false;
      if (e.key === "Delete" || e.key === "Backspace") { if (picked.size) remove(); return true; }
      if (e.key === "ArrowLeft" || e.key === "ArrowRight") {
        const l = [...picked], from = e.key === "ArrowLeft" ? l[0] : l[l.length - 1], to = from && nextNote(score, from, e.key === "ArrowLeft" ? -1 : 1);
        if (to) choose(to, e.shiftKey);
        else if (!from) { const id = notesIn(score, Math.max(0, bar), Math.max(0, bar) + 8)[0]; if (id) choose(id, false); }
        return true;
      }
      return false;
    },
    drawn() {
      if (!score) return;
      o.pic.el.classList.remove("changing");
      o.pic.setPicked(picked);
    },
    failed() {
      if (!score || !past.length) return me.stop();
      const to = past.pop()!;
      show(to, bar);
      later = [];
      draw();
      toast(t("The score could not be drawn with that correction, so it was undone."), 6000);
    },
    playing(on) { setIcon(playBtn, on ? "pause" : "play", on ? t("Pause") : t("Play")); },
  };
  return me;
}
