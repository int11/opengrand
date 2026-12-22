// Sheet music (PDF, scan, photo) -> MusicXML, with a reader the user installed on the computer (homr or Audiveris).
// Only the desktop app can run one: its shell offers named converters (result/desktop/src/converters.cjs) and this
// module hands it the pages in order, passes progress on, and tidies the result (omrclean.ts). A browser page and the
// phone app cannot start programs, and the readers need a computer's memory and speed, so there omrPlace() says what
// the screen should tell instead (omrpanel.ts).
import { desktopShell } from "../transport/desktop.ts";
import { readScoreFile } from "../score/mxl.ts";
import { cleanScore, type CleanResult } from "./omrclean.ts";

export type { OmrWarning, OmrWarningKind } from "./omrclean.ts";
export { SUSPECT } from "./omrclean.ts";

export interface SheetFile { name: string; data: Uint8Array }

export interface OmrProgress {
  /** "download": the reader fetches its models (first run only) · "read": pages are being read · "tidy": our own check */
  stage: "start" | "download" | "read" | "tidy";
  page?: number;
  pages?: number;
  /** 0..1, not set while unknown */
  frac?: number;
}

/** A reader the shell knows; `found` = installed on this computer. */
export interface OmrTool { id: string; name: string; found: boolean }

export type OmrErrorCode =
  | "unavailable" | "notfound" | "busy" | "badinput" | "badtype" | "toobig"
  | "cancelled" | "timeout" | "failed" | "nooutput" | "empty";

export class OmrError extends Error {
  readonly code: OmrErrorCode;
  /** the reader's last lines, for a bug report */
  readonly detail: string;
  constructor(code: OmrErrorCode, detail = "") {
    super(detail ? `${code}: ${detail}` : code);
    this.code = code;
    this.detail = detail;
  }
}

export interface OmrOptions {
  onProgress?: (p: OmrProgress) => void;
  signal?: AbortSignal;
  /** a reader's id; without it the first one installed, in ORDER */
  tool?: string;
}

/** What the desktop preload offers (result/desktop/src/preload.cjs, `converters`). */
interface ConverterBridge {
  list(): Promise<{ id: string; kind: string; accept: string[]; found: boolean }[]>;
  run(job: string, id: string, files: { data: Uint8Array }[]): Promise<
    { ok: true; outputs: { name: string; data: Uint8Array }[] } | { ok: false; error: string; detail?: string }>;
  cancel(job: string): void;
  onProgress(cb: (p: OmrProgress & { job: string }) => void): () => void;
}

/** Best first: homr reads scans and photos, Audiveris only clean prints (measured: records 01_omr). */
const ORDER = ["homr", "audiveris"];
const NAMES: Record<string, string> = { homr: "homr", audiveris: "Audiveris" };

const bridge = (): ConverterBridge | null =>
  (desktopShell() as unknown as { converters?: ConverterBridge } | null)?.converters ?? null;

/** Where the app runs, for what the screen says: only "desktop" can convert. */
export function omrPlace(): "desktop" | "old-desktop" | "elsewhere" {
  return bridge() ? "desktop" : desktopShell() ? "old-desktop" : "elsewhere";
}

/** The readers this shell can run, installed or not, best first. Empty where none can run. */
export async function omrTools(): Promise<OmrTool[]> {
  const b = bridge();
  if (!b) return [];
  const at = (id: string) => (ORDER.includes(id) ? ORDER.indexOf(id) : ORDER.length);
  return (await b.list())
    .filter((c) => c.kind === "sheet")
    .sort((x, y) => at(x.id) - at(y.id))
    .map((c) => ({ id: c.id, name: NAMES[c.id] ?? c.id, found: c.found }));
}

/** Whether a sheet can be converted here and now (a desktop app with a reader installed). */
export async function omrAvailable(): Promise<boolean> {
  return (await omrTools()).some((c) => c.found);
}

const starts = (b: Uint8Array, ...sig: number[]) => sig.every((v, i) => b[i] === v);
/** PDF, PNG and JPEG go to the reader as they are. */
export function sheetType(b: Uint8Array): "pdf" | "png" | "jpg" | null {
  if (starts(b, 0x89, 0x50, 0x4e, 0x47)) return "png";
  if (starts(b, 0xff, 0xd8, 0xff)) return "jpg";
  return /%PDF-/.test(String.fromCharCode(...b.subarray(0, 1024))) ? "pdf" : null;
}

/** Another picture type (WebP, BMP, GIF ...) redrawn as PNG when the page can show it. */
async function asPicture(f: SheetFile): Promise<Uint8Array> {
  if (sheetType(f.data)) return f.data;
  try {
    const img = await createImageBitmap(new Blob([f.data as BlobPart]));
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext("2d")!;
    g.fillStyle = "#fff"; // see-through pictures would turn black
    g.fillRect(0, 0, c.width, c.height);
    g.drawImage(img, 0, 0);
    img.close();
    const blob = await new Promise<Blob | null>((r) => c.toBlob(r, "image/png"));
    if (blob) return new Uint8Array(await blob.arrayBuffer());
  } catch {
    // falls through: not a picture this browser knows
  }
  throw new OmrError("badtype", f.name);
}

/** The name for the score: the first file's without its ending. */
export function sheetTitle(files: { name: string }[]): string {
  return (files[0]?.name ?? "").replace(/^.*[\\/]/, "").replace(/\.[^.]+$/, "").trim();
}

let jobs = 0;

/**
 * Reads the pages (one PDF, or several files in page order) and returns one score. Rejects with OmrError;
 * aborting `signal` stops the reader and rejects with code "cancelled".
 */
export async function convertSheet(file: SheetFile | SheetFile[], o: OmrOptions = {}): Promise<CleanResult> {
  const files = Array.isArray(file) ? file : [file];
  const b = bridge();
  if (!b) throw new OmrError("unavailable");
  if (!files.length) throw new OmrError("badinput");
  const stopped = () => { if (o.signal?.aborted) throw new OmrError("cancelled"); };
  stopped();
  const tools = await omrTools();
  const tool = tools.find((c) => c.found && (!o.tool || c.id === o.tool));
  if (!tool) throw new OmrError("notfound");
  const data: { data: Uint8Array }[] = [];
  for (const f of files) data.push({ data: await asPicture(f) });
  stopped();
  const job = `omr-${Date.now()}-${++jobs}`;
  const off = b.onProgress(({ job: j, ...p }) => { if (j === job) o.onProgress?.(p); });
  const cancel = () => b.cancel(job);
  o.signal?.addEventListener("abort", cancel);
  try {
    o.onProgress?.({ stage: "start" });
    const r = await b.run(job, tool.id, data);
    stopped();
    if (!r.ok) throw new OmrError(r.error as OmrErrorCode, r.detail);
    o.onProgress?.({ stage: "tidy" });
    let res: CleanResult;
    try {
      const xmls: string[] = [];
      for (const x of r.outputs) xmls.push(await readScoreFile(x.data));
      res = cleanScore(xmls, sheetTitle(files));
    } catch (e) {
      throw new OmrError("failed", e instanceof Error ? e.message : String(e));
    }
    if (res.warnings.some((w) => w.kind === "empty")) throw new OmrError("empty");
    return res;
  } finally {
    off();
    o.signal?.removeEventListener("abort", cancel);
  }
}
