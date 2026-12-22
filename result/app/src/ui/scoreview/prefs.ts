// What the score view keeps in this device's storage: practice settings per score, and its own settings for all scores.
import { PAGE_TURN_MODES, type PageTurnMode } from "../../score/pageturn.ts";
import { RATE_MAX, RATE_MIN } from "../../score/player.ts";
import { oldHashes } from "../../score/oldhashes.ts";
import { type LastScore, loadLast } from "../../state/lastscore.ts";
import { readJson, writeJson } from "../../state/settings.ts";

export const ZOOM_MIN = 0.5;
export const ZOOM_MAX = 2.5;

export function mmss(ms: number): string {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
}

/** FNV-1a of the score text. */
export function scoreHash(xml: string): string {
  let x = 0x811c9dc5;
  for (let i = 0; i < xml.length; i++) {
    x ^= xml.charCodeAt(i);
    x = Math.imul(x, 0x01000193) >>> 0;
  }
  return x.toString(16).padStart(8, "0");
}

/** What is kept per score. `mute` = staves left out (0 = top), from / to = the repeat's first and last drawn bar
 *  (0-based, score/repeat.ts). */
export interface ScorePrefs { rate: number; transpose: number; mute: number[]; from: number | null; to: number | null;
  /** a repeat kept by an earlier version: places in the playing order (the view turns them into bars) */
  a?: number | null; b?: number | null;
  /** the bar it was left at (0-based, as drawn; not kept for the first one) and the number the score prints there */
  bar?: number; barName?: string; used?: number }
const PREFS_KEY = "ca79ng.scorePrefs";
const PREFS_MAX = 40;
export const DEFAULT_PREFS: ScorePrefs = { rate: 1, transpose: 0, mute: [], from: null, to: null };

export function loadPrefs(key: string): ScorePrefs {
  const all = readJson<Record<string, Partial<ScorePrefs>>>(PREFS_KEY, {});
  const p = { ...DEFAULT_PREFS, ...(all[key] ?? {}) };
  const num = (v: unknown, d: number) => (typeof v === "number" && isFinite(v) ? v : d);
  const bar = (v: unknown) => (typeof v === "number" && v >= 0 && Number.isInteger(v) ? v : null);
  return {
    rate: Math.max(RATE_MIN, Math.min(RATE_MAX, num(p.rate, 1))),
    transpose: Math.max(-12, Math.min(12, Math.round(num(p.transpose, 0)))),
    mute: Array.isArray(p.mute) ? p.mute.filter((x) => Number.isInteger(x) && x >= 0 && x < 64) : [],
    from: bar(p.from),
    to: bar(p.to),
    ...(bar(p.a) !== null && bar(p.b) !== null ? { a: p.a, b: p.b } : {}),
    ...(bar(p.bar) ? { bar: p.bar, barName: String(p.barName ?? p.bar! + 1) } : {}),
  };
}

/** The key a score's settings are kept under: what it is (`what`), so that they stay when its text changes - a library
 *  piece corrected in an update, a recording that got another name. A file opened without keeping it has only its text.
 *  Settings kept under the text's hash, as every score's once were, move to the new key the first time. */
export function prefsKey(xml: string, what?: { kind: LastScore["kind"]; id: string }): string {
  const hash = scoreHash(xml);
  if (!what) return hash;
  const key = `${what.kind}:${what.id}`;
  const all = readJson<Record<string, ScorePrefs>>(PREFS_KEY, {});
  if (all[key]) return key;
  const last = loadLast(); // it may know the hash of a text that has changed since
  const old = [{ hash, bars: true }, ...(what.kind === "library" ? oldHashes(what.id) : []),
    { hash: last?.kind === what.kind && last.id === what.id ? last.hash : "", bars: true }].find((o) => o.hash && all[o.hash]);
  if (old) {
    const { a, b, from, to, bar, barName, ...rest } = all[old.hash];
    all[key] = old.bars ? all[old.hash] : { ...rest, from: null, to: null };
    delete all[old.hash];
    writeJson(PREFS_KEY, all);
  }
  return key;
}

export function savePrefs(key: string, p: ScorePrefs): void {
  if (!key) return;
  const all = readJson<Record<string, ScorePrefs>>(PREFS_KEY, {});
  all[key] = { ...p, used: Date.now() };
  const keys = Object.keys(all);
  if (keys.length > PREFS_MAX) {
    keys.sort((x, y) => (all[x].used ?? 0) - (all[y].used ?? 0));
    for (const k of keys.slice(0, keys.length - PREFS_MAX)) delete all[k];
  }
  writeJson(PREFS_KEY, all);
}

/** scroll = one long sheet; pages = a page at a time; spread = two pages side by side (one where they do not fit) */
export type Layout = "scroll" | "pages" | "spread";
/** The view's own settings (all scores): pedal page turn, layout, metronome, count-in, zoom. */
export interface ViewPrefs { pageTurn: PageTurnMode; layout: Layout; metronome: boolean; countIn: boolean; zoom: number }
const VIEW_KEY = "ca79ng.scoreView";
export function loadViewPrefs(): ViewPrefs {
  const v = readJson<Partial<ViewPrefs>>(VIEW_KEY, {});
  return {
    // on by default as in Kawai's score app: only while a score is shown and not playing
    pageTurn: PAGE_TURN_MODES.includes(v.pageTurn as PageTurnMode) ? (v.pageTurn as PageTurnMode) : "sostenuto",
    layout: v.layout === "pages" || v.layout === "spread" ? v.layout : "scroll",
    metronome: v.metronome === true,
    countIn: v.countIn === true,
    zoom: typeof v.zoom === "number" && isFinite(v.zoom) ? Math.max(ZOOM_MIN, Math.min(ZOOM_MAX, v.zoom)) : 1,
  };
}
export function saveViewPrefs(v: ViewPrefs): void {
  writeJson(VIEW_KEY, v);
}
