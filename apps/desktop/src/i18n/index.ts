import i18n from "i18next";
import { initReactI18next } from "react-i18next";
import en from "./en/common.json";
import fr from "./fr/common.json";

export const SUPPORTED_LANGUAGES = ["en", "fr"] as const;
export type Language = (typeof SUPPORTED_LANGUAGES)[number];

/** Each language in its own name (endonym), never translated. */
export const LANGUAGE_NAMES: Record<Language, string> = {
  en: "English",
  fr: "Français", // lang-check: ignore
};

export function detectLanguage(): Language {
  const params = new URLSearchParams(globalThis.location?.search ?? "");
  const forced = params.get("lang");
  if (forced === "en" || forced === "fr") return forced;
  const nav = globalThis.navigator?.language?.toLowerCase() ?? "en";
  return nav.startsWith("fr") ? "fr" : "en";
}

void i18n.use(initReactI18next).init({
  resources: { en: { common: en }, fr: { common: fr } },
  lng: detectLanguage(),
  fallbackLng: "en",
  defaultNS: "common",
  interpolation: { escapeValue: false },
});

export default i18n;
