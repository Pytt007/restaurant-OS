import { PLAN_ENTITLEMENTS_V42, type PlanCode } from "./index";

/**
 * Constantes figées V4.2 pour le moteur de réservation (DEC-001, DEC-002, DEC-008,
 * DEC-012, DEC-015, DEC-024, DEC-030, DEC-069, 05_Machines_a_etats.md §1 & §8).
 */
export const RESERVATION_POLICY_V42 = {
  defaultConfirmationMode: "auto" as const,
  allowedConfirmationModes: ["auto", "manual"] as const,
  defaultPendingTtlMinutes: 30 as const,
  allowedPendingTtlMinutes: [15, 30, 60, 120] as const,
  defaultSelfCancelCutoffHours: 2 as const,
  allowedSelfCancelCutoffHours: [0, 2, 6, 24] as const,
  privateTokenPostStartHours: 24 as const,
  starterMaxReservationsPerCycle: 100 as const,
} as const;

export type ConfirmationMode = (typeof RESERVATION_POLICY_V42.allowedConfirmationModes)[number];
export type PendingTtlMinutes = (typeof RESERVATION_POLICY_V42.allowedPendingTtlMinutes)[number];
export type SelfCancelCutoffHours =
  (typeof RESERVATION_POLICY_V42.allowedSelfCancelCutoffHours)[number];

export type ReservationState =
  | "pending"
  | "confirmed"
  | "rejected"
  | "expired"
  | "canceled"
  | "checked_in"
  | "seated"
  | "completed"
  | "no_show";

export type ReservationSource = "public" | "widget" | "staff" | "imported";

export const TERMINAL_RESERVATION_STATES: ReadonlySet<ReservationState> = new Set([
  "rejected",
  "expired",
  "canceled",
  "completed",
  "no_show",
]);

export const ACTIVE_OCCUPANCY_RESERVATION_STATES: ReadonlySet<ReservationState> = new Set([
  "pending",
  "confirmed",
  "checked_in",
  "seated",
]);

/**
 * Matrice de transitions officielles V4.2 (05_Machines_a_etats.md §1).
 * Aucune réactivation depuis un état terminal par simple rejeu.
 */
const ALLOWED_TRANSITIONS: Readonly<Record<ReservationState, readonly ReservationState[]>> = {
  pending: ["confirmed", "rejected", "expired", "canceled"],
  confirmed: ["checked_in", "canceled", "no_show", "completed"],
  checked_in: ["seated", "canceled", "no_show"],
  seated: ["completed"],
  rejected: [],
  expired: [],
  canceled: [],
  completed: [],
  no_show: [],
};

export function isReservationTransitionAllowed(
  fromState: ReservationState,
  toState: ReservationState,
): boolean {
  return ALLOWED_TRANSITIONS[fromState].includes(toState);
}

/**
 * Calcule la borne d'expiration d'une réservation `pending` (DEC-002, DEC-015, DEC-030, RES-006) :
 * `expires_at = min(created_at + pending_ttl_minutes, service_start)`.
 */
export function computePendingExpiresAt(
  createdAtUtc: Date,
  pendingTtlMinutes: PendingTtlMinutes,
  serviceStartUtc: Date,
): Date {
  const ttlMs = createdAtUtc.getTime() + pendingTtlMinutes * 60 * 1000;
  return new Date(Math.min(ttlMs, serviceStartUtc.getTime()));
}

/**
 * Contrôle exclusif de l'expiration `pending` (05_Machines_a_etats.md §1, RES-007) :
 * à l'instant exact `expires_at` (`now >= expires_at`), la confirmation est INTERDITE.
 */
export function isPendingExpired(nowUtc: Date, expiresAtUtc: Date): boolean {
  return nowUtc.getTime() >= expiresAtUtc.getTime();
}

/**
 * Contrôle inclusif d'annulation autonome client (DEC-008, DEC-024, RES-004, RES-005) :
 * à l'instant exact `service_start - cutoffHours` (ex. 18:00:00.000 pour 20:00 et T-2h),
 * l'annulation est AUTORISÉE ; à `18:00:00.001`, elle est REFUSÉE.
 */
export function canSelfCancelReservation(
  nowUtc: Date,
  serviceStartUtc: Date,
  cutoffHours: SelfCancelCutoffHours,
): boolean {
  const deadlineMs = serviceStartUtc.getTime() - cutoffHours * 60 * 60 * 1000;
  return nowUtc.getTime() <= deadlineMs;
}

