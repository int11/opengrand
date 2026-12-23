// Japanese and Korean of correcting a score (editmode.ts, edited.ts), apart from i18n.strings.ts as in strings.ts.
import { STRINGS } from "../../i18n.strings.ts";

/** English, Japanese, Korean */
export const EDIT_ROWS: readonly (readonly [string, string, string])[] = [
  ["Correct the score", "楽譜を直す", "고치기"],
  ["Done", "完了", "완료"],
  ["Tap a note to correct it.", "直す音符をタップ", "고칠 음을 누르세요."],
  ["Tap the place for the new note.", "音符を置く場所をタップ", "새 음을 넣을 자리를 누르세요."],
  ["{n} selected · {bar}", "{n}個選択 · {bar}", "{n}개 선택 · {bar}"],
  ["Bars {list}", "{list}小節", "{list}마디"],
  ["{title} (copy)", "{title}（コピー）", "{title} (사본)"],
  ["{title} (copy {n})", "{title}（コピー {n}）", "{title} (사본 {n})"],
  ["Deselect", "選択を解除", "선택 해제"],
  ["Whole bars", "小節全体", "마디 전체"],
  ["Undo", "元に戻す", "되돌리기"],
  ["Redo", "やり直す", "다시 하기"],
  ["Back to the original", "最初の状態に戻す", "처음으로 되돌리기"],
  ["This is the score as it was at first. Undo brings your corrections back.", "最初の楽譜に戻しました。「元に戻す」で直した楽譜に戻れます。", "처음 악보로 되돌렸습니다. 「되돌리기」를 누르면 고친 악보로 돌아갑니다."],
  ["A semitone up", "半音上げる", "반음 올리기"],
  ["A semitone down", "半音下げる", "반음 내리기"],
  ["An octave up", "1オクターブ上げる", "한 옥타브 올리기"],
  ["An octave down", "1オクターブ下げる", "한 옥타브 내리기"],
  ["Half as long", "長さを半分に", "길이 절반"],
  ["Twice as long", "長さを2倍に", "길이 두 배"],
  ["Dot", "付点", "점"],
  ["Add a note", "音符を追加", "음 넣기"],
  // under the buttons on a wide screen
  ["Octave", "オクターブ", "옥타브"], ["Semitone", "半音", "반음"], ["Half", "半分", "절반"], ["Double", "2倍", "두 배"], ["Add", "追加", "넣기"],
  ["There is no room for that in the bar.", "小節に入りきりません。", "마디에 들어갈 자리가 없습니다."],
  ["That is beyond the 88 keys.", "88鍵の範囲を超えます。", "88건반을 벗어납니다."],
  ["This score has no staff for the other hand.", "この楽譜にはもう一方の手の段がありません。", "이 악보에는 다른 손의 보표가 없습니다."],
  ["This cannot be done with what is selected.", "選択した音符にはできません。", "선택한 것에는 할 수 없습니다."],
  ["A note cannot have that length here.", "ここではその長さにできません。", "여기서는 그 길이로 바꿀 수 없습니다."],
  ["The score could not be drawn with that correction, so it was undone.", "その修正では楽譜を表示できないため、元に戻しました。", "그렇게 고친 악보를 그릴 수 없어 되돌렸습니다."],
  ["This score cannot be corrected here.", "この楽譜はここでは直せません。", "이 악보는 여기서 고칠 수 없습니다."],
  ["The pieces of the library stay as they are. You can correct a copy, kept in Imported scores.", "曲集の楽譜はそのまま残ります。コピーを作って直せます。コピーは「読み込んだ楽譜」に入ります。", "곡 모음의 악보는 그대로 둡니다. 사본을 만들어 고칠 수 있고, 사본은 「가져온 악보」에 들어갑니다."],
  ["Make a copy", "コピーを作る", "사본 만들기"],
  ["Your corrections could not be read. This is the score as it was at first.", "直した内容を読み込めませんでした。最初の楽譜を表示しています。", "고친 내용을 읽지 못해 처음 악보를 보여 줍니다."],
  ["Your last corrections are not saved yet. They are kept until the app closes, and saving is tried again.", "最後の修正はまだ保存されていません。アプリを閉じるまで残り、保存をやり直します。", "마지막으로 고친 내용이 아직 저장되지 않았습니다. 앱을 닫을 때까지 남아 있고, 저장을 다시 시도합니다."],
  ["Your corrections are saved now.", "修正を保存しました。", "고친 내용을 저장했습니다."],
  ["This score was changed in another window, so your last corrections were not saved over it.", "この楽譜は別のウィンドウで変更されたため、最後の修正は保存しませんでした。", "다른 창에서 이 악보가 바뀌어, 마지막으로 고친 내용은 저장하지 않았습니다."],
  ["Your earlier corrections could not be read, so nothing can be corrected here now.", "前に直した内容を読み込めないため、今はここで修正できません。", "전에 고친 내용을 읽지 못해 지금은 여기서 고칠 수 없습니다."],
  ["Open it again", "開き直す", "다시 열기"],
  ["MIDI of the corrected score", "直した楽譜のMIDI", "고친 악보의 MIDI"],
  ["The corrections could not be saved: {why}", "修正を保存できませんでした: {why}", "고친 내용을 저장하지 못했습니다: {why}"],
];

export function addEditStrings(): void {
  for (const [en, ja, ko] of EDIT_ROWS) {
    STRINGS.ja[en] ??= ja;
    STRINGS.ko[en] ??= ko;
  }
}
