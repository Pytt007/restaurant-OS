export * from "./availability";
export * from "./billing";
export * from "./notifications";
export * from "./operations";
export * from "./plan-changes";
export * from "./portability";
export * from "./rbac-seats";
export * from "./reports-audit";
export { neutralizeCsvCell } from "./reports-audit";
export { neutralizeCsvCell as neutralizePortabilityCsvCell } from "./portability";
export * from "./reservations";
export * from "./subscriptions";
export * from "./tenant";
export * from "./widget";

/**
 * Restaurant OS — Socle @ros/domain (constantes d'invariants V4.2 + règles L01).
 */

export type PlanCode = "starter" | "pro" | "premium";

export interface PlanEntitlementSpec {
  readonly code: PlanCode;
  readonly maxReservationsPerCycle: number | null; // null = sans plafond commercial fixe
  readonly maxSeats: number | null;
  readonly maxActiveZones: number | null;
  readonly floorPlan2D: boolean;
  readonly publicWidget: boolean;
  readonly advancedReportsAndExport: boolean;
  readonly customRolesPremium: boolean;
  readonly savedAndSharedReports: boolean;
  readonly activityDashboardAndAuditLog: boolean;
  /** DEC-081 : portabilité complète universelle pour le propriétaire sur les 3 plans */
  readonly ownerDataPortability: true;
}

/** Matrice figée V4.2 (01_PRD_et_regles_metier.md §3 & DEC-001..090) — NE PAS MODIFIER. */
export const PLAN_ENTITLEMENTS_V42: Readonly<Record<PlanCode, PlanEntitlementSpec>> = {
  starter: {
    code: "starter",
    maxReservationsPerCycle: 100,
    maxSeats: 1,
    maxActiveZones: 1,
    floorPlan2D: false,
    publicWidget: false,
    advancedReportsAndExport: false,
    customRolesPremium: false,
    savedAndSharedReports: false,
    activityDashboardAndAuditLog: false,
    ownerDataPortability: true,
  },
  pro: {
    code: "pro",
    maxReservationsPerCycle: null,
    maxSeats: 5,
    maxActiveZones: null,
    floorPlan2D: true,
    publicWidget: true,
    advancedReportsAndExport: true,
    customRolesPremium: false,
    savedAndSharedReports: false,
    activityDashboardAndAuditLog: false,
    ownerDataPortability: true,
  },
  premium: {
    code: "premium",
    maxReservationsPerCycle: null,
    maxSeats: null,
    maxActiveZones: null,
    floorPlan2D: true,
    publicWidget: true,
    advancedReportsAndExport: true,
    customRolesPremium: true,
    savedAndSharedReports: true,
    activityDashboardAndAuditLog: true,
    ownerDataPortability: true,
  },
} as const;
