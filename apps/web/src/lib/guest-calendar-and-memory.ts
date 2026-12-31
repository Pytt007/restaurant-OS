export const GUEST_CONTACT_MEMORY_KEY = "ros_guest_contact_v1";

export interface SavedGuestContact {
  name: string;
  phone: string;
  email: string;
}

export interface ReservationCalendarInviteInput {
  reference: string;
  restaurantName: string;
  startsAtIso: string;
  endsAtIso: string;
  partySize: number;
  serviceName: string;
  locale?: "fr" | "en";
}

export function formatUtcForIcs(iso: string): string {
  const d = new Date(iso);
  if (!Number.isFinite(d.getTime())) {
    throw new Error(`Invalid ISO timestamp for calendar invite: ${iso}`);
  }
  const pad = (n: number) => String(n).padStart(2, "0");
  return (
    `${d.getUTCFullYear()}` +
    `${pad(d.getUTCMonth() + 1)}` +
    `${pad(d.getUTCDate())}T` +
    `${pad(d.getUTCHours())}` +
    `${pad(d.getUTCMinutes())}` +
    `${pad(d.getUTCSeconds())}Z`
  );
}

function escapeIcsText(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/;/g, "\\;")
    .replace(/,/g, "\\,")
    .replace(/\r?\n/g, "\\n");
}

/**
 * Génère un fichier calendrier RFC 5545 (.ics) compatible iPhone (Apple Calendar), Android et Outlook.
 * SÉCURITÉ DEC-069 : n'inclut JAMAIS de jeton privé (`#token=…`), uniquement la référence publique `ROS-…`.
 */
export function buildReservationIcsContent(
  input: ReservationCalendarInviteInput,
  nowUtc: Date = new Date(),
): string {
  const isEn = input.locale === "en";
  const dtStamp = formatUtcForIcs(nowUtc.toISOString());
  const dtStart = formatUtcForIcs(input.startsAtIso);
  const dtEnd = formatUtcForIcs(input.endsAtIso);

  const summary = isEn
    ? `Table at ${input.restaurantName} (${input.partySize} guest${input.partySize > 1 ? "s" : ""})`
    : `Table chez ${input.restaurantName} (${input.partySize} pers.)`;

  const description = isEn
    ? `DJI' Booking Reference: ${input.reference}\nService: ${input.serviceName}\nParty size: ${input.partySize}\nPresent your reference or QR code upon arrival.`
    : `Référence réservation DJI' : ${input.reference}\nService : ${input.serviceName}\nCouverts : ${input.partySize}\nPrésentez votre référence ou QR Code à votre arrivée.`;

  return [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//DJI'//Restaurant Reservation//FR",
    "CALSCALE:GREGORIAN",
    "METHOD:PUBLISH",
    "BEGIN:VEVENT",
    `UID:${escapeIcsText(input.reference)}@dji-booking.local`,
    `DTSTAMP:${dtStamp}`,
    `DTSTART:${dtStart}`,
    `DTEND:${dtEnd}`,
    `SUMMARY:${escapeIcsText(summary)}`,
    `LOCATION:${escapeIcsText(input.restaurantName)}`,
    `DESCRIPTION:${escapeIcsText(description)}`,
    "BEGIN:VALARM",
    "TRIGGER:-PT2H",
    "ACTION:DISPLAY",
    `DESCRIPTION:${escapeIcsText(summary)}`,
    "END:VALARM",
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
}

/**
 * Construit un lien direct Google Calendar pré-rempli (sans aucun jeton secret DEC-069).
 */
export function buildGoogleCalendarUrl(input: ReservationCalendarInviteInput): string {
  const isEn = input.locale === "en";
  const dtStart = formatUtcForIcs(input.startsAtIso);
  const dtEnd = formatUtcForIcs(input.endsAtIso);
  const title = isEn
    ? `Table at ${input.restaurantName} (${input.partySize} guests)`
    : `Table chez ${input.restaurantName} (${input.partySize} pers.)`;
  const details = isEn
    ? `Booking reference: ${input.reference} (${input.serviceName})`
    : `Référence réservation : ${input.reference} (${input.serviceName})`;

  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: title,
    dates: `${dtStart}/${dtEnd}`,
    details,
    location: input.restaurantName,
  });
  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function loadSavedGuestContact(storage?: Pick<Storage, "getItem"> | null): SavedGuestContact | null {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    if (!target) return null;
    const raw = target.getItem(GUEST_CONTACT_MEMORY_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as Partial<SavedGuestContact>;
    const name = typeof parsed.name === "string" ? parsed.name.trim().slice(0, 120) : "";
    const phone = typeof parsed.phone === "string" ? parsed.phone.trim().slice(0, 32) : "";
    const email = typeof parsed.email === "string" ? parsed.email.trim().slice(0, 254) : "";
    if (!name && !phone) return null;
    return { name, phone, email };
  } catch {
    return null;
  }
}

export function persistOrClearGuestContact(
  enabled: boolean,
  contact: SavedGuestContact,
  storage?: Pick<Storage, "setItem" | "removeItem"> | null,
): void {
  try {
    const target =
      storage !== undefined
        ? storage
        : typeof window !== "undefined"
          ? window.localStorage
          : null;
    if (!target) return;
    if (!enabled) {
      target.removeItem(GUEST_CONTACT_MEMORY_KEY);
      return;
    }
    const clean: SavedGuestContact = {
      name: contact.name.trim().slice(0, 120),
      phone: contact.phone.trim().slice(0, 32),
      email: contact.email.trim().slice(0, 254),
    };
    if (!clean.name && !clean.phone) return;
    target.setItem(GUEST_CONTACT_MEMORY_KEY, JSON.stringify(clean));
  } catch {
    // Stockage navigateur indisponible (mode privé strict)
  }
}
