import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { mobileSecureStorage } from "../lib/token-storage";
import { ROS_DARK_TOKENS, ROS_LIGHT_TOKENS, type RosMobilePalette } from "./tokens";

export type MobileTheme = "light" | "dark";
export type MobileLocale = "fr" | "en";

const THEME_KEY = "ros_mobile_theme";
const LOCALE_KEY = "ros_mobile_locale";

export interface MobilePreferencesContextValue {
  theme: MobileTheme;
  locale: MobileLocale;
  tokens: RosMobilePalette;
  setTheme: (next: MobileTheme) => void;
  toggleTheme: () => void;
  setLocale: (next: MobileLocale) => void;
  toggleLocale: () => void;
}

const MobilePreferencesContext = createContext<MobilePreferencesContextValue>({
  theme: "light",
  locale: "fr",
  tokens: ROS_LIGHT_TOKENS,
  setTheme: () => undefined,
  toggleTheme: () => undefined,
  setLocale: () => undefined,
  toggleLocale: () => undefined,
});

export function MobilePreferencesProvider({ children }: { children: ReactNode }) {
  const [theme, setThemeState] = useState<MobileTheme>("light");
  const [locale, setLocaleState] = useState<MobileLocale>("fr");

  useEffect(() => {
    let active = true;
    void (async () => {
      try {
        const [savedTheme, savedLocale] = await Promise.all([
          mobileSecureStorage.getItem(THEME_KEY),
          mobileSecureStorage.getItem(LOCALE_KEY),
        ]);
        if (!active) return;
        if (savedTheme === "dark" || savedTheme === "light") setThemeState(savedTheme);
        if (savedLocale === "en" || savedLocale === "fr") setLocaleState(savedLocale);
      } catch {
        // Ignore storage read error
      }
    })();
    return () => {
      active = false;
    };
  }, []);

  const setTheme = useCallback((next: MobileTheme) => {
    setThemeState(next);
    void mobileSecureStorage.setItem(THEME_KEY, next).catch(() => undefined);
  }, []);

  const toggleTheme = useCallback(() => {
    setThemeState((prev) => {
      const next: MobileTheme = prev === "dark" ? "light" : "dark";
      void mobileSecureStorage.setItem(THEME_KEY, next).catch(() => undefined);
      return next;
    });
  }, []);

  const setLocale = useCallback((next: MobileLocale) => {
    setLocaleState(next);
    void mobileSecureStorage.setItem(LOCALE_KEY, next).catch(() => undefined);
  }, []);

  const toggleLocale = useCallback(() => {
    setLocaleState((prev) => {
      const next: MobileLocale = prev === "fr" ? "en" : "fr";
      void mobileSecureStorage.setItem(LOCALE_KEY, next).catch(() => undefined);
      return next;
    });
  }, []);

  const tokens = theme === "dark" ? ROS_DARK_TOKENS : ROS_LIGHT_TOKENS;

  const value = useMemo<MobilePreferencesContextValue>(
    () => ({ theme, locale, tokens, setTheme, toggleTheme, setLocale, toggleLocale }),
    [theme, locale, tokens, setTheme, toggleTheme, setLocale, toggleLocale],
  );

  return (
    <MobilePreferencesContext.Provider value={value}>
      {children}
    </MobilePreferencesContext.Provider>
  );
}

export function useMobilePreferences(): MobilePreferencesContextValue {
  return useContext(MobilePreferencesContext);
}
