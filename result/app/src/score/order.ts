// The order in which the written bars of a MusicXML score are played: repeats, 1st / 2nd endings, D.C., D.S., Fine and
// Coda. The engraver works one out as well, but keeps segnos and codas under one list of names, follows only marks that
// come with a <sound>, and goes back from an ending only when a second one follows; engine.ts plays this order wherever
// the two differ. The rules:
//  - a repeat goes back to its start sign, else to where the last one ended (repeats.ts); endings are taken by number;
//  - D.C. and D.S. are followed once, when the repeat they stand in is over. After one no repeat is made
//    (after-jump="yes": it is), and of the endings the one with the Fine or To Coda looked for, else the last, is taken;
//  - "al Fine" stops at the Fine, "al Coda" leaves at To Coda, neither: at whichever comes first. A D.C. al Fine without
//    a Fine stops at a final double bar inside the piece;
//  - marks count at the end of their bar, segno and coda at its start;
//  - a D.S. goes to the segno of its name, of several to the last one before it; To Coda to the coda of its name, of
//    several to the first one after the D.C. / D.S. that was followed;
//  - marks given as text or signs only count where the file has no <sound> of that kind.

/** The most bars one score is played with: past it the order is cut off (playlength.ts refuses such a score before). */
export const MAX_ORDER = 100_000;

interface Mark { bar: number; label: string }
interface Jump extends Mark { back: "capo" | "segno"; al: "fine" | "coda" | ""; second: boolean; times: number[] }
interface Leave extends Mark { times: number[] }
interface Bar { forward: boolean; backward: number; afterJump: boolean; group: number; final: boolean }
/** Brackets that follow each other. */
interface Ending { from: number; to: number; numbers: number[] }
type Endings = Ending[] & { last?: number }

const attr = (tag: string, name: string): string | null => {
  const m = new RegExp(`\\s${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`).exec(tag);
  return m ? m[1] ?? m[2] : null;
};
const numbers = (s: string | null): number[] => {
  const out: number[] = [];
  for (const m of (s ?? "").slice(0, 200).matchAll(/(\d{1,2})(?:\s*-\s*(\d{1,2}))?/g)) for (let n = +m[1]; n <= Math.max(+m[1], +(m[2] ?? 0)); n++) out.push(n);
  return out;
};

const CAPO = /\bd\.?\s*c\.?(?![a-z])|\bda\s+capo\b/i;
const SEGNO = /\bd\.?\s*s\.?(?:\s*s\.?)?(?![a-z])|\bdal\s+segn?o\b/i;
const TO_CODA = /^\W*(?:to|al(?:la)?)\s+(?:the\s+)?(?:coda\b|$)/i;

/** Jumps (D.C., D.S., To Coda) followed in one score at most: each looks through all the marks. */
const MAX_FOLLOWED = 300;

const barsOf = (part: string): string[] => part.split(/<measure(?=[\s>])/).slice(1);

