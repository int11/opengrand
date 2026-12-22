// Japanese and Korean of what only the app shows (the notice above a tab while no piano is connected, the score view's
// bar picking and bars to check, jobs, the list's filters). Not in i18n.strings.ts: that table is also in the piano
// panel's bundle, which has none of these and a size limit (see musicimport.strings.ts).
import { STRINGS } from "../i18n.strings.ts";

/** English, Japanese, Korean */
export const UX_ROWS: readonly (readonly [string, string, string])[] = [
  // connectgate.ts
  ["Connect to the piano to use these controls. You can look around without it.", "ピアノに接続すると操作できます。接続しなくても見ることはできます。", "피아노에 연결하면 조작할 수 있습니다. 연결하지 않아도 둘러볼 수는 있습니다."],
  // scoreview/pickbar.ts, strip.ts
  ["Tap the first bar to repeat.", "くり返しの最初の小節をタップしてください。", "반복을 시작할 마디를 누르세요."],
  ["From {bar}. Now tap the last bar.", "{bar}から。次に最後の小節をタップしてください。", "{bar}부터. 이제 마지막 마디를 누르세요."],
  ["{n} bars from here", "ここから{n}小節", "여기부터 {n}마디"],
  ["Repeating {a} to {b}. Drag the ends to change.", "{a}〜{b}をくり返します。端をドラッグして変えられます。", "{a}부터 {b}까지 반복합니다. 양 끝을 끌어 바꿀 수 있습니다."],
  // scoreview/checkbar.ts
  ["Bars to check", "確認する小節", "확인할 마디"],
  ["{n} bars to check against the paper", "紙の楽譜と見くらべる小節: {n}", "종이 악보와 견줘 볼 마디 {n}개"],
  ["Previous bar to check", "前の確認する小節", "이전 확인할 마디"],
  ["Next bar to check", "次の確認する小節", "다음 확인할 마디"],
  ["Hide the bars to check", "確認する小節を隠す", "확인할 마디 숨기기"],
];

export function addUxStrings(): void {
  for (const [en, ja, ko] of UX_ROWS) {
    STRINGS.ja[en] ??= ja;
    STRINGS.ko[en] ??= ko;
  }
}
