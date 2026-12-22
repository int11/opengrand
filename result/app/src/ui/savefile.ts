// Save bytes made in the app (a recording's MusicXML / SMF, ui/scoreview, ui/musicrecs.ts; the panel screen picture,
// ui/panelscreenbox.ts) as a file on this device:
//   - the Android shell (WebView: no `<a download>`, no Web Share for files): its native save, the system "create
//     document" picker (transport/android.ts nativeSave, android/…/FileSaver.kt);
//   - where the page can share files (Web Share Level 2, e.g. a phone browser): the share sheet, so the file can go to
//     Files / Drive / a message;
//   - otherwise a link with `download`: the browser and the desktop app (Electron asks where to save) take it as a
//     download.
import { t } from "../i18n.ts";
import { nativeSave, nativeSaveAvailable } from "../transport/android.ts";

/** saved; the user closed the picker / share sheet; the save failed; this page has no way to save. */
export type SaveResult = { status: "saved" } | { status: "cancelled" } | { status: "failed"; error: string } | { status: "unsupported" };
export type Saver = (name: string, bytes: Uint8Array, mime: string) => Promise<SaveResult | boolean>;

let testSaver: Saver | null = null;
/** Tests: catch what would be saved (null = the real path). true / false stand for saved / unsupported. */
export function _setSaverForTests(s: Saver | null): void {
  testSaver = s;
}

/** True when saving goes through the Android shell rather than the page (a `download` link does nothing there). */
export function savesNatively(): boolean {
  return !testSaver && nativeSaveAvailable();
}

/** Offer `bytes` as file `name`. */
export async function saveBytes(name: string, bytes: Uint8Array, mime: string): Promise<SaveResult> {
  if (testSaver) {
    const r = await testSaver(name, bytes, mime);
    return typeof r === "boolean" ? (r ? { status: "saved" } : { status: "unsupported" }) : r;
  }
  if (nativeSaveAvailable()) return nativeSave(name, bytes, mime);
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const nav = (globalThis as { navigator?: Navigator }).navigator;
  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  if (coarse && nav && typeof nav.share === "function" && typeof nav.canShare === "function" && typeof File === "function") {
    const file = new File([blob], name, { type: mime });
    try {
      if (nav.canShare({ files: [file] })) {
        await nav.share({ files: [file], title: name });
        return { status: "saved" };
      }
    } catch (e) {
      if ((e as Error)?.name === "AbortError") return { status: "cancelled" }; // the user closed the share sheet
    }
  }
  if (typeof URL.createObjectURL !== "function") return { status: "unsupported" };
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.style.display = "none";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return { status: "saved" };
}

/** The line to show the user after `saveBytes`. */
export function saveMessage(name: string, r: SaveResult): string {
  switch (r.status) {
    case "saved": return t("Saved {name}.", { name });
    case "cancelled": return t("Cancelled. Nothing was saved.");
    case "failed": return t("Failed: {e}", { e: r.error });
    default: return t("This device cannot save files here.");
  }
}

/** Bytes and type of a `data:` URL (base64 or percent-encoded); null when it is not one. */
export function dataUrlBytes(url: string): { bytes: Uint8Array; mime: string } | null {
  const m = /^data:([^;,]*)((?:;[^;,]*)*?)(;base64)?,(.*)$/s.exec(url);
  if (!m) return null;
  const mime = m[1] || "application/octet-stream";
  if (m[3]) {
    const bin = atob(m[4]!);
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return { bytes, mime };
  }
  return { bytes: new TextEncoder().encode(decodeURIComponent(m[4]!)), mime };
}

/** A file name from a title: no characters file systems refuse, not empty. */
export function fileName(title: string, ext: string): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "score";
  return `${base}.${ext}`;
}
