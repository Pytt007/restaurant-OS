"use client";

import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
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
  NeutralBadge,
  StatusBadge,
} from "@ros/ui";
import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from "react";

export interface PublicRestaurantSummary {
  slug: string;
  name: string;
  timezone: string;
  publicDescription: string | null;
  confirmationMode: "auto" | "manual";
  pendingTtlMinutes: number;
  selfCancelCutoffHours: number;
  widgetEnabled: boolean;
  bookingHorizonDays: number;
  minNoticeMinutes: number;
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

function formatDateTimeInTz(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("fr-FR", {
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

function formatDateOnlyFr(localDate: string): string {
  try {
    const [y, m, d] = localDate.split("-").map(Number);
    if (!y || !m || !d) return localDate;
    return new Intl.DateTimeFormat("fr-FR", {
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
export function PublicBookingFlow({
  restaurant,
  source,
  compact = false,
}: {
  restaurant: PublicRestaurantSummary;
  source: "public" | "widget";
  compact?: boolean;
}) {
  const minDate = useMemo(() => formatLocalDateInput(0), []);
  const maxDate = useMemo(
    () => formatLocalDateInput(restaurant.bookingHorizonDays),
    [restaurant.bookingHorizonDays],
  );

  const [date, setDate] = useState<string>(() => formatLocalDateInput(1));
  const [partySize, setPartySize] = useState<number>(2);
  const [selectedServiceName, setSelectedServiceName] = useState<string>("all");
  const [slots, setSlots] = useState<PublicSlot[]>([]);
  const [withinWindow, setWithinWindow] = useState<boolean>(true);
  const [windowReason, setWindowReason] = useState<string | null>(null);
  const [loadingSlots, setLoadingSlots] = useState<boolean>(true);
  const [slotsError, setSlotsError] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<PublicSlot | null>(null);

  // Coordonnées client (e-mail facultatif selon V4.2)
  const [guestName, setGuestName] = useState<string>("");
  const [guestPhone, setGuestPhone] = useState<string>("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [phoneSuggestion, setPhoneSuggestion] = useState<string | null>(null);
  const [guestEmail, setGuestEmail] = useState<string>("");
  const [guestNotes, setGuestNotes] = useState<string>("");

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
    setLoadingSlots(true);
    setSlotsError(null);
    setSelectedSlot(null);
    try {
      const qs = new URLSearchParams({
        date,
        partySize: String(partySize),
      });
      const res = await fetch(
        `/api/v1/public/restaurants/${encodeURIComponent(restaurant.slug)}/availability?${qs.toString()}`,
        { cache: "no-store" },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: {
          withinBookingWindow: boolean;
          reasonIfOutsideWindow: string | null;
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
      setSlots(json.data.slots);
      const firstAvailable = json.data.slots.find((s) => s.available) ?? null;
      setSelectedSlot(firstAvailable);
    } catch {
      setSlots([]);
      setSlotsError("Erreur réseau lors du chargement des créneaux.");
    } finally {
      setLoadingSlots(false);
    }
  }, [date, partySize, restaurant.slug]);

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

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitError(null);
    setCopyFeedback(null);
    setPhoneError(null);
    setPhoneSuggestion(null);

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
        };
        error?: { code?: string; message?: string; details?: ApiValidationDetail[] };
      };

      if (!res.ok || !json.data) {
        if (res.status === 409) {
          setSubmitError(
            "Ce créneau vient d'être réservé, choisissez un autre horaire parmi les disponibilités actualisées.",
          );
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

  function handleResetForNewBooking() {
    volatilePrivateLinkRef.current = null;
    setBookingResult(null);
    setCopyFeedback(null);
    setSubmitError(null);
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
              {isPending ? "Demande reçue — En attente" : "Réservation confirmée"}
            </h2>
            <p className="mt-2 text-sm text-[var(--ros-text-muted)]">
              {isPending
                ? "Votre réservation est en attente de confirmation par le restaurant. Elle ne sera garantie qu'après validation."
                : "Votre table est réservée. Présentez votre référence à votre arrivée."}
            </p>
            <div className="mt-3">
              <StatusBadge variant={isPending ? "pending" : "success"}>
                {isPending
                  ? `En attente · non confirmée (expiration serveur : ${
                      bookingResult.expiresAt
                        ? formatDateTimeInTz(bookingResult.expiresAt, restaurant.timezone)
                        : `${restaurant.pendingTtlMinutes} min max`
                    })`
                  : "Confirmée"}
              </StatusBadge>
            </div>
          </div>

          <div className="mt-6 rounded-[var(--ros-radius-panel)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
            <h3 className="text-sm font-semibold text-[var(--ros-ink)]">Récapitulatif</h3>
            <dl className="mt-3 divide-y divide-[var(--ros-border)] text-sm">
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-[var(--ros-text-muted)]">Établissement</dt>
                <dd className="font-medium text-[var(--ros-ink)]">{restaurant.name}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-[var(--ros-text-muted)]">Référence</dt>
                <dd className="font-mono font-semibold text-[var(--ros-ink)]">
                  {bookingResult.reservationReference}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-[var(--ros-text-muted)]">Créneau</dt>
                <dd className="text-right font-medium text-[var(--ros-ink)]">
                  {formatDateTimeInTz(bookingResult.startsAt, restaurant.timezone)} (
                  {bookingResult.serviceName})
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-[var(--ros-text-muted)]">Couverts</dt>
                <dd className="font-medium text-[var(--ros-ink)]">
                  {bookingResult.partySize} personne{bookingResult.partySize > 1 ? "s" : ""}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2">
                <dt className="text-[var(--ros-text-muted)]">Statut</dt>
                <dd className="font-medium text-[var(--ros-ink)]">
                  {isPending ? "Non confirmée (en attente)" : "Confirmée"}
                </dd>
              </div>
              {isPending && bookingResult.expiresAt ? (
                <div className="flex items-center justify-between gap-3 py-2">
                  <dt className="text-[var(--ros-text-muted)]">Validité maximale</dt>
                  <dd className="text-right font-medium text-[var(--ros-pending)]">
                    {formatDateTimeInTz(bookingResult.expiresAt, restaurant.timezone)}
                  </dd>
                </div>
              ) : null}
            </dl>
          </div>

          {bookingResult.hasPrivateLink ? (
            <div className="mt-5 rounded-[var(--ros-radius-panel)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-4">
              <p className="text-xs font-semibold text-[var(--ros-ink)]">
                Lien privé de gestion sécurisé (usage personnel)
              </p>
              <p className="mt-1 text-xs leading-relaxed text-[var(--ros-text-muted)]">
                Pour votre sécurité, le jeton d&apos;accès n&apos;est jamais affiché en clair ni
                conservé dans le navigateur. Utilisez les boutons ci-dessous pour le copier ou gérer
                votre réservation (annulation autonome possible jusqu&apos;à{" "}
                {restaurant.selfCancelCutoffHours}h avant le début ; lien valable jusqu&apos;à 24h
                après le début du service).
              </p>
              <div className="mt-3 flex flex-wrap gap-2">
                <ActionButton variant="primary" onClick={handleOpenPrivateManagement}>
                  Gérer ma réservation
                </ActionButton>
                <ActionButton variant="secondary" onClick={handleCopyPrivateLink}>
                  Copier le lien privé sécurisé
                </ActionButton>
              </div>
              {copyFeedback ? (
                <p role="status" className="mt-2 text-xs font-medium text-[var(--ros-success)]">
                  {copyFeedback}
                </p>
              ) : null}
            </div>
          ) : null}

          <div className="mt-5 flex justify-center">
            <ActionButton variant="secondary" onClick={handleResetForNewBooking}>
              Effectuer une autre demande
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
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--ros-ink)]">
            Votre demande de réservation
          </h2>
          <NeutralBadge>
            {restaurant.confirmationMode === "auto"
              ? "Confirmation automatique"
              : `Validation restaurant (${restaurant.pendingTtlMinutes} min max)`}
          </NeutralBadge>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-5" noValidate>
          {/* Étape 1 : Date, Personnes, Service */}
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <FieldInput
              id="pub-date"
              label="Date"
              type="date"
              min={minDate}
              max={maxDate}
              required
              value={date}
              onChange={(e) => setDate(e.target.value)}
            />
            <FieldSelect
              id="pub-party-size"
              label="Personnes"
              labelSize="xs"
              className="min-h-[40px]"
              value={partySize}
              onChange={(e) => setPartySize(Number(e.target.value))}
            >
              {Array.from({ length: 12 }, (_, idx) => idx + 1).map((n) => (
                <option key={n} value={n}>
                  {n} personne{n > 1 ? "s" : ""}
                </option>
              ))}
            </FieldSelect>
            <FieldSelect
              id="pub-service"
              label="Service"
              labelSize="xs"
              className="min-h-[40px]"
              value={selectedServiceName}
              onChange={(e) => setSelectedServiceName(e.target.value)}
            >
              <option value="all">Tous les services</option>
              {serviceNames.map((name) => (
                <option key={name} value={name}>
                  {name}
                </option>
              ))}
            </FieldSelect>
          </div>

          {/* Étape 2 : Créneaux calculés par le serveur (L03) */}
          <div className="border-t border-[var(--ros-border)] pt-4">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-[var(--ros-ink)]">Créneaux proposés</h3>
              <span className="text-xs text-[var(--ros-text-muted)]">
                {loadingSlots
                  ? "Vérification en cours..."
                  : `${availableSlotsCount} créneau${availableSlotsCount > 1 ? "x" : ""} disponible${availableSlotsCount > 1 ? "s" : ""} (${restaurant.timezone})`}
              </span>
            </div>

            {slotsError ? (
              <div className="mt-3">
                <AlertBanner variant="danger">{slotsError}</AlertBanner>
              </div>
            ) : loadingSlots ? (
              <p className="mt-3 text-xs text-[var(--ros-text-muted)]">
                Calcul des disponibilités réelles...
              </p>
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
                className="mt-3 grid grid-cols-3 gap-2 sm:grid-cols-4 md:grid-cols-6"
              >
                {filteredSlots.map((slot) => {
                  const isSelected = selectedSlot?.startsAt === slot.startsAt;
                  const timeLabel = formatTimeInTz(slot.startsAt, restaurant.timezone);
                  return (
                    <button
                      key={`${slot.serviceId}-${slot.startsAt}`}
                      type="button"
                      disabled={!slot.available}
                      aria-pressed={isSelected}
                      onClick={() => setSelectedSlot(slot)}
                      className={
                        isSelected
                          ? "min-h-[40px] rounded-[var(--ros-radius-control)] border border-[var(--ros-brand-primary)] bg-[var(--ros-brand-primary)] px-2 py-2 text-xs font-semibold text-[var(--ros-on-primary)] transition-colors duration-150"
                          : slot.available
                            ? "min-h-[40px] cursor-pointer rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-2 py-2 text-xs font-medium text-[var(--ros-ink)] transition-colors duration-150 hover:border-[var(--ros-brand-primary)] hover:bg-[var(--ros-neutral-badge-bg)]"
                            : "min-h-[40px] cursor-not-allowed rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-2 py-2 text-xs text-[var(--ros-text-muted)] line-through opacity-55"
                      }
                    >
                      {timeLabel}
                    </button>
                  );
                })}
              </div>
            )}
          </div>

          {/* Étape 3 : Coordonnées (e-mail facultatif) */}
          <div className="border-t border-[var(--ros-border)] pt-4">
            <h3 className="text-sm font-semibold text-[var(--ros-ink)]">Vos coordonnées</h3>
            <div className="mt-3 grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FieldInput
                id="pub-name"
                label="Nom et prénom *"
                required
                autoComplete="name"
                placeholder="Ex. Awa Koné"
                value={guestName}
                onChange={(e) => setGuestName(e.target.value)}
              />
              <div className="flex flex-col gap-1">
                <FieldInput
                  id="pub-phone"
                  label="Téléphone (format international) *"
                  type="tel"
                  autoComplete="tel"
                  placeholder="+225 07 01 02 03 04"
                  hint={PHONE_FIELD_HINT_FR}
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
                    Appliquer {phoneSuggestion}
                  </button>
                ) : null}
              </div>
              <FieldInput
                id="pub-email"
                label="E-mail (facultatif)"
                type="email"
                autoComplete="email"
                placeholder="nom@exemple.ci"
                value={guestEmail}
                onChange={(e) => setGuestEmail(e.target.value)}
              />
              <FieldInput
                id="pub-notes"
                label="Précision (facultatif)"
                placeholder="Chaise haute, anniversaire..."
                maxLength={500}
                value={guestNotes}
                onChange={(e) => setGuestNotes(e.target.value)}
              />
            </div>

            <p className="mt-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3.5 py-2.5 text-xs leading-relaxed text-[var(--ros-text-muted)]">
              Vos données servent uniquement à la gestion de cette réservation. Aucun compte client
              n&apos;est requis et aucun acompte n&apos;est prélevé en ligne.
            </p>
          </div>

          {submitError ? <AlertBanner variant="danger">{submitError}</AlertBanner> : null}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <ActionButton
              type="submit"
              variant="primary"
              disabled={submitting || !selectedSlot || !selectedSlot.available}
            >
              {submitting ? "Envoi en cours..." : "Envoyer la demande →"}
            </ActionButton>
            <button
              type="button"
              onClick={() => {
                setShowRecovery((prev) => !prev);
                setRecoveryFeedback(null);
              }}
              className="min-h-[36px] cursor-pointer text-xs font-medium text-[var(--ros-brand-primary)] underline-offset-2 hover:underline"
            >
              Lien privé perdu ? Demander une récupération
            </button>
          </div>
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
      </Card>

      {/* Colonne récapitulatif (Maquette 02) */}
      {!compact ? (
        <aside aria-label="Récapitulatif de votre demande">
          <Card>
            <p className="text-[11px] font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
              Votre récapitulatif
            </p>
            <h2 className="mt-1 text-lg font-semibold text-[var(--ros-ink)]">{restaurant.name}</h2>
            <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
              Fuseau : {restaurant.timezone}
            </p>

            <dl className="mt-4 divide-y divide-[var(--ros-border)] text-sm">
              <div className="flex items-center justify-between gap-2 py-2.5">
                <dt className="text-[var(--ros-text-muted)]">Date</dt>
                <dd className="text-right font-medium text-[var(--ros-ink)]">
                  {formatDateOnlyFr(date)}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 py-2.5">
                <dt className="text-[var(--ros-text-muted)]">Service</dt>
                <dd className="text-right font-medium text-[var(--ros-ink)]">
                  {selectedSlot?.serviceName ?? "À sélectionner"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 py-2.5">
                <dt className="text-[var(--ros-text-muted)]">Personnes</dt>
                <dd className="text-right font-medium text-[var(--ros-ink)]">
                  {partySize} couvert{partySize > 1 ? "s" : ""}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 py-2.5">
                <dt className="text-[var(--ros-text-muted)]">Horaire</dt>
                <dd className="text-right font-medium text-[var(--ros-ink)]">
                  {selectedSlot
                    ? `${formatTimeInTz(selectedSlot.startsAt, restaurant.timezone)} (${selectedSlot.durationMinutes} min)`
                    : "Aucun créneau choisi"}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-2 py-2.5">
                <dt className="text-[var(--ros-text-muted)]">Traitement</dt>
                <dd className="text-right font-medium text-[var(--ros-ink)]">
                  {restaurant.confirmationMode === "auto"
                    ? "Automatique"
                    : `En attente (${restaurant.pendingTtlMinutes} min max)`}
                </dd>
              </div>
            </dl>

            <p className="mt-4 text-xs leading-relaxed text-[var(--ros-text-muted)]">
              <strong className="text-[var(--ros-ink)]">Après envoi :</strong>{" "}
              {restaurant.confirmationMode === "auto"
                ? "votre demande sera confirmée immédiatement si la disponibilité est toujours libre lors de la validation serveur."
                : "votre demande sera placée en attente de validation par le restaurant. Aucune confirmation immédiate n'est garantie avant acceptation."}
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
