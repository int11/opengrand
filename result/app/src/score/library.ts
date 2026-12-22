// The score library: public-domain / freely licensed scores shipped as files next to the app (scripts/build.mjs copies
// score-library/ into dist/), listed by score-library/index.json. Neither the list nor the scores are in the JS bundle:
// the UI fetches the list when the library is opened and a score when it is picked. Where each file comes from and
// its license: score-library/SOURCES.md.
//
// Everything here is a pure function over the list, except fetchCatalog / fetchPiece (network) and the favorites /
// recent storage (localStorage, every access guarded - private windows and the panel can throw).
import { readScoreFile } from "./mxl.ts";

/** The list file, relative to the app page. */
export const CATALOG_URL = "score-library/index.json";

export interface LibraryPiece {
  /** stable id (favorites and recent keep it): "<source>-<short name>", e.g. "mutopia-bwv772" */
  id: string;
  /** "Bach, Johann Sebastian" - surname first, so a sort by it groups by composer */
  composer: string;
  title: string;
  /** the set it belongs to, e.g. "Inventions BWV 772–786"; "" when it stands alone */
  collection: string;
  /** its place in the collection ("1", "Op. 28 No. 4"), "" when none */
  number: string;
  /** 1 (first year) … 5 (advanced); 0 = not rated */
  difficulty: number;
  /** the score file (.mxl or .musicxml), relative to the app page */
  file: string;
  /** SPDX id, or "PD" (public domain dedication / mark) */
  license: string;
  /** where the encoding comes from (a page about this file) */
  source: string;
  /** text to show with the score when the license asks for attribution; "" when none is required */
  attribution: string;
  /** the title in Korean, only where a Korean title is in common use ("엘리제를 위하여") */
  titleKo?: string;
  /** the composer as written in Korean ("쇼팽") */
  composerKo?: string;
  /** written measures (a pickup is not counted, repeats are counted once) */
  bars?: number;
  /** playing time with repeats, in whole seconds, at the score's tempo mark or a typical tempo - an estimate */
  seconds?: number;
  /** the key the piece starts in: "C major", "F# minor", "Bb major" */
  key?: string;
}

export interface LibraryFilter {
  composer?: string;
  collection?: string;
  /** words to find in composer / title / collection / number and the Korean names - case and accents ignored, every word must match */
  query?: string;
  /** keep pieces up to this difficulty (unrated pieces are kept) */
  maxDifficulty?: number;
  /** keep only these ids (favorites, recent) - in this order when `sort` is not given */
  ids?: readonly string[];
}

const KEY = /^[A-G][#b]? (major|minor)$/;
const count = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) && v >= 1 ? Math.round(v) : 0);

const str = (v: unknown): string => (typeof v === "string" ? v.trim() : "");

/** The pieces of a parsed index.json; entries without id / composer / title / file are dropped, ids are unique. */
export function parseCatalog(json: unknown): LibraryPiece[] {
  const list = Array.isArray(json) ? json : Array.isArray((json as { pieces?: unknown })?.pieces) ? (json as { pieces: unknown[] }).pieces : [];
  const seen = new Set<string>();
  const out: LibraryPiece[] = [];
  for (const e of list) {
    if (!e || typeof e !== "object") continue;
    const r = e as Record<string, unknown>;
    const p: LibraryPiece = {
      id: str(r.id),
      composer: str(r.composer),
      title: str(r.title),
      collection: str(r.collection),
      number: str(r.number),
      difficulty: typeof r.difficulty === "number" && r.difficulty >= 1 && r.difficulty <= 5 ? Math.round(r.difficulty) : 0,
      file: str(r.file),
      license: str(r.license),
      source: str(r.source),
      attribution: str(r.attribution),
    };
    // the optional details: left out when missing or malformed
    if (str(r.titleKo)) p.titleKo = str(r.titleKo);
    if (str(r.composerKo)) p.composerKo = str(r.composerKo);
    if (count(r.bars)) p.bars = count(r.bars);
    if (count(r.seconds)) p.seconds = count(r.seconds);
    if (KEY.test(str(r.key))) p.key = str(r.key);
    // a file is a relative path inside the app: no scheme, no climbing out
    if (!p.id || !p.composer || !p.title || !p.file || /^[a-z][\w+.-]*:|^\/|(^|\/)\.\.(\/|$)/i.test(p.file) || seen.has(p.id)) continue;
    seen.add(p.id);
    out.push(p);
  }
  return out;
}

