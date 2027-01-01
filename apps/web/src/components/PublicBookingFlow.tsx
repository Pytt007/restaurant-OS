"use client";

import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import {
  formatDepositXof,
  GuestDepositPaymentCard,
} from "@/components/GuestDepositPaymentCard";
import { LocalQrCodeBadge } from "@/components/LocalQrCodeBadge";
import { PublicWaitlistCard } from "@/components/PublicWaitlistCard";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import {
  buildGoogleCalendarUrl,
  buildReservationIcsContent,
  loadSavedGuestContact,
  persistOrClearGuestContact,
} from "@/lib/guest-calendar-and-memory";
import { getIntlLocale, useI18n } from "@/lib/i18n";
import type {
  PublicDepositPolicyDto,
  ReservationDepositSummaryDto,
} from "@ros/contracts";
import {
  extractDetailedApiErrorMessage,
  PHONE_FIELD_HINT_FR,
  validatePhoneInputFr,
  type ApiValidationDetail,
} from "@/lib/phone-validation";
import {
  ActionButton,
  AlertBanner,
  Card,
  FieldInput,
  FieldSelect,
  LoadingSkeleton,
  NeutralBadge,
  StatusBadge,
} from "@ros/ui";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

export interface PublicRestaurantSummary {
  slug: string;
  name: string;
  logoUrl?: string | null;
  timezone: string;
  publicDescription: string | null;
  confirmationMode: "auto" | "manual";
  pendingTtlMinutes: number;
  selfCancelCutoffHours: number;
  widgetEnabled: boolean;
  bookingHorizonDays: number;
  minNoticeMinutes: number;
  depositPolicy?: PublicDepositPolicyDto | null | undefined;
}

interface PublicSlot {
  serviceId: string;
  serviceName: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  available: boolean;
}

interface BookingResult {
  reservationReference: string;
  state: "confirmed" | "pending";
  partySize: number;
  serviceName: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  expiresAt: string | null;
  hasPrivateLink: boolean;
  deposit: ReservationDepositSummaryDto | null;
}

function formatLocalDateInput(offsetDays: number): string {
  const d = new Date(Date.now() + offsetDays * 24 * 60 * 60 * 1000);
  return d.toISOString().slice(0, 10);
}

function formatTimeInTz(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("fr-FR", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso.slice(11, 16);
  }
}

