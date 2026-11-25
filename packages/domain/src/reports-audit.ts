import { PLAN_ENTITLEMENTS_V42, type PlanCode } from "./index";

/**
 * Restaurant OS — Domaine pur Lot 12 (L12) :
 * - CRM Clients (minimisation PII, déduplication prudente sans fusion automatique risquée)
 * - Rapports Premium privés/partagés/readonly & copie propriétaire (REPORT-001..005, DEC-032/040/045/047/050)
 * - Neutralisation CSV sécurisée sur `report:export` (distinct de `data:export` — DEC-081)
 * - Journal d'audit Premium par familles & expurgation stricte des secrets (AUDIT-001..002, DEC-041/051/073)
 */

export const AUDIT_EVENT_FAMILIES = [
  "reservation",
  "reassignment",
  "staff",
  "permissions",
  "sensitive_settings",
  "reports",
  "crm",
  "saas_admin",
] as const;

export type AuditEventFamily = (typeof AUDIT_EVENT_FAMILIES)[number];

export const AUDIT_ACTOR_KINDS = [
  "staff",
  "owner",
  "guest",
  "system",
  "saas_admin",
] as const;

export type AuditActorKind = (typeof AUDIT_ACTOR_KINDS)[number];

export const AUDIT_FAMILY_LABELS_FR: Readonly<Record<AuditEventFamily, string>> = {
  reservation: "Réservation",
  reassignment: "Réaffectation",
  staff: "Collaborateurs",
  permissions: "Permissions",
  sensitive_settings: "Réglages sensibles",
  reports: "Rapports",
  crm: "CRM Clients",
  saas_admin: "Super Admin SaaS",
};

/**
 * Contrôles d'entitlements plan côté serveur (DEC-009, DEC-032, DEC-040, DEC-041).
 * - Starter : aucun rapport avancé/export, aucun rapport sauvegardé/partagé, aucun audit Premium.
 * - Pro : statistiques et export CSV basique autorisés (`advancedReportsAndExport: true`),
 *         sauvegarde/partage de rapports et journal d'audit strictement réservés Premium.
 * - Premium : accès complet sous réserve des permissions RBAC de l'acteur.
 */
export function canAccessAdvancedReportsAndExport(planCode: PlanCode): boolean {
  return PLAN_ENTITLEMENTS_V42[planCode].advancedReportsAndExport;
}

export function canAccessSavedAndSharedReports(planCode: PlanCode): boolean {
  return PLAN_ENTITLEMENTS_V42[planCode].savedAndSharedReports;
}

export function canAccessPremiumAuditLog(planCode: PlanCode): boolean {
  return PLAN_ENTITLEMENTS_V42[planCode].activityDashboardAndAuditLog;
}

export type ReportAccessReason =
  | "creator_active"
  | "creator_historical_readonly"
  | "shared_recipient_readonly"
  | "owner_historical_readonly"
  | "denied_plan"
  | "denied_permission"
  | "denied_share_revoked_or_role_lost"
  | "denied_private";

export interface ReportAccessEvaluationInput {
  planCode: PlanCode;
  actorUserId: string;
  actorMembershipStatus: "active" | "suspended" | "left";
  actorIsPrimaryOwner: boolean;
  actorPermissions: ReadonlySet<string>;
  reportCreatorUserId: string;
  creatorMembershipStatus: "active" | "suspended" | "left" | "missing";
  storedHistoricalReadonly: boolean;
  /** Partage non révoqué existant pour le membership courant de l'acteur */
  hasActiveShareForActor: boolean;
}

export interface ReportAccessEvaluation {
  isCreator: boolean;
  isHistoricalReadonly: boolean;
  canRead: boolean;
  canEdit: boolean;
  canShare: boolean;
  canRevokeShare: boolean;
  canCopy: boolean;
  canExport: boolean;
  /** True si un partage existant doit être révoqué immédiatement car le destinataire a perdu ses droits (REPORT-005). */
  mustRevokeActorShare: boolean;
  reason: ReportAccessReason;
}

/**
 * Évalue de manière déterministe toutes les capacités sur un rapport sauvegardé Premium :
 * - REPORT-001 (DEC-040) : privé par défaut — invisible aux autres membres sans partage explicite
 * - REPORT-002 (DEC-045) : partage explicite -> lecture seule dans le périmètre autorisé
 * - REPORT-003 (DEC-045) : destinataire partagé ne peut JAMAIS modifier l'original (`canEdit === false`)
 * - REPORT-004 (DEC-047) : créateur parti ou suspendu -> `historical_readonly = true`,
 *                          seul le propriétaire autorisé peut créer une copie modifiable (`canCopy === true`)
 * - REPORT-005 (DEC-050) : si un destinataire perd son rôle/permission `report:read` ou devient inactif,
 *                          son accès est immédiatement perdu et le partage doit être révoqué côté serveur.
 */
