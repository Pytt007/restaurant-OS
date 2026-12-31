import type { MeResponseData } from "@ros/contracts";
import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from "react";
import { Platform } from "react-native";
import {
  ApiClientError,
  createRestaurantOsApiClient,
  type RestaurantOsApiClient,
} from "./api-client";
import { getDefaultApiBaseUrl, normalizeApiBaseUrl } from "./config";
import { clearOfflineSessionMemory } from "./offline-snapshot-cache";
import {
  API_URL_STORAGE_KEY,
  AUTH_TOKEN_STORAGE_KEY,
  mobileSecureStorage,
} from "./token-storage";

export type AuthStatus = "booting" | "unauthenticated" | "two_factor_required" | "authenticated";
export type AccessibleRestaurant = MeResponseData["restaurants"][number];

interface AuthContextValue {
  status: AuthStatus;
  me: MeResponseData | null;
  activeRestaurant: AccessibleRestaurant | null;
  apiBaseUrl: string;
  api: RestaurantOsApiClient;
  errorMessage: string | null;
  signIn: (email: string, password: string) => Promise<void>;
  verifyTotp: (code: string) => Promise<void>;
  verifyBackupCode: (code: string) => Promise<void>;
  cancelTwoFactor: () => void;
  switchRestaurant: (restaurantId: string) => Promise<void>;
  refreshMe: () => Promise<void>;
  setApiBaseUrl: (nextUrl: string) => Promise<string>;
  signOut: () => Promise<void>;
  hasPermission: (permissionCode: string) => boolean;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const [status, setStatus] = useState<AuthStatus>("booting");
  const [me, setMe] = useState<MeResponseData | null>(null);
  const [apiBaseUrl, setApiBaseUrlState] = useState<string>(() =>
    getDefaultApiBaseUrl(Platform.OS),
  );
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [challengeCookie, setChallengeCookie] = useState<string | null>(null);

  const apiBaseUrlRef = useRef(apiBaseUrl);
  apiBaseUrlRef.current = apiBaseUrl;

  const tokenRef = useRef<string | null>(null);

  const api = useMemo(
    () =>
      createRestaurantOsApiClient({
        getBaseUrl: () => apiBaseUrlRef.current,
        getToken: async () => {
          if (tokenRef.current) return tokenRef.current;
          const stored = await mobileSecureStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
          tokenRef.current = stored;
          return stored;
        },
      }),
    [],
  );

  const loadSessionAndProfile = useCallback(async () => {
    const profile = await api.getMe();
    setMe(profile);
    setStatus("authenticated");
    setErrorMessage(null);
  }, [api]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const storedUrl = await mobileSecureStorage.getItem(API_URL_STORAGE_KEY);
        if (storedUrl && active) {
          try {
            const normalized = normalizeApiBaseUrl(storedUrl);
            apiBaseUrlRef.current = normalized;
            setApiBaseUrlState(normalized);
          } catch {
            // Ignorer une URL corrompue
          }
        }

        const storedToken = await mobileSecureStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
        if (!storedToken) {
          if (active) setStatus("unauthenticated");
          return;
        }
        tokenRef.current = storedToken;
        const profile = await api.getMe();
        if (active) {
          setMe(profile);
          setStatus("authenticated");
          setErrorMessage(null);
        }
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 401) {
          tokenRef.current = null;
          await mobileSecureStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
        }
        if (active) {
          setMe(null);
          setStatus("unauthenticated");
        }
      }
    })();
    return () => {
      active = false;
    };
  }, [api]);

  const signIn = useCallback(
    async (email: string, password: string) => {
      setErrorMessage(null);
      const outcome = await api.signInWithEmail(email, password);
      if (outcome.status === "two_factor_required" || !outcome.token) {
        setChallengeCookie(outcome.challengeCookie);
        setStatus("two_factor_required");
        return;
      }
      tokenRef.current = outcome.token;
      await mobileSecureStorage.setItem(AUTH_TOKEN_STORAGE_KEY, outcome.token);
      await loadSessionAndProfile();
    },
    [api, loadSessionAndProfile],
  );

  const completeTwoFactor = useCallback(
    async (token: string) => {
      tokenRef.current = token;
      setChallengeCookie(null);
      await mobileSecureStorage.setItem(AUTH_TOKEN_STORAGE_KEY, token);
      await loadSessionAndProfile();
    },
    [loadSessionAndProfile],
  );

  const verifyTotp = useCallback(
    async (code: string) => {
      setErrorMessage(null);
      const token = await api.verifyTwoFactorTotp(code, challengeCookie);
      await completeTwoFactor(token);
    },
    [api, challengeCookie, completeTwoFactor],
  );

  const verifyBackupCode = useCallback(
    async (code: string) => {
      setErrorMessage(null);
      const token = await api.verifyTwoFactorBackupCode(code, challengeCookie);
      await completeTwoFactor(token);
    },
    [api, challengeCookie, completeTwoFactor],
  );

  const cancelTwoFactor = useCallback(() => {
    setChallengeCookie(null);
    setStatus("unauthenticated");
    setErrorMessage(null);
  }, []);

  const refreshMe = useCallback(async () => {
    await loadSessionAndProfile();
  }, [loadSessionAndProfile]);

  const switchRestaurant = useCallback(
    async (restaurantId: string) => {
      await api.setActiveRestaurant(restaurantId);
      await loadSessionAndProfile();
    },
    [api, loadSessionAndProfile],
  );

  const setApiBaseUrl = useCallback(async (nextUrl: string) => {
    const normalized = normalizeApiBaseUrl(nextUrl);
    apiBaseUrlRef.current = normalized;
    setApiBaseUrlState(normalized);
    await mobileSecureStorage.setItem(API_URL_STORAGE_KEY, normalized);
    return normalized;
  }, []);

  const signOut = useCallback(async () => {
    await api.signOut();
    tokenRef.current = null;
    clearOfflineSessionMemory();
    setChallengeCookie(null);
    setMe(null);
    setStatus("unauthenticated");
    setErrorMessage(null);
    await mobileSecureStorage.removeItem(AUTH_TOKEN_STORAGE_KEY);
  }, [api]);

  const activeRestaurant = useMemo(() => {
    if (!me || me.restaurants.length === 0) return null;
    if (me.activeRestaurantId) {
      const match = me.restaurants.find((r) => r.id === me.activeRestaurantId);
      if (match) return match;
    }
    return me.restaurants[0] ?? null;
  }, [me]);

  const hasPermission = useCallback(
    (permissionCode: string) => {
      if (!activeRestaurant) return false;
      return activeRestaurant.permissions.includes(permissionCode);
    },
    [activeRestaurant],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      me,
      activeRestaurant,
      apiBaseUrl,
      api,
      errorMessage,
      signIn,
      verifyTotp,
      verifyBackupCode,
      cancelTwoFactor,
      switchRestaurant,
      refreshMe,
      setApiBaseUrl,
      signOut,
      hasPermission,
    }),
    [
      status,
      me,
      activeRestaurant,
      apiBaseUrl,
      api,
      errorMessage,
      signIn,
      verifyTotp,
      verifyBackupCode,
      cancelTwoFactor,
      switchRestaurant,
      refreshMe,
      setApiBaseUrl,
      signOut,
      hasPermission,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) {
    throw new Error("useAuth doit être utilisé à l'intérieur de AuthProvider.");
  }
  return ctx;
}
