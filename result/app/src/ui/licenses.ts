// 「오픈소스 라이선스」 (Information): the license and notice files that ship with the app, read inside the app - a page
// of their own would unload it and drop the piano link. scripts/build.mjs puts them into dist/ (licenses/, next to the
// score library's and the audio models' own). Not in the panel's bundle (__NO_SCORE__): see docs/NOTICE, "The piano panel".
import { t } from "../i18n.ts";
import { STRINGS } from "../i18n.strings.ts";
import { h } from "./dom.ts";

/** file in dist/ · what it is, translated below (names of programs and licenses stay as they are) */
export const LICENSE_FILES: readonly (readonly [string, string])[] = [
  ["licenses/NOTICE.txt", "OpenGrand and everything it contains (NOTICE)"],
  ["licenses/GPL-3.0.txt", "OpenGrand: GNU GPL v3"],
  ["licenses/LICENSE-EXCEPTION.txt", "OpenGrand: additional permission"],
  ["score-library/NOTICE", "Sheet music: credits"],
  ["score-library/SOURCES.md", "Sheet music: sources of every piece"],
  ["licenses/LGPL-3.0.txt", "Verovio: GNU LGPL v3"],
  ["licenses/verovio-parts.txt", "Verovio: parts and fonts"],
  ["audio-models/NOTICE.txt", "Audio to score: ONNX Runtime, Basic Pitch, Transkun"],
  ["licenses/onnxruntime-parts.txt", "ONNX Runtime: parts"],
  ["licenses/android-parts.txt", "Android app: libraries"],
  ["licenses/Apache-2.0.txt", "Apache License 2.0"],
];

/** English, Japanese, Korean. Not in i18n.strings.ts: that table is shared with the panel's bundle. */
export const LICENSE_ROWS: readonly (readonly [string, string, string])[] = [
  ["Open-source licenses", "オープンソースライセンス", "오픈소스 라이선스"],
  ["This file could not be read.", "このファイルを読めませんでした。", "이 파일을 읽지 못했습니다."],
  ["OpenGrand and everything it contains (NOTICE)", "OpenGrand と同梱物すべて (NOTICE)", "OpenGrand와 함께 들어 있는 모든 것 (NOTICE)"],
  ["OpenGrand: additional permission", "OpenGrand: 追加の許可", "OpenGrand: 추가 허가"],
  ["Sheet music: credits", "楽譜: クレジット", "악보: 만든 사람과 출처"],
  ["Sheet music: sources of every piece", "楽譜: 曲ごとの出典", "악보: 곡마다 가져온 곳"],
  ["Verovio: parts and fonts", "Verovio: 部品とフォント", "Verovio: 부품과 글꼴"],
  ["Audio to score: ONNX Runtime, Basic Pitch, Transkun", "音源から楽譜へ: ONNX Runtime、Basic Pitch、Transkun", "음원을 악보로: ONNX Runtime, Basic Pitch, Transkun"],
  ["ONNX Runtime: parts", "ONNX Runtime: 部品", "ONNX Runtime: 부품"],
  ["Android app: libraries", "Android アプリ: ライブラリ", "안드로이드 앱: 라이브러리"],
];

export function licensesRow(): HTMLElement {
  for (const [en, ja, ko] of LICENSE_ROWS) {
    STRINGS.ja[en] ??= ja;
    STRINGS.ko[en] ??= ko;
  }
  return h("div", { class: "row" }, h("span", { class: "lbl" }, t("Open-source licenses")),
    h("button", { type: "button", id: "licenses-open", onclick: open }, t("Show")));
}

function open(): void {
  const dlg = h("dialog", { class: "sheet lic", id: "licenses", "aria-labelledby": "licenses-title" });
  const title = h("h3", { id: "licenses-title" }, t("Open-source licenses"));
  const body = h("div", {});
  const list = () => {
    title.textContent = t("Open-source licenses");
    body.replaceChildren(h("div", { class: "list" }, ...LICENSE_FILES.map(([file, name]) =>
      h("button", { type: "button", class: "item", "data-file": file, onclick: () => void show(file, t(name)) }, t(name)))));
  };
  const show = async (file: string, name: string) => {
    const text = h("pre", { tabindex: 0, "aria-busy": "true" }, "…");
    const back = h("button", { type: "button", class: "mu-quiet", "data-act": "lic-back", onclick: list }, `‹ ${t("Back")}`);
    title.textContent = name;
    body.replaceChildren(back, text);
    back.focus();
    dlg.scrollTop = 0;
    try {
      const r = await fetch(`./${file}`);
      if (!r.ok) throw new Error(String(r.status));
      text.textContent = await r.text();
    } catch {
      text.textContent = t("This file could not be read.");
    }
    text.removeAttribute("aria-busy");
  };
  list();
  dlg.addEventListener("close", () => dlg.remove()); // Escape and the platform's back gesture close it too
  dlg.append(title, body, h("button", { type: "button", "data-act": "lic-close", onclick: () => dlg.close() }, t("Close")));
  document.body.append(dlg);
  dlg.showModal();
}
