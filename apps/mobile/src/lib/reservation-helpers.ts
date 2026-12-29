import type { OperationalReservationItem } from "@ros/contracts";
import { ROS_TOKENS, type RosMobilePalette } from "../theme/tokens";

export type ReservationState = OperationalReservationItem["state"];
export type FloorTableStatus = "free" | "pending" | "occupied" | "blocked" | "inactive";
export type ReservationActionId =
  | "confirm"
  | "reject"
  | "check-in"
  | "seat"
  | "complete"
  | "no-show"
  | "cancel";

export interface StatusVisualMeta {
  label: string;
  color: string;
  bgColor: string;
  borderColor: string;
}

export const RESERVATION_STATE_META: Record<ReservationState, StatusVisualMeta> = {
  pending: {
    label: "En attente",
    color: ROS_TOKENS.pending,
    bgColor: ROS_TOKENS.pendingBg,
    borderColor: ROS_TOKENS.pendingBorder,
  },
  confirmed: {
    label: "Confirmée",
    color: ROS_TOKENS.info,
    bgColor: ROS_TOKENS.infoBg,
    borderColor: ROS_TOKENS.infoBorder,
  },
  checked_in: {
    label: "Arrivée",
    color: ROS_TOKENS.brandPrimary,
    bgColor: ROS_TOKENS.brandCream,
    borderColor: ROS_TOKENS.pendingBorder,
  },
  seated: {
    label: "Installée",
    color: ROS_TOKENS.success,
    bgColor: ROS_TOKENS.successBg,
    borderColor: ROS_TOKENS.successBorder,
  },
  completed: {
    label: "Terminée",
    color: ROS_TOKENS.neutral,
    bgColor: ROS_TOKENS.neutralBg,
    borderColor: ROS_TOKENS.neutralBorder,
  },
  canceled: {
    label: "Annulée",
    color: ROS_TOKENS.danger,
    bgColor: ROS_TOKENS.dangerBg,
    borderColor: ROS_TOKENS.dangerBorder,
  },
  rejected: {
    label: "Refusée",
    color: ROS_TOKENS.danger,
    bgColor: ROS_TOKENS.dangerBg,
    borderColor: ROS_TOKENS.dangerBorder,
  },
  expired: {
    label: "Expirée",
    color: ROS_TOKENS.neutral,
    bgColor: ROS_TOKENS.neutralBg,
    borderColor: ROS_TOKENS.neutralBorder,
  },
  no_show: {
    label: "No-show",
    color: ROS_TOKENS.danger,
    bgColor: ROS_TOKENS.dangerBg,
    borderColor: ROS_TOKENS.dangerBorder,
  },
};

export const TABLE_STATUS_META: Record<FloorTableStatus, StatusVisualMeta> = {
  free: {
    label: "Libre",
    color: ROS_TOKENS.success,
    bgColor: ROS_TOKENS.successBg,
    borderColor: ROS_TOKENS.successBorder,
  },
  pending: {
    label: "En attente",
    color: ROS_TOKENS.pending,
    bgColor: ROS_TOKENS.pendingBg,
    borderColor: ROS_TOKENS.pendingBorder,
  },
  occupied: {
    label: "Occupée",
    color: ROS_TOKENS.info,
    bgColor: ROS_TOKENS.infoBg,
    borderColor: ROS_TOKENS.infoBorder,
  },
  blocked: {
    label: "Bloquée",
    color: ROS_TOKENS.danger,
    bgColor: ROS_TOKENS.dangerBg,
    borderColor: ROS_TOKENS.dangerBorder,
  },
  inactive: {
    label: "Inactive",
    color: ROS_TOKENS.neutral,
    bgColor: ROS_TOKENS.neutralBg,
    borderColor: ROS_TOKENS.neutralBorder,
  },
};

export interface ReservationActionDescriptor {
  action: ReservationActionId;
  label: string;
  tone: "primary" | "secondary" | "danger";
  requiresReason?: boolean;
}

