export const MAX_RESTAURANT_LOGO_BYTES = 512 * 1024; // 512 Ko
export const ALLOWED_LOGO_MIME_TYPES = ["image/png", "image/jpeg", "image/webp"] as const;
export type AllowedLogoMimeType = (typeof ALLOWED_LOGO_MIME_TYPES)[number];

export interface ValidatedLogoPayload {
  bytes: Uint8Array;
  mimeType: AllowedLogoMimeType;
  sizeBytes: number;
}

export type LogoValidationResult =
  | { ok: true; data: ValidatedLogoPayload }
  | { ok: false; code: "INVALID_INPUT" | "PAYLOAD_TOO_LARGE"; message: string };

/**
 * Détecte le format d'image exclusivement à partir des octets magiques (magic bytes).
 * Refuse strictement SVG, HTML, GIF, ICO, scripts ou polyglots.
 */
export function detectLogoMimeFromMagicBytes(bytes: Uint8Array): AllowedLogoMimeType | null {
  if (bytes.length < 12) return null;

  // PNG : 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return "image/png";
  }

  // JPEG : FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return "image/jpeg";
  }

  // WebP : RIFF....WEBP
  if (
    bytes[0] === 0x52 &&
    bytes[1] === 0x49 &&
    bytes[2] === 0x46 &&
    bytes[3] === 0x46 &&
    bytes[8] === 0x57 &&
    bytes[9] === 0x45 &&
    bytes[10] === 0x42 &&
    bytes[11] === 0x50
  ) {
    return "image/webp";
  }

  return null;
}

function decodeBase64ToBytes(base64: string): Uint8Array | null {
  const cleaned = base64.replace(/\s+/g, "");
  if (!cleaned || cleaned.length % 4 !== 0 || !/^[A-Za-z0-9+/]+={0,2}$/.test(cleaned)) {
    return null;
  }
  try {
    if (typeof Buffer !== "undefined") {
      return new Uint8Array(Buffer.from(cleaned, "base64"));
    }
    const bin = atob(cleaned);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  } catch {
    return null;
  }
}

export function validateLogoBytes(bytes: Uint8Array): LogoValidationResult {
  if (bytes.byteLength === 0) {
    return {
      ok: false,
      code: "INVALID_INPUT",
      message: "Le fichier logo est vide.",
    };
  }
  if (bytes.byteLength > MAX_RESTAURANT_LOGO_BYTES) {
    return {
      ok: false,
      code: "PAYLOAD_TOO_LARGE",
      message: "Le logo dépasse la taille maximale autorisée (512 Ko).",
    };
  }
  const detected = detectLogoMimeFromMagicBytes(bytes);
  if (!detected) {
    return {
      ok: false,
      code: "INVALID_INPUT",
      message: "Format d'image non pris en charge. Utilisez un fichier PNG, JPEG ou WebP.",
    };
  }
  return {
    ok: true,
    data: {
      bytes,
      mimeType: detected,
      sizeBytes: bytes.byteLength,
    },
  };
}

export function validateLogoDataUrl(dataUrl: string): LogoValidationResult {
  const trimmed = dataUrl.trim();
  const match = /^data:(image\/(?:png|jpeg|jpg|webp));base64,([A-Za-z0-9+/=\s]+)$/i.exec(trimmed);
  if (!match?.[2]) {
    return {
      ok: false,
      code: "INVALID_INPUT",
      message: "Format de logo invalide. Sélectionnez une image PNG, JPEG ou WebP.",
    };
  }
  // Vérification rapide de borne supérieure avant décodage complet
  if (match[2].length > Math.ceil((MAX_RESTAURANT_LOGO_BYTES * 4) / 3) + 64) {
    return {
      ok: false,
      code: "PAYLOAD_TOO_LARGE",
      message: "Le logo dépasse la taille maximale autorisée (512 Ko).",
    };
  }
  const bytes = decodeBase64ToBytes(match[2]);
  if (!bytes) {
    return {
      ok: false,
      code: "INVALID_INPUT",
      message: "Contenu d'image encodé invalide.",
    };
  }
  return validateLogoBytes(bytes);
}

/**
 * URL publique mise en cache du logo d'un établissement actif (pour `/r/{slug}`, `/widget/{slug}`,
 * `/reservations/{ref}`, reçus et e-mails).
 */
export function buildRestaurantLogoPublicUrl(
  slug: string,
  logoUpdatedAt: Date | string | null | undefined,
): string | null {
  if (!logoUpdatedAt || !slug) return null;
  const ts =
    logoUpdatedAt instanceof Date
      ? logoUpdatedAt.getTime()
      : Number.isFinite(Date.parse(logoUpdatedAt))
        ? Date.parse(logoUpdatedAt)
        : 0;
  if (!ts) return null;
  return `/api/v1/public/restaurants/${encodeURIComponent(slug)}/logo?v=${ts}`;
}

/**
 * URL authentifiée du logo pour l'espace équipe (fonctionne même en statut `draft`).
 */
export function buildRestaurantLogoStaffUrl(
  restaurantId: string,
  logoUpdatedAt: Date | string | null | undefined,
): string | null {
  if (!logoUpdatedAt || !restaurantId) return null;
  const ts =
    logoUpdatedAt instanceof Date
      ? logoUpdatedAt.getTime()
      : Number.isFinite(Date.parse(logoUpdatedAt))
        ? Date.parse(logoUpdatedAt)
        : 0;
  if (!ts) return null;
  return `/api/v1/restaurants/${encodeURIComponent(restaurantId)}/logo?v=${ts}`;
}

/**
 * URL absolue du logo public pour intégration dans les e-mails HTML clients.
 */
export function buildAbsoluteRestaurantLogoUrl(
  appUrl: string | null | undefined,
  slug: string,
  logoUpdatedAt: Date | string | null | undefined,
): string | null {
  const relative = buildRestaurantLogoPublicUrl(slug, logoUpdatedAt);
  if (!relative || !appUrl) return null;
  const base = appUrl.trim().replace(/\/+$/, "");
  if (!/^https?:\/\//i.test(base)) return null;
  return `${base}${relative}`;
}

/**
 * Détecte une colonne `logo_*` non encore migrée (`42703`) afin d'éviter toute erreur 500
 * transitoire entre un déploiement applicatif et l'application de la migration 0018.
 */
export function isMissingLogoColumnError(error: unknown): boolean {
  const pgCode =
    typeof error === "object" && error !== null && "code" in error
      ? String((error as { code?: unknown }).code)
      : "";
  const msg = error instanceof Error ? error.message : String(error ?? "");
  return pgCode === "42703" && /logo_(?:bytes|mime_type|updated_at)/i.test(msg);
}
