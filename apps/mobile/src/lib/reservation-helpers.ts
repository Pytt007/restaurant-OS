import type {
  DepositPaymentMethodDto,
  DepositStateDto,
  OperationalReservationItem,
} from "@ros/contracts";
import { ROS_TOKENS, type RosMobilePalette } from "../theme/tokens";

export type ReservationState = OperationalReservationItem["state"];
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

export interface ReservationActionDescriptor {
  action: ReservationActionId;
  label: string;
  tone: "primary" | "secondary" | "danger";
  requiresReason?: boolean;
}

/**
 * Palette de statuts unifiée entre les onglets `Service`, `Réservations`, `Détail` et `Salle`
 * (et alignée sur le cockpit Web `/app/service`).
 */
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
        color: tokens.info,
        bgColor: tokens.infoBg,
        borderColor: tokens.infoBorder,
      };
    case "seated":
      return {
        label: isEn ? "Seated" : "Installée",
        color: tokens.brandPrimary,
        bgColor: tokens.brandCream,
        borderColor: tokens.pendingBorder,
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

export function getDepositStateMeta(
  state: DepositStateDto,
  tokens: RosMobilePalette = ROS_TOKENS,
  locale: "fr" | "en" = "fr",
): StatusVisualMeta {
  const isEn = locale === "en";
  switch (state) {
    case "paid":
      return {
        label: isEn ? "Paid" : "Payé",
        color: tokens.success,
        bgColor: tokens.successBg,
        borderColor: tokens.successBorder,
      };
    case "authorized_hold":
      return {
        label: isEn ? "Card hold" : "Empreinte active",
        color: tokens.info,
        bgColor: tokens.infoBg,
        borderColor: tokens.infoBorder,
      };
    case "pending":
      return {
        label: isEn ? "Pending" : "En attente",
        color: tokens.pending,
        bgColor: tokens.pendingBg,
        borderColor: tokens.pendingBorder,
      };
    case "failed":
      return {
        label: isEn ? "Failed" : "Échoué",
        color: tokens.danger,
        bgColor: tokens.dangerBg,
        borderColor: tokens.dangerBorder,
      };
    case "expired":
      return {
        label: isEn ? "Expired" : "Expiré",
        color: tokens.neutral,
        bgColor: tokens.neutralBg,
        borderColor: tokens.neutralBorder,
      };
    case "refunded":
      return {
        label: isEn ? "Refunded" : "Remboursé",
        color: tokens.neutral,
        bgColor: tokens.neutralBg,
        borderColor: tokens.neutralBorder,
      };
    case "waived":
      return {
        label: isEn ? "Waived" : "Exonéré",
        color: tokens.neutral,
        bgColor: tokens.neutralBg,
        borderColor: tokens.neutralBorder,
      };
  }
}

export function formatDepositMethodLabel(
  method: DepositPaymentMethodDto | string,
  locale: "fr" | "en" = "fr",
): string {
  const isEn = locale === "en";
  const labels: Record<string, { fr: string; en: string }> = {
    wave: { fr: "Wave", en: "Wave" },
    orange: { fr: "Orange Money", en: "Orange Money" },
    mtn: { fr: "MTN MoMo", en: "MTN MoMo" },
    moov: { fr: "Moov Money", en: "Moov Money" },
    card: { fr: "Carte bancaire", en: "Bank card" },
    card_hold: { fr: "Empreinte CB", en: "Card hold" },
    mobile_money: { fr: "Mobile Money", en: "Mobile Money" },
    cash: { fr: "Espèces", en: "Cash" },
  };
  const found = labels[method];
  if (found) return isEn ? found.en : found.fr;
  return method.replace(/_/g, " ").toUpperCase();
}

export function formatRoleLabel(roleCode: string, locale: "fr" | "en" = "fr"): string {
  const isEn = locale === "en";
  const map: Record<string, { fr: string; en: string }> = {
    owner: { fr: "Propriétaire", en: "Owner" },
    admin: { fr: "Administrateur", en: "Admin" },
    manager: { fr: "Manager", en: "Manager" },
    host: { fr: "Accueil", en: "Host" },
    staff: { fr: "Équipe", en: "Staff" },
    server: { fr: "Serveur", en: "Server" },
    waiter: { fr: "Serveur", en: "Waiter" },
    viewer: { fr: "Lecture seule", en: "Viewer" },
  };
  const found = map[roleCode.toLowerCase()];
  return found ? (isEn ? found.en : found.fr) : roleCode;
}

// --- Gardes RBAC alignées sur les moteurs backend (`apps/web/src/lib/*-engine.ts`) ---

export function canAccessQrScanner(
  permissions: readonly string[],
  isPrimaryOwner = false,
): boolean {
  if (isPrimaryOwner) return true;
  return (
    permissions.includes("reservation:checkin") ||
    permissions.includes("reservation:seat") ||
    permissions.includes("reservation:confirm")
  );
}

export function canClosePosBill(
  permissions: readonly string[],
  isPrimaryOwner = false,
): boolean {
  if (isPrimaryOwner) return true;
  return (
    permissions.includes("reservation:complete") ||
    permissions.includes("customer:write")
  );
}

export function canManageDeposit(
  permissions: readonly string[],
  isPrimaryOwner = false,
): boolean {
  if (isPrimaryOwner) return true;
  return (
    permissions.includes("reservation:confirm") ||
    permissions.includes("payment_method:manage")
  );
}

export function canActOnWhatsApp(
  permissions: readonly string[],
  isPrimaryOwner = false,
): boolean {
  if (isPrimaryOwner) return true;
  return (
    permissions.includes("reservation:confirm") ||
    permissions.includes("reservation:create")
  );
}

export function canManageReviewsFallback(
  permissions: readonly string[],
  isPrimaryOwner = false,
): boolean {
  if (isPrimaryOwner) return true;
  return (
    permissions.includes("customer:write") ||
    permissions.includes("schedule:write")
  );
}

/**
 * Transitions autorisées côté mobile en cohérence avec la machine à états serveur
 * et le catalogue officiel `@ros/contracts` (`reservation:checkin` sans underscore).
 */
export function getAvailableReservationActions(
  state: ReservationState,
  permissions: readonly string[],
  locale: "fr" | "en" = "fr",
  isPrimaryOwner = false,
): ReservationActionDescriptor[] {
  const isEn = locale === "en";
  const permSet = new Set(permissions);
  const can = (code: string) => isPrimaryOwner || permSet.has(code);
  const actions: ReservationActionDescriptor[] = [];

  if (state === "pending") {
    if (can("reservation:confirm")) {
      actions.push({ action: "confirm", label: isEn ? "Confirm" : "Confirmer", tone: "primary" });
    }
    if (can("reservation:reject")) {
      actions.push({
        action: "reject",
        label: isEn ? "Decline" : "Refuser",
        tone: "danger",
        requiresReason: true,
      });
    }
    if (can("reservation:cancel")) {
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
    if (can("reservation:checkin")) {
      actions.push({
        action: "check-in",
        label: isEn ? "Check in" : "Enregistrer l'arrivée",
        tone: "primary",
      });
    }
    if (can("reservation:seat")) {
      actions.push({
        action: "seat",
        label: isEn ? "Seat party" : "Installer en salle",
        tone: "secondary",
      });
    }
    if (can("reservation:no_show")) {
      actions.push({ action: "no-show", label: "No-show", tone: "danger" });
    }
    if (can("reservation:cancel")) {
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
    if (can("reservation:seat")) {
      actions.push({
        action: "seat",
        label: isEn ? "Seat party" : "Installer en salle",
        tone: "primary",
      });
    }
    if (can("reservation:no_show")) {
      actions.push({ action: "no-show", label: "No-show", tone: "danger" });
    }
    if (can("reservation:cancel")) {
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
    if (can("reservation:complete")) {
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
  isPrimaryOwner = false,
): boolean {
  return (
    (state === "pending" || state === "confirmed") &&
    (isPrimaryOwner || permissions.includes("reservation:update"))
  );
}

/**
 * Normalise un numéro de téléphone saisi par l'équipe :
 * - Convertit un numéro ivoirien local à 10 chiffres (ex. `07 01 02 03 04`) en `+2250701020304`.
 * - Nettoie les espaces/tirets sur un numéro international (`+225 07...` ou `00225...`).
 * - Retourne `undefined` si le champ est vide ou ne contient que le préfixe `+225`.
 */
export function normalizeStaffPhoneInput(raw: string): string | undefined {
  const compact = raw.trim().replace(/[\s().-]+/g, "");
  if (!compact || compact === "+225" || compact === "+") {
    return undefined;
  }
  if (/^00[1-9][0-9]{6,14}$/.test(compact)) {
    return `+${compact.slice(2)}`;
  }
  if (/^(01|05|07|21|25|27)[0-9]{8}$/.test(compact)) {
    return `+225${compact}`;
  }
  if (/^225(01|05|07|21|25|27)[0-9]{8}$/.test(compact)) {
    return `+${compact}`;
  }
  return compact;
}

export function formatReservationEventLabel(
  eventType: string,
  fromState: string | null,
  toState: string,
  actorKind: "staff" | "guest" | "system",
  locale: "fr" | "en" = "fr",
): { title: string; actorLabel: string } {
  const isEn = locale === "en";
  const actorLabel =
    actorKind === "staff"
      ? isEn
        ? "Staff"
        : "Équipe"
      : actorKind === "guest"
        ? isEn
          ? "Guest"
          : "Client"
        : isEn
          ? "System"
          : "Système";

  const stateNames: Record<string, { fr: string; en: string }> = {
    pending: { fr: "En attente", en: "Pending" },
    confirmed: { fr: "Confirmée", en: "Confirmed" },
    checked_in: { fr: "Arrivée", en: "Checked in" },
    seated: { fr: "Installée", en: "Seated" },
    completed: { fr: "Terminée", en: "Completed" },
    canceled: { fr: "Annulée", en: "Canceled" },
    rejected: { fr: "Refusée", en: "Declined" },
    expired: { fr: "Expirée", en: "Expired" },
    no_show: { fr: "No-show", en: "No-show" },
  };

  // Clés officielles écrites par `apps/web/src/lib/reservation-engine.ts` et `live-service-engine.ts`
  // + alias courts pour rétrocompatibilité.
  const eventNames: Record<string, { fr: string; en: string }> = {
    reservation_created_pending: {
      fr: "Demande créée (en attente)",
      en: "Booking requested (pending)",
    },
    reservation_created_confirmed: {
      fr: "Réservation créée et confirmée",
      en: "Booking created & confirmed",
    },
    created: { fr: "Réservation créée", en: "Booking created" },
    walk_in_seated: { fr: "Passage installé en direct", en: "Walk-in seated" },
    reservation_confirmed: { fr: "Réservation confirmée", en: "Booking confirmed" },
    confirmed: { fr: "Réservation confirmée", en: "Booking confirmed" },
    reservation_rejected: { fr: "Demande refusée", en: "Booking declined" },
    rejected: { fr: "Demande refusée", en: "Booking declined" },
    reservation_checked_in: { fr: "Arrivée enregistrée", en: "Guest checked in" },
    checked_in: { fr: "Arrivée enregistrée", en: "Guest checked in" },
    reservation_seated: { fr: "Client installé à table", en: "Guest seated at table" },
    seated: { fr: "Client installé à table", en: "Guest seated at table" },
    reservation_completed: {
      fr: "Service clôturé & table libérée",
      en: "Visit completed & table freed",
    },
    completed: { fr: "Service clôturé & table libérée", en: "Visit completed & table freed" },
    reservation_canceled: { fr: "Réservation annulée", en: "Booking canceled" },
    canceled: { fr: "Réservation annulée", en: "Booking canceled" },
    reservation_no_show: { fr: "Marquée No-show", en: "Marked as No-show" },
    no_show: { fr: "Marquée No-show", en: "Marked as No-show" },
    reservation_expired: { fr: "Réservation expirée", en: "Booking expired" },
    pending_expired_inline: {
      fr: "Délai de confirmation expiré",
      en: "Confirmation window expired",
    },
    reservation_reassigned: { fr: "Table réaffectée", en: "Table reassigned" },
    reassigned: { fr: "Table réaffectée", en: "Table reassigned" },
    reservation_rescheduled: { fr: "Horaire replanifié", en: "Time slot rescheduled" },
    rescheduled: { fr: "Horaire replanifié", en: "Time slot rescheduled" },
    reservation_updated: { fr: "Fiche mise à jour", en: "Booking updated" },
    updated: { fr: "Fiche mise à jour", en: "Booking updated" },
    private_link_reissued: {
      fr: "Lien client privé réémis",
      en: "Private guest link reissued",
    },
  };

  const knownEvent = eventNames[eventType];
  const toLabel = stateNames[toState]?.[locale] ?? toState;
  const fromLabel = fromState ? (stateNames[fromState]?.[locale] ?? fromState) : null;

  const title = knownEvent
    ? `${knownEvent[locale]}${fromLabel && fromState !== toState ? ` (${fromLabel} → ${toLabel})` : ""}`
    : `${eventType.replace(/_/g, " ")} (${fromLabel ?? (isEn ? "initial" : "création")} → ${toLabel})`;

  return { title, actorLabel };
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