type Fetch = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer> }>;

/** The library list (throws when it cannot be fetched). `base` = the folder the app page is in, "" for relative URLs. */
export async function fetchCatalog(fetchFn: Fetch = fetch, base = ""): Promise<LibraryPiece[]> {
  const r = await fetchFn(base + CATALOG_URL);
  if (!r.ok) throw new Error(`score library: HTTP ${r.status}`);
  return parseCatalog(await r.json());
}

/** A library piece's MusicXML text (.mxl unpacked) for the engine. Throws on HTTP errors and non-MusicXML files. */
export async function fetchPiece(p: Pick<LibraryPiece, "file">, fetchFn: Fetch = fetch, base = ""): Promise<string> {
  const r = await fetchFn(base + p.file);
  if (!r.ok) throw new Error(`score library: HTTP ${r.status} for ${p.file}`);
  return readScoreFile(new Uint8Array(await r.arrayBuffer()));
}

/** The license as people read it ("CC BY-SA 3.0"); "" for public domain / CC0, which ask for no notice. */
export function licenseLabel(id: string): string {
  const m = /^CC-BY(-SA)?-(\d\.\d)$/.exec(id);
  return m ? `CC BY${m[1] ? "-SA" : ""} ${m[2]}` : "";
}

/** Lower case, accents dropped (ü → u, é → e), so "fur elise" finds "Für Elise". Korean syllables stay whole (NFC). */
export function fold(s: string): string {
  return s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").normalize("NFC").replace(/ß/g, "ss").toLowerCase();
}

/** The pieces that pass `f`, in list order (or in `f.ids` order when ids are given). */
export function filterPieces(pieces: readonly LibraryPiece[], f: LibraryFilter = {}): LibraryPiece[] {
  const words = fold(f.query ?? "").split(/\s+/).filter(Boolean);
  const keep = (p: LibraryPiece) => {
    if (f.composer && p.composer !== f.composer) return false;
    if (f.collection && p.collection !== f.collection) return false;
    if (f.maxDifficulty && p.difficulty > f.maxDifficulty) return false;
    if (words.length) {
      const hay = fold(`${p.composer} ${p.title} ${p.collection} ${p.number} ${p.composerKo ?? ""} ${p.titleKo ?? ""}`);
      // Korean titles are typed with and without spaces ("즐거운 농부" / "즐거운농부")
      const tight = fold(p.titleKo ?? "").replace(/\s+/g, "");
      if (!words.every((w) => hay.includes(w) || tight.includes(w))) return false;
    }
    return true;
  };
  if (f.ids) {
    const byId = new Map(pieces.map((p) => [p.id, p]));
    return f.ids.map((id) => byId.get(id)).filter((p): p is LibraryPiece => !!p && keep(p));
  }
  return pieces.filter(keep);
}

/** Composers with their piece counts, by name. */
export function composers(pieces: readonly LibraryPiece[]): { composer: string; count: number }[] {
  const m = new Map<string, number>();
  for (const p of pieces) m.set(p.composer, (m.get(p.composer) ?? 0) + 1);
  return [...m].map(([composer, count]) => ({ composer, count })).sort((a, b) => a.composer.localeCompare(b.composer));
}

