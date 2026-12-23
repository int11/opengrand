// Japanese and Korean of the recording view and the recordings kept by it, where they are not in i18n.strings.ts: that
// table is also in the piano panel's bundle, which has neither and a size limit (as ../musicimport.strings.ts).
import { STRINGS } from "../../i18n.strings.ts";

/** English, Japanese, Korean */
export const REC_ROWS: readonly (readonly [string, string, string])[] = [
  ["Kept in the app on this device, not in the piano", "この端末のアプリに保存(ピアノの中ではありません)", "이 기기의 앱에 저장한 녹음 (피아노 안이 아님)"],
  ["The connection to the piano was lost, so the recording ended there.", "ピアノとの接続が切れたため、録音はそこで終わりました。", "피아노 연결이 끊겨 녹음을 거기서 끝냈습니다."],
  ["The connection to the piano was lost: the score is paused.", "ピアノとの接続が切れたため、再生を一時停止しました。", "피아노 연결이 끊겨 재생을 멈췄습니다."],
  ["This recording could not be written down as a score. The playing itself is safe: it stays in My recordings, and opening it there tries again.",
    "この録音は楽譜にできませんでした。演奏そのものは「マイ録音」に残っていて、そこで開くともう一度楽譜にします。",
    "이 녹음을 악보로 바꾸지 못했습니다. 연주 자체는 「내 녹음」에 남아 있고, 거기서 열면 다시 바꿔 봅니다."],
  ["This recording could not be written down as a score. The playing itself is safe in My recordings, and can be saved from there as a MIDI file.",
    "この録音は楽譜にできませんでした。演奏そのものは「マイ録音」にあり、そこから MIDI ファイルとして保存できます。",
    "이 녹음을 악보로 바꾸지 못했습니다. 연주 자체는 「내 녹음」에 있고, 거기서 MIDI 파일로 저장할 수 있습니다."],
  ["The app closed while you were recording. What you had played is in My recordings: {name}", "録音中にアプリが閉じました。それまでの演奏は「マイ録音」にあります: {name}", "녹음하는 중에 앱이 닫혔습니다. 그때까지 친 연주를 「내 녹음」에 되살렸습니다: {name}"],
  // the tempo in the score view
  ["The score has no tempo mark: this is an estimate.", "楽譜に速度の指示がないため、推定した速さです。", "악보에 빠르기 표시가 없어 추정한 빠르기입니다."],
  ["The score has no tempo mark: it plays at the usual ♩ = 120.", "楽譜に速度の指示がないため、標準の ♩ = 120 で演奏します。", "악보에 빠르기 표시가 없어 기본값 ♩ = 120으로 연주합니다."],
  ["Sixteenth note", "16分音符", "16분음표"], ["Eighth note", "8分音符", "8분음표"], ["Dotted eighth note", "付点8分音符", "점8분음표"], ["Quarter note", "4分音符", "4분음표"],
  ["Dotted quarter note", "付点4分音符", "점4분음표"], ["Half note", "2分音符", "2분음표"], ["Dotted half note", "付点2分音符", "점2분음표"],
  // also in ../musicimport.strings.ts, which a score opened from the recovery message comes before
  ["Writing the score…", "楽譜にしています…", "악보로 바꾸는 중…"],
  // the time signature of free playing: looked for in the playing
  ["Auto meter", "拍子 自動", "박자 자동"],
  ["Not a score yet", "まだ楽譜になっていません", "아직 악보로 바꾸지 않음"],
];

export function addRecStrings(): void {
  for (const [en, ja, ko] of REC_ROWS) {
    STRINGS.ja[en] ??= ja;
    STRINGS.ko[en] ??= ko;
  }
}
