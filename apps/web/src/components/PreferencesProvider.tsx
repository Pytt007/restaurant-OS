"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";

export type UiTheme = "light" | "dark";
export type UiLocale = "fr" | "en";

export const THEME_STORAGE_KEY = "ros_ui_theme";
export const LOCALE_STORAGE_KEY = "ros_ui_locale";
export const LOCALE_COOKIE_NAME = "ros_locale";

/**
 * Script minimal exécuté avant le premier rendu dans `<head>` pour éviter tout flash (FOUC)
 * lors du rechargement en mode sombre ou en anglais.
 * Défaut strict : thème `light`, langue `fr`.
 */
export const PREFERENCES_INIT_SCRIPT = `(function(){try{var t=localStorage.getItem('${THEME_STORAGE_KEY}');if(t==='dark'||t==='light'){document.documentElement.dataset.theme=t;}else{document.documentElement.dataset.theme='light';}var l=localStorage.getItem('${LOCALE_STORAGE_KEY}');if(l==='en'||l==='fr'){document.documentElement.lang=l;}}catch(e){}})();`;

export interface PreferencesContextValue {
  theme: UiTheme;
  locale: UiLocale;
  setTheme: (next: UiTheme) => void;
  toggleTheme: () => void;
  setLocale: (next: UiLocale) => void;
  toggleLocale: () => void;
}

const PreferencesContext = createContext<PreferencesContextValue>({
  theme: "light",
  locale: "fr",
  setTheme: () => undefined,
  toggleTheme: () => undefined,
  setLocale: () => undefined,
  toggleLocale: () => undefined,
});

function readStoredTheme(): UiTheme {
  if (typeof window === "undefined") return "light";
  try {
    const raw = window.localStorage.getItem(THEME_STORAGE_KEY);
    return raw === "dark" ? "dark" : "light";
  } catch {
    return "light";
  }
}

function readStoredLocale(): UiLocale {
  if (typeof window === "undefined") return "fr";
  try {
    const raw = window.localStorage.getItem(LOCALE_STORAGE_KEY);
    if (raw === "en" || raw === "fr") return raw;
  } catch {
    // Ignore storage block
  }
  return "fr";
}

function persistLocaleCookie(locale: UiLocale) {
  if (typeof document === "undefined") return;
  try {
    document.cookie = `${LOCALE_COOKIE_NAME}=${locale}; path=/; max-age=31536000; samesite=lax`;
  } catch {
    // Ignore cookie block
  }
}

export function PreferencesProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<UiTheme>("light");
  const [locale, setLocaleState] = useState<UiLocale>("fr");

  useEffect(() => {
    const savedTheme = readStoredTheme();
    const savedLocale = readStoredLocale();
    setThemeState(savedTheme);
    setLocaleState(savedLocale);
    document.documentElement.dataset.theme = savedTheme;
    document.documentElement.lang = savedLocale;
    persistLocaleCookie(savedLocale);
  }, []);

  const setTheme = useCallback((next: UiTheme) => {
    setThemeState(next);
    if (typeof document !== "undefined") {
      document.documentElement.dataset.theme = next;
    }
    try {
      window.localStorage.setItem(THEME_STORAGE_KEY, next);
    } catch {
      // Ignore storage block
    }
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next: UiTheme = prev === "dark" ? "light" : "dark";
      if (typeof document !== "undefined") {
        document.documentElement.dataset.theme = next;
      }
      try {
        window.localStorage.setItem(THEME_STORAGE_KEY, next);
      } catch {
        // Ignore storage block
      }
      return next;
    });
  }, []);

  const setLocale = useCallback((next: UiLocale) => {
    setLocaleState(next);
    if (typeof document !== "undefined") {
      document.documentElement.lang = next;
    }
    try {
      window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
    } catch {
      // Ignore storage block
    }
    persistLocaleCookie(next);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => {
      const next: UiLocale = prev === "fr" ? "en" : "fr";
      if (typeof document !== "undefined") {
        document.documentElement.lang = next;
      }
      try {
        window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
      } catch {
        // Ignore storage block
      }
      persistLocaleCookie(next);
      return next;
    });
  }, []);

  const value = useMemo<PreferencesContextValue>(
    () => ({ theme, locale, setTheme, toggleTheme, setLocale, toggleLocale }),
    [theme, locale, setTheme, toggleTheme, setLocale, toggleLocale],
  );

  return <PreferencesContext.Provider value={value}>{children}</PreferencesContext.Provider>;
}

