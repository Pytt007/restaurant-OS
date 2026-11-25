import { z } from "zod";
import { subscriptionPlanCodeSchema, type SubscriptionPlanCodeDto } from "./l07";
import type { CreateRenewalOrderResponseData } from "./l08";

/**
 * Contrats REST /api/v1 du Lot 9 (L09) — 04_Contrats_API.md §G & §H
 * Parcours commerciaux (upgrades immédiats sans prorata, downgrades programmés avec pré-validation)
 * et Super Administration Financière SaaS (dossiers multi-cycles / conflits prépaiement / conflits descente).
 */

export const planChangeRequestStateSchema = z.enum([
  "scheduled",
  "applied",
  "applied_with_conflict",
  "canceled",
  "failed",
]);

export const financialResolutionCaseTypeSchema = z.enum([
  "multi_cycle_unpaid",
  "prepaid_plan_change_conflict",
  "uncertain_payment_review",
  "downgrade_transition_conflict",
]);

export const financialResolutionStatusSchema = z.enum([
  "open",
  "proposed",
  "owner_acknowledged",
  "closed_resolved",
  "closed_rejected",
]);

export const financialResolutionActionKindSchema = z.enum([
  "allow_fresh_restart_order",
  "defer_change_after_prepaid",
  "close_no_payment",
]);

export type PlanChangeRequestStateDto = z.infer<typeof planChangeRequestStateSchema>;
export type FinancialResolutionCaseTypeDto = z.infer<typeof financialResolutionCaseTypeSchema>;
export type FinancialResolutionStatusDto = z.infer<typeof financialResolutionStatusSchema>;
export type FinancialResolutionActionKindDto = z.infer<typeof financialResolutionActionKindSchema>;

// --- 1. Upgrade immédiat sans prorata (PLAN-011, PLAN-012) ---

export const createUpgradeOrderBodySchema = z.object({
  targetPlanCode: subscriptionPlanCodeSchema,
  clientAcknowledged: z.literal(true, {
    errorMap: () => ({
      message:
        "L'acceptation explicite de la montée en gamme immédiate sans prorata est requise (DEC-007, DEC-020).",
    }),
  }),
});

export type CreateUpgradeOrderBody = z.infer<typeof createUpgradeOrderBodySchema>;
export type CreateUpgradeOrderResponseData = CreateRenewalOrderResponseData;

// --- 2. Commande de régularisation autorisée par dossier financier SaaS (DEC-028, DEC-058, DEC-059) ---

export const createAdminRegularizationOrderBodySchema = z.object({
  financialResolutionId: z.string().uuid("Identifiant de dossier financier invalide."),
  clientAcknowledged: z.literal(true, {
    errorMap: () => ({
      message:
        "L'acceptation explicite du démarrage d'un nouveau cycle sans facturation rétroactive est requise.",
    }),
  }),
});

export type CreateAdminRegularizationOrderBody = z.infer<
  typeof createAdminRegularizationOrderBodySchema
>;

// --- 3. Downgrade programmé (DEC-021..053, PLAN-013, PLAN-014) ---

export const scheduleDowngradeBodySchema = z.object({
  targetPlanCode: subscriptionPlanCodeSchema,
  retainMemberIds: z.array(z.string().uuid()).min(1, "Sélectionnez au moins le propriétaire principal."),
  retainZoneIds: z.array(z.string().uuid()).default([]),
  clientAcknowledged: z.literal(true, {
    errorMap: () => ({
      message:
        "L'acceptation explicite des effets à l'échéance (suspension des accès excédentaires et désactivation de zones sans perte de données) est requise.",
    }),
  }),
});

export type ScheduleDowngradeBody = z.infer<typeof scheduleDowngradeBodySchema>;

export const cancelDowngradeBodySchema = z.object({
  reason: z.string().trim().max(240).optional(),
});

export type CancelDowngradeBody = z.infer<typeof cancelDowngradeBodySchema>;

export interface DowngradeMemberOptionDto {
  membershipId: string;
  userId: string;
  name: string;
  email: string;
  roleCode: "owner" | "manager" | "receptionist" | "custom";
  isPrimaryOwner: boolean;
}

export interface DowngradeZoneOptionDto {
  zoneId: string;
  name: string;
  activeTablesCount: number;
  futureActiveReservationsCount: number;
}

export interface DowngradeImpactedReservationDto {
  reservationId: string;
  reference: string;
  zoneId: string;
  zoneName: string;
  serviceStart: string;
  partySize: number;
  status: string;
}

export interface PlanChangeRequestDto {
  id: string;
  restaurantId: string;
  subscriptionId: string;
  changeType: "upgrade" | "downgrade";
  fromPlanCode: SubscriptionPlanCodeDto;
  targetPlanCode: SubscriptionPlanCodeDto;
  state: PlanChangeRequestStateDto;
  effectiveAt: string;
  retainMemberIds: string[];
  retainZoneIds: string[];
  reconciliationSummary: Record<string, unknown>;
  canceledAt: string | null;
  appliedAt: string | null;
  version: number;
  createdAt: string;
}

