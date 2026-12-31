import type { MeResponseData } from "@ros/contracts";
import React, {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Platform } from "react-native";
import { useMobilePreferences } from "../theme/preferences-context";
import {
  ApiClientError,
  createRestaurantOsApiClient,
  type RestaurantOsApiClient,
} from "./api-client";
import { assertSecureRemoteApiUrl, getDefaultApiBaseUrl } from "./config";
import {
  loadOfflineMeProfile,
  purgeAllOfflineSnapshots,
  saveOfflineMeProfile,
} from "./offline-snapshot-cache";
import {
  API_URL_STORAGE_KEY,
  AUTH_TOKEN_STORAGE_KEY,
  mobileSecureStorage,
} from "./token-storage";

export type AuthStatus =
  | "booting"
  | "unauthenticated"
  | "two_factor_required"
  | "authenticated";
export type AccessibleRestaurant = MeResponseData["restaurants"][number];

interface AuthContextValue {
  status: AuthStatus;
  me: MeResponseData | null;
  activeRestaurant: AccessibleRestaurant | null;
  apiBaseUrl: string;
  api: RestaurantOsApiClient;
  errorMessage: string | null;
  isOfflineBoot: boolean;
  signIn: (email: string, password: string) => Promise<void>;
  verifyTotp: (code: string) => Promise<void>;
  verifyBackupCode: (code: string) => Promise<void>;
  cancelTwoFactor: () => void;
  switchRestaurant: (restaurantId: string) => Promise<void>;
  refreshMe: () => Promise<void>;
  setApiBaseUrl: (nextUrl: string) => Promise<string>;
  signOut: () => Promise<void>;
  hasPermission: (permissionCode: string) => boolean;
  getAuthenticatedImageHeaders: (
    imageUri: string | null | undefined,
  ) => Record<string, string> | undefined;
}

const AuthContext = createContext<AuthContextValue | null>(null);

