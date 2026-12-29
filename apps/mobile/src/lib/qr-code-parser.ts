/**
 * Extrait et normalise un code d'enregistrement (`ROS-…`, `EVT-…` ou `PASS-…`)
 * depuis n'importe quel contenu de QR Code (code brut, lien privé de réservation, ou URL avec paramètre).
 */
export function extractCheckInCodeFromQrPayload(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;

  // 1. Recherche explicite d'un motif ROS-XXXX, EVT-XXXX ou PASS-XXXX dans le texte ou l'URL
  const directMatch = /\b((?:ROS|EVT|PASS)-[A-Z0-9]{4,24})\b/i.exec(trimmed);
  if (directMatch?.[1]) {
    return directMatch[1].toUpperCase();
  }

  // 2. Si c'est une URL contenant ?ref= ou ?code=
  try {
    const parsed = new URL(trimmed);
    const paramCode =
      parsed.searchParams.get("code") ??
      parsed.searchParams.get("ticket") ??
      parsed.searchParams.get("pass") ??
      parsed.searchParams.get("ref");
    if (paramCode && /^[A-Z0-9-]{4,32}$/i.test(paramCode.trim())) {
      return paramCode.trim().toUpperCase();
    }
  } catch {
    // Pas une URL — continuer
  }

  // 3. Code alphanumérique brut court saisi ou scanné
  const cleanRaw = trimmed.toUpperCase();
  if (/^[A-Z0-9-]{4,32}$/.test(cleanRaw)) {
    return cleanRaw;
  }

  return null;
}

export function formatXofMobile(amountXof: number, locale: "fr" | "en" = "fr"): string {
  const safe = Math.round(Number.isFinite(amountXof) ? amountXof : 0);
  const formatted = String(safe).replace(/\B(?=(\d{3})+(?!\d))/g, locale === "en" ? "," : " ");
  return `${formatted} FCFA`;
}
