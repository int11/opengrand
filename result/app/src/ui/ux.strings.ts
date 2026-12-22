// Japanese and Korean of what only the app shows (the notice above a tab while no piano is connected, the score view's
// bar picking and bars to check, jobs, the list's filters). Not in i18n.strings.ts: that table is also in the piano
// panel's bundle, which has none of these and a size limit (see musicimport.strings.ts).
import { STRINGS } from "../i18n.strings.ts";

/** English, Japanese, Korean */
export const UX_ROWS: readonly (readonly [string, string, string])[] = [
  // connectgate.ts
  ["Connect to the piano to use these controls. You can look around without it.", "ピアノに接続すると操作できます。接続しなくても見ることはできます。", "피아노에 연결하면 조작할 수 있습니다. 연결하지 않아도 둘러볼 수는 있습니다."],
  // scoreview/topiano.ts
  ["The piano's songs could not be read: {e}.", "ピアノの曲を読み込めませんでした: {e}。", "피아노 곡을 읽지 못했습니다: {e}."],
  // scoreview/pickbar.ts, strip.ts
  ["Tap the first bar to repeat.", "くり返しの最初の小節をタップしてください。", "반복을 시작할 마디를 누르세요."],
  ["From {bar}. Now tap the last bar.", "{bar}から。次に最後の小節をタップしてください。", "{bar}부터. 이제 마지막 마디를 누르세요."],
  ["{n} bars from here", "ここから{n}小節", "여기부터 {n}마디"],
  ["Repeating {a} to {b}. Drag the ends to change.", "{a}〜{b}をくり返します。端をドラッグして変えられます。", "{a}부터 {b}까지 반복합니다. 양 끝을 끌어 바꿀 수 있습니다."],
  ["Repeating {a} to {b} without the earlier ending. Drag the ends to change.", "{a}〜{b}を前の番号のカッコを抜いてくり返します。端をドラッグして変えられます。", "{a}부터 {b}까지, 앞 번호 괄호는 빼고 반복합니다. 양 끝을 끌어 바꿀 수 있습니다."],
  ["Repeat bars", "区間リピート", "구간 반복"],
  // scoreview/checkbar.ts
  ["Bars to check", "確認する小節", "확인할 마디"],
  ["{n} bars to check against the paper", "紙の楽譜と見くらべる小節: {n}", "종이 악보와 견줘 볼 마디 {n}개"],
  ["Previous bar to check", "前の確認する小節", "이전 확인할 마디"],
  ["Next bar to check", "次の確認する小節", "다음 확인할 마디"],
  // importjobs.ts, musicimport.ts, musicimported.ts
  ["You can close this. It goes on, and the score is put in Sheet music.", "閉じても処理は続き、できた楽譜は「楽譜」に入ります。", "창을 닫아도 계속되고, 다 되면 「악보」에 들어갑니다."],
  ["The score is now in Sheet music.", "楽譜を「楽譜」に入れました。", "악보를 「악보」에 넣었습니다."],
  ["「{name}」 is now in Sheet music.", "「{name}」を「楽譜」に入れました。", "「{name}」을(를) 「악보」에 넣었습니다."],
  ["One at a time. Not taken: {name}", "一度に 1 つだけです。受け付けなかったファイル: {name}", "한 번에 하나만 바꿀 수 있습니다. 받지 않은 파일: {name}"],
  ["One after the other. Waiting: {name}", "1 つずつ変換します。順番待ち: {name}", "하나씩 차례로 바꿉니다. 기다리는 파일: {name}"],
  ["Waiting: {name}", "順番待ち: {name}", "기다리는 파일: {name}"],
  ["Not converted: {name}", "変換しなかったファイル: {name}", "바꾸지 않은 파일: {name}"],
  ["Converting…", "変換中…", "변환 중…"],
  ["Hide the bars to check", "確認する小節を隠す", "확인할 마디 숨기기"],
  ["Open it", "開く", "열기"],
  // musicscores.ts
  ["All levels", "すべてのレベル", "모든 난이도"],
  ["Difficulty", "難易度", "난이도"],
];