export function AuthProvider({ children }: { children: React.ReactNode }) {
  const { locale } = useMobilePreferences();
  const localeRef = useRef(locale);
  localeRef.current = locale;

  const [status, setStatus] = useState<AuthStatus>("booting");
  const statusRef = useRef<AuthStatus>("booting");
  statusRef.current = status;

  const [me, setMe] = useState<MeResponseData | null>(null);
  const [apiBaseUrl, setApiBaseUrlState] = useState<string>(() =>
    getDefaultApiBaseUrl(Platform.OS),
  );
  const [sessionToken, setSessionToken] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [challengeCookie, setChallengeCookie] = useState<string | null>(null);
  const [isOfflineBoot, setIsOfflineBoot] = useState<boolean>(false);

  const apiBaseUrlRef = useRef(apiBaseUrl);
  apiBaseUrlRef.current = apiBaseUrl;

  const tokenRef = useRef<string | null>(null);
  const clearingSessionRef = useRef(false);

  const clearLocalSession = useCallback(async (reasonMessage: string | null = null) => {
    if (clearingSessionRef.current) return;
    clearingSessionRef.current = true;
    try {
      tokenRef.current = null;
      setSessionToken(null);
      setChallengeCookie(null);
      setMe(null);
      setIsOfflineBoot(false);
      setErrorMessage(reasonMessage);
      setStatus("unauthenticated");
      await Promise.all([
        mobileSecureStorage.removeItem(AUTH_TOKEN_STORAGE_KEY).catch(() => undefined),
        purgeAllOfflineSnapshots(),
      ]);
    } finally {
      clearingSessionRef.current = false;
    }
  }, []);

  const api = useMemo(
    () =>
      createRestaurantOsApiClient({
        getBaseUrl: () => apiBaseUrlRef.current,
        getLocale: () => localeRef.current,
        isWebPlatform: Platform.OS === "web",
        getToken: async () => {
          if (tokenRef.current) return tokenRef.current;
          const stored = await mobileSecureStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
          tokenRef.current = stored;
          return stored;
        },
        onUnauthorized: () => {
          if (statusRef.current === "authenticated") {
            void clearLocalSession(
              localeRef.current === "en"
                ? "Your session has expired. Please sign in again."
                : "Votre session a expiré. Veuillez vous reconnecter.",
            );
          }
        },
      }),
    [clearLocalSession],
  );

  const loadSessionAndProfile = useCallback(async () => {
    const profile = await api.getMe();
    setMe(profile);
    setIsOfflineBoot(false);
    setStatus("authenticated");
    setErrorMessage(null);
    void saveOfflineMeProfile(profile);
  }, [api]);

  useEffect(() => {
    let active = true;
    (async () => {
      try {
        const storedUrl = await mobileSecureStorage.getItem(API_URL_STORAGE_KEY);
        if (storedUrl && active) {
          try {
            const secured = assertSecureRemoteApiUrl(storedUrl, localeRef.current);
            apiBaseUrlRef.current = secured;
            setApiBaseUrlState(secured);
          } catch {
            // Ignorer une URL stockée invalide ou non-HTTPS distante
          }
        }

        const storedToken = await mobileSecureStorage.getItem(AUTH_TOKEN_STORAGE_KEY);
        if (!storedToken) {
          if (active) setStatus("unauthenticated");
          return;
        }
        tokenRef.current = storedToken;
        if (active) setSessionToken(storedToken);
        const profile = await api.getMe();
        if (active) {
          setMe(profile);
          setIsOfflineBoot(false);
          setStatus("authenticated");
          setErrorMessage(null);
          void saveOfflineMeProfile(profile);
        }
      } catch (err) {
        if (err instanceof ApiClientError && err.status === 401) {
          await clearLocalSession(null);
          return;
        }

        // Démarrage à froid hors-ligne (4G coupée) : restaure le profil chiffré pour accéder au cache salle/réservations
        const cachedMe = await loadOfflineMeProfile();
        if (active && cachedMe?.payload) {
          setMe(cachedMe.payload);
          setIsOfflineBoot(true);
          setStatus("authenticated");
          setErrorMessage(null);
          return;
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
  }, [api, clearLocalSession]);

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
      setSessionToken(outcome.token);
      await mobileSecureStorage.setItem(AUTH_TOKEN_STORAGE_KEY, outcome.token);
      await loadSessionAndProfile();
    },
    [api, loadSessionAndProfile],
  );

  const completeTwoFactor = useCallback(
    async (token: string) => {
      tokenRef.current = token;
      setSessionToken(token);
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

  const setApiBaseUrl = useCallback(
    async (nextUrl: string) => {
      const secured = assertSecureRemoteApiUrl(nextUrl, localeRef.current);
      const previousUrl = apiBaseUrlRef.current;
      const urlChanged = secured !== previousUrl;
      const previousToken = tokenRef.current;

      apiBaseUrlRef.current = secured;
      setApiBaseUrlState(secured);
      await mobileSecureStorage.setItem(API_URL_STORAGE_KEY, secured);

      // Sécurité : changer d'environnement API (ex. Staging -> Prod) invalide la session et purge le cache
      if (urlChanged && (previousToken || statusRef.current === "authenticated")) {
        await clearLocalSession(
          localeRef.current === "en"
            ? "API environment changed. Please sign in again."
            : "Environnement API modifié. Veuillez vous reconnecter.",
        );
      }
      return secured;
    },
    [clearLocalSession],
  );

  const signOut = useCallback(async () => {
    const previousToken = tokenRef.current;
    // Purge immédiate côté appareil (ne jamais bloquer la déconnexion sur un réseau 4G figé)
    await clearLocalSession(null);
    if (previousToken) {
      void api.signOut(previousToken);
    }
  }, [api, clearLocalSession]);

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
      if (activeRestaurant.isPrimaryOwner) return true;
      return activeRestaurant.permissions.includes(permissionCode);
    },
    [activeRestaurant],
  );

  const getAuthenticatedImageHeaders = useCallback(
    (imageUri: string | null | undefined): Record<string, string> | undefined => {
      if (!imageUri || !sessionToken || Platform.OS === "web") return undefined;
      const cleanBase = apiBaseUrl.replace(/\/+$/, "");
      // N'injecte le jeton Bearer QUE vers la route privée `/api/v1/restaurants/.../logo` du même serveur API
      if (imageUri.startsWith(`${cleanBase}/api/v1/restaurants/`)) {
        return { Authorization: `Bearer ${sessionToken}` };
      }
      return undefined;
    },
    [apiBaseUrl, sessionToken],
  );

  const value = useMemo<AuthContextValue>(
    () => ({
      status,
      me,
      activeRestaurant,
      apiBaseUrl,
      api,
      errorMessage,
      isOfflineBoot,
      signIn,
      verifyTotp,
      verifyBackupCode,
      cancelTwoFactor,
      switchRestaurant,
      refreshMe,
      setApiBaseUrl,
      signOut,
      hasPermission,
      getAuthenticatedImageHeaders,
    }),
    [
      status,
      me,
      activeRestaurant,
      apiBaseUrl,
      api,
      errorMessage,
      isOfflineBoot,
      signIn,
      verifyTotp,
      verifyBackupCode,
      cancelTwoFactor,
      switchRestaurant,
      refreshMe,
      setApiBaseUrl,
      signOut,
      hasPermission,
      getAuthenticatedImageHeaders,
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