function formatDateTimeInTz(iso: string, timeZone: string, locale: "fr" | "en" = "fr"): string {
  try {
    return new Intl.DateTimeFormat(getIntlLocale(locale), {
      timeZone,
      weekday: "short",
      day: "2-digit",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}

function formatDateOnlyFr(localDate: string, locale: "fr" | "en" = "fr"): string {
  try {
    const [y, m, d] = localDate.split("-").map(Number);
    if (!y || !m || !d) return localDate;
    return new Intl.DateTimeFormat(getIntlLocale(locale), {
      timeZone: "UTC",
      weekday: "short",
      day: "2-digit",
      month: "long",
      year: "numeric",
    }).format(new Date(Date.UTC(y, m - 1, d)));
  } catch {
    return localDate;
  }
}

interface QuickDateOption {
  iso: string;
  topLabel: string;
  dayNum: string;
  monthShort: string;
}

function buildQuickDates(count = 7, locale: "fr" | "en" = "fr"): QuickDateOption[] {
  const intlLoc = getIntlLocale(locale);
  const result: QuickDateOption[] = [];
  for (let offset = 0; offset < count; offset++) {
    const iso = formatLocalDateInput(offset);
    const [y, m, d] = iso.split("-").map(Number);
    const utcDate = new Date(Date.UTC(y || 2026, (m || 1) - 1, d || 1));
    const weekday = new Intl.DateTimeFormat(intlLoc, {
      timeZone: "UTC",
      weekday: "short",
    })
      .format(utcDate)
      .replace(/\.$/, "");
    const monthShort = new Intl.DateTimeFormat(intlLoc, {
      timeZone: "UTC",
      month: "short",
    })
      .format(utcDate)
      .replace(/\.$/, "");
    result.push({
      iso,
      topLabel:
        offset === 0
          ? locale === "en"
            ? "Today"
            : "Auj."
          : offset === 1
            ? locale === "en"
              ? "Tom."
              : "Dem."
            : weekday,
      dayNum: String(d ?? "").padStart(2, "0"),
      monthShort,
    });
  }
  return result;
}

/**
 * Flux de réservation publique partagé entre `/r/{slug}` (source='public')
 * et `/widget/{slug}` (source='widget', Pro/Premium uniquement — DEC-009).
 *
 * Sécurité jeton privé (DEC-069) :
 * - Le lien privé complet (`#token=...`) n'est JAMAIS rendu en clair dans le DOM,
 *   JAMAIS stocké en localStorage/sessionStorage et JAMAIS journalisé.
 * - Il est conservé uniquement en mémoire volatile (`useRef`) pour permettre la copie
 *   ou l'ouverture directe vers `/reservations/{reference}#token=...` (fragment jamais transmis HTTP).
 */
export interface PublicOwnerPreviewMeta {
  restaurantId: string;
  status: "draft" | "suspended" | "closed";
  activeSchedulesCount: number;
}

export function PublicBookingFlow({
  restaurant,
  source,
  compact = false,
  ownerPreview,
}: {
  restaurant: PublicRestaurantSummary;
  source: "public" | "widget";
  compact?: boolean;
  ownerPreview?: PublicOwnerPreviewMeta | undefined;
}) {
  const { locale, tr, isEn } = useI18n();
  const minDate = useMemo(() => formatLocalDateInput(0), []);
  const maxDate = useMemo(
    () => formatLocalDateInput(restaurant.bookingHorizonDays),
    [restaurant.bookingHorizonDays],
  );
  const quickDates = useMemo(() => buildQuickDates(7, locale), [locale]);

  const [date, setDate] = useState<string>(() => formatLocalDateInput(1));
  const [partySize, setPartySize] = useState<number>(2);
  const [selectedServiceName, setSelectedServiceName] = useState<string>("all");
  const [slots, setSlots] = useState<PublicSlot[]>([]);
  const [withinWindow, setWithinWindow] = useState<boolean>(true);
  const [windowReason, setWindowReason] = useState<string | null>(null);
  const [loadingSlots, setLoadingSlots] = useState<boolean>(true);
  const [slotsError, setSlotsError] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<PublicSlot | null>(null);
  const [bookingStep, setBookingStep] = useState<"slot" | "details">("slot");
  const [showOptionalDetails, setShowOptionalDetails] = useState<boolean>(false);
  const [onlineBookingPaused, setOnlineBookingPaused] = useState<boolean>(false);
  const [onlineBookingPausedUntil, setOnlineBookingPausedUntil] = useState<string | null>(null);

  // Coordonnées client (e-mail facultatif selon V4.2)
  const [guestName, setGuestName] = useState<string>("");
  const [guestPhone, setGuestPhone] = useState<string>("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [phoneSuggestion, setPhoneSuggestion] = useState<string | null>(null);
  const [guestEmail, setGuestEmail] = useState<string>("");
  const [guestNotes, setGuestNotes] = useState<string>("");
  const [rememberContact, setRememberContact] = useState<boolean>(false);

  // Pré-remplissage local opt-in (strictement nom/téléphone/e-mail, jamais de jeton privé DEC-069)
  useEffect(() => {
    const saved = loadSavedGuestContact();
    if (saved) {
      if (saved.name) setGuestName((prev) => prev || saved.name);
      if (saved.phone) setGuestPhone((prev) => prev || saved.phone);
      if (saved.email) setGuestEmail((prev) => prev || saved.email);
      setRememberContact(true);
    }
  }, []);

  const [submitting, setSubmitting] = useState<boolean>(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [bookingResult, setBookingResult] = useState<BookingResult | null>(null);
  const [copyFeedback, setCopyFeedback] = useState<string | null>(null);

  // Jeton privé conservé uniquement en mémoire volatile (jamais DOM / storage / console)
  const volatilePrivateLinkRef = useRef<string | null>(null);

  // Formulaire de récupération anonyme anti-énumération (POST /public/reservations/recovery-requests)
  const [showRecovery, setShowRecovery] = useState<boolean>(false);
  const [recoveryChannel, setRecoveryChannel] = useState<"phone" | "email">("phone");
  const [recoveryValue, setRecoveryValue] = useState<string>("");
  const [recoveryBusy, setRecoveryBusy] = useState<boolean>(false);
  const [recoveryFeedback, setRecoveryFeedback] = useState<string | null>(null);

  const loadAvailability = useCallback(async () => {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      setLoadingSlots(false);
      return;
    }
    if (ownerPreview && ownerPreview.activeSchedulesCount === 0) {
      setSlots([]);
      setWithinWindow(true);
      setWindowReason(null);
      setSlotsError(
        "Aucun service horaire n'est encore configuré. Ajoutez au moins un horaire dans l'administration pour prévisualiser vos créneaux.",
      );
      setLoadingSlots(false);
      return;
    }
    setLoadingSlots(true);
    setSlotsError(null);
    setSelectedSlot(null);
    try {
      const qs = new URLSearchParams({
        date,
        partySize: String(partySize),
      });
      const availabilityUrl = ownerPreview
        ? `/api/v1/restaurants/${encodeURIComponent(ownerPreview.restaurantId)}/availability?${qs.toString()}`
        : `/api/v1/public/restaurants/${encodeURIComponent(restaurant.slug)}/availability?${qs.toString()}`;
      const res = await fetch(availabilityUrl, {
        cache: "no-store",
        ...(ownerPreview ? { credentials: "include" as const } : {}),
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: {
          withinBookingWindow: boolean;
          reasonIfOutsideWindow: string | null;
          onlineBookingPaused?: boolean;
          onlineBookingPausedUntil?: string | null;
          slots: PublicSlot[];
        };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        setSlots([]);
        setSlotsError(json.error?.message ?? "Impossible de charger les disponibilités.");
        return;
      }
      setWithinWindow(json.data.withinBookingWindow);
      setWindowReason(json.data.reasonIfOutsideWindow);
      setOnlineBookingPaused(Boolean(json.data.onlineBookingPaused));
      setOnlineBookingPausedUntil(json.data.onlineBookingPausedUntil ?? null);
      setSlots(json.data.slots);
      const firstAvailable = json.data.slots.find((s) => s.available) ?? null;
      setSelectedSlot(firstAvailable);
    } catch {
      setSlots([]);
      setSlotsError("Erreur réseau lors du chargement des créneaux.");
    } finally {
      setLoadingSlots(false);
    }
  }, [date, partySize, restaurant.slug, ownerPreview]);

  useEffect(() => {
    void loadAvailability();
  }, [loadAvailability]);

  const serviceNames = useMemo(() => {
    const names = Array.from(new Set(slots.map((s) => s.serviceName)));
    return names;
  }, [slots]);

  const filteredSlots = useMemo(() => {
    if (selectedServiceName === "all") return slots;
    return slots.filter((s) => s.serviceName === selectedServiceName);
  }, [selectedServiceName, slots]);

  const availableSlotsCount = useMemo(
    () => filteredSlots.filter((s) => s.available).length,
    [filteredSlots],
  );

  const groupedSlots = useMemo(() => {
    const map = new Map<string, PublicSlot[]>();
    for (const slot of filteredSlots) {
      const list = map.get(slot.serviceName) ?? [];
      list.push(slot);
      map.set(slot.serviceName, list);
    }
    return Array.from(map.entries());
  }, [filteredSlots]);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    setCopyFeedback(null);
    setPhoneError(null);
    setPhoneSuggestion(null);

    if (ownerPreview) {
      setSubmitError(
        tr(
          "Aperçu propriétaire uniquement — activez l'établissement dans Abonnement pour ouvrir l'enregistrement public.",
          "Owner preview only — activate the restaurant in Subscription to accept public bookings.",
        ),
      );
      return;
    }

    if (!selectedSlot || !selectedSlot.available) {
      setSubmitError("Veuillez sélectionner un créneau disponible avant d'envoyer votre demande.");
      return;
    }
    if (!guestName.trim()) {
      setSubmitError("Veuillez renseigner votre nom et prénom.");
      return;
    }
    if (!guestPhone.trim() && !guestEmail.trim()) {
      const msg =
        "Veuillez saisir un numéro de téléphone international (ex. +2250701020304) ou une adresse e-mail.";
      setPhoneError(msg);
      setSubmitError(msg);
      return;
    }

    let normalizedPhone: string | undefined;
    if (guestPhone.trim()) {
      const phoneCheck = validatePhoneInputFr(guestPhone);
      if (!phoneCheck.valid) {
        setPhoneError(phoneCheck.message);
        setPhoneSuggestion(phoneCheck.suggestion ?? null);
        setSubmitError(phoneCheck.message);
        return;
      }
      normalizedPhone = phoneCheck.normalized;
    }

    setSubmitting(true);
    try {
      const idempotencyKey =
        typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
          ? crypto.randomUUID()
          : `pub-${Date.now()}-${Math.random().toString(16).slice(2, 10)}`;

      const res = await fetch(
        `/api/v1/public/restaurants/${encodeURIComponent(restaurant.slug)}/reservations`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "idempotency-key": idempotencyKey,
          },
          body: JSON.stringify({
            name: guestName.trim(),
            ...(normalizedPhone ? { phone: normalizedPhone } : {}),
            ...(guestEmail.trim() ? { email: guestEmail.trim() } : {}),
            ...(guestNotes.trim() ? { notes: guestNotes.trim() } : {}),
            partySize,
            startsAt: selectedSlot.startsAt,
            source,
          }),
        },
      );

      const json = (await res.json().catch(() => ({}))) as {
        data?: {
          reservationReference: string;
          state: "confirmed" | "pending";
          partySize: number;
          serviceName: string;
          startsAt: string;
          endsAt: string;
          durationMinutes: number;
          expiresAt: string | null;
          privateLink?: string;
          deposit?: ReservationDepositSummaryDto | null;
        };
        error?: { code?: string; message?: string; details?: ApiValidationDetail[] };
      };

      if (!res.ok || !json.data) {
        if (res.status === 409) {
          setSubmitError(
            "Ce créneau vient d'être réservé, choisissez un autre horaire parmi les disponibilités actualisées.",
          );
          setBookingStep("slot");
          await loadAvailability();
        } else {
          setSubmitError(
            extractDetailedApiErrorMessage(
              json.error,
              "Votre demande n'a pas pu être enregistrée. Vérifiez vos informations.",
            ),
          );
        }
        return;
      }

      persistOrClearGuestContact(rememberContact, {
        name: guestName.trim(),
        phone: normalizedPhone ?? guestPhone.trim(),
        email: guestEmail.trim(),
      });

      volatilePrivateLinkRef.current = json.data.privateLink ?? null;
      setBookingResult({
        reservationReference: json.data.reservationReference,
        state: json.data.state,
        partySize: json.data.partySize,
        serviceName: json.data.serviceName,
        startsAt: json.data.startsAt,
        endsAt: json.data.endsAt,
        durationMinutes: json.data.durationMinutes,
        expiresAt: json.data.expiresAt,
        hasPrivateLink: Boolean(json.data.privateLink),
        deposit: json.data.deposit ?? null,
      });
    } catch {
      setSubmitError("Erreur réseau. Veuillez réessayer dans un instant.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCopyPrivateLink() {
    const link = volatilePrivateLinkRef.current;
    if (!link) return;
    const fullUrl =
      typeof window !== "undefined" ? `${window.location.origin}${link}` : link;
    try {
      await navigator.clipboard.writeText(fullUrl);
      setCopyFeedback(
        "Lien privé copié dans votre presse-papiers. Conservez-le en lieu sûr pour consulter ou annuler votre réservation.",
      );
    } catch {
      setCopyFeedback(
        "Copie automatique bloquée par le navigateur : cliquez sur « Gérer ma réservation » pour ouvrir votre espace sécurisé.",
      );
    }
  }

  function handleOpenPrivateManagement() {
    const link = volatilePrivateLinkRef.current;
    if (!link || typeof window === "undefined") return;
    if (source === "widget") {
      window.open(link, "_blank", "noopener,noreferrer");
    } else {
      window.location.assign(link);
    }
  }

  function handleDownloadCalendarIcs(res: BookingResult) {
    if (typeof window === "undefined") return;
    const ics = buildReservationIcsContent({
      reference: res.reservationReference,
      restaurantName: restaurant.name,
      startsAtIso: res.startsAt,
      endsAtIso: res.endsAt,
      partySize: res.partySize,
      serviceName: res.serviceName,
      locale,
    });
    const blob = new Blob([ics], { type: "text/calendar;charset=utf-8" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = `reservation-${res.reservationReference}.ics`;
    document.body.appendChild(link);
    link.click();
    link.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 1500);
  }

  function handleResetForNewBooking() {
    volatilePrivateLinkRef.current = null;
    setBookingResult(null);
    setCopyFeedback(null);
    setSubmitError(null);
    setBookingStep("slot");
    void loadAvailability();
  }

  async function handleRecoverySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!recoveryValue.trim()) return;
    setRecoveryBusy(true);
    setRecoveryFeedback(null);
    try {
      const res = await fetch("/api/v1/public/reservations/recovery-requests", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          restaurantSlug: restaurant.slug,
          channel: recoveryChannel,
          contactValue: recoveryValue.trim(),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: { message?: string };
        error?: { message?: string };
      };
      setRecoveryFeedback(
        json.data?.message ??
          json.error?.message ??
          "Demande enregistrée. L'établissement traitera votre demande selon sa procédure de sécurité.",
      );
      setRecoveryValue("");
    } catch {
      setRecoveryFeedback("Erreur réseau lors de l'envoi de votre demande de récupération.");
    } finally {
      setRecoveryBusy(false);
    }
  }

  // --- Écran post-envoi : Confirmation ou En attente (Maquette 16) ---
  if (bookingResult) {
    const isPending = bookingResult.state === "pending";
    return (
      <section aria-label="Résultat de votre demande de réservation" className="mx-auto max-w-xl">
        <Card>
          <div className="flex flex-col items-center text-center">
            <div className="mb-3 flex items-center gap-2.5">
              <RestaurantAvatar name={restaurant.name} logoUrl={restaurant.logoUrl} size="md" />
              <span className="text-sm font-bold text-[var(--ros-ink)]">{restaurant.name}</span>
            </div>
            <div
              aria-hidden="true"
              className={
                isPending
                  ? "flex h-16 w-16 items-center justify-center rounded-full bg-[var(--ros-pending-bg)] text-2xl font-semibold text-[var(--ros-pending)]"
                  : "flex h-16 w-16 items-center justify-center rounded-full bg-[var(--ros-success-bg)] text-2xl font-semibold text-[var(--ros-success)]"
              }
            >
              {isPending ? "◷" : "✓"}
            </div>
            <h2 className="mt-4 text-xl font-semibold text-[var(--ros-ink)]">
              {isPending
                ? tr("Demande reçue — En attente", "Request received — Pending")
                : tr("Réservation confirmée", "Booking confirmed")}
            </h2>
            <p className="mt-2 text-sm text-[var(--ros-text-muted)]">
              {isPending
                ? tr(
                    "Votre réservation est en attente de confirmation par le restaurant. Elle ne sera garantie qu'après validation.",
                    "Your booking is awaiting review by the restaurant. It is not guaranteed until approved.",
                  )
                : tr(
                    "Votre table est réservée. Présentez votre référence à votre arrivée.",
                    "Your table is booked. Present your reference upon arrival.",
                  )}
            </p>
            <div className="mt-3">
              <StatusBadge variant={isPending ? "pending" : "success"}>
                {isPending
                  ? tr(
                      `En attente · non confirmée (expiration serveur : ${
                        bookingResult.expiresAt
                          ? formatDateTimeInTz(bookingResult.expiresAt, restaurant.timezone, locale)
                          : `${restaurant.pendingTtlMinutes} min max`
                      })`,
                      `Pending · not yet confirmed (expires: ${
                        bookingResult.expiresAt
                          ? formatDateTimeInTz(bookingResult.expiresAt, restaurant.timezone, locale)
                          : `${restaurant.pendingTtlMinutes} min max`
                      })`,
                    )
                  : tr("Confirmée", "Confirmed")}
              </StatusBadge>
            </div>
          </div>

          <div className="mt-6 rounded-[var(--ros-radius-panel)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
            <h3 className="text-sm font-semibold text-[var(--ros-ink)]">
              {tr("Récapitulatif", "Summary")}
            </h3>
            <dl className="mt-3 divide-y divide-[var(--ros-border)] text-sm">
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-[var(--ros-text-muted)]">
                  {tr("Établissement", "Restaurant")}
                </dt>
                <dd className="font-medium text-[var(--ros-ink)]">{restaurant.name}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-[var(--ros-text-muted)]">{tr("Référence", "Reference")}</dt>
                <dd className="font-mono font-semibold text-[var(--ros-ink)]">
                  {bookingResult.reservationReference}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-[var(--ros-text-muted)]">{tr("Créneau", "Time slot")}</dt>
                <dd className="text-right font-medium text-[var(--ros-ink)]">
                  {formatDateTimeInTz(bookingResult.startsAt, restaurant.timezone, locale)} (
                  {bookingResult.serviceName})
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-[var(--ros-text-muted)]">{tr("Couverts", "Party size")}</dt>
                <dd className="font-medium text-[var(--ros-ink)]">
                  {bookingResult.partySize}{" "}
                  {isEn
                    ? bookingResult.partySize > 1
                      ? "guests"
                      : "guest"
                    : `personne${bookingResult.partySize > 1 ? "s" : ""}`}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-[var(--ros-text-muted)]">{tr("Statut", "Status")}</dt>
                <dd className="font-medium text-[var(--ros-ink)]">
                  {isPending
                    ? tr("Non confirmée (en attente)", "Unconfirmed (pending)")
                    : tr("Confirmée", "Confirmed")}
                </dd>
              </div>
              {isPending && bookingResult.expiresAt ? (
                <div className="flex items-center justify-between gap-3 py-2">
                  <dt className="text-[var(--ros-text-muted)]">
                    {tr("Validité maximale", "Expires at")}
                  </dt>
                  <dd className="text-right font-medium text-[var(--ros-pending)]">
                    {formatDateTimeInTz(bookingResult.expiresAt, restaurant.timezone, locale)}
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>

          {bookingResult.deposit ? (
            <GuestDepositPaymentCard
              reservationReference={bookingResult.reservationReference}
              deposit={bookingResult.deposit}
              simulatorAvailable={Boolean(restaurant.depositPolicy?.simulatorAvailable)}
              openInNewTab={source === "widget"}
              getPrivateToken={() => {
                const link = volatilePrivateLinkRef.current ?? "";
                const m = /#token=([A-Za-z0-9_-]{16,256})/.exec(link);
                return m?.[1] ?? null;
              }}
              onPaid={({ deposit, reservationState }) => {
                setBookingResult((prev) =>
                  prev ? { ...prev, deposit, state: reservationState } : prev,
                );
              }}
            />
          ) : null}

          {bookingResult.hasPrivateLink ? (
            <div className="mt-5 rounded-[var(--ros-radius-panel)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-4 print:hidden">
              <p className="text-xs font-semibold text-[var(--ros-ink)]">
                {tr(
                  "Lien privé de gestion sécurisé (usage personnel)",
                  "Private management link (personal use)",
                )}
              </p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--ros-text-muted)]">
                {tr(
                  `Pour votre sécurité, le jeton d'accès n'est jamais affiché en clair ni conservé dans le navigateur. Utilisez les boutons ci-dessous pour le copier ou gérer votre réservation (annulation autonome possible jusqu'à ${restaurant.selfCancelCutoffHours}h avant le début ; lien valable jusqu'à 24h après le début du service).`,
                  `For your security, the access token is never shown in plain text or stored in your browser. Use the buttons below to copy it or manage your booking (self-cancellation up to ${restaurant.selfCancelCutoffHours}h before service; link valid up to 24h after service start).`,
                )}
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <ActionButton variant="primary" onClick={handleOpenPrivateManagement}>
                  {tr("Gérer ma réservation", "Manage my booking")}
                </ActionButton>
                <ActionButton variant="secondary" onClick={handleCopyPrivateLink}>
                  {tr("Copier le lien privé sécurisé", "Copy private link")}
                </ActionButton>
              </div>
              {copyFeedback ? (
                <p role="status" className="mt-2 text-xs font-medium text-[var(--ros-success)]">
                  {copyFeedback}
                </p>
              ) : null}
            </div>
          ) : null}

          {/* Pass QR d'accueil immédiat (100 % local, contient uniquement la référence ROS-…) + Ajout Calendrier 1-clic */}
          <div className="mt-5 grid grid-cols-1 items-center gap-4 rounded-[var(--ros-radius-panel)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4 sm:grid-cols-[auto_1fr] print:hidden">
            <div className="flex justify-center">
              <LocalQrCodeBadge
                value={bookingResult.reservationReference}
                size={128}
                downloadFilename={`pass-${bookingResult.reservationReference}.png`}
                showDownload={true}
              />
            </div>
            <div className="flex flex-col gap-2.5 text-left">
              <div>
                <p className="text-xs font-extrabold tracking-wide text-[var(--ros-ink)] uppercase">
                  {tr("Pass QR d'accueil & Agenda", "Check-in QR Pass & Calendar")}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--ros-text-muted)]">
                  {tr(
                    "Présentez ce QR Code à l'hôtesse en arrivant pour un accueil en 1 seconde, et ajoutez le créneau à votre calendrier pour recevoir un rappel automatique.",
                    "Show this QR code to the host upon arrival for 1-second check-in, and save the date to your calendar for an automatic reminder.",
                  )}
                </p>
              </div>
              <div className="flex flex-wrap gap-2">
                <ActionButton
                  variant="secondary"
                  onClick={() => handleDownloadCalendarIcs(bookingResult)}
                >
                  {tr("📅 Apple / Outlook (.ics)", "📅 Apple / Outlook (.ics)")}
                </ActionButton>
                <a
                  href={buildGoogleCalendarUrl({
                    reference: bookingResult.reservationReference,
                    restaurantName: restaurant.name,
                    startsAtIso: bookingResult.startsAt,
                    endsAtIso: bookingResult.endsAt,
                    partySize: bookingResult.partySize,
                    serviceName: bookingResult.serviceName,
                    locale,
                  })}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex min-h-[40px] items-center justify-center rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3.5 py-2 text-xs font-bold text-[var(--ros-ink)] transition hover:border-[var(--ros-brand-primary)] sm:text-sm"
                >
                  {tr("📅 Google Calendar ↗", "📅 Google Calendar ↗")}
                </a>
              </div>
            </div>
          </div>

          <div className="mt-5 flex flex-wrap justify-center gap-2 print:hidden">
            <ActionButton variant="secondary" onClick={() => window.print()}>
              {tr("Imprimer mon reçu", "Print receipt")}
            </ActionButton>
            <ActionButton variant="secondary" onClick={handleResetForNewBooking}>
              {tr("Effectuer une autre demande", "Make another booking")}
            </ActionButton>
          </div>
        </Card>
      </section>
    );
  }

  // --- Formulaire principal de réservation (Maquette 02) ---
  return (
    <div
      className={
        compact
          ? "flex flex-col gap-4"
          : "grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,1.65fr)_minmax(290px,0.85fr)] lg:items-start"
      }
    >
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ros-border)] pb-4">
          <div className="flex items-center gap-2.5">
            <span
              aria-hidden="true"
              className="flex h-7 w-7 items-center justify-center rounded-[9px] bg-[#181818] text-xs font-bold text-[#FFA33A]"
            >
              {bookingStep === "slot" ? "01" : "02"}
            </span>
            <h2 className="text-base font-bold text-[var(--ros-ink)]">
              {bookingStep === "slot"
                ? tr("Choisissez votre créneau", "Choose your time slot")
                : tr("Finalisez vos coordonnées", "Complete your details")}
            </h2>
          </div>
          <NeutralBadge>
            {restaurant.confirmationMode === "auto"
              ? tr("Confirmation automatique", "Instant confirmation")
              : tr(
                  `Validation restaurant (${restaurant.pendingTtlMinutes} min max)`,
                  `Restaurant review (${restaurant.pendingTtlMinutes} min max)`,
                )}
          </NeutralBadge>
        </div>

        {/* Barre de progression 2 étapes ultra-courtes */}
        <div
          role="group"
          aria-label={tr("Étapes de réservation", "Booking steps")}
          className="mt-4 grid grid-cols-2 gap-2 rounded-[12px] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-1"
        >
          <button
            type="button"
            aria-current={bookingStep === "slot" ? "step" : undefined}
            onClick={() => setBookingStep("slot")}
            className={`flex min-h-[38px] cursor-pointer items-center justify-center gap-2 rounded-[9px] px-3 py-1.5 text-xs font-bold transition ${
              bookingStep === "slot"
                ? "bg-[#181818] text-[#FFA33A] shadow-xs"
                : "text-[var(--ros-ink)] hover:bg-[var(--ros-surface)]"
            }`}
          >
            <span>1. {tr("Couverts & Horaire", "Guests & Time")}</span>
            {bookingStep === "details" && selectedSlot ? (
              <span className="rounded-full bg-[#FF8604]/18 px-2 py-0.5 text-[10px] font-extrabold text-[#FF8604]">
                {formatTimeInTz(selectedSlot.startsAt, restaurant.timezone)}
              </span>
            ) : null}
          </button>
          <button
            type="button"
            disabled={!selectedSlot || !selectedSlot.available}
            aria-current={bookingStep === "details" ? "step" : undefined}
            onClick={() => {
              if (selectedSlot && selectedSlot.available) {
                setBookingStep("details");
              }
            }}
            className={`flex min-h-[38px] items-center justify-center gap-2 rounded-[9px] px-3 py-1.5 text-xs font-bold transition ${
              bookingStep === "details"
                ? "bg-[#181818] text-[#FFA33A] shadow-xs"
                : selectedSlot && selectedSlot.available
                  ? "cursor-pointer text-[var(--ros-text-muted)] hover:bg-[var(--ros-surface)] hover:text-[var(--ros-ink)]"
                  : "cursor-not-allowed text-[var(--ros-text-muted)] opacity-50"
            }`}
          >
            <span>2. {tr("Coordonnées", "Your details")}</span>
          </button>
        </div>

        <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-5" noValidate>
          {bookingStep === "slot" ? (
            <>
              {/* Sélection tactile rapide des couverts + Date 7 jours */}
              <div className="flex flex-col gap-3.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="text-xs font-bold text-[var(--ros-ink)]">
                    {tr("Nombre de convives", "Party size")}
                  </span>
                  <div
                    role="group"
                    aria-label={tr("Accès rapide au nombre de couverts", "Quick party size")}
                    className="flex flex-wrap items-center gap-1.5"
                  >
                    {[1, 2, 3, 4, 5, 6].map((n) => {
                      const active = partySize === n;
                      return (
                        <button
                          key={n}
                          type="button"
                          aria-pressed={active}
                          onClick={() => setPartySize(n)}
                          className={
                            active
                              ? "min-h-[34px] min-w-[36px] cursor-pointer rounded-[10px] border border-[#181818] bg-[#181818] px-2.5 text-xs font-extrabold text-[#FFA33A] transition"
                              : "min-h-[34px] min-w-[36px] cursor-pointer rounded-[10px] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] px-2.5 text-xs font-bold text-[var(--ros-ink)] transition hover:border-[var(--ros-brand-primary)]"
                          }
                        >
                          {n}
                        </button>
                      );
                    })}
                  </div>
                </div>

                <div
                  role="group"
                  aria-label="Accès rapide aux prochains jours"
                  className="ros-scrollbar flex gap-2 overflow-x-auto pb-1"
                >
                  {quickDates.map((item) => {
                    const isActive = date === item.iso;
                    return (
                      <button
                        key={item.iso}
                        type="button"
                        aria-pressed={isActive}
                        onClick={() => setDate(item.iso)}
                        className={
                          isActive
                            ? "flex min-w-[66px] shrink-0 cursor-pointer flex-col items-center rounded-[12px] border border-[#181818] bg-[#181818] px-2.5 py-2 text-center shadow-[0_6px_16px_rgba(17,17,17,0.14)] transition-all duration-150"
                            : "flex min-w-[66px] shrink-0 cursor-pointer flex-col items-center rounded-[12px] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] px-2.5 py-2 text-center transition-all duration-150 hover:border-[var(--ros-brand-primary)] hover:bg-[var(--ros-brand-cream)]"
                        }
                      >
                        <span
                          className={
                            isActive
                              ? "text-[11px] font-semibold text-[#FFA33A] capitalize"
                              : "text-[11px] font-medium text-[var(--ros-text-muted)] capitalize"
                          }
                        >
                          {item.topLabel}
                        </span>
                        <span
                          className={
                            isActive
                              ? "mt-0.5 text-base font-extrabold text-white"
                              : "mt-0.5 text-base font-bold text-[var(--ros-ink)]"
                          }
                        >
                          {item.dayNum}
                        </span>
                        <span
                          className={
                            isActive
                              ? "text-[11px] text-white/70 capitalize"
                              : "text-[11px] text-[var(--ros-text-muted)] capitalize"
                          }
                        >
                          {item.monthShort}
                        </span>
                      </button>
                    );
                  })}
                </div>

                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <FieldInput
                    id="pub-date"
                    label={tr("Autre date", "Date")}
                    type="date"
                    min={minDate}
                    max={maxDate}
                    required
                    value={date}
                    onChange={(e) => setDate(e.target.value)}
                  />
                  <FieldSelect
                    id="pub-party-size"
                    label={tr("Personnes (1–12)", "Guests (1–12)")}
                    labelSize="xs"
                    className="min-h-[42px]"
                    value={partySize}
                    onChange={(e) => setPartySize(Number(e.target.value))}
                  >
                    {Array.from({ length: 12 }, (_, idx) => idx + 1).map((n) => (
                      <option key={n} value={n}>
                        {isEn ? `${n} guest${n > 1 ? "s" : ""}` : `${n} personne${n > 1 ? "s" : ""}`}
                      </option>
                    ))}
                  </FieldSelect>
                  <FieldSelect
                    id="pub-service"
                    label={tr("Service", "Service")}
                    labelSize="xs"
                    className="min-h-[42px]"
                    value={selectedServiceName}
                    onChange={(e) => setSelectedServiceName(e.target.value)}
                  >
                    <option value="all">{tr("Tous les services", "All services")}</option>
                    {serviceNames.map((name) => (
                      <option key={name} value={name}>
                        {name}
                      </option>
                    ))}
                  </FieldSelect>
                </div>
              </div>

              {/* Créneaux calculés par le serveur — 1 tap passe directement à l'Étape 2 */}
              <div className="border-t border-[var(--ros-border)] pt-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <h3 className="text-sm font-bold text-[var(--ros-ink)]">
                    {tr(
                      "Touchez un horaire pour continuer",
                      "Tap a time slot to continue",
                    )}
                  </h3>
                  <span className="text-xs font-medium text-[var(--ros-text-muted)]">
                    {loadingSlots
                      ? tr("Vérification en cours...", "Checking availability...")
                      : isEn
                        ? `${availableSlotsCount} slot${availableSlotsCount > 1 ? "s" : ""} available`
                        : `${availableSlotsCount} créneau${availableSlotsCount > 1 ? "x" : ""} libre${availableSlotsCount > 1 ? "s" : ""}`}
                  </span>
                </div>

                {onlineBookingPaused && onlineBookingPausedUntil ? (
                  <div className="mt-3">
                    <AlertBanner variant="pending">
                      {tr(
                        `Forte affluence en salle : les réservations en ligne immédiates sont temporairement en pause jusqu'à ${formatTimeInTz(onlineBookingPausedUntil, restaurant.timezone)}. Les créneaux ultérieurs ou la liste d'attente restent ouverts.`,
                        `High dining room demand: immediate online bookings are paused until ${formatTimeInTz(onlineBookingPausedUntil, restaurant.timezone)}. Later slots or the priority waitlist remain open.`,
                      )}
                    </AlertBanner>
                  </div>
                ) : null}

                {slotsError ? (
                  <div className="mt-3">
                    <AlertBanner variant="danger">{slotsError}</AlertBanner>
                  </div>
                ) : loadingSlots ? (
                  <div
                    aria-label="Calcul des disponibilités réelles"
                    className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6"
                  >
                    {Array.from({ length: 6 }, (_, idx) => (
                      <LoadingSkeleton key={idx} className="h-10 w-full" />
                    ))}
                  </div>
                ) : !withinWindow ? (
                  <div className="mt-3">
                    <AlertBanner variant="pending">
                      {windowReason === "BEYOND_HORIZON_90_DAYS"
                        ? `Les réservations sont ouvertes jusqu'à ${restaurant.bookingHorizonDays} jours à l'avance.`
                        : "Cette date n'est pas dans la fenêtre de réservation autorisée."}
                    </AlertBanner>
                  </div>
                ) : filteredSlots.length === 0 ? (
                  <div className="mt-3">
                    <AlertBanner variant="pending">
                      Aucun service ouvert à cette date. Sélectionnez une autre date.
                    </AlertBanner>
                  </div>
                ) : (
                  <div
                    role="group"
                    aria-label="Sélection d'un créneau horaire"
                    className="mt-3 flex flex-col gap-4"
                  >
                    {groupedSlots.map(([serviceLabel, serviceSlots]) => (
                      <div key={serviceLabel} className="flex flex-col gap-2">
                        {groupedSlots.length > 1 ? (
                          <div className="flex items-center justify-between gap-2">
                            <p className="text-xs font-bold tracking-wider text-[var(--ros-text-muted)] uppercase">
                              {serviceLabel}
                            </p>
                            <span className="text-xs text-[var(--ros-text-muted)]">
                              {serviceSlots.filter((s) => s.available).length} libre
                              {serviceSlots.filter((s) => s.available).length > 1 ? "s" : ""}
                            </span>
                          </div>
                        ) : null}
                        <div className="grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6">
                          {serviceSlots.map((slot) => {
                            const isSelected = selectedSlot?.startsAt === slot.startsAt;
                            const timeLabel = formatTimeInTz(slot.startsAt, restaurant.timezone);
                            return (
                              <button
                                key={`${slot.serviceId}-${slot.startsAt}`}
                                type="button"
                                disabled={!slot.available}
                                aria-pressed={isSelected}
                                onClick={() => {
                                  setSelectedSlot(slot);
                                  setBookingStep("details");
                                }}
                                className={
                                  isSelected
                                    ? "min-h-[42px] cursor-pointer rounded-[var(--ros-radius-control)] border border-[var(--ros-brand-primary)] bg-[var(--ros-brand-primary)] px-2 py-2 text-xs font-bold text-[var(--ros-on-primary)] shadow-[0_6px_14px_rgba(217,107,0,0.28)] transition-all duration-150"
                                    : slot.available
                                      ? "min-h-[42px] cursor-pointer rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-2 py-2 text-xs font-semibold text-[var(--ros-ink)] transition-all duration-150 hover:border-[var(--ros-brand-primary)] hover:bg-[var(--ros-brand-cream)]"
                                      : "min-h-[42px] cursor-not-allowed rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-2 py-2 text-xs text-[var(--ros-text-muted)] line-through opacity-55"
                                }
                              >
                                {timeLabel}
                              </button>
                            );
                          })}
                        </div>
                      </div>
                    ))}
                  </div>
                )}

                {withinWindow &&
                !loadingSlots &&
                filteredSlots.length > 0 &&
                availableSlotsCount === 0 ? (
                  <div className="mt-3">
                    <AlertBanner variant="pending">
                      {tr(
                        "Tous les créneaux en ligne sont complets pour cette sélection. Inscrivez-vous sur la liste d'attente ci-dessous pour être prévenu(e) en priorité.",
                        "All online slots are currently full for this selection. Join the priority waitlist below to be alerted first if a table opens up.",
                      )}
                    </AlertBanner>
                  </div>
                ) : null}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--ros-border)] pt-4">
                {selectedSlot && selectedSlot.available ? (
                  <ActionButton
                    type="button"
                    variant="primary"
                    onClick={() => setBookingStep("details")}
                  >
                    {tr(
                      `Continuer avec ${formatTimeInTz(selectedSlot.startsAt, restaurant.timezone)} (${partySize} pers.) →`,
                      `Continue with ${formatTimeInTz(selectedSlot.startsAt, restaurant.timezone)} (${partySize} guests) →`,
                    )}
                  </ActionButton>
                ) : (
                  <span className="text-xs text-[var(--ros-text-muted)]">
                    {tr(
                      "Sélectionnez un créneau disponible pour poursuivre.",
                      "Select an available time slot to continue.",
                    )}
                  </span>
                )}
                <button
                  type="button"
                  onClick={() => {
                    setShowRecovery((prev) => !prev);
                    setRecoveryFeedback(null);
                  }}
                  className="min-h-[36px] cursor-pointer text-xs font-medium text-[var(--ros-brand-primary)] underline-offset-2 hover:underline"
                >
                  {tr(
                    "Lien privé perdu ? Demander une récupération",
                    "Lost private link? Request recovery",
                  )}
                </button>
              </div>
            </>
          ) : (
            <>
              {/* Étape 2 : Récapitulatif compact + Coordonnées essentielles sur un seul écran */}
              {selectedSlot ? (
                <div className="flex flex-wrap items-center justify-between gap-3 rounded-[12px] bg-[#161617] px-4 py-3 text-white">
                  <div className="flex flex-wrap items-center gap-2 text-xs sm:text-sm">
                    <span className="rounded-full bg-[#FF8604]/22 px-2.5 py-0.5 font-extrabold text-[#FFA33A]">
                      {isEn
                        ? `${partySize} guest${partySize > 1 ? "s" : ""}`
                        : `${partySize} couvert${partySize > 1 ? "s" : ""}`}
                    </span>
                    <span className="font-semibold text-white">
                      {formatDateOnlyFr(date, locale)}
                    </span>
                    <span className="text-white/50">·</span>
                    <span className="font-extrabold text-[#FFA33A]">
                      {selectedSlot.serviceName} {tr("à", "at")}{" "}
                      {formatTimeInTz(selectedSlot.startsAt, restaurant.timezone)}
                    </span>
                  </div>
                  <button
                    type="button"
                    onClick={() => setBookingStep("slot")}
                    className="cursor-pointer rounded-[8px] border border-white/20 bg-white/10 px-3 py-1.5 text-xs font-bold text-white transition hover:bg-white/18"
                  >
                    {tr("Modifier l'horaire", "Change slot")}
                  </button>
                </div>
              ) : null}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FieldInput
                  id="pub-name"
                  label={tr("Nom et prénom *", "Full name *")}
                  required
                  autoComplete="name"
                  placeholder={tr("Ex. Awa Koné", "e.g. Awa Koné")}
                  value={guestName}
                  onChange={(e) => setGuestName(e.target.value)}
                />
                <div className="flex flex-col gap-1">
                  <FieldInput
                    id="pub-phone"
                    label={tr(
                      "Téléphone (format international) *",
                      "Phone (international format) *",
                    )}
                    type="tel"
                    autoComplete="tel"
                    placeholder="+225 07 01 02 03 04"
                    hint={
                      isEn
                        ? "International format with country code, e.g. +2250701020304."
                        : PHONE_FIELD_HINT_FR
                    }
                    {...(phoneError ? { error: phoneError } : {})}
                    value={guestPhone}
                    onChange={(e) => {
                      setGuestPhone(e.target.value);
                      if (phoneError) {
                        setPhoneError(null);
                        setPhoneSuggestion(null);
                      }
                    }}
                  />
                  {phoneSuggestion ? (
                    <button
                      type="button"
                      onClick={() => {
                        setGuestPhone(phoneSuggestion);
                        setPhoneError(null);
                        setPhoneSuggestion(null);
                        setSubmitError(null);
                      }}
                      className="self-start text-xs font-semibold text-[var(--ros-brand-primary)] underline-offset-2 hover:underline"
                    >
                      {tr(`Appliquer ${phoneSuggestion}`, `Use ${phoneSuggestion}`)}
                    </button>
                  ) : null}
                </div>
              </div>

              {showOptionalDetails || guestEmail.trim() || guestNotes.trim() ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FieldInput
                    id="pub-email"
                    label={tr("E-mail (facultatif)", "Email (optional)")}
                    type="email"
                    autoComplete="email"
                    placeholder="name@example.com"
                    value={guestEmail}
                    onChange={(e) => setGuestEmail(e.target.value)}
                  />
                  <FieldInput
                    id="pub-notes"
                    label={tr("Précision (facultatif)", "Special request (optional)")}
                    placeholder={tr(
                      "Chaise haute, anniversaire...",
                      "High chair, birthday, allergies...",
                    )}
                    maxLength={500}
                    value={guestNotes}
                    onChange={(e) => setGuestNotes(e.target.value)}
                  />
                </div>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowOptionalDetails(true)}
                  className="self-start cursor-pointer text-xs font-semibold text-[var(--ros-brand-primary)] underline-offset-2 hover:underline"
                >
                  {tr(
                    "+ Ajouter un e-mail ou une demande particulière (allergie, anniversaire…)",
                    "+ Add email or special request (allergy, birthday…)",
                  )}
                </button>
              )}

              <div className="flex items-center gap-2">
                <input
                  id="pub-remember-contact"
                  type="checkbox"
                  checked={rememberContact}
                  onChange={(e) => {
                    const next = e.target.checked;
                    setRememberContact(next);
                    if (!next) {
                      persistOrClearGuestContact(false, { name: "", phone: "", email: "" });
                    }
                  }}
                  className="h-4 w-4 cursor-pointer accent-[#FF8604]"
                />
                <label
                  htmlFor="pub-remember-contact"
                  className="cursor-pointer text-xs font-medium text-[var(--ros-text-muted)]"
                >
                  {tr(
                    "Se souvenir de mon nom et de mon téléphone sur cet appareil",
                    "Remember my name and phone on this device",
                  )}
                </label>
              </div>

              {restaurant.depositPolicy?.enabled &&
              partySize >= restaurant.depositPolicy.minPartySize ? (
                <div className="rounded-[var(--ros-radius-control)] border border-[var(--ros-brand-accent)]/45 bg-[var(--ros-brand-cream)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--ros-ink)]">
                  <strong>
                    {tr("Garantie anti no-show :", "Anti no-show deposit:")}{" "}
                    {formatDepositXof(
                      restaurant.depositPolicy.mode === "per_guest"
                        ? restaurant.depositPolicy.amountXof * partySize
                        : restaurant.depositPolicy.amountXof,
                    )}
                  </strong>{" "}
                  {tr(
                    `à régler par Mobile Money (Wave, Orange Money, MTN, Moov, Djamo) juste après l'envoi pour confirmer votre table. Remboursable en cas d'annulation jusqu'à ${restaurant.depositPolicy.refundCutoffHours}h avant le service.`,
                    `payable via Mobile Money (Wave, Orange Money, MTN, Moov, Djamo) right after submitting to confirm your table. Refundable if canceled up to ${restaurant.depositPolicy.refundCutoffHours}h before service.`,
                  )}
                </div>
              ) : (
                <p className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--ros-text-muted)]">
                  {tr(
                    "Vos données servent uniquement à la gestion de cette réservation. Aucun compte client n'est requis et aucun acompte n'est prélevé en ligne.",
                    "Your details are used solely to manage this booking. No customer account is required and no online deposit is charged.",
                  )}
                </p>
              )}

              {submitError ? <AlertBanner variant="danger">{submitError}</AlertBanner> : null}

              <div className="flex flex-wrap items-center justify-between gap-3">
                <div className="flex flex-wrap items-center gap-2.5">
                  <ActionButton
                    type="button"
                    variant="secondary"
                    onClick={() => setBookingStep("slot")}
                  >
                    {tr("← Horaire", "← Slot")}
                  </ActionButton>
                  <ActionButton
                    type="submit"
                    variant="primary"
                    disabled={submitting || !selectedSlot || !selectedSlot.available}
                  >
                    {submitting
                      ? tr("Envoi en cours...", "Submitting...")
                      : tr("Envoyer la demande →", "Send booking request →")}
                  </ActionButton>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setShowRecovery((prev) => !prev);
                    setRecoveryFeedback(null);
                  }}
                  className="min-h-[36px] cursor-pointer text-xs font-medium text-[var(--ros-brand-primary)] underline-offset-2 hover:underline"
                >
                  {tr(
                    "Lien privé perdu ? Demander une récupération",
                    "Lost private link? Request recovery",
                  )}
                </button>
              </div>
            </>
          )}
        </form>

        {/* Panneau discret de demande de récupération anti-énumération */}
        {showRecovery ? (
          <div className="mt-5 border-t border-[var(--ros-border)] pt-4">
            <h3 className="text-sm font-semibold text-[var(--ros-ink)]">
              Demande de récupération de lien privé
            </h3>
            <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
              Par sécurité, aucun lien n&apos;est affiché publiquement : l&apos;établissement
              vérifiera votre canal enregistré ainsi qu&apos;une preuve complémentaire avant toute
              réémission.
            </p>
            <form
              onSubmit={handleRecoverySubmit}
              className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end"
            >
              <FieldSelect
                id="rec-channel"
                label="Canal utilisé"
                labelSize="xs"
                className="min-h-[40px]"
                value={recoveryChannel}
                onChange={(e) => setRecoveryChannel(e.target.value as "phone" | "email")}
              >
                <option value="phone">Téléphone E.164</option>
                <option value="email">Adresse e-mail</option>
              </FieldSelect>
              <FieldInput
                id="rec-value"
                label={recoveryChannel === "phone" ? "Téléphone enregistré" : "E-mail enregistré"}
                required
                placeholder={recoveryChannel === "phone" ? "+2250701020304" : "nom@exemple.ci"}
                value={recoveryValue}
                onChange={(e) => setRecoveryValue(e.target.value)}
              />
              <ActionButton type="submit" variant="secondary" disabled={recoveryBusy}>
                {recoveryBusy ? "Envoi..." : "Déposer la demande"}
              </ActionButton>
            </form>
            {recoveryFeedback ? (
              <div className="mt-3">
                <AlertBanner variant="success">{recoveryFeedback}</AlertBanner>
              </div>
            ) : null}
          </div>
        ) : null}

        {withinWindow && !loadingSlots && filteredSlots.length > 0 && (availableSlotsCount === 0 || filteredSlots.some((s) => !s.available)) ? (
          <PublicWaitlistCard
            restaurantSlug={restaurant.slug}
            restaurantName={restaurant.name}
            date={date}
            partySize={partySize}
            preferredServiceName={selectedServiceName}
            source={source}
            autoOpen={availableSlotsCount === 0}
          />
        ) : null}
      </Card>

      {/* Colonne récapitulatif desktop (masquée sur mobile pour éviter le scroll superflu) */}
      {!compact ? (
        <aside
          aria-label="Récapitulatif de votre demande"
          className="hidden lg:sticky lg:top-6 lg:block"
        >
          <Card>
            <div className="rounded-[12px] bg-[#161617] p-4 text-white">
              <div className="flex items-center gap-3">
                <RestaurantAvatar name={restaurant.name} logoUrl={restaurant.logoUrl} size="sm" />
                <div className="min-w-0">
                  <p className="text-[11px] font-bold tracking-[0.12em] text-[var(--ros-brand-gold)] uppercase">
                    {tr("Votre récapitulatif", "Your summary")}
                  </p>
                  <h2 className="truncate text-base font-bold text-white">{restaurant.name}</h2>
                </div>
              </div>
              <p className="mt-1 text-xs text-white/65">
                {tr("Fuseau", "Timezone")} : {restaurant.timezone}
              </p>
              <div className="mt-3 flex flex-wrap items-center gap-2 border-t border-white/10 pt-3 text-xs">
                <span className="rounded-full bg-[#FF8604]/20 px-2.5 py-0.5 font-semibold text-[#FFA33A]">
                  {isEn
                    ? `${partySize} guest${partySize > 1 ? "s" : ""}`
                    : `${partySize} couvert${partySize > 1 ? "s" : ""}`}
                </span>
                <span className="rounded-full bg-white/10 px-2.5 py-0.5 font-medium text-white/90">
                  {selectedSlot
                    ? formatTimeInTz(selectedSlot.startsAt, restaurant.timezone)
                    : tr("Horaire à choisir", "Select time")}
                </span>
              </div>
            </div>

            <dl className="mt-4 divide-y divide-[var(--ros-border)] text-sm">
              <div className="flex items-center justify-between gap-2 py-2.5">
                <dt className="text-[var(--ros-text-muted)]">{tr("Date", "Date")}</dt>
                <dd className="text-right font-semibold text-[var(--ros-ink)]">
                  {formatDateOnlyFr(date, locale)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 py-2.5">
                <dt className="text-[var(--ros-text-muted)]">{tr("Service", "Service")}</dt>
                <dd className="text-right font-semibold text-[var(--ros-ink)]">
                  {selectedSlot?.serviceName ?? tr("À sélectionner", "To be selected")}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 py-2.5">
                <dt className="text-[var(--ros-text-muted)]">{tr("Personnes", "Guests")}</dt>
                <dd className="text-right font-semibold text-[var(--ros-ink)]">
                  {isEn
                    ? `${partySize} guest${partySize > 1 ? "s" : ""}`
                    : `${partySize} couvert${partySize > 1 ? "s" : ""}`}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 py-2.5">
                <dt className="text-[var(--ros-text-muted)]">{tr("Horaire", "Time")}</dt>
                <dd className="text-right font-semibold text-[var(--ros-ink)]">
                  {selectedSlot
                    ? `${formatTimeInTz(selectedSlot.startsAt, restaurant.timezone)} (${selectedSlot.durationMinutes} min)`
                    : tr("Aucun créneau choisi", "No slot chosen")}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 py-2.5">
                <dt className="text-[var(--ros-text-muted)]">{tr("Traitement", "Processing")}</dt>
                <dd className="text-right font-semibold text-[var(--ros-ink)]">
                  {restaurant.confirmationMode === "auto"
                    ? tr("Automatique", "Instant")
                    : tr(
                        `En attente (${restaurant.pendingTtlMinutes} min max)`,
                        `Pending review (${restaurant.pendingTtlMinutes} min max)`,
                      )}
                </dd>
              </div>
            </dl>

            <p className="mt-4 rounded-[10px] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3 text-xs leading-relaxed text-[var(--ros-text-muted)]">
              <strong className="text-[var(--ros-ink)]">
                {tr("Après envoi :", "After submitting:")}
              </strong>{" "}
              {restaurant.confirmationMode === "auto"
                ? tr(
                    "votre demande sera confirmée immédiatement si la disponibilité est toujours libre lors de la validation serveur.",
                    "your booking is confirmed instantly if the slot is still open upon server verification.",
                  )
                : tr(
                    "votre demande sera placée en attente de validation par le restaurant. Aucune confirmation immédiate n'est garantie avant acceptation.",
                    "your request will await approval by the restaurant. Availability is not guaranteed until confirmed.",
                  )}
            </p>
          </Card>
        </aside>
      ) : null}

      <FloatingFeedbackToast
        variant="danger"
        message={submitError}
        onDismiss={() => setSubmitError(null)}
      />
    </div>
  );
}
