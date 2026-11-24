import {
  isDelegableToCustomRole,
  PERMISSION_CATALOG,
  type PermissionCode,
} from "@ros/contracts";
import { PLAN_ENTITLEMENTS_V42, type PlanCode } from "./index";

/**
 * Restaurant OS — Règles métier pures Lot 2 (L02) :
 * Sièges Starter/Pro/Premium (DEC-023), Invitations J+7 (DEC-034, DEC-070),
 * Rôles personnalisés Premium & droits protégés (DEC-031, DEC-039),
 * Transfert de propriété 48h (DEC-037, DEC-043, DEC-046, DEC-057) et double contrôle admin (DEC-067).
 */

export const INVITATION_TTL_DAYS = 7 as const;
export const OWNERSHIP_TRANSFER_TTL_HOURS = 48 as const;

const KNOWN_PERMISSION_CODES = new Set<string>(PERMISSION_CATALOG.map((p) => p.code));

export function computeInvitationExpiresAt(nowUtc: Date): Date {
  return new Date(nowUtc.getTime() + INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);
}

export function computeOwnershipTransferExpiresAt(nowUtc: Date): Date {
  return new Date(nowUtc.getTime() + OWNERSHIP_TRANSFER_TTL_HOURS * 60 * 60 * 1000);
}

/**
 * Règle 05_Machines_a_etats.md §6 & §7 :
 * À l'instant exact de l'expiration (`now >= expiresAt`), l'invitation ou le transfert est expiré.
 */
export function isExpiredAtExclusive(expiresAt: Date, nowUtc: Date): boolean {
  return nowUtc.getTime() >= expiresAt.getTime();
}

export function normalizeInvitationRecipient(raw: string): string {
  const trimmed = raw.trim();
  if (trimmed.includes("@")) {
    return trimmed.toLowerCase();
  }
  return trimmed.replace(/[\s()-]+/g, "");
}

export interface SeatQuotaEvaluation {
  planCode: PlanCode;
  maxSeats: number | null;
  activeMembersCount: number;
  pendingInvitationsCount: number;
  usedSeats: number;
  remainingSeats: number | null;
  canConsumeAdditionalSeat: boolean;
}

/**
 * DEC-023 :
 * - Starter : 1 siège (propriétaire seul)
 * - Pro : 5 sièges incluant propriétaire, membres actifs et invitations pending (suspendus exclus)
 * - Premium : sans plafond commercial fixe (maxSeats = null)
 */
export function evaluateSeatQuota(
  planCode: PlanCode,
  activeMembersCount: number,
  pendingInvitationsCount: number,
): SeatQuotaEvaluation {
  const maxSeats = PLAN_ENTITLEMENTS_V42[planCode].maxSeats;
  const usedSeats = activeMembersCount + pendingInvitationsCount;
  if (maxSeats === null) {
    return {
      planCode,
      maxSeats: null,
      activeMembersCount,
      pendingInvitationsCount,
      usedSeats,
      remainingSeats: null,
      canConsumeAdditionalSeat: true,
    };
  }
  const remainingSeats = Math.max(0, maxSeats - usedSeats);
  return {
    planCode,
    maxSeats,
    activeMembersCount,
    pendingInvitationsCount,
    usedSeats,
    remainingSeats,
    canConsumeAdditionalSeat: usedSeats < maxSeats,
  };
}

export type CustomRoleValidationResult =
  | { ok: true; normalizedPermissions: PermissionCode[] }
  | { ok: false; reason: "PLAN_NOT_PREMIUM" | "UNKNOWN_PERMISSION" | "PROTECTED_PERMISSION"; offending: string[] };

/**
 * DEC-031 & DEC-039 :
 * - Rôles personnalisés autorisés uniquement en Premium.
 * - Aucun droit protégé (propriété, facturation, moyens de paiement, secrets, droits protégés, portabilité)
 *   ne peut être attribué à un rôle personnalisé.
 */
export function validateCustomRolePermissions(
  planCode: PlanCode,
  requestedPermissions: readonly string[],
): CustomRoleValidationResult {
  if (!PLAN_ENTITLEMENTS_V42[planCode].customRolesPremium) {
    return { ok: false, reason: "PLAN_NOT_PREMIUM", offending: [] };
  }

  const unique = Array.from(new Set(requestedPermissions));
  const unknown = unique.filter((code) => !KNOWN_PERMISSION_CODES.has(code));
  if (unknown.length > 0) {
    return { ok: false, reason: "UNKNOWN_PERMISSION", offending: unknown };
  }

  const protectedFound = unique.filter((code) => !isDelegableToCustomRole(code as PermissionCode));
  if (protectedFound.length > 0) {
    return { ok: false, reason: "PROTECTED_PERMISSION", offending: protectedFound };
  }

  return { ok: true, normalizedPermissions: unique as PermissionCode[] };
}

/**
 * DEC-067 :
 * Transfert exceptionnel : exige deux administrateurs SaaS distincts.
 */
export function evaluateExceptionalApproval(input: {
  state: "open" | "first_approved" | "completed" | "rejected";
  firstApproverAdminId: string | null;
  actingAdminId: string;
}): { ok: true; nextState: "first_approved" | "completed" } | { ok: false; reason: string } {
  if (input.state === "completed" || input.state === "rejected") {
    return { ok: false, reason: "Le dossier de récupération est déjà clôturé." };
  }
  if (input.state === "open") {
    return { ok: true, nextState: "first_approved" };
  }
  if (input.firstApproverAdminId === input.actingAdminId) {
    return {
      ok: false,
      reason:
        "Un deuxième administrateur distinct est obligatoire pour finaliser le transfert exceptionnel (DEC-067).",
    };
  }
  return { ok: true, nextState: "completed" };
}
