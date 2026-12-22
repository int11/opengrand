// The style sheets, joined into one file: styles.css (tokens, shell, shared parts), styles/music.css (Music tab, player)
// and, for the app only, styles/score.css (score and recording views), styles/musicapp.css (the Music tab's app lists) and
// styles/audio.css (audio import) - the panel has none of these.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const PANEL_SHEETS = ["styles.css", "styles/music.css"] as const;
export const APP_SHEETS = [...PANEL_SHEETS, "styles/score.css", "styles/musicapp.css", "styles/audio.css", "styles/omr.css"] as const;

export function sheets(names: readonly string[], root = "."): Buffer {
  return Buffer.from(names.map((n) => readFileSync(join(root, n), "utf8")).join("\n"));
}

/** A sheet without its comments, indentation and blank lines: a third of styles.css is comments, and the panel's copy
 *  travels over Bluetooth. Nothing else is touched, so the panel's Chrome 71 reads the rules the tests read. */
export function compactCss(css: string): string {
  return css.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^[ \t]+|[ \t]+$/gm, "").replace(/\n{2,}/g, "\n").trim() + "\n";
}
