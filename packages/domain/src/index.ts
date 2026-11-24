/**
 * Restaurant OS — Socle @ros/domain (Lot 0 uniquement : constantes d'invariants V4.2).
 * Aucune fonctionnalité métier développée dans le Lot 0.
 * Les modules métier seront implémentés à partir de L01..L12 et M0..M5.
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
