// The style sheets, joined into one file: styles.css (tokens, shell, shared parts), styles/music.css (library, player)
// and, for the app only, styles/score.css (score and recording views) and styles/audio.css (audio import) - the panel has none of these.
import { readFileSync } from "node:fs";
import { join } from "node:path";

export const PANEL_SHEETS = ["styles.css", "styles/music.css"] as const;
export const APP_SHEETS = [...PANEL_SHEETS, "styles/score.css", "styles/audio.css"] as const;

export function sheets(names: readonly string[], root = "."): Buffer {
  return Buffer.from(names.map((n) => readFileSync(join(root, n), "utf8")).join("\n"));
}
