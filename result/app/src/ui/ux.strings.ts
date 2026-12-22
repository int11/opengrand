// Japanese and Korean of what only the app shows (the notice above a tab while no piano is connected, the score view's
// bar picking and bars to check, jobs, the list's filters). Not in i18n.strings.ts: that table is also in the piano
// panel's bundle, which has none of these and a size limit (see musicimport.strings.ts).
import { STRINGS } from "../i18n.strings.ts";

/** English, Japanese, Korean */
export const UX_ROWS: readonly (readonly [string, string, string])[] = [
  // connectgate.ts
  ["Connect to the piano to use these controls. You can look around without it.", "ピアノに接続すると操作できます。接続しなくても見ることはできます。", "피아노에 연결하면 조작할 수 있습니다. 연결하지 않아도 둘러볼 수는 있습니다."],
];

export function addUxStrings(): void {
  for (const [en, ja, ko] of UX_ROWS) {
    STRINGS.ja[en] ??= ja;
    STRINGS.ko[en] ??= ko;
  }
}
