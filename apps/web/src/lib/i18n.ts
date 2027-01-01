"use client";

import { usePreferences, type UiLocale } from "@/components/PreferencesProvider";
import { useCallback, useMemo } from "react";

export function useI18n() {
  const { locale, setLocale, toggleLocale } = usePreferences();
  const isEn = locale === "en";

  const tr = useCallback(
    (fr: string, en: string): string => (isEn ? en : fr),
    [isEn],
  );

  return useMemo(
    () => ({
      locale,
      isEn,
      setLocale,
      toggleLocale,
      tr,
    }),
    [locale, isEn, setLocale, toggleLocale, tr],
  );
}

export function getIntlLocale(locale: UiLocale): string {
  return locale === "en" ? "en-GB" : "fr-FR";
}
