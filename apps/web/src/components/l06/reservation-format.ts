import type { BusinessStatusVariant } from "@ros/ui";

export function reservationStateVariant(state: string): BusinessStatusVariant {
  if (
    state === "confirmed" ||
    state === "checked_in" ||
    state === "seated" ||
    state === "completed"
  ) {
    return "success";
  }
  if (state === "pending") return "pending";
  return "danger";
}

export function reservationStateLabel(state: string): string {
  switch (state) {
    case "pending":
      return "En attente";
    case "confirmed":
      return "Confirmée";
    case "checked_in":
      return "Arrivée";
    case "seated":
      return "Placée";
    case "completed":
      return "Clôturée";
    case "canceled":
      return "Annulée";
    case "rejected":
      return "Refusée";
    case "expired":
      return "Expirée";
    case "no_show":
      return "No-show";
    default:
      return state;
  }
}

export function reservationActionLabel(action: string): string {
  switch (action) {
    case "confirm":
      return "Confirmation";
    case "reject":
      return "Refus";
    case "cancel":
      return "Annulation";
    case "check-in":
      return "Arrivée enregistrée";
    case "seat":
      return "Placement à table";
    case "complete":
      return "Clôture du service";
    case "no-show":
      return "Déclaration no-show";
    default:
      return action;
  }
}

export function eventTypeLabel(eventType: string): string {
  switch (eventType) {
    case "reservation_created":
    case "reservation_created_confirmed":
      return "Création (confirmée)";
    case "reservation_created_pending":
      return "Création (en attente)";
    case "reservation_confirmed":
      return "Confirmation";
    case "reservation_rejected":
      return "Refus";
    case "reservation_canceled":
      return "Annulation";
    case "reservation_checked_in":
      return "Arrivée enregistrée";
    case "reservation_seated":
      return "Placement à table";
    case "reservation_completed":
      return "Service clôturé";
    case "reservation_no_show":
      return "Marquée no-show";
    case "reservation_updated":
      return "Modification";
    case "reservation_rescheduled":
      return "Replanification (date / heure)";
    case "reservation_reassigned":
      return "Réaffectation table/zone";
    case "pending_expired_inline":
      return "Expiration automatique (délai dépassé)";
    case "private_link_reissued":
      return "Lien privé réémis";
    default:
      return eventType;
  }
}

export function formatLocalTime(isoUtc: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("fr-FR", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(isoUtc));
  } catch {
    return isoUtc.slice(11, 16);
  }
}

export function formatLocalDateShort(isoUtc: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("fr-FR", {
      timeZone,
      weekday: "short",
      day: "2-digit",
      month: "short",
    }).format(new Date(isoUtc));
  } catch {
    return isoUtc.slice(0, 10);
  }
}

export function formatLocalDateTime(isoUtc: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("fr-FR", {
      timeZone,
      day: "2-digit",
      month: "2-digit",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23",
    }).format(new Date(isoUtc));
  } catch {
    return isoUtc.slice(0, 16).replace("T", " ");
  }
}

export function formatLocalSlotSpan(
  startsAtIso: string,
  endsAtIso: string,
  timeZone: string,
): string {
  const startDay = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(startsAtIso));
  const endDay = new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(new Date(endsAtIso));
  const startTime = formatLocalTime(startsAtIso, timeZone);
  const endTime = formatLocalTime(endsAtIso, timeZone);
  return endDay !== startDay ? `${startTime} → ${endTime} (+1j)` : `${startTime} → ${endTime}`;
}