function read(xml: string) {
  const parts = xml.split(/<part(?=\s)/).slice(1).map(barsOf);
  const texts = parts[0] ?? [];
  const bars: Bar[] = [], groups: Endings[] = [];
  let open: Ending | null = null;
  texts.forEach((m, i) => {
    const b: Bar = { forward: false, backward: 0, afterJump: false, group: -1, final: false };
    let stop = false;
    for (const [line] of m.matchAll(/<barline\b[^>]*[^/>]>[\s\S]*?<\/barline>|<barline>[\s\S]*?<\/barline>/g)) {
      const r = /<repeat\b[^>]*/.exec(line)?.[0];
      if (r && attr(r, "direction") === "forward") b.forward = true;
      else if (r) {
        b.backward = Math.max(1, parseInt(attr(r, "times") ?? "2", 10) || 1);
        b.afterJump = attr(r, "after-jump") === "yes";
      }
      if (!r && /<bar-style\b[^>]*>\s*light-heavy/.test(line) && !/\slocation\s*=\s*["']left/.test(line)) b.final = true;
      for (const [e] of line.matchAll(/<ending\b[^>]*/g)) {
        if (attr(e, "type") !== "start") { stop = true; continue; }
        const next = groups[groups.length - 1];
        const g = i > 0 && bars[i - 1].group >= 0 ? next : (groups.push([]), groups[groups.length - 1]);
        const n = numbers(attr(e, "number"));
        g.push(open = { from: i, to: i, numbers: n.length ? n : [g.length + 1] });
      }
    }
    if (open) {
      b.group = groups.length - 1;
      open.to = i;
    }
    if (stop) open = null;
    bars.push(b);
  });
  if (open) { // a bracket that never ends is not one
    const g = groups[groups.length - 1], last = g.pop()!;
    for (let i = last.from; i < bars.length; i++) bars[i].group = -1;
  }

  for (const g of groups) g.last = g.reduce((a, x) => x.numbers.reduce((n, m) => Math.max(n, m), a), 0);

  // the marks: each kind from <sound>, else as printed. A mark in several parts is one
  const at = { jumps: new Map<number, Jump>(), leaves: new Map<number, Leave>(), fines: new Map<number, Mark>(), segnos: new Map<number, Mark>(), codas: new Map<number, Mark>() };
  const said = { jumps: new Map(at.jumps), leaves: new Map(at.leaves), fines: new Map(at.fines), segnos: new Map(at.segnos), codas: new Map(at.codas) };
  const words = new Map<number, string>();
  for (const part of parts) part.forEach((m, bar) => {
    if (bar >= bars.length) return;
    for (const [s] of m.matchAll(/<sound\s[^>]*/g)) {
      const times = numbers(attr(s, "time-only")), ds = attr(s, "dalsegno"), to = attr(s, "tocoda"), fine = attr(s, "fine");
      const segno = attr(s, "segno"), coda = attr(s, "coda"), jump = { bar, al: "" as const, second: false, times };
      if (attr(s, "dacapo") === "yes") said.jumps.set(bar, { ...jump, back: "capo", label: "" });
      if (ds !== null) said.jumps.set(bar, { ...jump, back: "segno", label: ds });
      if (to !== null) said.leaves.set(bar, { bar, label: to, times });
      if (fine !== null && fine !== "no") said.fines.set(bar, { bar, label: "" });
      if (segno !== null) said.segnos.set(bar, { bar, label: segno });
      if (coda !== null) said.codas.set(bar, { bar, label: coda });
    }
    if (!/<(?:words|segno|coda)\b/.test(m)) return;
    // cut at each start, not searched for the end from each: a bar can have many without one (<direction/>)
    for (const piece of m.split(/<direction(?=[\s>])/).slice(1)) {
      const end = piece.indexOf("</direction>"), d = piece.slice(0, Math.max(0, end));
      const text = [...d.matchAll(/<words\b[^>]*>([^<]*)/g)].map((w) => w[1]).join(" ").replace(/\s+/g, " ").trim();
      const sign = { segno: /<segno\b/.test(d), coda: /<coda\b/.test(d) };
      if (text.length > 80 || !(text || sign.segno || sign.coda)) continue;
      const al = /\bfine\b/i.test(text) ? "fine" : /\bcoda\b/i.test(text) || sign.coda ? "coda" : "";
      const capo = CAPO.test(text), segno = SEGNO.test(text);
      if (capo || segno) {
        words.set(bar, text);
        at.jumps.set(bar, { bar, back: capo ? "capo" : "segno", label: "", al, second: /s\.?\s*s\b/i.test(text), times: [] });
      } else if (TO_CODA.test(text) && al === "coda") at.leaves.set(bar, { bar, label: "", times: [] });
      else if (/^\W*fine\W*$/i.test(text)) at.fines.set(bar, { bar, label: "" });
      else {
        if (sign.segno || /^\W*segno\W*$/i.test(text)) at.segnos.set(bar, { bar, label: "" });
        if (sign.coda || /^\W*coda\W*$/i.test(text)) at.codas.set(bar, { bar, label: "" });
      }
    }
  });
  for (const [bar, j] of said.jumps) { // the words of a jump say what its <sound> cannot
    const w = at.jumps.get(bar);
    if (w) Object.assign(j, { al: w.al, second: w.second });
  }
  const list = <T extends Mark>(a: Map<number, T>, b: Map<number, T>): T[] => [...(a.size ? a : b).values()].sort((x, y) => x.bar - y.bar);
  const jumps = list(said.jumps, at.jumps), fines = list(said.fines, at.fines), segnos = list(said.segnos, at.segnos);
  let leaves = list(said.leaves, at.leaves), codas = list(said.codas, at.codas);
  if (!leaves.length && codas.length > 1) {
    // the same sign where the coda is left for and where it begins: it begins after the jump
    const to: Mark[] = [], from: Mark[] = [];
    let after = -1;
    for (const c of codas) {
      const jumped = jumps.some((j) => j.bar < c.bar && j.bar > after);
      (jumped ? from : to).push(c);
      if (jumped) after = c.bar;
    }
    if (from.length) { leaves = to.map((c) => ({ ...c, times: [] })); codas = from; }
  }
  return { bars, groups, jumps, leaves, fines, segnos, codas };
}

/** The marks that send the score back, besides repeat signs. */
export const countJumps = (xml: string): number => (xml.match(/\s(?:dacapo|dalsegno)\s*=/g)?.length ?? 0) +
  [...xml.matchAll(/<words\b[^>]*>([^<]*)/g)].filter((m) => CAPO.test(m[1]) || SEGNO.test(m[1])).length;

/** The written bars (0-based, those of the first part) in playing order. */
export function playOrder(xml: string, most = MAX_ORDER): number[] {
  const { bars, groups, jumps, leaves, fines, segnos, codas } = read(xml);
  const out: number[] = [];
  const visits = new Map<number, number>(), used = new Map<Mark, number>();
  const jumpAt = new Map(jumps.map((j) => [j.bar, j])), leaveAt = new Map(leaves.map((l) => [l.bar, l]));
  const ends = new Set(fines.map((f) => f.bar));
  const finals = new Set(bars.flatMap((b, i) => (b.final && i < bars.length - 1 ? [i] : [])));
  let i = 0, start = 0, pass = 1; // the next bar; where a repeat goes back to, the time it is played
  let followed = 0;
  let after: Jump | null = null; // the D.C. / D.S. being played
  let stops = new Set<number>(), exits = new Set<number>(); // the Fine / To Coda it looks for
  const go = (to: number) => { i = start = to; pass = 1; };

  const segnoOf = (j: Jump): number => {
    if (j.back === "capo") return 0;
    const named = segnos.filter((s) => s.label === j.label), of = named.length ? named : segnos;
    const before = of.filter((s) => s.bar <= j.bar);
    if (!before.length) return of[0]?.bar ?? -1;
    if (before.length > 1 && j.second) return before[1].bar;
    if (before.length > 1 && jumps.some((x) => x.second)) return before[0].bar; // D.S. beside a D.S.S.
    return before[before.length - 1].bar;
  };
  const codaOf = (l: Leave): number => {
    const later = codas.filter((c) => c.bar > l.bar), named = later.filter((c) => c.label === l.label), of = named.length ? named : later;
    return (of.find((c) => c.bar > (after?.bar ?? -1)) ?? of[0])?.bar ?? -1;
  };
  const follow = (j: Jump, to: number) => {
    after = j;
    const free = leaves.filter((x) => !used.has(x) && x.bar < (codas[codas.length - 1]?.bar ?? -1));
    const coda = codas.find((c) => c.bar > j.bar), own = free.filter((x) => coda && x.label === coda.label);
    exits = new Set(j.al === "fine" && ends.size ? [] : (own.length ? own : free).map((x) => x.bar));
    stops = j.al === "coda" && exits.size ? new Set() : ends.size || exits.size ? ends : finals;
    go(to);
  };

  while (i < bars.length && out.length < most) {
    const g = bars[i].group >= 0 ? groups[bars[i].group] : null;
    if (g && g[0].from === i) {
      const looked = (e: Ending) => {
        for (let x = e.from; x <= e.to; x++) if (stops.has(x) || exits.has(x)) return true;
        return false;
      };
      const e = after && !g.some((x) => bars[x.to].afterJump) ? g.find(looked) ?? g[g.length - 1] : g.find((x) => x.numbers.includes(pass));
      if (!e) { go(g[g.length - 1].to + 1); continue; }
      i = e.from;
    }
    const b = bars[i], e = g?.find((x) => x.to === i); // the bracket that ends here
    if (b.forward && i !== start) { start = i; pass = 1; }
    out.push(i);
    const v = (visits.get(i) ?? 0) + 1;
    visits.set(i, v);

    const last = g && e ? g.last! + (g.length === 1 && b.backward ? 1 : 0) : b.backward;
    if (pass < last && (!after || b.afterJump)) { i = start; pass++; continue; }
    if (after && stops.has(i)) break;
    const l = leaveAt.get(i), coda = l && followed < MAX_FOLLOWED && !used.has(l) && (after ? exits.has(i) : l.times.includes(v)) ? codaOf(l) : -1;
    if (coda >= 0) {
      used.set(l!, 1);
      followed++;
      after = null;
      go(coda);
      continue;
    }
    const j = jumpAt.get(i), n = (j && used.get(j)) ?? 0;
    if (j && followed < MAX_FOLLOWED && (n ? j.times.length > n && j.times.includes(v) : !j.times.length || j.times.includes(v) || j.times.includes(1))) {
      const to = segnoOf(j);
      if (to >= 0) {
        used.set(j, n + 1);
        followed++;
        follow(j, to);
        continue;
      }
    }
    if (g && e) go(g[g.length - 1].to + 1);
    else if (b.backward) go(i + 1);
    else i++;
  }
  return out;
}

/** How many bars are written in the first part. */
export const countBars = (xml: string): number => barsOf(xml.split(/<part(?=\s)/)[1] ?? "").length;

/** `xml` without what its jump marks tell a player; the signs and words stay in the picture. */
export const withoutJumps = (xml: string): string => xml.replace(/<sound\s[^>]*/g, (s) =>
  s.replace(/\s(?:dacapo|dalsegno|tocoda|fine|segno|coda)\s*=\s*(?:"[^"]*"|'[^']*')/g, ""));

/** The engraver's bars (`ids` as played: the drawn ones) are those of `order`. */
export function sameOrder(order: readonly number[], ids: readonly string[], xml: string): boolean {
  if (order.length !== ids.length) return false;
  const bar = new Map<string, number>(), id = new Map<number, string>();
  for (let i = 0; i < order.length; i++) {
    if ((bar.get(ids[i]) ?? order[i]) !== order[i] || (id.get(order[i]) ?? ids[i]) !== ids[i]) return false;
    bar.set(ids[i], order[i]);
    id.set(order[i], ids[i]);
  }
  return bar.size === countBars(xml); // one never played: which it is cannot be told
}

/** The engraver's MEI of a score with its bars played in `order`, for the sound only: each measure a section of its own,
 *  the endings gone. null when the MEI does not have the bars of the score. */
export function inOrder(mei: string, order: readonly number[]): string | null {
  const from = /<section\b[^>]*>/.exec(mei), to = mei.lastIndexOf("</section>");
  if (!from || to < 0) return null;
  const music = mei.slice(from.index + from[0].length, to).replace(/<\/?(?:section|ending|expansion)\b[^>]*>/g, "");
  const bars = music.split(/(?<=<\/measure>)/), rest = /<measure\b/.test(bars[bars.length - 1]) ? "" : bars.pop()!;
  if (!order.length || order.some((b) => b >= bars.length)) return null;
  const id = (b: number) => `play-order-${b}`;
  return `${mei.slice(0, from.index)}<section><expansion xml:id="play-order" plist="${order.map((b) => `#${id(b)}`).join(" ")}"/>${
    bars.map((b, i) => `<section xml:id="${id(i)}">${b}</section>`).join("")}${rest}${mei.slice(to)}`;
}
