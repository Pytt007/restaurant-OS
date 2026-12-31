export const DEFAULT_LOCAL_ANDROID_API_URL = "http://10.0.2.2:3000";
export const DEFAULT_LOCAL_IOS_WEB_API_URL = "http://localhost:3000";

export const CLOUD_API_PRESETS = {
  staging: "https://restaurant-os-web-staging.cyborgaagence.workers.dev",
  production: "https://restaurant-os-web-prod.cyborgaagence.workers.dev",
} as const;

export type ConfigLocale = "fr" | "en";

export function normalizeApiBaseUrl(raw: string, locale: ConfigLocale = "fr"): string {
  const isEn = locale === "en";
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new Error(
      isEn
        ? "API server URL cannot be empty."
        : "L'URL du serveur API ne peut pas être vide.",
    );
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error(
      isEn
        ? "Invalid API URL (example: http://10.0.2.2:3000)."
        : "URL API invalide (exemple attendu : http://10.0.2.2:3000).",
    );
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error(
      isEn
        ? "Only http:// and https:// protocols are allowed."
        : "Seuls les protocoles http:// et https:// sont autorisés.",
    );
  }
  return `${parsed.protocol}//${parsed.host}${parsed.pathname === "/" ? "" : parsed.pathname}`.replace(
    /\/+$/,
    "",
  );
}

export function getDefaultApiBaseUrl(platformOS?: string): string {
  const configured = process.env.EXPO_PUBLIC_API_URL?.trim();
  if (configured) {
    try {
      return normalizeApiBaseUrl(configured);
    } catch {
      // Fallback ci-dessous si variable malformée
    }
  }
  if (platformOS === "android") {
    return DEFAULT_LOCAL_ANDROID_API_URL;
  }
  return DEFAULT_LOCAL_IOS_WEB_API_URL;
}

export function isLocalDevelopmentApiUrl(baseUrl: string): boolean {
  try {
    const parsed = new URL(baseUrl);
    return (
      parsed.hostname === "localhost" ||
      parsed.hostname === "127.0.0.1" ||
      parsed.hostname === "10.0.2.2" ||
      parsed.hostname.startsWith("192.168.") ||
      parsed.hostname.startsWith("10.")
    );
  } catch {
    return false;
  }
}

/**
 * Exige HTTPS pour toute URL distante (non locale) afin d'empêcher la transmission
 * de jetons Bearer ou de données clients en clair sur le réseau mobile.
 */
export function assertSecureRemoteApiUrl(rawUrl: string, locale: ConfigLocale = "fr"): string {
  const isEn = locale === "en";
  const normalized = normalizeApiBaseUrl(rawUrl, locale);
  const parsed = new URL(normalized);
  if (parsed.protocol !== "https:" && !isLocalDevelopmentApiUrl(normalized)) {
    throw new Error(
      isEn
        ? "HTTPS is required for any remote API server (http:// is reserved for local development)."
        : "HTTPS est obligatoire pour tout serveur API distant (http:// est réservé au développement local).",
    );
  }
  return normalized;
}

export function resolveRestaurantLogoUri(
  logoUrl: string | null | undefined,
  apiBaseUrl: string,
): string | null {
  if (!logoUrl || !logoUrl.trim()) return null;
  if (logoUrl.startsWith("http://") || logoUrl.startsWith("https://")) {
    return logoUrl;
  }
  const cleanBase = apiBaseUrl.replace(/\/+$/, "");
  const path = logoUrl.startsWith("/") ? logoUrl : `/${logoUrl}`;
  return `${cleanBase}${path}`;
}