/** Collections (of one composer, or all) with their piece counts, in first-seen order; standalone pieces are not listed. */
export function collections(pieces: readonly LibraryPiece[], composer?: string): { composer: string; collection: string; count: number }[] {
  const m = new Map<string, { composer: string; collection: string; count: number }>();
  for (const p of pieces) {
    if (!p.collection || (composer && p.composer !== composer)) continue;
    const k = `${p.composer}\u0000${p.collection}`;
    const c = m.get(k) ?? { composer: p.composer, collection: p.collection, count: 0 };
    c.count++;
    m.set(k, c);
  }
  return [...m.values()];
}

/** Sort for display: composer, collection, number (numeric-aware), title. */
export function sortPieces(pieces: readonly LibraryPiece[]): LibraryPiece[] {
  const c = new Intl.Collator(undefined, { numeric: true }).compare; // one for all the comparisons: far faster than localeCompare with options
  return [...pieces].sort((a, b) => c(a.composer, b.composer) || c(a.collection, b.collection) || c(a.number, b.number) || c(a.title, b.title));
}

// ---- favorites / recent: id lists (pure), and their storage ----

export const FAVORITES_KEY = "ca79ng.scoreFavorites";
export const RECENT_KEY = "ca79ng.scoreRecent";
export const RECENT_MAX = 20;

/**
 * What the short list offers after the last pieces and the favorites, instead of the start of the alphabet (Bach's
 * notebook for everybody). Chosen by hand from the library, two rules: a tune most people have heard, and level 3 or
 * easier (only the last ones are level 4). The first eight - what a new user sees - go from level 1 to level 3, so both a
 * beginner and someone who used to play find one; the others take the places of pieces already listed above.
 */
export const STARTERS: readonly string[] = [
  "opentiles-ode-to-joy-full", "og-minuet-g", "opentiles-canon-in-d", // level 1
  "mutopia-bwv846-1", "mutopia-schumann-op68-10", "mutopia-schumann-op15-07", // 2: Prelude in C, The Happy Farmer, Träumerei
  "mutopia-beethoven-woo59", "mutopia-satie-gymnopedie-1", // 3: Für Elise, Gymnopédie No. 1
  "opentiles-twinkle-twinkle", "opentiles-amazing-grace", "mutopia-clementi-op36-1-1", "mutopia-burgmuller-op100-02",
  "mutopia-tchaikovsky-op39-05", "mutopia-chopin-op28-07", "mutopia-mozart-k545-1", "mutopia-chopin-op28-04",
  "mutopia-beethoven-op27-2-1", "mutopia-debussy-l75-3", "mutopia-chopin-op9-2", "mutopia-joplin-entertainer", // 4
];

/** `ids` with `id` added (at the front) or removed. */
export function toggleId(ids: readonly string[], id: string): string[] {
  return ids.includes(id) ? ids.filter((x) => x !== id) : [id, ...ids];
}

/** `ids` with `id` moved to the front, at most `max` long. */
export function pushRecent(ids: readonly string[], id: string, max = RECENT_MAX): string[] {
  return [id, ...ids.filter((x) => x !== id)].slice(0, max);
}

/** Ids no longer in the list (a piece removed from the library) dropped. */
export function knownIds(ids: readonly string[], pieces: readonly LibraryPiece[]): string[] {
  const have = new Set(pieces.map((p) => p.id));
  return ids.filter((id) => have.has(id));
}

export interface KeyValueStore {
  getItem(k: string): string | null;
  setItem(k: string, v: string): void;
}

function defaultStore(): KeyValueStore | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null; // a sandboxed / private page throws on access
  }
}

/** The id list stored under `key`; [] when missing, unreadable or not a list of strings. */
export function loadIds(key: string, store: KeyValueStore | null = defaultStore()): string[] {
  try {
    const v: unknown = JSON.parse(store?.getItem(key) ?? "[]");
    return Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : [];
  } catch {
    return [];
  }
}

/** Store the id list; false when it could not be stored (quota, no storage). */
export function saveIds(key: string, ids: readonly string[], store: KeyValueStore | null = defaultStore()): boolean {
  try {
    if (!store) return false;
    store.setItem(key, JSON.stringify(ids));
    return true;
  } catch {
    return false;
  }
}
