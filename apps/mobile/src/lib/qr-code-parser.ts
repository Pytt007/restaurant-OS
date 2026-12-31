/**
 * Extrait et normalise un code d'enregistrement DJI' (`ROS-…`, `EVT-…` ou `PASS-…`)
 * depuis un QR Code client (code brut, lien privé `/reservations/ROS-…#token=…`, ou URL à paramètre).
 * Rejette tout QR générique externe (Wi-Fi, menu tiers, code produit) pour éviter de fermer
 * la caméra sur un faux positif.
 */
export function extractCheckInCodeFromQrPayload(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Recherche explicite d'un motif officiel ROS-XXXX, EVT-XXXX ou PASS-XXXX dans le texte ou l'URL
  const directMatch = /\b((?:ROS|EVT|PASS)-[A-Z0-9]{3,28})\b/i.exec(trimmed);
  if (directMatch?.[1]) {
    return directMatch[1].toUpperCase();
  }

  // 2. Si c'est une URL contenant ?code=, ?ticket=, ?pass= ou ?ref= avec un préfixe DJI' valide
  try {
    const parsed = new URL(trimmed);
    const paramCode =
      parsed.searchParams.get("code") ??
      parsed.searchParams.get("ticket") ??
      parsed.searchParams.get("pass") ??
      parsed.searchParams.get("ref");
    if (paramCode) {
      const candidate = paramCode.trim().toUpperCase();
      if (/^(?:ROS|EVT|PASS)-[A-Z0-9-]{3,28}$/.test(candidate)) {
        return candidate;
      }
    }
  } catch {
    // Pas une URL — continuer
  }

  // 3. Code brut saisi ou scanné : doit impérativement porter un préfixe métier DJI'
  const cleanRaw = trimmed.toUpperCase();
  if (/^(?:ROS|EVT|PASS)-[A-Z0-9-]{3,28}$/.test(cleanRaw)) {
    return cleanRaw;
  }

  return null;
}

export const MAX_POS_BILL_XOF = 100_000_000;

/**
 * Parse strictement un montant en FCFA (devise entière sans centimes) :
 * - Accepte les chiffres purs (`"45000"` -> `45000`) et les séparateurs d'espaces (`"45 000"`).
 * - Accepte les séparateurs de milliers exacts par groupes de 3 chiffres (`"45.000"`, `"45,000"`, `"1.250.000"` -> `45000`, `1250000`).
 * - Rejette (`null`) toute saisie décimale ambiguë (`"45.5"`, `"45,50"`), texte parasite (`"45abc"`), valeur négative ou > 100 000 000 FCFA.
 */
export function parseStrictXofAmount(raw: string): number | null {
  const trimmed = raw.trim().replace(/[\s\u00A0\u202F]+/g, "");
  if (!trimmed) return null;

  let digitsOnly: string;
  if (/^\d+$/.test(trimmed)) {
    digitsOnly = trimmed;
  } else if (/^\d{1,3}([.,]\d{3})+$/.test(trimmed)) {
    const sep = trimmed.includes(".") ? "." : ",";
    // Refuse un mélange incohérent de `.` et `,` dans le même nombre
    if (trimmed.includes(".") && trimmed.includes(",")) {
      return null;
    }
    digitsOnly = trimmed.split(sep).join("");
  } else {
    return null;
  }

  const parsed = Number(digitsOnly);
  if (!Number.isSafeInteger(parsed) || parsed < 0 || parsed > MAX_POS_BILL_XOF) {
    return null;
  }
  return parsed;
}

export function formatXofMobile(amountXof: number, locale: "fr" | "en" = "fr"): string {
  const safe = Math.round(Number.isFinite(amountXof) ? amountXof : 0);
  const formatted = String(safe).replace(/\B(?=(\d{3})+(?!\d))/g, locale === "en" ? "," : " ");
  return `${formatted} FCFA`;
}
