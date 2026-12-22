// Score files: MusicXML as text (.musicxml / .xml) or compressed MusicXML (.mxl = a ZIP holding the score and
// META-INF/container.xml, whose first <rootfile full-path> names the score). The ZIP is read here (central directory,
// stored or deflate entries) and deflate goes through the browser's DecompressionStream("deflate-raw"), so no zip
// library rides in the app.

import { plainXml } from "./plainxml.ts";
import { impossible, playLength, tooLongToPlay } from "./playlength.ts";
import { startRepeats } from "./repeats.ts";

export class ScoreFileError extends Error {
  readonly code: "zip" | "inflate" | "noscore" | "notxml" | "big" | "long" | "broken";
  constructor(code: ScoreFileError["code"], message: string) {
    super(message);
    this.code = code;
  }
}

/** The most text a score may have, unpacked: a few KB in a file can unpack to gigabytes, and the engraver runs out of
 *  memory far below that. (An orchestral score of an hour is some 50 MB; the largest of the library is under 3.) */
export const MAX_SCORE_BYTES = 64 << 20;

interface Entry { name: string; method: number; compSize: number; size: number; localOffset: number }

/** The entries of a ZIP's central directory (no zip64, no encryption: what score programs write). */
export function zipEntries(buf: Uint8Array): Entry[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let eocd = -1;
  for (let p = buf.length - 22; p >= Math.max(0, buf.length - 22 - 0xffff); p--) {
    if (dv.getUint32(p, true) === 0x06054b50) { eocd = p; break; }
  }
  if (eocd < 0) throw new ScoreFileError("zip", "no ZIP directory");
  const count = dv.getUint16(eocd + 10, true);
  let p = dv.getUint32(eocd + 16, true);
  const out: Entry[] = [];
  const dec = new TextDecoder();
  for (let i = 0; i < count; i++) {
    if (p + 46 > buf.length || dv.getUint32(p, true) !== 0x02014b50) throw new ScoreFileError("zip", "broken ZIP directory");
    const n = dv.getUint16(p + 28, true), x = dv.getUint16(p + 30, true), c = dv.getUint16(p + 32, true);
    out.push({
      name: dec.decode(buf.subarray(p + 46, p + 46 + n)),
      method: dv.getUint16(p + 10, true),
      compSize: dv.getUint32(p + 20, true),
      size: dv.getUint32(p + 24, true),
      localOffset: dv.getUint32(p + 42, true),
    });
    p += 46 + n + x + c;
  }
  return out;
}

async function inflateRaw(data: Uint8Array): Promise<Uint8Array> {
  if (typeof DecompressionStream === "undefined") throw new ScoreFileError("inflate", "this browser cannot unpack .mxl");
  const from = new Blob([data as BlobPart]).stream().pipeThrough(new DecompressionStream("deflate-raw")).getReader();
  const parts: Uint8Array[] = [];
  let size = 0;
  for (;;) {
    const { done, value } = await from.read();
    if (done) break;
    size += value.length;
    if (size > MAX_SCORE_BYTES) {
      void from.cancel().catch(() => {});
      throw new ScoreFileError("big", "the score is too large");
    }
    parts.push(value);
  }
  const out = new Uint8Array(size);
  let at = 0;
  for (const p of parts) { out.set(p, at); at += p.length; }
  return out;
}

/** One entry's bytes. */
export async function zipRead(buf: Uint8Array, e: Entry): Promise<Uint8Array> {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const p = e.localOffset;
  if (p + 30 > buf.length || dv.getUint32(p, true) !== 0x04034b50) throw new ScoreFileError("zip", `broken ZIP entry ${e.name}`);
  const start = p + 30 + dv.getUint16(p + 26, true) + dv.getUint16(p + 28, true);
  const raw = buf.subarray(start, start + e.compSize);
  if (e.method === 0) return raw;
  if (e.method !== 8) throw new ScoreFileError("zip", `ZIP method ${e.method} is not supported`);
  try {
    return await inflateRaw(raw);
  } catch (err) {
    if (err instanceof ScoreFileError) throw err;
    throw new ScoreFileError("inflate", `cannot unpack ${e.name}`);
  }
}

