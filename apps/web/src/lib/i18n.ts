"use client";

import { usePreferences, type UiLocale } from "@/components/PreferencesProvider";

export function useI18n() {
  const { locale, setLocale, toggleLocale } = usePreferences();
  const isEn = locale === "en";

  function tr(fr: string, en: string): string {
    return isEn ? en : fr;
  }

  return {
    locale,
    isEn,
    setLocale,
    toggleLocale,
    tr,
  };
}

export function getIntlLocale(locale: UiLocale): string {
  return locale === "en" ? "en-GB" : "fr-FR";
}
