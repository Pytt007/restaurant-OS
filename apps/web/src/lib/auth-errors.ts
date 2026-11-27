/**
 * Traduction française homogène des erreurs d'authentification Better Auth (FIX-06).
 * Ne contourne ni n'affaiblit aucune règle de sécurité ni aucun rate limiting (429).
 */

export interface AuthErrorPayload {
  readonly code?: string;
  readonly message?: string;
  readonly error?: {
    readonly code?: string;
    readonly message?: string;
  };
}

export function formatAuthErrorFr(
  status: number,
  payload: AuthErrorPayload | null | undefined,
  context: "login" | "signup" | "totp" | "backup",
): string {
  if (status === 429) {
    return "Trop de tentatives récentes. Veuillez patienter une minute avant de réessayer.";
  }

  const rawCode = (payload?.code ?? payload?.error?.code ?? "").trim().toUpperCase();
  const rawMessage = (payload?.message ?? payload?.error?.message ?? "").trim();
  const normalizedMessage = rawMessage.toLowerCase();

  if (
    rawCode === "TOO_MANY_REQUESTS" ||
    normalizedMessage.includes("too many requests") ||
    normalizedMessage.includes("rate limit")
  ) {
    return "Trop de tentatives récentes. Veuillez patienter une minute avant de réessayer.";
  }

  if (
    rawCode === "INVALID_EMAIL_OR_PASSWORD" ||
    rawCode === "INVALID_CREDENTIALS" ||
    normalizedMessage.includes("invalid email or password") ||
    normalizedMessage.includes("invalid password")
  ) {
    return "Adresse e-mail ou mot de passe incorrect.";
  }

  if (
    rawCode === "USER_ALREADY_EXISTS" ||
    rawCode === "USER_ALREADY_EXISTS_USE_ANOTHER_EMAIL" ||
    normalizedMessage.includes("user already exists") ||
    normalizedMessage.includes("already exists")
  ) {
    return "Un compte existe déjà avec cette adresse e-mail.";
  }

  if (
    rawCode === "INVALID_EMAIL" ||
    normalizedMessage.includes("invalid email") ||
    normalizedMessage.includes("email is required")
  ) {
    return "Veuillez saisir une adresse e-mail valide.";
  }

  if (
    rawCode === "PASSWORD_TOO_SHORT" ||
    normalizedMessage.includes("password too short") ||
    normalizedMessage.includes("password must be at least")
  ) {
    return "Le mot de passe doit contenir au moins 10 caractères.";
  }

  if (
    rawCode === "PASSWORD_TOO_LONG" ||
    normalizedMessage.includes("password too long")
  ) {
    return "Le mot de passe dépasse la longueur maximale autorisée.";
  }

  if (
    rawCode === "INVALID_TWO_FACTOR_CODE" ||
    rawCode === "INVALID_CODE" ||
    rawCode === "OTP_EXPIRED" ||
    normalizedMessage.includes("invalid code") ||
    normalizedMessage.includes("invalid totp")
  ) {
    return context === "backup"
      ? "Code de secours invalide ou déjà utilisé."
      : "Code d'authentification à 6 chiffres invalide ou expiré.";
  }

  if (
    rawCode === "INVALID_BACKUP_CODE" ||
    normalizedMessage.includes("invalid backup code")
  ) {
    return "Code de secours invalide ou déjà utilisé.";
  }

  if (
    rawCode === "SESSION_EXPIRED" ||
    normalizedMessage.includes("session expired") ||
    normalizedMessage.includes("unauthorized")
  ) {
    return "Votre session a expiré. Veuillez recommencer la connexion.";
  }

  if (status >= 500) {
    return "Le service d'authentification est momentanément indisponible. Veuillez réessayer.";
  }

  if (context === "login") return "Adresse e-mail ou mot de passe incorrect.";
  if (context === "signup") {
    return "Impossible de créer le compte. Vérifiez les informations saisies.";
  }
  if (context === "totp") return "Code TOTP invalide ou expiré.";
  return "Code de secours invalide ou déjà utilisé.";
}