/**
 * Expiration du lien privé client (DEC-069) : 24 heures après le début de la réservation.
 */
export function computePrivateTokenExpiresAt(serviceStartUtc: Date): Date {
  return new Date(
    serviceStartUtc.getTime() +
      RESERVATION_POLICY_V42.privateTokenPostStartHours * 60 * 60 * 1000,
  );
}

export function isPrivateTokenExpired(nowUtc: Date, expiresAtUtc: Date): boolean {
  return nowUtc.getTime() >= expiresAtUtc.getTime();
}

/**
 * Calcule la clé de cycle mensuel individuel d'un restaurant selon son jour d'ancre (1..31)
 * conformément à DEC-011 / DEC-018 / DEC-022 (mois courts -> dernier jour du mois).
 */
export function computeMonthlyCycleKey(nowUtc: Date, anchorDay: number): string {
  const clampedAnchor = Math.max(1, Math.min(31, Math.trunc(anchorDay)));
  const year = nowUtc.getUTCFullYear();
  const month = nowUtc.getUTCMonth(); // 0..11
  const day = nowUtc.getUTCDate();

  function lastDayOfMonth(y: number, m: number): number {
    return new Date(Date.UTC(y, m + 1, 0)).getUTCDate();
  }

  const currentMonthAnchor = Math.min(clampedAnchor, lastDayOfMonth(year, month));
  let cycleYear = year;
  let cycleMonth = month;
  let cycleDay = currentMonthAnchor;

  if (day < currentMonthAnchor) {
    cycleMonth -= 1;
    if (cycleMonth < 0) {
      cycleMonth = 11;
      cycleYear -= 1;
    }
    cycleDay = Math.min(clampedAnchor, lastDayOfMonth(cycleYear, cycleMonth));
  }

  const yStr = String(cycleYear).padStart(4, "0");
  const mStr = String(cycleMonth + 1).padStart(2, "0");
  const dStr = String(cycleDay).padStart(2, "0");
  return `${yStr}-${mStr}-${dStr}`;
}

export interface StarterQuotaEvaluation {
  planCode: PlanCode;
  maxPerCycle: number | null;
  usedUnits: number;
  remainingUnits: number | null;
  canCreateReservation: boolean;
}

/**
 * Évalue le quota de réservations du cycle courant (DEC-001, DEC-011, QUOTA-001..003).
 * Starter = 100 unités (consommées + réserves pending actives) ; Pro/Premium = illimité.
 */
export function evaluateStarterQuota(
  planCode: PlanCode,
  currentLedgerUnits: number,
): StarterQuotaEvaluation {
  const maxPerCycle = PLAN_ENTITLEMENTS_V42[planCode].maxReservationsPerCycle;
  const usedUnits = Math.max(0, currentLedgerUnits);
  if (maxPerCycle === null) {
    return {
      planCode,
      maxPerCycle: null,
      usedUnits,
      remainingUnits: null,
      canCreateReservation: true,
    };
  }
  const remainingUnits = Math.max(0, maxPerCycle - usedUnits);
  return {
    planCode,
    maxPerCycle,
    usedUnits,
    remainingUnits,
    canCreateReservation: usedUnits < maxPerCycle,
  };
}

/**
 * Normalise un e-mail client (minuscule trimmé) ou retourne null si absent.
 */
export function normalizeCustomerEmail(email?: string | null): string | null {
  if (!email) return null;
  const trimmed = email.trim().toLowerCase();
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * Normalise un téléphone client en E.164 strict (ex. +2250701020304) ou retourne null si absent.
 */
export function normalizeCustomerPhone(phone?: string | null): string | null {
  if (!phone) return null;
  const cleaned = phone.trim().replace(/[\s().-]+/g, "");
  if (!cleaned) return null;
  if (!/^\+[1-9][0-9]{6,15}$/.test(cleaned)) {
    throw new Error("Format de téléphone E.164 invalide (ex. +2250701020304).");
  }
  return cleaned;
}

/**
 * Convertit un instant UTC en date locale YYYY-MM-DD dans un fuseau IANA valide.
 */
export function utcToLocalDateString(utcDate: Date, timeZone: string): string {
  const dtf = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  return dtf.format(utcDate);
}
