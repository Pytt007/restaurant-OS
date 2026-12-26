export const DEFAULT_LOCAL_ANDROID_API_URL = "http://10.0.2.2:3000";
export const DEFAULT_LOCAL_IOS_WEB_API_URL = "http://localhost:3000";

export function normalizeApiBaseUrl(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) {
    throw new Error("L'URL du serveur API ne peut pas être vide.");
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error("URL API invalide (exemple attendu : http://10.0.2.2:3000).");
  }
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
    throw new Error("Seuls les protocoles http:// et https:// sont autorisés.");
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
export function assertSecureRemoteApiUrl(rawUrl: string): string {
  const normalized = normalizeApiBaseUrl(rawUrl);
  const parsed = new URL(normalized);
  if (parsed.protocol !== "https:" && !isLocalDevelopmentApiUrl(normalized)) {
    throw new Error(
      "HTTPS est obligatoire pour tout serveur API distant (http:// est réservé au développement local).",
    );
  }
  return normalized;
}
