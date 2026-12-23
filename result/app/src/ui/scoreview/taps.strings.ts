// The words of the beat-tapping view (taps.ts), beside the big table as strings.ts is.
import { STRINGS } from "../../i18n.strings.ts";

/** English, Japanese, Korean */
export const TAP_ROWS: readonly (readonly [string, string, string])[] = [
  ["Tap the beats", "拍を教える", "박 짚어 주기"],
  ["Hear it again and tap along", "聴きながら拍をたたく", "다시 들으면서 박을 짚어 주세요"],
  ["Tap the screen or any piano key on every beat. The bar lines are drawn there, also where you slow down.",
    "拍ごとに画面かピアノの鍵盤をたたいてください。テンポが揺れても、その場所に小節線を引きます。",
    "박마다 화면이나 피아노 건반을 누르세요. 빠르기가 흔들려도 그 자리에 맞춰 마디를 긋습니다."],
  ["Tap once per", "どの音符ごとにたたくか", "어느 음표마다 누를까요"],
  ["When it is slow, tap every eighth note.", "遅い曲では8分音符ごとにたたいてください。", "느린 곡은 8분음표마다 누르는 것이 더 정확합니다."],
  ["The first tap is at", "最初にたたくのは", "처음 누르는 곳은"],
  ["Start of a bar", "小節の頭", "마디의 시작"],
  ["Tap {n} of the bar", "小節の{n}番目", "마디의 {n}번째"],
  ["Start tapping", "たたき始める", "짚기 시작"],
  ["Tap from the start", "最初からたたく", "처음부터 다시 짚기"],
  ["Go on from my taps", "前にたたいた拍から続ける", "전에 짚은 데서 이어서"],
  ["Change only the time signature", "拍子だけ変える", "박자표만 바꾸기"],
  ["Tap here", "ここをたたく", "여기를 톡톡"],
  ["Back one bar", "1小節戻る", "한 마디 뒤로"],
  ["Pause", "一時停止", "멈춤"],
  ["Go on", "続ける", "이어서"],
  ["A bar starts here", "今のが小節の頭", "방금이 마디 시작"],
  ["Finish here", "ここで終える", "여기서 끝내기"],
  ["Place", "位置", "위치"],
  ["{n} taps", "{n}回", "{n}번"],
  ["Paused. Choose a place; the taps after it are made again.", "一時停止中。位置を選ぶと、その後の拍をたたき直します。", "멈췄습니다. 위치를 고르면 그 뒤의 박을 다시 짚습니다."],
  ["Tap at least four beats.", "4拍以上たたいてください。", "네 번 이상 짚어 주세요."],
  ["Not connected: it moves on the screen without sound.", "未接続です。音は出さず、画面で動きを見せます。", "연결되지 않아 소리 없이 화면으로만 보여 줍니다."],
  ["This recording could not be written down as a score.", "この録音は楽譜にできませんでした。", "이 녹음을 악보로 바꾸지 못했습니다."],
  ["The new score", "新しい楽譜", "새 악보"],
  ["The old score", "前の楽譜", "이전 악보"],
  ["New", "新しい", "새 악보"],
  ["Before", "前の楽譜", "이전 악보"],
  ["Keep the new score", "新しい楽譜にする", "새 악보로 바꾸기"],
  ["Keep the old one", "前のままにする", "이전 악보 그대로"],
  ["Tap again", "もう一度たたく", "다시 짚기"],
  ["Bar start one tap earlier", "小節の頭を1つ前へ", "마디 시작을 하나 앞으로"],
  ["Bar start one tap later", "小節の頭を1つ後へ", "마디 시작을 하나 뒤로"],
  ["Bar start", "小節の頭", "마디 시작"],
  ["Missed taps put in: {n}.", "抜けた拍を{n}つ補いました。", "빠뜨린 박 {n}개를 넣었습니다."],
  ["Extra taps taken out: {n}.", "余分な拍を{n}つ除きました。", "더 짚은 박 {n}개를 뺐습니다."],
  ["Leave without the new score? Your {n} taps are lost. Do it once more to leave.", "新しい楽譜を残さずに閉じますか。たたいた{n}拍は消えます。もう一度で閉じます。", "새 악보를 남기지 않고 나갈까요? 짚은 {n}박이 사라집니다. 한 번 더 하면 나갑니다."],
  ["Count my taps as they are", "たたいた通りに数える", "짚은 그대로 세기"],
  ["The score is changed. The playing itself is as it was.", "楽譜を変えました。演奏そのものは変わりません。", "악보를 바꿨습니다. 연주 자체는 그대로입니다."],
  ["Changes you made in the old score by hand are not in the new one.", "前の楽譜に手で加えた変更は、新しい楽譜には入りません。", "이전 악보에서 손으로 고친 것은 새 악보에 들어가지 않습니다."],
];

export function addTapStrings(): void {
  for (const [en, ja, ko] of TAP_ROWS) {
    STRINGS.ja[en] ??= ja;
    STRINGS.ko[en] ??= ko;
  }
}
