/**
 * Helpers purs & transit client sécurisé pour l'acceptation des invitations collaborateurs (P0-2).
 *
 * Sécurité :
 * - `sanitizeRelativeNextPath` interdit tout open-redirect (pas de schéma, pas de `//`, pas de `\`).
 * - Le jeton en attente pendant une redirection `/connexion` ou `/inscription` utilise exclusivement
 *   `sessionStorage` (jamais `localStorage`, jamais les query params) et est purgé immédiatement après lecture,
 *   acceptation, annulation ou déconnexion.
 */

const PENDING_INVITE_STORAGE_KEY = "ros_pending_invite_token";
const TOKEN_REGEX = /^[A-Za-z0-9_-]{16,128}$/;

export function sanitizeRelativeNextPath(raw: string | null | undefined, fallback: string): string {
  if (!raw) return fallback;
  const trimmed = raw.trim();
  if (!trimmed.startsWith("/")) return fallback;
  if (trimmed.startsWith("//") || trimmed.includes("\\") || trimmed.includes("://")) {
    return fallback;
  }
  // Empêche les caractères de contrôle / espaces en tête
  if (/[\r\n\t\0]/.test(trimmed)) return fallback;
  return trimmed;
}

export function extractInvitationToken(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;

  const hashMatch = /#token=([A-Za-z0-9_-]{16,128})/.exec(trimmed);
  if (hashMatch?.[1]) return hashMatch[1];

  const paramMatch = /(?:^|[#?&])token=([A-Za-z0-9_-]{16,128})/.exec(trimmed);
  if (paramMatch?.[1]) return paramMatch[1];

  const pathMatch = /\/invitations\/([A-Za-z0-9_-]{16,128})(?:$|[/?#])/.exec(trimmed);
  if (pathMatch?.[1] && pathMatch[1] !== "rejoindre") {
    return pathMatch[1];
  }

  if (TOKEN_REGEX.test(trimmed)) return trimmed;
  return null;
}

export function storePendingInvitationToken(token: string): void {
  if (typeof window === "undefined") return;
  if (!TOKEN_REGEX.test(token)) return;
  try {
    window.sessionStorage.setItem(PENDING_INVITE_STORAGE_KEY, token);
  } catch {
    // Ignore si sessionStorage indisponible
  }
}

export function consumePendingInvitationToken(): string | null {
  if (typeof window === "undefined") return null;
  try {
    const stored = window.sessionStorage.getItem(PENDING_INVITE_STORAGE_KEY);
    window.sessionStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
    return stored && TOKEN_REGEX.test(stored) ? stored : null;
  } catch {
    return null;
  }
}

export function clearPendingInvitationToken(): void {
  if (typeof window === "undefined") return;
  try {
    window.sessionStorage.removeItem(PENDING_INVITE_STORAGE_KEY);
  } catch {
    // Ignore
  }
}
