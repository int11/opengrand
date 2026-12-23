// 「내 녹음」 of the Music tab (ui/screens/music.ts): the recordings this app keeps on the device (state/recstore.ts), each
// with a small picture of its own notes. Not in the panel's bundle and only where there is a score view to open one in.
//
// The picture is the recording's real notes - time to the right, pitch upwards - read from its SMF when the row comes
// near the screen. Nothing is drawn while the notes are not read, and nothing is made up when they cannot be.
import { getLang, t } from "../i18n.ts";
import { loadEngine } from "../score/load.ts";
import { smfToEvents } from "../score/timeline.ts";
import { type RecordingInfo, recordings } from "../state/recordings.ts";
import type { AppContext } from "./context.ts";
import { h } from "./dom.ts";
import { keptRows } from "./keptrow.ts";
import { fileName, saveBytes, saveMessage } from "./savefile.ts";
import { clock } from "./screens/songctl.ts";
import { onDispose } from "./scope.ts";
import { shownTake } from "./scoreview/edited.ts";
import type { Written } from "./scoreview/exports.ts";
import { sendToPiano } from "./scoreview/topiano.ts";

const W = 400, H = 64;

/** The notes of a recording as the `d` of one path of thick strokes in a W x H box ("" = no notes). */
export function notesPath(smf: Uint8Array): string {
  const on = new Map<number, number>();
  const notes: [number, number, number][] = [];
  let end = 0;
  for (const e of smfToEvents(smf)) {
    const kind = e.msg[0]! & 0xf0;
    if (kind !== 0x90 && kind !== 0x80) continue;
    const key = e.msg[1]!;
    end = Math.max(end, e.t);
    const from = on.get(key);
    if (from !== undefined) {
      notes.push([from, e.t, key]);
      on.delete(key);
    }
    if (kind === 0x90 && e.msg[2]! > 0) on.set(key, e.t);
  }
  if (!notes.length || end <= 0) return "";
  const start = Math.min(...notes.map((n) => n[0]));
  const lo = Math.min(...notes.map((n) => n[2])), hi = Math.max(...notes.map((n) => n[2]));
  const span = Math.max(12, hi - lo);
  const x = (ms: number) => 6 + ((ms - start) / Math.max(1, end - start)) * (W - 12);
  const y = (k: number) => H - 8 - ((k - lo + (span - (hi - lo)) / 2) / span) * (H - 16);
  return notes.map(([a, b, k]) => `M${x(a).toFixed(1)} ${y(k).toFixed(1)}h${Math.max(1.5, x(b) - x(a)).toFixed(1)}`).join("");
}

const pictures = new Map<string, string>();
function drawNotes(box: HTMLElement, path: string): void {
  if (!path) return;
  const ns = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", `0 0 ${W} ${H}`);
  svg.setAttribute("preserveAspectRatio", "none");
  const p = document.createElementNS(ns, "path");
  p.setAttribute("d", path);
  svg.append(p);
  box.replaceChildren(svg);
}

/** Draw the notes of the recording `id` into `box`. */
export async function drawRecording(box: HTMLElement, id: string): Promise<void> {
  let path = pictures.get(id);
  if (path === undefined) {
    try {
      const r = await recordings()!.get(id);
      path = r ? notesPath(r.smf) : "";
    } catch (e) {
      console.error(e);
      path = "";
    }
    pictures.set(id, path);
  }
  drawNotes(box, path);
}

/** The recording as the piano is to play it: as it was played, or, with a corrected score, as that is written. */
export async function soundingTake(id: string, busy: () => void): Promise<Written | null> {
  const w = await shownTake(id, busy);
  if (w?.of === undefined) return w;
  busy();
  const r = await (await loadEngine()).load(w.xml, { width: 800, scale: 40 });
  if (!r) throw new Error(t("This score could not be read."));
  return { ...w, smf: r.midi };
}

export interface RecsPane {
  el: HTMLElement;
  /** only the recordings whose title or key holds these words; how many (null: not read yet) */
  filter(q: string): number | null;
}

