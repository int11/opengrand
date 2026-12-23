// Japanese and Korean of the import sheet, the imported scores (musicimport.ts, musicimported.ts, importstore.ts), the
// card of the last score (musiclast.ts) and the wait for a long recording's score (scoreview/).
// Not in i18n.strings.ts: that table is also in the piano panel's bundle, which has no import and a size limit. A
// function, not a side effect of loading the module: the panel's bundle would keep the side effect.
import { t } from "../i18n.ts";
import type { ScoreFileError } from "../score/mxl.ts";
import { STRINGS } from "../i18n.strings.ts";

/** English, Japanese, Korean */
export const IMPORT_ROWS: readonly (readonly [string, string, string])[] = [
  // where each group of the Music tab is kept
  ["Come with this app, or imported by you and kept on this device", "アプリに入っている楽譜と、読み込んでこの端末に保存した楽譜", "앱에 들어 있는 악보와, 내가 가져와 이 기기에 저장한 악보"],
  ["Kept inside the piano, up to 10 songs", "ピアノの中に保存(10曲まで)", "피아노 안에 저장한 녹음 (10곡까지)"],
  ["Files on the USB memory in the piano", "ピアノに差したUSBメモリーのファイル", "피아노에 꽂은 USB 메모리의 파일"],
  ["Came with the piano; they cannot be changed", "ピアノに最初から入っている曲(変更できません)", "피아노에 처음부터 들어 있는 곡 (바꿀 수 없음)"],
  ["Imported scores", "読み込んだ楽譜", "가져온 악보"],
  ["All {n} imported scores", "読み込んだ楽譜 {n} 件をすべて表示", "가져온 악보 {n}개 모두 보기"],
  ["Score file", "楽譜ファイル", "악보 파일"],
  ["Piano audio", "ピアノの音源", "피아노 음원"],
  ["PDF or photo of sheet music", "PDF・写真の楽譜", "PDF · 사진 악보"],
  ["Or drop files here.", "ここにファイルをドロップすることもできます。", "파일을 여기에 끌어다 놓아도 됩니다."],
  ["This kind of file cannot be imported: {name}", "この種類のファイルは読み込めません: {name}", "가져올 수 없는 종류의 파일입니다: {name}"],
  ["{n} scores are now in Sheet music.", "{n} 件を「楽譜」に入れました。", "악보 {n}개를 「악보」에 넣었습니다."],
  ["The score cannot be kept here.", "この端末に楽譜を保存できません。", "악보를 이 기기에 저장하지 못했습니다."],
  ["Open it once", "今回だけ開く", "이번만 열기"],
  ["Delete the score {name}?", "楽譜「{name}」を削除しますか?", "악보 「{name}」을(를) 삭제할까요?"],
  ["This browser cannot keep imported scores (no IndexedDB).", "このブラウザは読み込んだ楽譜を保存できません(IndexedDB なし)。", "이 브라우저는 가져온 악보를 저장하지 못합니다(IndexedDB 없음)."],
  ["The browser does not let the app keep imported scores: {e}", "ブラウザが楽譜の保存を許可しません: {e}", "브라우저가 악보 저장을 막았습니다: {e}"],
  ["This device has no room left for the score.", "この端末に楽譜を保存する空きがありません。", "이 기기에 악보를 저장할 공간이 없습니다."],
  ["from bar {n}", "{n} 小節目から", "{n}마디부터 이어서"],
  ["Writing the score…", "楽譜にしています…", "악보로 바꾸는 중…"],
  ["This file lasts too long to be written as a score. It may hold a very long silence.", "このファイルは長すぎて楽譜にできません。とても長い無音が入っているかもしれません。", "이 파일은 너무 길어서 악보로 만들 수 없습니다. 아주 긴 침묵이 들어 있을 수 있습니다."],
  ["This score is too large to open.", "この楽譜は大きすぎて開けません。", "이 악보는 너무 커서 열 수 없습니다."],
  ["This score is too long to open with all its repeats.", "この楽譜は繰り返しを含めると長すぎて開けません。", "이 악보는 반복까지 더하면 너무 길어서 열 수 없습니다."],
  ["This file could not be opened.", "このファイルを開けませんでした。", "이 파일을 열지 못했습니다."],
  ["This audio file does not say how long it is, and it is too large to try. Save it as MP3 or WAV first.", "この音声ファイルは長さが分からず、大きすぎて試せません。先に MP3 か WAV で保存し直してください。", "이 음원 파일은 길이를 알 수 없고, 그냥 열기에는 너무 큽니다. 먼저 MP3나 WAV로 저장해 주세요."],
  ["The score is no longer there.", "この楽譜はもうありません。", "이 악보는 이제 없습니다."],
];

export function addImportStrings(): void {
  for (const [en, ja, ko] of IMPORT_ROWS) {
    STRINGS.ja[en] ??= ja;
    STRINGS.ko[en] ??= ko;
  }
}

/** What is wrong with a file readScoreFile() refused, for the reader. */
export function scoreFileProblem(e: ScoreFileError): string {
  if (e.code === "big") return t("This score is too large to open.");
  if (e.code === "long") return t("This score is too long to open with all its repeats.");
  if (e.code === "broken") return t("This score could not be read.");
  return t("This file is not a MusicXML score.");
}