export function getReservationStateMeta(
  state: ReservationState,
  tokens: RosMobilePalette = ROS_TOKENS,
  locale: "fr" | "en" = "fr",
): StatusVisualMeta {
  const isEn = locale === "en";
  switch (state) {
    case "pending":
      return {
        label: isEn ? "Pending" : "En attente",
        color: tokens.pending,
        bgColor: tokens.pendingBg,
        borderColor: tokens.pendingBorder,
      };
    case "confirmed":
      return {
        label: isEn ? "Confirmed" : "Confirmée",
        color: tokens.info,
        bgColor: tokens.infoBg,
        borderColor: tokens.infoBorder,
      };
    case "checked_in":
      return {
        label: isEn ? "Checked in" : "Arrivée",
        color: tokens.brandPrimary,
        bgColor: tokens.brandCream,
        borderColor: tokens.pendingBorder,
      };
    case "seated":
      return {
        label: isEn ? "Seated" : "Installée",
        color: tokens.success,
        bgColor: tokens.successBg,
        borderColor: tokens.successBorder,
      };
    case "completed":
      return {
        label: isEn ? "Completed" : "Terminée",
        color: tokens.neutral,
        bgColor: tokens.neutralBg,
        borderColor: tokens.neutralBorder,
      };
    case "canceled":
      return {
        label: isEn ? "Canceled" : "Annulée",
        color: tokens.danger,
        bgColor: tokens.dangerBg,
        borderColor: tokens.dangerBorder,
      };
    case "rejected":
      return {
        label: isEn ? "Rejected" : "Refusée",
        color: tokens.danger,
        bgColor: tokens.dangerBg,
        borderColor: tokens.dangerBorder,
      };
    case "expired":
      return {
        label: isEn ? "Expired" : "Expirée",
        color: tokens.neutral,
        bgColor: tokens.neutralBg,
        borderColor: tokens.neutralBorder,
      };
    case "no_show":
      return {
        label: "No-show",
        color: tokens.danger,
        bgColor: tokens.dangerBg,
        borderColor: tokens.dangerBorder,
      };
  }
}

export function getTableStatusMeta(
  status: FloorTableStatus,
  tokens: RosMobilePalette = ROS_TOKENS,
  locale: "fr" | "en" = "fr",
): StatusVisualMeta {
  const isEn = locale === "en";
  switch (status) {
    case "free":
      return {
        label: isEn ? "Free" : "Libre",
        color: tokens.success,
        bgColor: tokens.successBg,
        borderColor: tokens.successBorder,
      };
    case "pending":
      return {
        label: isEn ? "Pending" : "En attente",
        color: tokens.pending,
        bgColor: tokens.pendingBg,
        borderColor: tokens.pendingBorder,
      };
    case "occupied":
      return {
        label: isEn ? "Occupied" : "Occupée",
        color: tokens.info,
        bgColor: tokens.infoBg,
        borderColor: tokens.infoBorder,
      };
    case "blocked":
      return {
        label: isEn ? "Blocked" : "Bloquée",
        color: tokens.danger,
        bgColor: tokens.dangerBg,
        borderColor: tokens.dangerBorder,
      };
    case "inactive":
      return {
        label: isEn ? "Inactive" : "Inactive",
        color: tokens.neutral,
        bgColor: tokens.neutralBg,
        borderColor: tokens.neutralBorder,
      };
  }
}

/**
 * Transitions autorisées côté mobile en cohérence avec la machine à états serveur
 * et les permissions effectives retournées par `GET /api/v1/me`.
 */
