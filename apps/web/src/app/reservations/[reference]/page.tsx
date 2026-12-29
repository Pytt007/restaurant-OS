"use client";

import { BrandLogo } from "@/components/BrandLogo";
import { GuestDepositPaymentCard } from "@/components/GuestDepositPaymentCard";
import { GuestTicketAndPreorderSection } from "@/components/GuestTicketAndPreorderSection";
import { PreferenceControls } from "@/components/PreferencesProvider";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import { getIntlLocale, useI18n } from "@/lib/i18n";
import type {
  DayPassTicketSummaryDto,
  EventTicketSummaryDto,
  ReservationDepositSummaryDto,
  ReservationPreorderSummaryDto,
} from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  FieldInput,
  FieldSelect,
  StatusBadge,
} from "@ros/ui";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

interface PrivateReservationDetail {
  reservationReference: string;
  restaurantName: string;
  restaurantSlug?: string;
  restaurantLogoUrl?: string | null;
  timezone: string;
  customerName: string;
  partySize: number;
  serviceName: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  state: string;
  expiresAt: string | null;
  selfCancelCutoffHours: number;
  canSelfCancel: boolean;
  deposit?: ReservationDepositSummaryDto | null | undefined;
  depositSimulatorAvailable?: boolean | undefined;
  preorder?: ReservationPreorderSummaryDto | null | undefined;
  eventTicket?: EventTicketSummaryDto | null | undefined;
  dayPassTicket?: DayPassTicketSummaryDto | null | undefined;
}

