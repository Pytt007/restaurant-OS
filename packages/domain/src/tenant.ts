/**
 * Restaurant OS — Règles métier pures L01 (Organisations, Restaurants, Fuseau IANA)
 * Références : DEC-013, DEC-016, DEC-064
 * Aucune dépendance DB, Next.js ou React.
 */

export const DEFAULT_RESTAURANT_TIMEZONE = "Africa/Abidjan" as const;

export const RESTAURANT_SLUG_REGEX = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

export function normalizeRestaurantSlug(raw: string): string {
  return raw
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .replace(/-{2,}/g, "-");
}

export function isValidRestaurantSlug(slug: string): boolean {
  return slug.length >= 3 && slug.length <= 64 && RESTAURANT_SLUG_REGEX.test(slug);
}

/**
 * Valide qu'une chaîne correspond à un identifiant IANA reconnu (ex. Africa/Abidjan, Europe/Paris).
 * Exigé par DEC-064 / ADR A10.
 */
export function isValidIanaTimezone(timezone: string): boolean {
  const trimmed = timezone.trim();
  if (!trimmed || trimmed.length > 64) return false;
  try {
    Intl.DateTimeFormat("fr-FR", { timeZone: trimmed });
    return true;
  } catch {
    return false;
  }
}

/**
 * Invariant DEC-013 & DEC-016 :
 * Un nouveau restaurant démarre toujours en état `draft` (non activé).
 * L'essai Pro de 14 jours ne commence jamais à la création du compte ou du brouillon.
 */
export function canStartAutomaticTrial(input: {
  organizationTrialClaimedAt: Date | null;
  restaurantStatus: "draft" | "active" | "suspended" | "closed";
}): boolean {
  return input.organizationTrialClaimedAt === null && input.restaurantStatus === "active";
}