export function getAvailableReservationActions(
  state: ReservationState,
  permissions: readonly string[],
  locale: "fr" | "en" = "fr",
): ReservationActionDescriptor[] {
  const isEn = locale === "en";
  const permSet = new Set(permissions);
  const actions: ReservationActionDescriptor[] = [];

  if (state === "pending") {
    if (permSet.has("reservation:confirm")) {
      actions.push({ action: "confirm", label: isEn ? "Confirm" : "Confirmer", tone: "primary" });
      actions.push({
        action: "reject",
        label: isEn ? "Decline" : "Refuser",
        tone: "danger",
        requiresReason: true,
      });
    }
    if (permSet.has("reservation:cancel")) {
      actions.push({
        action: "cancel",
        label: isEn ? "Cancel" : "Annuler",
        tone: "secondary",
        requiresReason: true,
      });
    }
    return actions;
  }

  if (state === "confirmed") {
    if (permSet.has("reservation:check_in")) {
      actions.push({
        action: "check-in",
        label: isEn ? "Check in" : "Enregistrer l'arrivée",
        tone: "primary",
      });
    }
    if (permSet.has("reservation:seat")) {
      actions.push({
        action: "seat",
        label: isEn ? "Seat party" : "Installer en salle",
        tone: "secondary",
      });
    }
    if (permSet.has("reservation:no_show")) {
      actions.push({ action: "no-show", label: "No-show", tone: "danger" });
    }
    if (permSet.has("reservation:cancel")) {
      actions.push({
        action: "cancel",
        label: isEn ? "Cancel" : "Annuler",
        tone: "secondary",
        requiresReason: true,
      });
    }
    return actions;
  }

  if (state === "checked_in") {
    if (permSet.has("reservation:seat")) {
      actions.push({
        action: "seat",
        label: isEn ? "Seat party" : "Installer en salle",
        tone: "primary",
      });
    }
    if (permSet.has("reservation:no_show")) {
      actions.push({ action: "no-show", label: "No-show", tone: "danger" });
    }
    if (permSet.has("reservation:cancel")) {
      actions.push({
        action: "cancel",
        label: isEn ? "Cancel" : "Annuler",
        tone: "secondary",
        requiresReason: true,
      });
    }
    return actions;
  }

  if (state === "seated") {
    if (permSet.has("reservation:complete")) {
      actions.push({
        action: "complete",
        label: isEn ? "Close table" : "Clôturer la table",
        tone: "primary",
      });
    }
    return actions;
  }

  return actions;
}

export function canRescheduleReservation(
  state: ReservationState,
  permissions: readonly string[],
): boolean {
  return (state === "pending" || state === "confirmed") && permissions.includes("reservation:update");
}

export function formatLocalTime(isoUtc: string, timeZone = "Africa/Abidjan"): string {
  if (!isoUtc) return "—";
  try {
    const dt = new Date(isoUtc);
    if (Number.isNaN(dt.getTime())) return "—";
    const parts = new Intl.DateTimeFormat("fr-FR", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).formatToParts(dt);
    const hh = parts.find((p) => p.type === "hour")?.value ?? "00";
    const mm = parts.find((p) => p.type === "minute")?.value ?? "00";
    return `${hh}:${mm}`;
  } catch {
    return isoUtc.slice(11, 16);
  }
}

export function formatLocalDate(date: Date, timeZone = "Africa/Abidjan"): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    return "—";
  }
  try {
    const parts = new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).formatToParts(date);
    const y = parts.find((p) => p.type === "year")?.value ?? "2026";
    const m = parts.find((p) => p.type === "month")?.value ?? "01";
    const d = parts.find((p) => p.type === "day")?.value ?? "01";
    return `${y}-${m}-${d}`;
  } catch {
    return date.toISOString().slice(0, 10);
  }
}

export function formatReadableDateFr(ymd: string, locale: "fr" | "en" = "fr"): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return ymd;
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
  return new Intl.DateTimeFormat(locale === "en" ? "en-GB" : "fr-FR", {
    timeZone: "UTC",
    weekday: "short",
    day: "numeric",
    month: "short",
  }).format(dt);
}

export function addDaysToIsoDate(ymd: string, deltaDays: number): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(ymd);
  if (!match) return ymd;
  const dt = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]) + deltaDays));
  const y = String(dt.getUTCFullYear()).padStart(4, "0");
  const m = String(dt.getUTCMonth() + 1).padStart(2, "0");
  const d = String(dt.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

export function generateIdempotencyKey(prefix = "mob"): string {
  const g = globalThis as { crypto?: { randomUUID?: () => string } };
  if (typeof g.crypto?.randomUUID === "function") {
    return `${prefix}-${g.crypto.randomUUID()}`;
  }
  const rand = Math.random().toString(36).slice(2, 12);
  return `${prefix}-${Date.now().toString(36)}-${rand}`;
}
