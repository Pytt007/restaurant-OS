import { z } from "zod";

export const subscriptionPlanCodeSchema = z.enum(["starter", "pro", "premium"]);
export const subscriptionStateSchema = z.enum([
  "trial",
  "active",
  "grace",
  "restricted",
  "closed",
]);
export const subscriptionPaymentStatusSchema = z.enum(["trial", "paid", "grace", "unpaid"]);
export const cyclePaidStateSchema = z.enum([
  "trial",
  "paid",
  "grace",
  "unpaid",
  "prepaid_future",
]);

export type SubscriptionPlanCodeDto = z.infer<typeof subscriptionPlanCodeSchema>;
export type SubscriptionStateDto = z.infer<typeof subscriptionStateSchema>;
export type SubscriptionPaymentStatusDto = z.infer<typeof subscriptionPaymentStatusSchema>;
export type CyclePaidStateDto = z.infer<typeof cyclePaidStateSchema>;

export interface PlanEntitlementSpecDto {
  readonly code: SubscriptionPlanCodeDto;
  readonly maxReservationsPerCycle: number | null;
  readonly maxSeats: number | null;
  readonly maxActiveZones: number | null;
  readonly floorPlan2D: boolean;
  readonly publicWidget: boolean;
  readonly advancedReportsAndExport: boolean;
  readonly customRolesPremium: boolean;
  readonly savedAndSharedReports: boolean;
  readonly activityDashboardAndAuditLog: boolean;
  readonly ownerDataPortability: true;
}

export const activateRestaurantBodySchema = z.object({}).strict().optional();

export interface PlanCatalogItemDto {
  code: SubscriptionPlanCodeDto;
  label: string;
  version: number;
  /** DEC-076 : toujours null tant qu'aucune grille tarifaire n'est officiellement validée. */
  priceAmount: number | null;
  currency: "XOF";
  priceApproved: boolean;
  entitlements: PlanEntitlementSpecDto;
}

export interface SubscriptionCycleDto {
  id: string;
  planCode: SubscriptionPlanCodeDto;
  planVersionId: string;
  cycleKey: string;
  startsAt: string;
  endsAt: string;
  paidState: CyclePaidStateDto;
  paidAt: string | null;
  graceEndsAt: string | null;
  isPrepaidFuture: boolean;
}

export interface SubscriptionEventDto {
  id: string;
  actorKind: "staff" | "system" | "saas_admin";
  fromState: string | null;
  toState: string;
  eventType: string;
  metadataRedacted: Record<string, unknown>;
  occurredAt: string;
}

export interface SubscriptionSnapshotDto {
  id: string;
  state: SubscriptionStateDto;
  paymentStatus: SubscriptionPaymentStatusDto;
  currentPlanCode: SubscriptionPlanCodeDto;
  scheduledPlanCode: SubscriptionPlanCodeDto | null;
  billingAnchorDay: number;
  trialStartedAt: string | null;
  trialEndsAt: string | null;
  graceEndsAt: string | null;
  currentCycle: SubscriptionCycleDto | null;
  nextPrepaidCycle: SubscriptionCycleDto | null;
  requiresAdminRegularization: boolean;
  version: number;
}

export interface EffectiveSubscriptionAccessDto {
  effectivePlanCode: SubscriptionPlanCodeDto;
  entitlements: PlanEntitlementSpecDto;
  canCreateNewReservations: boolean;
  canManageExistingReservations: boolean;
  quotaMode: "unlimited" | "current_cycle" | "grace_provisional_next_cycle";
  quotaCycleKey: string;
}

export interface SubscriptionOverviewData {
  restaurant: {
    id: string;
    name: string;
    slug: string;
    status: "draft" | "active" | "suspended" | "closed";
    currentPlanCode: SubscriptionPlanCodeDto;
    activatedAt: string | null;
  };
  organization: {
    id: string;
    name: string;
    trialAlreadyClaimed: boolean;
    trialClaimedAt: string | null;
  };
  readiness: {
    isConfiguredForActivation: boolean;
    activeSchedulesCount: number;
    activeZonesCount: number;
    activeTablesCount: number;
    missingSteps: string[];
  };
  subscription: SubscriptionSnapshotDto | null;
  effectiveAccess: EffectiveSubscriptionAccessDto;
  usage: {
    activeMembers: number;
    pendingInvitations: number;
    seatsUsed: number;
    seatsMax: number | null;
    activeZonesCount: number;
    zonesMax: number | null;
    reservationsUsed: number;
    reservationsMax: number | null;
    reservationsRemaining: number | null;
    provisionalGraceUnits: number;
  };
  plansCatalog: PlanCatalogItemDto[];
  permissions: {
    isPrimaryOwner: boolean;
    canActivate: boolean;
    canReadCycles: boolean;
    canChangeBilling: boolean;
  };
  generatedAt: string;
}

export interface SubscriptionCyclesResponseData {
  restaurantId: string;
  subscriptionId: string | null;
  billingAnchorDay: number | null;
  cycles: SubscriptionCycleDto[];
  events: SubscriptionEventDto[];
}

export interface ActivateRestaurantResponseData {
  restaurantId: string;
  status: "active";
  activatedAt: string;
  trialGranted: boolean;
  reason: "pro_trial_14d_granted" | "organization_trial_already_used_restricted";
  subscription: SubscriptionSnapshotDto;
  effectiveAccess: EffectiveSubscriptionAccessDto;
}