export function evaluateSavedReportAccess(
  input: ReportAccessEvaluationInput,
): ReportAccessEvaluation {
  const isCreator = input.actorUserId === input.reportCreatorUserId;
  const creatorIsActive = input.creatorMembershipStatus === "active";
  const isHistoricalReadonly = input.storedHistoricalReadonly || !creatorIsActive;

  const hasRead = input.actorPermissions.has("report:read");
  const hasCreate = input.actorPermissions.has("report:create");
  const hasEditOwn = input.actorPermissions.has("report:edit_own");
  const hasShare = input.actorPermissions.has("report:share");
  const hasExport = input.actorPermissions.has("report:export");

  const deniedBase: ReportAccessEvaluation = {
    isCreator,
    isHistoricalReadonly,
    canRead: false,
    canEdit: false,
    canShare: false,
    canRevokeShare: false,
    canCopy: false,
    canExport: false,
    mustRevokeActorShare: false,
    reason: "denied_private",
  };

  if (!canAccessSavedAndSharedReports(input.planCode)) {
    return { ...deniedBase, reason: "denied_plan" };
  }

  // Acteur inactif ou sans permission report:read -> accès refusé + révocation immédiate de partage (REPORT-005)
  if (input.actorMembershipStatus !== "active" || !hasRead) {
    return {
      ...deniedBase,
      mustRevokeActorShare: input.hasActiveShareForActor,
      reason: input.hasActiveShareForActor
        ? "denied_share_revoked_or_role_lost"
        : "denied_permission",
    };
  }

  // Cas 1 : créateur du rapport
  if (isCreator) {
    if (isHistoricalReadonly) {
      return {
        isCreator: true,
        isHistoricalReadonly: true,
        canRead: true,
        canEdit: false,
        canShare: false,
        canRevokeShare: input.actorIsPrimaryOwner && hasShare,
        canCopy: input.actorIsPrimaryOwner && hasCreate,
        canExport: hasExport && canAccessAdvancedReportsAndExport(input.planCode),
        mustRevokeActorShare: false,
        reason: "creator_historical_readonly",
      };
    }

    return {
      isCreator: true,
      isHistoricalReadonly: false,
      canRead: true,
      canEdit: hasEditOwn,
      canShare: hasShare,
      canRevokeShare: hasShare,
      canCopy: hasCreate,
      canExport: hasExport && canAccessAdvancedReportsAndExport(input.planCode),
      mustRevokeActorShare: false,
      reason: "creator_active",
    };
  }

  // Cas 2 : destinataire explicitement partagé (REPORT-002 / REPORT-003 : JAMAIS modifiable)
  if (input.hasActiveShareForActor) {
    return {
      isCreator: false,
      isHistoricalReadonly,
      canRead: true,
      canEdit: false,
      canShare: false,
      canRevokeShare: input.actorIsPrimaryOwner,
      canCopy: isHistoricalReadonly && input.actorIsPrimaryOwner && hasCreate,
      canExport: hasExport && canAccessAdvancedReportsAndExport(input.planCode),
      mustRevokeActorShare: false,
      reason: "shared_recipient_readonly",
    };
  }

  // Cas 3 : propriétaire principal consultant un rapport historique d'un créateur parti (REPORT-004 / DEC-047)
  if (isHistoricalReadonly && input.actorIsPrimaryOwner) {
    return {
      isCreator: false,
      isHistoricalReadonly: true,
      canRead: true,
      canEdit: false,
      canShare: false,
      canRevokeShare: true,
      canCopy: hasCreate,
      canExport: hasExport && canAccessAdvancedReportsAndExport(input.planCode),
      mustRevokeActorShare: false,
      reason: "owner_historical_readonly",
    };
  }

  // Cas 4 : rapport privé d'un autre créateur actif sans partage explicite (REPORT-001)
  return {
    ...deniedBase,
    reason: "denied_private",
  };
}

/**
 * Vérifie si un destinataire est éligible à recevoir un partage de rapport Premium (REPORT-002, DEC-045, DEC-050).
 */
export function evaluateShareRecipientEligibility(input: {
  recipientUserId: string;
  creatorUserId: string;
  recipientMembershipStatus: "active" | "suspended" | "left";
  recipientPermissions: ReadonlySet<string>;
}): { eligible: boolean; reason: "ok" | "cannot_share_with_creator" | "recipient_inactive" | "recipient_lacks_report_read" } {
  if (input.recipientUserId === input.creatorUserId) {
    return { eligible: false, reason: "cannot_share_with_creator" };
  }
  if (input.recipientMembershipStatus !== "active") {
    return { eligible: false, reason: "recipient_inactive" };
  }
  if (!input.recipientPermissions.has("report:read")) {
    return { eligible: false, reason: "recipient_lacks_report_read" };
  }
  return { eligible: true, reason: "ok" };
}