export function usePreferences(): PreferencesContextValue {
  return useContext(PreferencesContext);
}

/**
 * Bouton compact de bascule Clair / Sombre (accessibilité WCAG AA, icône Soleil / Lune).
 */
export function ThemeToggle({
  tone = "dark",
  className = "",
}: {
  tone?: "dark" | "light";
  className?: string;
}) {
  const { theme, locale, toggleTheme } = usePreferences();
  const isDark = theme === "dark";
  const label = isDark
    ? locale === "en"
      ? "Switch to light mode"
      : "Passer en mode clair"
    : locale === "en"
      ? "Switch to dark mode"
      : "Passer en mode sombre";

  const toneClasses =
    tone === "dark"
      ? "border-white/15 bg-white/[0.08] text-white/90 hover:bg-white/15 hover:text-[#FFA33A]"
      : "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-ink)] hover:border-[var(--ros-brand-primary)] hover:bg-[var(--ros-brand-cream)]";

  return (
    <button
      type="button"
      onClick={toggleTheme}
      aria-label={label}
      aria-pressed={isDark}
      title={label}
      className={`inline-flex h-9 w-9 shrink-0 cursor-pointer items-center justify-center rounded-[10px] border transition-colors duration-150 ${toneClasses} ${className}`.trim()}
    >
      {isDark ? (
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <circle cx="12" cy="12" r="4" />
          <path d="M12 2v2m0 16v2M4.93 4.93l1.41 1.41m11.32 11.32 1.41 1.41M2 12h2m16 0h2M6.34 17.66l-1.41 1.41M19.07 4.93l-1.41 1.41" />
        </svg>
      ) : (
        <svg
          aria-hidden="true"
          width="16"
          height="16"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="2"
          strokeLinecap="round"
          strokeLinejoin="round"
        >
          <path d="M21 12.79A9 9 0 1 1 11.21 3a7 7 0 0 0 9.79 9.79Z" />
        </svg>
      )}
    </button>
  );
}

/**
 * Sélecteur compact de langue FR / EN (accessibilité WCAG AA).
 */
export function LanguageToggle({
  tone = "dark",
  className = "",
}: {
  tone?: "dark" | "light";
  className?: string;
}) {
  const { locale, toggleLocale } = usePreferences();
  const label =
    locale === "fr" ? "Switch language to English (EN)" : "Passer la langue en français (FR)";

  const toneClasses =
    tone === "dark"
      ? "border-white/15 bg-white/[0.08] text-white/90 hover:bg-white/15 hover:text-[#FFA33A]"
      : "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-ink)] hover:border-[var(--ros-brand-primary)] hover:bg-[var(--ros-brand-cream)]";

  return (
    <button
      type="button"
      onClick={toggleLocale}
      aria-label={label}
      title={label}
      className={`inline-flex h-9 shrink-0 cursor-pointer items-center justify-center rounded-[10px] border px-2.5 text-xs font-bold tracking-wide transition-colors duration-150 ${toneClasses} ${className}`.trim()}
    >
      <span className={locale === "fr" ? "text-[#FF8604]" : "opacity-60"}>FR</span>
      <span aria-hidden="true" className="mx-1 opacity-40">
        /
      </span>
      <span className={locale === "en" ? "text-[#FF8604]" : "opacity-60"}>EN</span>
    </button>
  );
}

/**
 * Groupe combiné Langue + Thème prêt à intégrer dans les en-têtes serveurs (RSC) ou clients.
 */
export function PreferenceControls({
  tone = "dark",
  className = "",
}: {
  tone?: "dark" | "light";
  className?: string;
}) {
  return (
    <div className={`inline-flex items-center gap-1.5 ${className}`.trim()}>
      <LanguageToggle tone={tone} />
      <ThemeToggle tone={tone} />
    </div>
  );
}
