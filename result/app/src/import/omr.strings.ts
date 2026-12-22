// Japanese and Korean for the sheet-music import screen (omrpanel.ts). Kept beside it instead of in i18n.strings.ts:
// that table is also in the piano panel's bundle, which has no such screen and a size budget.
import { STRINGS } from "../i18n.strings.ts";

/** English, Japanese, Korean */
const ROWS: readonly (readonly [string, string, string])[] = [
  ["Cancelled.", "キャンセルしました。", "취소했습니다."],
  ["Another file is still being converted.", "別のファイルを変換中です。", "다른 파일을 아직 바꾸는 중입니다."],
  ["This file is not a PDF or a picture this app can read.", "このアプリで読める PDF や画像ではありません。", "이 앱이 읽을 수 있는 PDF나 사진이 아닙니다."],
  ["The files are too large (100 MB each, 300 MB together).", "ファイルが大きすぎます(1つ 100 MB、合計 300 MB まで)。", "파일이 너무 큽니다(하나에 100 MB, 모두 300 MB까지)."],
  ["Pick up to 60 files.", "ファイルは 60 個までです。", "파일은 60개까지 고를 수 있습니다."],
  ["The reader stopped answering, so it was ended.", "読み取りプログラムが応答しないため終了しました。", "판독 프로그램이 응답하지 않아 끝냈습니다."],
  ["No sheet music was found on the pages. A straight, evenly lit picture of the whole page works best.", "楽譜が見つかりませんでした。ページ全体を、まっすぐ、明るさにむらなく写した画像が適しています。", "악보를 찾지 못했습니다. 쪽 전체를 똑바로, 고르게 밝게 찍은 사진이 가장 잘 됩니다."],
  ["The reader was not found on this computer.", "このパソコンに読み取りプログラムがありません。", "이 컴퓨터에서 판독 프로그램을 찾지 못했습니다."],
  ["The reader failed.", "読み取りに失敗しました。", "판독 프로그램이 실패했습니다."],
  ["Downloading the reader's models (first time only)…", "読み取り用モデルをダウンロード中(初回のみ)…", "판독 모델을 받는 중(처음 한 번만)…"],
  ["Checking the bars…", "小節を確認中…", "마디를 확인하는 중…"],
  ["Reading page {n} of {m}…", "{m}ページ中 {n}ページ目を読み取り中…", "{m}쪽 중 {n}쪽을 읽는 중…"],
  ["Reading the page…", "ページを読み取り中…", "쪽을 읽는 중…"],
  ["Starting the reader…", "読み取りプログラムを起動中…", "판독 프로그램을 시작하는 중…"],
  ["No time signature was read at bar {n}. {s} fits the bars.", "{n}小節目で拍子記号を読み取れませんでした。小節の長さに合う {s} にしました。", "{n}마디에서 박자표를 읽지 못했습니다. 마디 길이에 맞는 {s}로 넣었습니다."],
  ["The time signature at bar {n} did not fit the bars. Changed to {s}.", "{n}小節目の拍子記号が小節の長さと合わないため {s} に変えました。", "{n}마디의 박자표가 마디 길이와 맞지 않아 {s}로 바꿨습니다."],
  ["Only one staff was found, so both hands are not told apart.", "五線が1段だけなので、両手を区別できません。", "오선이 한 줄뿐이라 두 손을 구분하지 못했습니다."],
  ["More than one instrument was found.", "複数の楽器パートが見つかりました。", "악기가 둘 이상 나왔습니다."],
  ["Read as triplets to fit the bar: {bars}", "小節に合うよう3連符として読んだ小節: {bars}", "길이가 맞도록 셋잇단음표로 읽은 마디: {bars}"],
  ["Extra rests taken out: {bars}", "余分な休符を取り除いた小節: {bars}", "남는 쉼표를 뺀 마디: {bars}"],
  ["This file could not be opened.", "このファイルを開けませんでした。", "이 파일을 열지 못했습니다."],
  ["Copied", "コピーしました", "복사했습니다"],
  ["Could not copy", "コピーできませんでした", "복사하지 못했습니다"],
  ["Sheet music from a PDF or photo", "PDF や写真から楽譜を作る", "PDF나 사진으로 악보 만들기"],
  ["This version of the desktop app cannot do this yet. Update the app first.", "このバージョンのデスクトップアプリではまだ使えません。先にアプリを更新してください。", "이 버전의 데스크톱 앱에서는 아직 안 됩니다. 앱을 먼저 업데이트하세요."],
  ["This works in the desktop app only.", "デスクトップアプリでのみ使えます。", "데스크톱 앱에서만 됩니다."],
  ["Reading notes from a picture takes a separate program and a computer's memory. A browser and a phone app cannot run one.", "画像から音符を読み取るには、別のプログラムとパソコンのメモリーが必要です。ブラウザーやスマートフォンのアプリでは動かせません。", "그림에서 음표를 읽으려면 별도 프로그램과 컴퓨터의 메모리가 필요합니다. 브라우저와 휴대폰 앱에서는 실행할 수 없습니다."],
  ["On your computer, convert the PDF or photos in the OpenGrand desktop app.", "パソコンの OpenGrand デスクトップアプリで PDF や写真を変換します。", "컴퓨터의 OpenGrand 데스크톱 앱에서 PDF나 사진을 바꿉니다."],
  ["Save the result as a file and send it to this device.", "結果をファイルに保存し、この端末に送ります。", "결과를 파일로 저장해 이 기기로 보냅니다."],
  ["Open the file here. MusicXML files (.musicxml, .mxl) open on every device.", "ここでファイルを開きます。MusicXML ファイル(.musicxml、.mxl)はどの端末でも開けます。", "여기서 그 파일을 엽니다. MusicXML 파일(.musicxml, .mxl)은 모든 기기에서 열립니다."],
  ["A free reader has to be installed first.", "先に無料の読み取りプログラムを入れてください。", "먼저 무료 판독 프로그램을 설치해야 합니다."],
  ["homr reads PDFs, scans and photos. It needs about 600 MB. Type these two lines into {app}:", "homr は PDF、スキャン、写真を読めます。約 600 MB 必要です。次の2行を {app} に入力してください。", "homr는 PDF, 스캔, 사진을 읽습니다. 약 600 MB가 필요합니다. 아래 두 줄을 {app}에 입력하세요."],
  ["a terminal", "ターミナル", "터미널"],
  ["Copy", "コピー", "복사"],
  ["Audiveris is the other choice: it has an installer and is faster, but it needs a clean PDF or a sharp, straight scan.", "もう1つは Audiveris です。インストーラーがあり速いのですが、きれいな PDF か、鮮明でまっすぐなスキャンが必要です。", "다른 방법은 Audiveris입니다. 설치 파일이 있고 더 빠르지만, 깨끗한 PDF나 선명하고 똑바른 스캔만 읽습니다."],
  ["Audiveris downloads", "Audiveris のダウンロード", "Audiveris 내려받기"],
  ["Add pages", "ページを追加", "쪽 추가"],
  ["Choose a PDF or photos", "PDF か写真を選ぶ", "PDF나 사진 고르기"],
  ["or drop them here", "ここにドロップしてもかまいません", "여기에 끌어다 놓아도 됩니다"],
  ["Pages are read from top to bottom.", "上から順に読み取ります。", "위에서부터 차례로 읽습니다."],
  ["Move {name} up", "{name} を上へ", "{name} 위로"],
  ["Move {name} down", "{name} を下へ", "{name} 아래로"],
  ["Remove {name}", "{name} を外す", "{name} 빼기"],
  ["Reader", "読み取りプログラム", "판독 프로그램"],
  ["homr (scans, photos, PDF)", "homr(スキャン、写真、PDF)", "homr(스캔, 사진, PDF)"],
  ["{name} (clean PDF or sharp scan, faster)", "{name}(きれいな PDF・鮮明なスキャン、速い)", "{name}(깨끗한 PDF·선명한 스캔, 더 빠름)"],
  ["Read the score", "楽譜を読み取る", "악보 읽기"],
  ["A page takes about half a minute on a fast PC, longer on others. You can keep using the app.", "速いPCで1ページ約30秒、ほかのPCではもっとかかります。その間もアプリを使えます。", "빠른 PC에서 한 쪽에 30초쯤, 다른 PC에서는 더 걸립니다. 그동안 앱을 계속 쓸 수 있습니다."],
  ["too long", "長すぎる", "너무 김"],
  ["too short", "短すぎる", "너무 짧음"],
  ["key signature changes", "調号が変わる", "조표가 바뀜"],
  ["impossible note", "ありえない音", "없는 음"],
  ["{n} bars read. Check {m} of them against the paper.", "{n}小節を読み取りました。うち {m}小節を元の楽譜と見比べてください。", "{n}마디를 읽었습니다. 그중 {m}마디를 원래 악보와 비교해 보세요."],
  ["{n} bars read. Nothing stood out.", "{n}小節を読み取りました。気になる小節はありません。", "{n}마디를 읽었습니다. 눈에 띄게 이상한 곳은 없습니다."],
  ["and {n} more", "ほか {n} 件", "그 밖에 {n}곳"],
  ["Only wrong lengths and odd key changes are found this way. A single wrong pitch is not, so play it through once.", "見つかるのは長さの合わない小節と不自然な調号の変化だけです。1音だけの間違いは分からないので、一度通して再生してください。", "길이가 맞지 않는 마디와 이상한 조표 변화만 찾아냅니다. 음 하나가 틀린 것은 찾지 못하니 한 번 끝까지 들어 보세요."],
  ["Open the score", "楽譜を開く", "악보 열기"],
  ["Could not save the file.", "ファイルを保存できませんでした。", "파일을 저장하지 못했습니다."],
  ["Save as a file", "ファイルに保存", "파일로 저장"],
  ["Another one", "別の楽譜", "다른 악보"],
];

/** Called by the screen, not at load time: a top-level loop would keep the rows in the panel's bundle. */
export function addOmrStrings(): void {
  for (const [en, ja, ko] of ROWS) {
    STRINGS.ja[en] ??= ja;
    STRINGS.ko[en] ??= ko;
  }
}