// Names from the protocol tables (tl()). Here and not in i18n.strings.ts: the piano's own screen has no room for them.
const JA_NAMES: Record<string, string> = {
  "Touch Curve": "タッチカーブ", "Damper Resonance": "ダンパーレゾナンス", "Damper Noise": "ダンパーノイズ", "String Resonance": "ストリングレゾナンス",
  "Undamped String Resonance": "開放弦レゾナンス", "Cabinet Resonance": "キャビネットレゾナンス", "Key Off Effect": "キーオフエフェクト", "Fall-back Noise": "フォールバックノイズ",
  "Hammer Noise": "ハンマーノイズ", "Hammer Delay": "ハンマーディレイ", "Topboard": "大屋根", "Decay Time": "ディケイタイム", "Release Time": "リリースタイム",
  "Minimum Touch": "ミニマムタッチ", "Stretch Tuning": "ストレッチチューニング", "Key Volume": "鍵盤ごとの音量", "Half Pedal Adjust": "ハーフペダル調整",
  "Soft Pedal Depth": "ソフトペダルの深さ", "Damper Hold": "ダンパーホールド", "Default": "標準", "Noiseless": "ノイズなし", "Deep Resonance": "深い共鳴",
  "Light Resonance": "軽い共鳴", "Soft": "ソフト", "Brilliant": "ブリリアント", "Clean": "クリーン", "Full": "フル", "Dark": "ダーク", "Rich": "リッチ",
  "Historical": "ヒストリカル", "Light1": "ライト1", "Light2": "ライト2", "Light3": "ライト3", "Light4": "ライト4", "Heavy1": "ヘビー1", "Heavy2": "ヘビー2",
  "Heavy3": "ヘビー3", "Heavy4": "ヘビー4", "Mellow1": "メロウ1", "Mellow2": "メロウ2", "Dynamic": "ダイナミック", "Bright1": "ブライト1", "Bright2": "ブライト2",
  "High Damping": "高音域ダンピング", "Low Damping": "低音域ダンピング", "High & Low Damping": "高音・低音域ダンピング", "Center Damping": "中音域ダンピング", "Closed1": "クローズ1",
  "Closed2": "クローズ2", "Open1": "オープン1", "Open2": "オープン2", "Open3": "オープン3", "Wide": "ワイド", "Equal": "平均律", "Pure Major": "純正律（長調）",
  "Pure Minor": "純正律（短調）", "Pythagorean": "ピタゴラス音律", "Meantone": "中全音律", "Werckmeister": "ヴェルクマイスター", "Kirnberger": "キルンベルガー", "Classic": "クラシック",
  "Classic2": "クラシック2", "Romantic": "ロマンティック", "Jazz": "ジャズ", "Ballad": "バラード", "Vintage": "ビンテージ", "Boogie": "ブギ", "Natural": "ナチュラル",
  "Small Room": "小さな部屋", "Medium Room": "中くらいの部屋", "Large Room": "大きな部屋", "Studio": "スタジオ", "Wood Studio": "ウッドスタジオ", "Mellow Lounge": "メロウラウンジ",
  "Bright Lounge": "ブライトラウンジ", "Live Stage": "ライブステージ", "Echo": "エコー", "Room": "ルーム", "Lounge": "ラウンジ", "Small Hall": "小ホール",
  "Concert Hall": "コンサートホール", "Live Hall": "ライブホール", "Cathedral": "大聖堂", "Single": "シングル", "Dual": "デュアル", "Split": "スプリット", "4Hands": "連弾",
  "Electric Piano": "エレクトリックピアノ", "Organ": "オルガン", "Church Organ": "教会オルガン", "Harpsichord": "ハープシコード", "Mallets": "マレット", "Strings": "ストリングス",
  "Vocal": "ボーカル", "Pad": "パッド", "Bass": "ベース", "Guitar": "ギター", "8 Beat": "8 ビート", "8 Beat Rock": "8 ビートロック", "8 Beat Ballad": "8 ビートバラード",
  "8 Beat Swing": "8 ビートスウィング", "16 Beat": "16 ビート", "16 Beat Ballad": "16 ビートバラード", "16 Beat Dance": "16 ビートダンス", "16 Beat Swing": "16 ビートスウィング",
  "Triplet": "3 連", "Latin/Traditional": "ラテン/トラディショナル", "1Song": "1 曲", "All": "すべて", "Random": "ランダム", "Part1": "パート 1", "Part2": "パート 2",
  "Part1+Part2": "パート 1+2", "Flat": "フラット", "Brilliance": "ブリリアンス", "Bass Boost": "低音ブースト", "Bass Cut": "低音カット", "Mid Boost": "中音ブースト",
  "Loudness": "ラウドネス", "Bright": "ブライト", "Mellow": "メロウ", "Low": "低", "High": "高", "Forward": "前方", "Open": "開放型", "Semi-open": "半開放型",
  "Closed": "密閉型", "Inner-Ear": "インナーイヤー", "Canal": "カナル型", "On1": "オン1", "On2": "オン2", "Never": "しない", "15 Minutes": "15 分", "60 Minutes": "60 分",
  "120 Minutes": "120 分", "Panel+Volume": "パネル+音量", "Type 1": "タイプ 1", "Type 2": "タイプ 2", "Type 3": "タイプ 3", "Type 4": "タイプ 4", "Type 5": "タイプ 5",
};

export function addUxStrings(): void {
  for (const en in JA_NAMES) STRINGS.ja[en] ??= JA_NAMES[en];
  for (const [en, ja, ko] of UX_ROWS) {
    STRINGS.ja[en] ??= ja;
    STRINGS.ko[en] ??= ko;
  }
}