/**
 * Vérifie si un partage existant doit être révoqué immédiatement lors d'un changement de rôle/statut (REPORT-005).
 */
export function shouldRevokeReportShare(input: {
  recipientMembershipStatus: "active" | "suspended" | "left";
  recipientPermissions: ReadonlySet<string>;
}): boolean {
  return (
    input.recipientMembershipStatus !== "active" || !input.recipientPermissions.has("report:read")
  );
}

/**
 * Neutralisation CSV anti-injection de formules tableur (OWASP / MIG-020 / `report:export`).
 * Toute cellule commençant par `=`, `+`, `-`, `@`, `\t` ou `\r` (y compris après espaces initiaux)
 * est neutralisée avec un préfixe apostrophe `'` avant échappement RFC 4180.
 */
const FORMULA_TRIGGER_REGEX = /^[\s]*[=+\-@\t\r]/;

export function neutralizeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  const raw = String(value);
  const safe = FORMULA_TRIGGER_REGEX.test(raw) ? `'${raw}` : raw;
  const needsQuotes = /[",;\r\n]/.test(safe);
  const escaped = safe.replace(/"/g, '""');
  return needsQuotes ? `"${escaped}"` : escaped;
}

export function serializeSafeCsv(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<string | number | boolean | null | undefined>>,
  options?: { includeBom?: boolean; delimiter?: "," | ";" },
): string {
  const delimiter = options?.delimiter ?? ",";
  const bom = options?.includeBom === false ? "" : "\uFEFF";
  const lines = [
    headers.map((h) => neutralizeCsvCell(h)).join(delimiter),
    ...rows.map((row) => row.map((cell) => neutralizeCsvCell(cell)).join(delimiter)),
  ];
  return `${bom}${lines.join("\r\n")}\r\n`;
}

/**
 * Expurgation récursive stricte des secrets/jetons avant insertion dans `audit_events.diff_redacted`
 * (DEC-041, DEC-051, DEC-073, 03_Dictionnaire §E).
 */
const SENSITIVE_KEY_PATTERN =
  /(password|secret|token|hash|cookie|authorization|totp|backup_?code|private_?link|api_?key|webhook_?sig)/i;

export function redactAuditDiff(
  value: unknown,
  depth = 0,
): Record<string, unknown> {
  if (depth > 5 || value === null || typeof value !== "object" || Array.isArray(value)) {
    return {};
  }
  const out: Record<string, unknown> = {};
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (SENSITIVE_KEY_PATTERN.test(key)) {
      out[key] = "[REDACTED]";
      continue;
    }
    if (entry === null || entry === undefined) {
      out[key] = null;
    } else if (typeof entry === "string") {
      out[key] = entry.length > 240 ? `${entry.slice(0, 240)}…` : entry;
    } else if (typeof entry === "number" || typeof entry === "boolean") {
      out[key] = entry;
    } else if (Array.isArray(entry)) {
      out[key] = entry.slice(0, 25).map((item) => {
        if (item === null || typeof item === "number" || typeof item === "boolean") return item;
        if (typeof item === "string") return item.length > 120 ? `${item.slice(0, 120)}…` : item;
        if (typeof item === "object") return redactAuditDiff(item, depth + 1);
        return null;
      });
    } else if (typeof entry === "object") {
      out[key] = redactAuditDiff(entry, depth + 1);
    }
  }
  return out;
}

/**
 * Normalisation prudente des coordonnées CRM (03_Dictionnaire §C — zéro fusion automatique sur le nom).
 */
export function normalizeCrmPhoneE164(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.replace(/[\s().-]/g, "").trim();
  if (!cleaned) return null;
  if (!/^\+[1-9][0-9]{6,15}$/.test(cleaned)) return null;
  return cleaned;
}

export function normalizeCrmEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const cleaned = raw.trim().toLowerCase();
  if (cleaned.length < 3 || cleaned.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(cleaned)) {
    return null;
  }
  return cleaned;
}

/**
 * Masquage minimal PII pour l'affichage liste CRM (conforme maquette `13_crm_clients.html`).
 */
export function maskPhoneForDisplay(phoneE164: string | null): string | null {
  if (!phoneE164) return null;
  if (phoneE164.length <= 6) return "••••";
  return `${phoneE164.slice(0, 4)} •••• ${phoneE164.slice(-2)}`;
}

export function maskEmailForDisplay(email: string | null): string | null {
  if (!email) return null;
  const at = email.indexOf("@");
  if (at <= 1) return `•${email.slice(Math.max(0, at))}`;
  return `${email.slice(0, 2)}•••${email.slice(at)}`;
}
