"use client";

import { ActionButton, AlertBanner, Card, FieldInput, NeutralBadge, StatusBadge } from "@ros/ui";
import Link from "next/link";
import { useParams } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

interface PrivateReservationDetail {
  reservationReference: string;
  restaurantName: string;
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

function labelForState(state: string): string {
  switch (state) {
    case "pending":
      return "En attente (non confirmée)";
    case "confirmed":
      return "Confirmée";
    case "canceled":
      return "Annulée";
    case "rejected":
      return "Refusée";
    case "expired":
      return "Expirée";
    case "checked_in":
      return "Arrivée enregistrée";
    case "seated":
      return "Installée";
    case "completed":
      return "Terminée";
    case "no_show":
      return "Non présentée";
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
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ros-border)] pb-4">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-base font-semibold text-[var(--ros-ink)]"
        >
          <span
            aria-hidden="true"
            className="inline-block h-2.5 w-2.5 rounded-full bg-[var(--ros-brand-primary)]"
          />
          Restaurant OS
        </Link>
        <NeutralBadge>Accès lien privé sécurisé</NeutralBadge>
      </header>

      <section aria-label="Gestion de votre réservation">
        {status === "loading" ? (
          <Card>
            <h1 className="text-xl font-semibold text-[var(--ros-ink)]">
              Vérification de votre lien privé...
            </h1>
            <p className="mt-2 text-sm text-[var(--ros-text-muted)]">
              Contrôle sécurisé de votre réservation {reference || ""}.
            </p>
          </Card>
        ) : status === "ready" && detail ? (
          <Card>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                  {detail.restaurantName}
                </p>
                <h1 className="mt-1 text-2xl font-semibold text-[var(--ros-ink)]">
                  Réservation {detail.reservationReference}
                </h1>
              </div>
              <StatusBadge variant={badgeVariantForState(detail.state)}>
                {labelForState(detail.state)}
              </StatusBadge>
            </div>

            {detail.state === "pending" ? (
              <div className="mt-4">
                <AlertBanner variant="pending">
                  Votre demande est en attente de confirmation par le restaurant.{" "}
                  {detail.expiresAt
                    ? `Sans validation avant le ${formatDateTimeInTz(detail.expiresAt, detail.timezone)}, elle expirera automatiquement.`
                    : ""}
                </AlertBanner>
              </div>
            ) : null}

            {cancelFeedback ? (
              <div className="mt-4">
                <AlertBanner variant={cancelFeedback.type}>{cancelFeedback.message}</AlertBanner>
              </div>
            ) : null}

            <dl className="mt-5 divide-y divide-[var(--ros-border)] rounded-[12px] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-4 text-sm">
              <div className="flex items-center justify-between gap-3 py-3">
                <dt className="text-[var(--ros-text-muted)]">Nom</dt>
                <dd className="font-medium text-[var(--ros-ink)]">{detail.customerName}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-3">
                <dt className="text-[var(--ros-text-muted)]">Créneau</dt>
                <dd className="text-right font-medium text-[var(--ros-ink)]">
                  {formatDateTimeInTz(detail.startsAt, detail.timezone)} ({detail.serviceName})
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-3">
                <dt className="text-[var(--ros-text-muted)]">Couverts</dt>
                <dd className="font-medium text-[var(--ros-ink)]">
                  {detail.partySize} personne{detail.partySize > 1 ? "s" : ""}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-3">
                <dt className="text-[var(--ros-text-muted)]">Durée prévue</dt>
                <dd className="font-medium text-[var(--ros-ink)]">
                  {detail.durationMinutes} minutes ({detail.timezone})
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-3">
                <dt className="text-[var(--ros-text-muted)]">Annulation autonome</dt>
                <dd className="text-right font-medium text-[var(--ros-ink)]">
                  Jusqu&apos;à {detail.selfCancelCutoffHours}h avant le début
                </dd>
              </div>
            </dl>

            {detail.canSelfCancel ? (
              <div className="mt-5 border-t border-[var(--ros-border)] pt-5">
                {!confirmingCancel ? (
                  <ActionButton
                    variant="danger"
                    onClick={() => {
                      setConfirmingCancel(true);
                      setCancelFeedback(null);
                    }}
                  >
                    Annuler ma réservation
                  </ActionButton>
                ) : (
                  <div className="rounded-[12px] border border-[var(--ros-danger)] bg-[var(--ros-danger-bg)] p-4">
                    <p className="text-sm font-semibold text-[var(--ros-danger)]">
                      Confirmer l&apos;annulation définitive ?
                    </p>
                    <p className="mt-1 text-xs text-[var(--ros-danger)]">
                      Cette action libérera immédiatement votre table et ne pourra pas être annulée.
                    </p>
                    <div className="mt-3">
                      <FieldInput
                        id="cancel-reason"
                        label="Motif (facultatif)"
                        maxLength={250}
                        placeholder="Empêchement, changement d'horaire..."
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
                        {canceling ? "Annulation..." : "Confirmer l'annulation"}
                      </ActionButton>
                      <ActionButton
                        variant="secondary"
                        disabled={canceling}
                        onClick={() => setConfirmingCancel(false)}
                      >
                        Conserver ma réservation
                      </ActionButton>
                    </div>
                  </div>
                )}
              </div>
            ) : detail.state === "pending" || detail.state === "confirmed" ? (
              <p className="mt-4 text-xs text-[var(--ros-text-muted)]">
                Le délai limite d&apos;annulation autonome ({detail.selfCancelCutoffHours}h avant le
                début) est dépassé. Contactez directement {detail.restaurantName}.
              </p>
            ) : null}
          </Card>
        ) : (
          <div className="flex flex-col gap-5">
            <Card>
              <h1 className="text-xl font-semibold text-[var(--ros-ink)]">
                {status === "expired"
                  ? "Lien privé expiré ou révoqué"
                  : status === "needs_token"
                    ? "Accéder à votre réservation"
                    : "Lien de réservation introuvable ou invalide"}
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
                  ? "Pour votre sécurité, aucune donnée personnelle n'est affichée pour un lien expiré ou remplacé. Si vous avez reçu un nouveau lien, utilisez-le ci-dessous."
                  : "Ouvrez le lien privé complet reçu lors de votre réservation ou collez-le dans le champ masqué ci-dessous."}
              </p>

              <form
                onSubmit={handleManualTokenSubmit}
                className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
              >
                <div className="flex-1">
                  <FieldInput
                    id="manual-private-token"
                    label="Lien privé ou jeton d'accès (champ masqué)"
                    type="password"
                    autoComplete="off"
                    placeholder="Collez votre lien complet ou jeton..."
                    value={manualInput}
                    onChange={(e) => setManualInput(e.target.value)}
                  />
                </div>
                <ActionButton type="submit" variant="primary">
                  Ouvrir
                </ActionButton>
              </form>
            </Card>

            <Card>
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                Demander une récupération auprès du restaurant
              </h2>
              <p className="mt-1 text-xs leading-relaxed text-[var(--ros-text-muted)]">
                Aucun lien privé n&apos;est délivré de façon anonyme. Après dépôt de votre demande,
                un collaborateur habilité du restaurant effectuera une double vérification (canal
                d&apos;origine + preuve complémentaire) avant de réémettre un nouveau lien unique.
              </p>
              <form
                onSubmit={handleRecoverySubmit}
                className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3 sm:items-end"
              >
                <FieldInput
                  id="m-rec-slug"
                  label="Identifiant (slug) du restaurant"
                  required
                  placeholder="ex. le-maquis"
                  value={recoverySlug}
                  onChange={(e) => setRecoverySlug(e.target.value)}
                />
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="m-rec-channel"
                    className="text-xs font-medium text-[var(--ros-ink)]"
                  >
                    Canal enregistré
                  </label>
                  <select
                    id="m-rec-channel"
                    value={recoveryChannel}
                    onChange={(e) => setRecoveryChannel(e.target.value as "phone" | "email")}
                    className="min-h-[40px] w-full rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-2 text-sm text-[var(--ros-ink)]"
                  >
                    <option value="phone">Téléphone E.164</option>
                    <option value="email">Adresse e-mail</option>
                  </select>
                </div>
                <FieldInput
                  id="m-rec-contact"
                  label={recoveryChannel === "phone" ? "Téléphone" : "E-mail"}
                  required
                  placeholder={recoveryChannel === "phone" ? "+2250701020304" : "nom@exemple.ci"}
                  value={recoveryContact}
                  onChange={(e) => setRecoveryContact(e.target.value)}
                />
                <div className="sm:col-span-3">
                  <ActionButton type="submit" variant="secondary" disabled={recoveryBusy}>
                    {recoveryBusy ? "Envoi..." : "Envoyer la demande de récupération"}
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