function formatDateTimeInTz(
  iso: string,
  timeZone: string,
  locale: "fr" | "en" = "fr",
): string {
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

function extractRawTokenFromFragmentOrInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) return null;
  const hashMatch = /#token=([A-Za-z0-9_-]{16,256})/.exec(trimmed);
  if (hashMatch?.[1]) return hashMatch[1];
  const paramMatch = /(?:^|[#?&])token=([A-Za-z0-9_-]{16,256})/.exec(trimmed);
  if (paramMatch?.[1]) return paramMatch[1];
  if (/^[A-Za-z0-9_-]{16,256}$/.test(trimmed)) return trimmed;
  return null;
}

function badgeVariantForState(state: string): "success" | "pending" | "danger" {
  if (state === "confirmed" || state === "checked_in" || state === "seated" || state === "completed") {
    return "success";
  }
  if (state === "pending") return "pending";
  return "danger";
}

function labelForState(state: string, locale: "fr" | "en" = "fr"): string {
  const isEn = locale === "en";
  switch (state) {
    case "pending":
      return isEn ? "Pending (not confirmed)" : "En attente (non confirmée)";
    case "confirmed":
      return isEn ? "Confirmed" : "Confirmée";
    case "canceled":
      return isEn ? "Canceled" : "Annulée";
    case "rejected":
      return isEn ? "Declined" : "Refusée";
    case "expired":
      return isEn ? "Expired" : "Expirée";
    case "checked_in":
      return isEn ? "Checked in" : "Arrivée enregistrée";
    case "seated":
      return isEn ? "Seated" : "Installée";
    case "completed":
      return isEn ? "Completed" : "Terminée";
    case "no_show":
      return isEn ? "No-show" : "Non présentée";
    default:
      return state;
  }
}

/**
 * Espace public de gestion de réservation par lien privé `/reservations/{reference}` (Lot 5).
 *
 * Architecture sécurité (04_Contrats_API.md §B, DEC-069, SEC-007..009) :
 * - Lit le jeton depuis le fragment `#token=...` (jamais envoyé au serveur HTTP dans l'URL)
 *   puis efface immédiatement le fragment de la barre d'adresse via `history.replaceState`.
 * - Conserve le jeton uniquement dans un `useRef` en mémoire volatile (jamais DOM, jamais storage, jamais log).
 * - Transmet le jeton exclusivement dans l'en-tête HTTP `X-Reservation-Token`.
 * - Ne réutilise jamais un hash SHA-256 comme jeton d'accès.
 * - Retourne une vue `410 LINK_EXPIRED` sans PII si le lien est révoqué ou expiré (+24h).
 */
export default function PrivateReservationManagePage() {
  const params = useParams<{ reference: string }>();
  const reference = String(params?.reference ?? "").toUpperCase();
  const { locale, tr, isEn } = useI18n();

  // Jeton conservé uniquement en mémoire volatile
  const tokenRef = useRef<string | null>(null);

  const [status, setStatus] = useState<
    "loading" | "ready" | "needs_token" | "expired" | "not_found" | "error"
  >("loading");
  const [detail, setDetail] = useState<PrivateReservationDetail | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  // Saisie masquée si le client ouvre la page sans fragment #token
  const [manualInput, setManualInput] = useState<string>("");

  // Annulation autonome en 2 étapes (confirmation explicite — 07_Parcours_UX §10)
  const [confirmingCancel, setConfirmingCancel] = useState<boolean>(false);
  const [cancelReason, setCancelReason] = useState<string>("");
  const [canceling, setCanceling] = useState<boolean>(false);
  const [cancelFeedback, setCancelFeedback] = useState<{
    type: "success" | "danger";
    message: string;
  } | null>(null);

  // Demande anonyme de récupération anti-énumération (POST /public/reservations/recovery-requests)
  const [recoverySlug, setRecoverySlug] = useState<string>("");
  const [recoveryChannel, setRecoveryChannel] = useState<"phone" | "email">("phone");
  const [recoveryContact, setRecoveryContact] = useState<string>("");
  const [recoveryBusy, setRecoveryBusy] = useState<boolean>(false);
  const [recoveryMessage, setRecoveryMessage] = useState<string | null>(null);

  const fetchReservation = useCallback(
    async (rawToken: string) => {
      setStatus("loading");
      setErrorMessage(null);
      try {
        const res = await fetch(`/api/v1/public/reservations/${encodeURIComponent(reference)}`, {
          method: "GET",
          headers: {
            "x-reservation-token": rawToken,
          },
          cache: "no-store",
        });
        const json = (await res.json().catch(() => ({}))) as {
          data?: PrivateReservationDetail;
          error?: { code?: string; message?: string };
        };

        if (res.status === 410) {
          tokenRef.current = null;
          setDetail(null);
          setStatus("expired");
          setErrorMessage(
            json.error?.message ?? "Ce lien privé de réservation est révoqué ou expiré.",
          );
          return;
        }
        if (res.status === 404) {
          tokenRef.current = null;
          setDetail(null);
          setStatus("not_found");
          setErrorMessage("Lien de réservation introuvable ou invalide.");
          return;
        }
        if (!res.ok || !json.data) {
          setStatus("error");
          setErrorMessage(json.error?.message ?? "Impossible de charger votre réservation.");
          return;
        }

        tokenRef.current = rawToken;
        setDetail(json.data);
        setStatus("ready");
        document.title = `Réservation ${json.data.reservationReference} — ${json.data.restaurantName} | DJI'DÈDI`;
      } catch {
        setStatus("error");
        setErrorMessage("Erreur réseau. Veuillez réessayer.");
      }
    },
    [reference],
  );

  useEffect(() => {
    if (typeof window === "undefined") return;
    const hash = window.location.hash;
    const extracted = extractRawTokenFromFragmentOrInput(hash);
    if (hash) {
      // Efface immédiatement le fragment sensible de l'URL et de l'historique navigateur
      window.history.replaceState(null, "", window.location.pathname);
    }
    if (extracted) {
      void fetchReservation(extracted);
    } else {
      setStatus("needs_token");
    }
  }, [fetchReservation]);

  async function handleManualTokenSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const extracted = extractRawTokenFromFragmentOrInput(manualInput);
    setManualInput("");
    if (!extracted) {
      setStatus("not_found");
      setErrorMessage("Lien de réservation introuvable ou invalide.");
      return;
    }
    await fetchReservation(extracted);
  }

  async function handleConfirmCancel() {
    const rawToken = tokenRef.current;
    if (!rawToken || !detail) return;
    setCanceling(true);
    setCancelFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/public/reservations/${encodeURIComponent(detail.reservationReference)}/cancel`,
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-reservation-token": rawToken,
          },
          body: JSON.stringify({
            ...(cancelReason.trim() ? { reason: cancelReason.trim() } : {}),
          }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: { state: string };
        error?: { message?: string };
      };
      if (res.status === 410) {
        tokenRef.current = null;
        setDetail(null);
        setStatus("expired");
        setErrorMessage(
          json.error?.message ?? "Ce lien privé de réservation est révoqué ou expiré.",
        );
        return;
      }
      if (!res.ok) {
        setCancelFeedback({
          type: "danger",
          message: json.error?.message ?? "L'annulation n'est pas autorisée pour cette réservation.",
        });
        return;
      }
      setConfirmingCancel(false);
      setCancelFeedback({
        type: "success",
        message: "Votre réservation a bien été annulée. Les tables associées ont été libérées.",
      });
      await fetchReservation(rawToken);
    } catch {
      setCancelFeedback({
        type: "danger",
        message: "Erreur réseau lors de l'annulation.",
      });
    } finally {
      setCanceling(false);
    }
  }

  async function handleRecoverySubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!recoverySlug.trim() || !recoveryContact.trim()) return;
    setRecoveryBusy(true);
    setRecoveryMessage(null);
    try {
      const res = await fetch("/api/v1/public/reservations/recovery-requests", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          restaurantSlug: recoverySlug.trim().toLowerCase(),
          channel: recoveryChannel,
          contactValue: recoveryContact.trim(),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: { message?: string };
      };
      setRecoveryMessage(
        json.data?.message ??
          "Si une réservation correspond à ces informations, l'établissement pourra vérifier votre demande selon sa procédure de sécurité.",
      );
      setRecoveryContact("");
    } catch {
      setRecoveryMessage("Erreur réseau lors de l'envoi de votre demande.");
    } finally {
      setRecoveryBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 px-4 py-5 sm:px-6 sm:py-8">
      <header className="ros-anim-header relative overflow-hidden rounded-[var(--ros-radius-card)] bg-[#0F0F10] px-5 py-4 text-white shadow-[0_12px_28px_rgba(15,15,16,0.14)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-12 -right-12 h-32 w-32 rounded-full bg-[radial-gradient(circle,rgba(255,134,4,0.24)_0%,rgba(255,134,4,0)_70%)]"
        />
        <div className="relative flex flex-wrap items-center justify-between gap-3">
          <Link
            href="/"
            aria-label={tr("DJI'DÈDI, accueil", "DJI'DÈDI, home")}
            className="inline-flex items-center"
          >
            <BrandLogo variant="full" tone="light" height={22} />
          </Link>
          <div className="flex flex-wrap items-center gap-2">
            <span className="inline-flex items-center rounded-full border border-[#FF8604]/35 bg-[#FF8604]/15 px-3 py-1 text-xs font-semibold text-[#FFA33A]">
              {tr("Accès lien privé sécurisé", "Secure private link")}
            </span>
            <PreferenceControls tone="dark" />
          </div>
        </div>
      </header>

      <section aria-label={tr("Gestion de votre réservation", "Manage your booking")}>
        {status === "loading" ? (
          <Card>
            <h1 className="text-xl font-semibold text-[var(--ros-ink)]">
              {tr("Vérification de votre lien privé...", "Verifying your private link...")}
            </h1>
            <p className="mt-2 text-sm text-[var(--ros-text-muted)]">
              {tr(
                `Contrôle sécurisé de votre réservation ${reference || ""}.`,
                `Securely verifying booking ${reference || ""}.`,
              )}
            </p>
          </Card>
        ) : status === "ready" && detail ? (
          <Card>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div className="flex items-center gap-3">
                <RestaurantAvatar
                  name={detail.restaurantName}
                  logoUrl={detail.restaurantLogoUrl}
                  size="lg"
                />
                <div>
                  <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                    {detail.restaurantName}
                  </p>
                  <h1 className="mt-0.5 text-2xl font-semibold text-[var(--ros-ink)]">
                    {tr("Réservation", "Booking")} {detail.reservationReference}
                  </h1>
                </div>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <StatusBadge variant={badgeVariantForState(detail.state)}>
                  {labelForState(detail.state, locale)}
                </StatusBadge>
                <ActionButton
                  variant="secondary"
                  onClick={() => window.print()}
                  className="print:hidden"
                >
                  {tr("Imprimer le reçu", "Print receipt")}
                </ActionButton>
              </div>
            </div>

            {detail.state === "pending" ? (
              <div className="mt-4">
                <AlertBanner variant="pending">
                  {tr(
                    "Votre demande est en attente de confirmation par le restaurant.",
                    "Your request is awaiting confirmation by the restaurant.",
                  )}{" "}
                  {detail.expiresAt
                    ? tr(
                        `Sans validation avant le ${formatDateTimeInTz(detail.expiresAt, detail.timezone, locale)}, elle expirera automatiquement.`,
                        `Without approval before ${formatDateTimeInTz(detail.expiresAt, detail.timezone, locale)}, it will expire automatically.`,
                      )
                    : ""}
                </AlertBanner>
              </div>
            ) : null}

            {cancelFeedback ? (
              <div className="mt-4">
                <AlertBanner variant={cancelFeedback.type}>{cancelFeedback.message}</AlertBanner>
              </div>
            ) : null}

            <dl className="mt-5 divide-y divide-[var(--ros-border)] rounded-[var(--ros-radius-panel)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-4 text-sm">
              <div className="flex items-center justify-between gap-3 py-3">
                <dt className="text-[var(--ros-text-muted)]">{tr("Nom", "Name")}</dt>
                <dd className="font-medium text-[var(--ros-ink)]">{detail.customerName}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-3">
                <dt className="text-[var(--ros-text-muted)]">{tr("Créneau", "Time slot")}</dt>
                <dd className="text-right font-medium text-[var(--ros-ink)]">
                  {formatDateTimeInTz(detail.startsAt, detail.timezone, locale)} ({detail.serviceName})
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-3">
                <dt className="text-[var(--ros-text-muted)]">{tr("Couverts", "Guests")}</dt>
                <dd className="font-medium text-[var(--ros-ink)]">
                  {detail.partySize}{" "}
                  {isEn
                    ? detail.partySize > 1
                      ? "guests"
                      : "guest"
                    : `personne${detail.partySize > 1 ? "s" : ""}`}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-3">
                <dt className="text-[var(--ros-text-muted)]">{tr("Durée prévue", "Duration")}</dt>
                <dd className="font-medium text-[var(--ros-ink)]">
                  {detail.durationMinutes} minutes ({detail.timezone})
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-3">
                <dt className="text-[var(--ros-text-muted)]">
                  {tr("Annulation autonome", "Self-cancellation")}
                </dt>
                <dd className="text-right font-medium text-[var(--ros-ink)]">
                  {tr(
                    `Jusqu'à ${detail.selfCancelCutoffHours}h avant le début`,
                    `Up to ${detail.selfCancelCutoffHours}h before service`,
                  )}
                </dd>
              </div>
            </dl>

            {detail.deposit ? (
              <GuestDepositPaymentCard
                reservationReference={detail.reservationReference}
                deposit={detail.deposit}
                simulatorAvailable={Boolean(detail.depositSimulatorAvailable)}
                getPrivateToken={() => tokenRef.current}
                onPaid={({ deposit, reservationState }) => {
                  setDetail((prev) =>
                    prev
                      ? {
                          ...prev,
                          deposit,
                          state: reservationState,
                          eventTicket:
                            prev.eventTicket &&
                            prev.eventTicket.ticketState === "pending_payment"
                              ? { ...prev.eventTicket, ticketState: "valid" }
                              : prev.eventTicket,
                          dayPassTicket:
                            prev.dayPassTicket &&
                            prev.dayPassTicket.passState === "pending_payment"
                              ? { ...prev.dayPassTicket, passState: "valid" }
                              : prev.dayPassTicket,
                        }
                      : prev,
                  );
                }}
              />
            ) : null}

            <div className="mt-5">
              <GuestTicketAndPreorderSection
                reference={detail.reservationReference}
                rawToken={tokenRef.current}
                reservationState={detail.state}
                eventTicket={detail.eventTicket}
                dayPassTicket={detail.dayPassTicket}
                initialPreorder={detail.preorder}
              />
            </div>

            {detail.canSelfCancel ? (
              <div className="mt-5 border-t border-[var(--ros-border)] pt-5 print:hidden">
                {!confirmingCancel ? (
                  <ActionButton
                    variant="danger"
                    onClick={() => {
                      setConfirmingCancel(true);
                      setCancelFeedback(null);
                    }}
                  >
                    {tr("Annuler ma réservation", "Cancel my booking")}
                  </ActionButton>
                ) : (
                  <div className="rounded-[var(--ros-radius-panel)] border border-[var(--ros-danger)] bg-[var(--ros-danger-bg)] p-4">
                    <p className="text-sm font-semibold text-[var(--ros-danger)]">
                      {tr("Confirmer l'annulation définitive ?", "Confirm permanent cancellation?")}
                    </p>
                    <p className="mt-1 text-xs text-[var(--ros-danger)]">
                      {tr(
                        "Cette action libérera immédiatement votre table et ne pourra pas être annulée.",
                        "This will immediately release your table and cannot be undone.",
                      )}
                    </p>
                    <div className="mt-3">
                      <FieldInput
                        id="cancel-reason"
                        label={tr("Motif (facultatif)", "Reason (optional)")}
                        maxLength={250}
                        placeholder={tr(
                          "Empêchement, changement d'horaire...",
                          "Schedule change, unable to attend...",
                        )}
                        value={cancelReason}
                        onChange={(e) => setCancelReason(e.target.value)}
                      />
                    </div>
                    <div className="mt-3 flex flex-wrap gap-2">
                      <ActionButton
                        variant="danger"
                        disabled={canceling}
                        onClick={handleConfirmCancel}
                      >
                        {canceling
                          ? tr("Annulation...", "Canceling...")
                          : tr("Confirmer l'annulation", "Confirm cancellation")}
                      </ActionButton>
                      <ActionButton
                        variant="secondary"
                        disabled={canceling}
                        onClick={() => setConfirmingCancel(false)}
                      >
                        {tr("Conserver ma réservation", "Keep my booking")}
                      </ActionButton>
                    </div>
                  </div>
                )}
              </div>
            ) : detail.state === "pending" || detail.state === "confirmed" ? (
              <p className="mt-4 text-xs text-[var(--ros-text-muted)]">
                {tr(
                  `Le délai limite d'annulation autonome (${detail.selfCancelCutoffHours}h avant le début) est dépassé. Contactez directement ${detail.restaurantName}.`,
                  `The self-cancellation window (${detail.selfCancelCutoffHours}h prior) has passed. Please contact ${detail.restaurantName} directly.`,
                )}
              </p>
            ) : null}
          </Card>
        ) : (
          <div className="flex flex-col gap-5">
            <Card>
              <h1 className="text-xl font-semibold text-[var(--ros-ink)]">
                {status === "expired"
                  ? tr("Lien privé expiré ou révoqué", "Private link expired or revoked")
                  : status === "needs_token"
                    ? tr("Accéder à votre réservation", "Access your booking")
                    : tr(
                        "Lien de réservation introuvable ou invalide",
                        "Booking link not found or invalid",
                      )}
              </h1>

              {errorMessage ? (
                <div className="mt-3">
                  <AlertBanner variant={status === "expired" ? "pending" : "danger"}>
                    {errorMessage}
                  </AlertBanner>
                </div>
              ) : null}

              <p className="mt-3 text-sm text-[var(--ros-text-muted)]">
                {status === "expired"
                  ? tr(
                      "Pour votre sécurité, aucune donnée personnelle n'est affichée pour un lien expiré ou remplacé. Si vous avez reçu un nouveau lien, utilisez-le ci-dessous.",
                      "For your privacy, no personal details are shown for expired or replaced links. If you received a new link, paste it below.",
                    )
                  : tr(
                      "Ouvrez le lien privé complet reçu lors de votre réservation ou collez-le dans le champ masqué ci-dessous.",
                      "Open the complete private link sent after booking, or paste it in the masked field below.",
                    )}
              </p>

              <form
                onSubmit={handleManualTokenSubmit}
                className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
              >
                <div className="flex-1">
                  <FieldInput
                    id="manual-private-token"
                    label={tr(
                      "Lien privé ou jeton d'accès (champ masqué)",
                      "Private link or access token (masked)",
                    )}
                    type="password"
                    autoComplete="off"
                    placeholder={tr(
                      "Collez votre lien complet ou jeton...",
                      "Paste your full link or token...",
                    )}
                    value={manualInput}
                    onChange={(e) => setManualInput(e.target.value)}
                  />
                </div>
                <ActionButton type="submit" variant="primary">
                  {tr("Ouvrir", "Open")}
                </ActionButton>
              </form>
            </Card>

            <Card>
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                {tr(
                  "Demander une récupération auprès du restaurant",
                  "Request link recovery from the restaurant",
                )}
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[var(--ros-text-muted)]">
                {tr(
                  "Aucun lien privé n'est délivré de façon anonyme. Après dépôt de votre demande, un collaborateur habilité du restaurant effectuera une double vérification (canal d'origine + preuve complémentaire) avant de réémettre un nouveau lien unique.",
                  "Private links are never issued anonymously. Once submitted, an authorized team member will verify your details before re-issuing a single-use link.",
                )}
              </p>
              <form
                onSubmit={handleRecoverySubmit}
                className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end"
              >
                <FieldInput
                  id="m-rec-slug"
                  label={tr("Identifiant (slug) du restaurant", "Restaurant slug")}
                  required
                  placeholder={tr("ex. le-maquis", "e.g. le-maquis")}
                  value={recoverySlug}
                  onChange={(e) => setRecoverySlug(e.target.value)}
                />
                <FieldSelect
                  id="m-rec-channel"
                  label={tr("Canal enregistré", "Registered channel")}
                  labelSize="xs"
                  className="min-h-[40px]"
                  value={recoveryChannel}
                  onChange={(e) => setRecoveryChannel(e.target.value as "phone" | "email")}
                >
                  <option value="phone">{tr("Téléphone E.164", "Phone E.164")}</option>
                  <option value="email">{tr("Adresse e-mail", "Email address")}</option>
                </FieldSelect>
                <FieldInput
                  id="m-rec-contact"
                  label={
                    recoveryChannel === "phone"
                      ? tr("Téléphone", "Phone")
                      : tr("E-mail", "Email")
                  }
                  required
                  placeholder={recoveryChannel === "phone" ? "+2250701020304" : "name@example.com"}
                  value={recoveryContact}
                  onChange={(e) => setRecoveryContact(e.target.value)}
                />
                <div className="sm:col-span-3">
                  <ActionButton type="submit" variant="secondary" disabled={recoveryBusy}>
                    {recoveryBusy
                      ? tr("Envoi...", "Sending...")
                      : tr(
                          "Envoyer la demande de récupération",
                          "Submit recovery request",
                        )}
                  </ActionButton>
                </div>
              </form>
              {recoveryMessage ? (
                <div className="mt-3">
                  <AlertBanner variant="success">{recoveryMessage}</AlertBanner>
                </div>
              ) : null}
            </Card>
          </div>
        )}
      </section>
    </main>
  );
}
