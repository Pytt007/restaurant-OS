export interface LegalEntityConfig {
  readonly isPublished: boolean;
  readonly companyName: string | null;
  readonly address: string | null;
  readonly rccmNcc: string | null;
  readonly directorName: string | null;
  readonly contactEmail: string | null;
  readonly lastUpdated: string;
}

/**
 * Résout la configuration des mentions légales depuis les variables serveur.
 * Fail-closed : le bandeau « Document provisoire (pré-commercialisation) » reste affiché
 * tant que `LEGAL_PUBLISHED="true"` ET les 5 champs d'identification légale ne sont pas tous renseignés.
 */
export function getLegalEntityConfig(
  env: Readonly<Record<string, string | undefined>> = process.env,
): LegalEntityConfig {
  const companyName = env.LEGAL_COMPANY_NAME?.trim() || null;
  const address = env.LEGAL_ADDRESS?.trim() || null;
  const rccmNcc = env.LEGAL_RCCM_NCC?.trim() || null;
  const directorName = env.LEGAL_DIRECTOR_NAME?.trim() || null;
  const contactEmail = env.LEGAL_CONTACT_EMAIL?.trim() || null;
  const requestedPublish = env.LEGAL_PUBLISHED?.trim().toLowerCase() === "true";

  const isPublished =
    requestedPublish &&
    Boolean(companyName && address && rccmNcc && directorName && contactEmail);

  const lastUpdated =
    env.LEGAL_LAST_UPDATED?.trim() ||
    (isPublished ? "Décembre 2026" : "Décembre 2026 (version pré-commercialisation)");

  return {
    isPublished,
    companyName,
    address,
    rccmNcc,
    directorName,
    contactEmail,
    lastUpdated,
  };
}