export interface DowngradeOverviewData {
  restaurantId: string;
  currentPlanCode: SubscriptionPlanCodeDto;
  subscriptionState: "trial" | "active" | "grace" | "restricted" | "closed";
  hasPrepaidFutureCycle: boolean;
  effectiveAt: string | null;
  eligibleDowngradeTargets: SubscriptionPlanCodeDto[];
  eligibleUpgradeTargets: SubscriptionPlanCodeDto[];
  scheduledRequest: PlanChangeRequestDto | null;
  recentRequests: PlanChangeRequestDto[];
  activeMembers: DowngradeMemberOptionDto[];
  pendingInvitationsCount: number;
  activeZones: DowngradeZoneOptionDto[];
  futureActiveReservations: DowngradeImpactedReservationDto[];
}

export interface ScheduleDowngradeResponseData {
  request: PlanChangeRequestDto;
  idempotentReplay: boolean;
}

// --- 4. Super Administration Financière SaaS (DEC-028, DEC-049, DEC-058, DEC-059) ---

export const openFinancialResolutionBodySchema = z.object({
  restaurantId: z.string().uuid("Identifiant d'établissement invalide."),
  caseType: financialResolutionCaseTypeSchema,
  justification: z
    .string()
    .trim()
    .min(10, "La justification documentée doit contenir au moins 10 caractères.")
    .max(1000, "La justification ne peut pas dépasser 1000 caractères."),
  relatedCycles: z.array(z.string().trim().min(3).max(64)).max(24).default([]),
});

export type OpenFinancialResolutionBody = z.infer<typeof openFinancialResolutionBodySchema>;

export const proposeFinancialResolutionBodySchema = z.object({
  actionKind: financialResolutionActionKindSchema,
  targetPlanCode: subscriptionPlanCodeSchema,
  summary: z
    .string()
    .trim()
    .min(10, "Le résumé de la proposition doit contenir au moins 10 caractères.")
    .max(1000, "Le résumé ne peut pas dépasser 1000 caractères."),
  noRetroactiveBillingConfirmed: z.literal(true, {
    errorMap: () => ({
      message: "La confirmation d'absence de dette rétroactive automatique est obligatoire (DEC-028).",
    }),
  }),
  noAutoRefundOrProrataConfirmed: z.literal(true, {
    errorMap: () => ({
      message: "La confirmation d'absence de remboursement ou prorata automatique est obligatoire (DEC-049).",
    }),
  }),
});

export type ProposeFinancialResolutionBody = z.infer<typeof proposeFinancialResolutionBodySchema>;

export const acknowledgeFinancialResolutionBodySchema = z.object({
  clientAcknowledged: z.literal(true, {
    errorMap: () => ({
      message: "L'accord explicite du propriétaire est requis avant toute exécution (DEC-059).",
    }),
  }),
});

export type AcknowledgeFinancialResolutionBody = z.infer<
  typeof acknowledgeFinancialResolutionBodySchema
>;

export const closeFinancialResolutionBodySchema = z.object({
  outcome: z.enum(["closed_resolved", "closed_rejected"]),
  reason: z
    .string()
    .trim()
    .min(5, "Précisez le motif de clôture (au moins 5 caractères).")
    .max(500, "Le motif ne peut pas dépasser 500 caractères."),
});

export type CloseFinancialResolutionBody = z.infer<typeof closeFinancialResolutionBodySchema>;

export interface FinancialResolutionProposalDto {
  actionKind: FinancialResolutionActionKindDto;
  targetPlanCode: SubscriptionPlanCodeDto;
  summary: string;
  noRetroactiveBillingConfirmed: true;
  noAutoRefundOrProrataConfirmed: true;
  requiresVerifiedWebhookPayment: boolean;
}

export interface FinancialResolutionEventDto {
  id: string;
  actorKind: "saas_admin" | "owner" | "system";
  fromStatus: string | null;
  toStatus: string;
  eventType: string;
  metadataRedacted: Record<string, unknown>;
  occurredAt: string;
}

export interface FinancialResolutionDto {
  id: string;
  restaurantId: string;
  restaurantName: string;
  restaurantSlug: string;
  subscriptionId: string | null;
  subscriptionState: string | null;
  currentPlanCode: SubscriptionPlanCodeDto | null;
  hasPrepaidFutureCycle: boolean;
  caseReference: string;
  caseType: FinancialResolutionCaseTypeDto;
  status: FinancialResolutionStatusDto;
  relatedCycles: string[];
  justification: string;
  proposal: FinancialResolutionProposalDto | null;
  openedByKind: "saas_admin" | "system";
  proposedAt: string | null;
  clientAckAt: string | null;
  closedReason: string | null;
  closedAt: string | null;
  version: number;
  createdAt: string;
  events: FinancialResolutionEventDto[];
}

export interface AdminFinancialRestaurantSummaryDto {
  restaurantId: string;
  restaurantName: string;
  restaurantSlug: string;
  subscriptionId: string | null;
  subscriptionState: string | null;
  currentPlanCode: SubscriptionPlanCodeDto;
  scheduledPlanCode: SubscriptionPlanCodeDto | null;
  hasPrepaidFutureCycle: boolean;
  underReviewOrdersCount: number;
  openResolutionsCount: number;
}

export interface AdminFinancialResolutionsListData {
  resolutions: FinancialResolutionDto[];
  restaurants: AdminFinancialRestaurantSummaryDto[];
  securityNotice: string;
}

export interface TenantFinancialResolutionsListData {
  restaurantId: string;
  resolutions: FinancialResolutionDto[];
}
