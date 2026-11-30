/**
 * Validation contextualisée des numéros de téléphone (P1-4) :
 * - Accepte tous les numéros internationaux E.164 valides (+225…, +33…, +221…, +1…, etc.).
 * - Tolère les espaces, tirets, points et parenthèses lors de la saisie (normalisés avant envoi).
 * - Fournit des messages compréhensibles et une suggestion rapide pour les formats locaux
 *   ivoiriens (10 chiffres commençant par 01 / 05 / 07) ou préfixes « 00 ».
 */

export const PHONE_FIELD_HINT_FR =
  "Format international avec indicatif pays (ex. +225 07 01 02 03 04 ou +33 6 12 34 56 78).";

export const E164_PHONE_REGEX = /^\+[1-9][0-9]{6,15}$/;

export function normalizePhoneInput(raw: string): string {
  return raw.trim().replace(/[\s().-]+/g, "");
}

export type PhoneValidationResult =
  | { valid: true; normalized: string }
  | { valid: false; message: string; suggestion?: string };

export function validatePhoneInputFr(raw: string): PhoneValidationResult {
  const trimmed = raw.trim();
  if (!trimmed) {
    return { valid: true, normalized: "" };
  }

  const cleaned = normalizePhoneInput(trimmed);

  // Caractères non autorisés (lettres, symboles hors + en tête)
  if (!/^\+?[0-9]+$/.test(cleaned)) {
    return {
      valid: false,
      message:
        "Numéro de téléphone invalide : utilisez uniquement l'indicatif « + » suivi de chiffres (ex. +225 07 01 02 03 04).",
    };
  }

  // Cas 1 : Numéro déjà au format E.164 international valide
  if (E164_PHONE_REGEX.test(cleaned)) {
    return { valid: true, normalized: cleaned };
  }

  // Cas 2 : Préfixe international « 00 » (ex. 002250701020304 -> +2250701020304)
  if (/^00[1-9][0-9]{6,15}$/.test(cleaned)) {
    const suggestion = `+${cleaned.slice(2)}`;
    return {
      valid: false,
      message: `Remplacez « 00 » par « + » pour le format international (ex. ${suggestion}).`,
      suggestion,
    };
  }

  // Cas 3 : Format local ivoirien à 10 chiffres (01 / 05 / 07 / 21 / 25 / 27…)
  if (/^0[1257][0-9]{8}$/.test(cleaned)) {
    const suggestion = `+225${cleaned}`;
    return {
      valid: false,
      message: `Format local détecté : ajoutez l'indicatif Côte d'Ivoire (+225), par exemple ${suggestion}, ou l'indicatif de votre pays (+33, +221…).`,
      suggestion,
    };
  }

  // Cas 4 : Indicatif pays saisi sans le signe « + » (ex. 2250701020304)
  if (/^[1-9][0-9]{6,15}$/.test(cleaned)) {
    const suggestion = `+${cleaned}`;
    return {
      valid: false,
      message: `Ajoutez le signe « + » devant l'indicatif pays (ex. ${suggestion}).`,
      suggestion,
    };
  }

  // Cas 5 : Numéro local générique commençant par 0 (autre pays ou longueur incomplète)
  if (cleaned.startsWith("0")) {
    return {
      valid: false,
      message:
        "Numéro local sans indicatif pays : saisissez le format international commençant par « + » (ex. +2250701020304 en Côte d'Ivoire, +33612345678 en France).",
    };
  }

  // Cas 6 : Indicatif +225 trop court ou trop long
  if (cleaned.startsWith("+225")) {
    return {
      valid: false,
      message:
        "Numéro ivoirien incomplet ou trop long : indiquez +225 suivi des 10 chiffres locaux (ex. +2250701020304).",
    };
  }

  // Cas 7 : Trop court ou trop long après « + »
  return {
    valid: false,
    message:
      "Format téléphone international invalide : commencez par « + » suivi de 7 à 15 chiffres avec l'indicatif pays (ex. +2250701020304 ou +33612345678).",
  };
}

export interface ApiValidationDetail {
  field?: string;
  reason?: string;
}

/**
 * Extrait un message compréhensible d'une erreur API `{ error: { code, message, details } }`
 * sans jamais masquer les raisons métier de validation champ par champ (P1-4).
 */
export function extractDetailedApiErrorMessage(
  error:
    | {
        code?: string;
        message?: string;
        details?: ApiValidationDetail[];
      }
    | undefined,
  fallback: string,
): string {
  if (!error) return fallback;
  const baseMessage = error.message?.trim() ?? "";
  if (Array.isArray(error.details) && error.details.length > 0) {
    const formattedDetails = error.details
      .map((d) => {
        const reason = d.reason?.trim();
        if (!reason) return null;
        const field = d.field?.trim();
        if (field && field !== "body" && !reason.toLowerCase().includes(field.toLowerCase())) {
          return `${reason} (${field})`;
        }
        return reason;
      })
      .filter((r): r is string => Boolean(r));
    if (formattedDetails.length > 0) {
      const firstDetail = formattedDetails[0]!;
      if (
        baseMessage &&
        baseMessage !== "Les données soumises sont invalides." &&
        !firstDetail.includes(baseMessage)
      ) {
        return `${baseMessage} (${firstDetail})`;
      }
      return firstDetail;
    }
  }
  return baseMessage || fallback;
}
