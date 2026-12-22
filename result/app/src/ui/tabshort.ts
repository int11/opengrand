// Short tab names for the bottom row of a phone (styles.css: shown under 600 px). Eight tabs share 390 px, 48 px each:
// "Metronome", "Bluetooth" or 「ミュージック」 pushed Settings and Information off the screen. The full name stays the
// button's name (title, aria-label) and the heading of the tab. Korean names fit as they are. Not in the panel's bundle.
import type { Lang } from "../i18n.ts";
import type { TabId } from "../state/settings.ts";

const SHORT: Partial<Record<Lang, Partial<Record<TabId, string>>>> = {
  en: { metronome: "Tempo", technician: "Tech", bluetooth: "BT", settings: "Setup", info: "Info" },
  ja: { music: "音楽", metronome: "テンポ", technician: "調整", bluetooth: "BT" },
};
export const tabShort = (lang: Lang, id: TabId): string | undefined => SHORT[lang]?.[id];