/** Text of an XML file: UTF-16 with its byte-order mark, otherwise UTF-8. */
export function xmlText(b: Uint8Array): string {
  if (b[0] === 0xff && b[1] === 0xfe) return new TextDecoder("utf-16le").decode(b.subarray(2));
  if (b[0] === 0xfe && b[1] === 0xff) return new TextDecoder("utf-16be").decode(b.subarray(2));
  return new TextDecoder().decode(b).replace(/^﻿/, "");
}

/** The MusicXML inside an .mxl: container.xml's first rootfile, else the first .musicxml / .xml outside META-INF. */
export async function unzipMxl(buf: Uint8Array): Promise<string> {
  const entries = zipEntries(buf);
  const byName = new Map(entries.map((e) => [e.name, e]));
  let path: string | undefined;
  const container = byName.get("META-INF/container.xml");
  if (container) {
    // the tag first, then the attribute in it: one expression over the whole text takes the square of its length
    const tag = /<rootfile(?=\s)[^<>]*/.exec(xmlText(await zipRead(buf, container)))?.[0] ?? "";
    const m = /\sfull-path\s*=\s*(?:"([^"]*)"|'([^']*)')/.exec(tag);
    path = m?.[1] ?? m?.[2];
  }
  const entry = (path && byName.get(path)) || entries.find((e) => !e.name.startsWith("META-INF/") && /\.(musicxml|xml)$/i.test(e.name));
  if (!entry) throw new ScoreFileError("noscore", "no score in the .mxl");
  return xmlText(await zipRead(buf, entry));
}

const isZip = (b: Uint8Array) => b.length >= 4 && b[0] === 0x50 && b[1] === 0x4b && b[2] === 0x03 && b[3] === 0x04;

/** The name of an XML text's root element: what comes first after the declaration, comments and DOCTYPE; "" = none. */
export function xmlRoot(xml: string): string {
  let p = 0;
  const past = (what: RegExp) => {
    what.lastIndex = p;
    if (!what.test(xml)) return false;
    p = what.lastIndex;
    return true;
  };
  for (;;) {
    if (past(/\s+|<\?[^]*?\?>|<!--[^]*?-->/y)) continue;
    if (!past(/<!DOCTYPE/y)) break;
    while (past(/[^[\]<>"']+|"[^"]*"|'[^']*'|\[[^\]]*\]/y));
    if (!past(/>/y)) return "";
  }
  const root = /<([A-Za-z_][\w.:-]*)/y;
  root.lastIndex = p;
  return root.exec(xml)?.[1] ?? "";
}

/** `xml` when it is a MusicXML score (without comments that hold markup: plainXml). The root decides, not a mention of it further down: the engraver reads other
 *  formats too, and what those can carry is not what this app opens. */
export function checkScore(text: string): string {
  if (!/^score-(partwise|timewise)$/.test(xmlRoot(text))) throw new ScoreFileError("notxml", "not a MusicXML score");
  if (text.length > MAX_SCORE_BYTES) throw new ScoreFileError("big", "the score is too large");
  const xml = plainXml(text);
  if (xml === null) throw new ScoreFileError("broken", "its tags do not match");
  if (impossible(xml)) throw new ScoreFileError("broken", "a number no score has");
  if (tooLongToPlay(playLength(startRepeats(xml)))) // as the engraver gets it (engine.ts)
    throw new ScoreFileError("long", "the score is too long with its repeats");
  return xml;
}

/** A picked file's MusicXML text (.mxl unpacked). Throws ScoreFileError when it is not a MusicXML score. */
export async function readScoreFile(bytes: Uint8Array): Promise<string> {
  return checkScore(isZip(bytes) ? await unzipMxl(bytes) : xmlText(bytes));
}

/** The title a MusicXML gives (movement-title, else work-title), or "". */
export function scoreTitle(xml: string): string {
  const m = /<movement-title>([^<]*)<\/movement-title>/.exec(xml) ?? /<work-title>([^<]*)<\/work-title>/.exec(xml);
  return m ? m[1].replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&apos;/g, "'").trim() : "";
}
