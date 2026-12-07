// Save bytes made in the app (a recording's MusicXML / SMF, ui/screens/score.ts) as a file on this device - the same
// way the panel screen picture is saved (ui/panelscreenbox.ts): a link with `download`. The browser and the desktop
// app (Electron asks where to save) take it as a download; where the page can share files (Web Share Level 2, e.g. a
// phone browser) the share sheet is offered first so the file can go to Files / Drive / a message.
export type Saver = (name: string, bytes: Uint8Array, mime: string) => Promise<boolean>;

let testSaver: Saver | null = null;
/** Tests: catch what would be saved (null = the real path). */
export function _setSaverForTests(s: Saver | null): void {
  testSaver = s;
}

/** Offer `bytes` as file `name`; false when this page has no way to save it. */
export async function saveBytes(name: string, bytes: Uint8Array, mime: string): Promise<boolean> {
  if (testSaver) return testSaver(name, bytes, mime);
  const blob = new Blob([bytes as BlobPart], { type: mime });
  const nav = (globalThis as { navigator?: Navigator }).navigator;
  const coarse = typeof matchMedia === "function" && matchMedia("(pointer: coarse)").matches;
  if (coarse && nav && typeof nav.share === "function" && typeof nav.canShare === "function" && typeof File === "function") {
    const file = new File([blob], name, { type: mime });
    try {
      if (nav.canShare({ files: [file] })) {
        await nav.share({ files: [file], title: name });
        return true;
      }
    } catch (e) {
      if ((e as Error)?.name === "AbortError") return false; // the user closed the share sheet
    }
  }
  if (typeof URL.createObjectURL !== "function") return false;
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.style.display = "none";
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
  return true;
}

/** A file name from a title: no characters file systems refuse, not empty. */
export function fileName(title: string, ext: string): string {
  const base = title.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, " ").replace(/\s+/g, " ").trim().slice(0, 80) || "score";
  return `${base}.${ext}`;
}