export function recsPane(ctx: AppContext, d: { changed(): void }): RecsPane {
  let infos: RecordingInfo[] | null = null;
  let words: string[] = [];
  const store = recordings();
  const status = h("p", { class: "muted mu-status", id: "recs-status", role: "status" });
  const rows = h("div", { class: "list mu-list", id: "recs-list" });
  const say = (s: string) => {
    status.textContent = s;
    status.hidden = !s;
  };
  const failed = (e: unknown) => say((e as Error)?.message || String(e));

  const seen = typeof IntersectionObserver === "function"
    ? new IntersectionObserver((es) => {
      for (const e of es) if (e.isIntersecting) {
        seen!.unobserve(e.target);
        void drawRecording(e.target as HTMLElement, (e.target as HTMLElement).dataset.pic!);
      }
    }, { rootMargin: "300px" })
    : null;

  const exportAs = async (id: string, kind: "xml" | "mid") => {
    try {
      const r = kind === "xml" ? await shownTake(id, () => say(t("Writing the score…"))) : await store!.get(id).then((x) => x && { title: x.info.title, xml: "", smf: x.smf });
      if (!r) return say(t("The recording is no longer there."));
      const name = fileName(r.title, kind === "xml" ? "musicxml" : "mid");
      const bytes = kind === "xml" ? new TextEncoder().encode(r.xml) : r.smf;
      say(saveMessage(name, await saveBytes(name, bytes, kind === "xml" ? "application/vnd.recordare.musicxml+xml" : "audio/midi")));
    } catch (e) {
      failed(e);
    }
  };
  const toPiano = async (id: string) => {
    try {
      const w = await soundingTake(id, () => say(t("Writing the score…")));
      if (!w) return say(t("The recording is no longer there."));
      say("");
      if (el.isConnected) sendToPiano(ctx, w);
    } catch (e) {
      failed(e);
    }
  };
  const keyWord = (k: string) => {
    const m = /^(\S+) (major|minor)$/.exec(k);
    return m ? t(m[2] === "major" ? "{tonic} major" : "{tonic} minor", { tonic: m[1]! }) : k;
  };
  const day = (ms: number) => new Date(ms).toLocaleDateString(getLang(), { month: "short", day: "numeric" });
  const make = keptRows(rows, "data-rec");
  const row = (r: RecordingInfo): HTMLElement => {
    const box = h("span", { class: "mu-inc mu-notes", "data-pic": r.id });
    if (seen) seen.observe(box);
    else void drawRecording(box, r.id);
    return make({
      id: r.id, title: r.title, picture: box, acts: ["rec-open", "rec-more"],
      sub: [day(r.created), ...(r.raw ? [t("Not a score yet")] : [t("{n} bars", { n: r.bars }), keyWord(r.key)]), clock(r.durationMs)].filter(Boolean).join(" · "),
      open: () => ctx.views!.openScore({ kind: "recording", id: r.id }),
      rename: (to) => void store!.rename(r.id, to).catch(failed),
      ask: t("Delete the recording {name}?", { name: r.title }),
      remove: () => void store!.remove(r.id).catch(failed),
      extra: [
        h("button", { type: "button", "data-act": "rec-taps", onclick: () => ctx.views!.openTaps(r.id) }, t("Tap the beats")),
        h("button", { type: "button", "data-act": "save-xml", onclick: () => void exportAs(r.id, "xml") }, t("Save MusicXML")),
        h("button", { type: "button", "data-act": "save-mid", onclick: () => void exportAs(r.id, "mid") }, t("Save MIDI as played")),
        h("button", { type: "button", "data-act": "rec-to-piano", onclick: () => void toPiano(r.id) }, t("Put into the piano")),
      ],
    });
  };
  let hits: number | null = null;
  let drawn = "";
  const draw = () => {
    if (!infos) return;
    const shown = infos.filter((r) => words.every((w) => `${r.title} ${keyWord(r.key)}`.toLowerCase().includes(w)));
    hits = shown.length;
    seen?.disconnect();
    rows.replaceChildren(...shown.map(row));
  };
  const read = async () => {
    if (!store) return say(t("Recordings cannot be kept here."));
    if (!infos) say(t("Loading…"));
    try {
      const all = (await store.list()).filter((r) => !r.raw?.live); // not one still being played
      const is = JSON.stringify(all);
      if (infos && is === drawn) return; // a recording under way is saved again and again
      drawn = is;
      infos = all;
      say(infos.length ? "" : t("Nothing recorded yet. Press Record and play."));
    } catch (e) {
      infos = [];
      failed(e);
    }
    draw();
    d.changed();
  };
  if (store) onDispose(store.onChange(() => void read()));
  onDispose(() => seen?.disconnect());
  void read();

  const el = h("section", { class: "mu-group", "data-group": "recs" },
    h("div", { class: "mu-ghead" }, h("h2", {}, t("My recordings")), h("p", { class: "mu-where" }, t("Kept in the app on this device, not in the piano"))), status, rows);
  return {
    el,
    filter(q) {
      words = q.toLowerCase().split(/\s+/).filter(Boolean);
      draw();
      return hits;
    },
  };
}
