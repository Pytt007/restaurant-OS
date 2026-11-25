"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import type { MeResponseData } from "@ros/contracts";
import { ActionButton, AlertBanner, Card, FieldInput, NeutralBadge, StatusBadge } from "@ros/ui";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

interface ReservationItem {
  id: string;
  publicReference: string;
  customer: { id: string; name: string; phone: string | null; email: string | null };
  partySize: number;
  serviceName: string;
  startsAt: string;
  endsAt: string;
  state: string;
  expiresAt: string | null;
  version: number;
  tableLabels: string[];
}

interface ReservationsPayload {
  restaurant: {
    id: string;
    name: string;
    timezone: string;
    planCode: "starter" | "pro" | "premium";
    confirmationMode: "auto" | "manual";
    pendingTtlMinutes: number;
    selfCancelCutoffHours: number;
  };
  quota: {
    planCode: "starter" | "pro" | "premium";
    maxPerCycle: number | null;
    usedUnits: number;
    remainingUnits: number | null;
    cycleKey: string;
  };
  actorPermissions: string[];
  reservations: ReservationItem[];
}

function stateBadgeVariant(state: string): "success" | "pending" | "danger" {
  if (state === "confirmed" || state === "checked_in" || state === "seated" || state === "completed") {
    return "success";
  }
  if (state === "pending") return "pending";
  return "danger";
}

/**
 * Interface technique minimale du Lot 4 (L04) — démonstration & test du moteur transactionnel.
 * Ne remplace ni la page publique client (Lot 5) ni le dashboard/calendrier opérationnel (Lot 6).
 */
export default function ReservationsL04Page() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponseData | null>(null);
  const [data, setData] = useState<ReservationsPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "danger"; message: string } | null>(
    null,
  );
  const [lastPrivateLinkNotice, setLastPrivateLinkNotice] = useState<{ ref: string } | null>(null);

  // Formulaire technique de création staff
  const [guestName, setGuestName] = useState("Awa Koné");
  const [guestPhone, setGuestPhone] = useState("+2250701020304");
  const [guestEmail, setGuestEmail] = useState("");
  const [partySize, setPartySize] = useState("2");
  const [dateInput, setDateInput] = useState(() =>
    new Date(Date.now() + 2 * 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  );
  const [timeInput, setTimeInput] = useState("19:00");

  async function loadAll() {
    const meRes = await fetch("/api/v1/me", { cache: "no-store" });
    if (meRes.status === 401) {
      router.push("/connexion");
      return;
    }
    const meJson = (await meRes.json()) as { data: MeResponseData };
    setMe(meJson.data);

    const rid = meJson.data.activeRestaurantId;
    if (!rid) return;

    const res = await fetch(`/api/v1/restaurants/${rid}/reservations`, { cache: "no-store" });
    if (!res.ok) {
      const err = (await res.json().catch(() => ({}))) as { error?: { message: string } };
      setFeedback({ type: "danger", message: err.error?.message ?? "Accès refusé aux réservations." });
      return;
    }
    const json = (await res.json()) as { data: ReservationsPayload };
    setData(json.data);
  }

  useEffect(() => {
    loadAll()
      .catch(() => setFeedback({ type: "danger", message: "Erreur de chargement L04." }))
      .finally(() => setLoading(false));
  }, []);

  async function handleCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!me?.activeRestaurantId) return;
    setFeedback(null);
    setLastPrivateLinkNotice(null);
    setBusy(true);
    try {
      const startsAt = `${dateInput}T${timeInput}:00.000Z`;
      const res = await fetch(`/api/v1/restaurants/${me.activeRestaurantId}/reservations`, {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "idempotency-key": crypto.randomUUID(),
        },
        body: JSON.stringify({
          name: guestName.trim(),
          ...(guestPhone.trim() ? { phone: guestPhone.trim() } : {}),
          ...(guestEmail.trim() ? { email: guestEmail.trim() } : {}),
          partySize: Number(partySize) || 2,
          startsAt,
          source: "staff",
        }),
      });
      const json = (await res.json()) as {
        data?: { reservation: ReservationItem; privateToken?: string };
        error?: { message: string };
      };
      if (!res.ok || !json.data) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Création refusée." });
        return;
      }
      if (json.data.privateToken) {
        setLastPrivateLinkNotice({
          ref: json.data.reservation.publicReference,
        });
      }
      setFeedback({
        type: "success",
        message: `Réservation ${json.data.reservation.publicReference} créée (${json.data.reservation.state}, tables : ${json.data.reservation.tableLabels.join(" + ")}).`,
      });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleAction(
    reservation: ReservationItem,
    action: "confirm" | "reject" | "cancel" | "check-in" | "seat" | "complete" | "no-show",
  ) {
    if (!me?.activeRestaurantId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${me.activeRestaurantId}/reservations/${reservation.id}/${action}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ expectedVersion: reservation.version }),
        },
      );
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Transition refusée." });
        return;
      }
      setFeedback({
        type: "success",
        message: `Action « ${action} » exécutée sur ${reservation.publicReference}.`,
      });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  if (loading || !me) {
    return (
      <main className="mx-auto max-w-5xl px-4 py-8">
        <p className="text-sm text-[var(--ros-text-muted)]">Chargement du moteur L04...</p>
      </main>
    );
  }

  return (
    <AppShellL02 me={me}>
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--ros-ink)]">
            Moteur de réservations (Console technique L04)
          </h1>
          <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
            Vérification transactionnelle des allocations, états, quotas Starter et liens privés.
          </p>
        </div>
        {data ? (
          <div className="flex flex-wrap gap-2">
            <NeutralBadge>
              Mode : {data.restaurant.confirmationMode === "auto" ? "Auto" : `Pending ${data.restaurant.pendingTtlMinutes} min`}
            </NeutralBadge>
            <NeutralBadge>
              Quota :{" "}
              {data.quota.maxPerCycle === null
                ? `${data.quota.usedUnits} (Illimité)`
                : `${data.quota.usedUnits} / ${data.quota.maxPerCycle}`}
            </NeutralBadge>
          </div>
        ) : null}
      </header>

      {feedback ? <AlertBanner variant={feedback.type}>{feedback.message}</AlertBanner> : null}

      {lastPrivateLinkNotice ? (
        <Card>
          <p className="text-xs font-medium text-[var(--ros-ink)]">
            Lien privé unique émis pour{" "}
            <span className="font-mono font-semibold">{lastPrivateLinkNotice.ref}</span>
          </p>
          <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
            Empreinte SHA-256 enregistrée en base — jeton non conservé ni réexposé en clair dans
            l&apos;interface (expiration automatique 24h après le début du service).
          </p>
        </Card>
      ) : null}

      {data && data.actorPermissions.includes("reservation:create") ? (
        <Card>
          <h2 className="text-base font-semibold text-[var(--ros-ink)]">
            + Créer une réservation (test transactionnel)
          </h2>
          <form
            onSubmit={handleCreate}
            className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 lg:items-end"
          >
            <FieldInput
              id="res-name"
              label="Client"
              required
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
            />
            <FieldInput
              id="res-phone"
              label="Téléphone E.164"
              value={guestPhone}
              onChange={(e) => setGuestPhone(e.target.value)}
              placeholder="+2250701020304"
            />
            <FieldInput
              id="res-email"
              label="E-mail (optionnel)"
              type="email"
              value={guestEmail}
              onChange={(e) => setGuestEmail(e.target.value)}
            />
            <FieldInput
              id="res-party"
              label="Couverts"
              type="number"
              min={1}
              max={200}
              required
              value={partySize}
              onChange={(e) => setPartySize(e.target.value)}
            />
            <FieldInput
              id="res-date"
              label="Date (UTC)"
              type="date"
              required
              value={dateInput}
              onChange={(e) => setDateInput(e.target.value)}
            />
            <FieldInput
              id="res-time"
              label="Heure (UTC)"
              type="time"
              required
              value={timeInput}
              onChange={(e) => setTimeInput(e.target.value)}
            />
            <div className="sm:col-span-2 lg:col-span-3">
              <ActionButton type="submit" disabled={busy}>
                Réserver transactionnellement
              </ActionButton>
            </div>
          </form>
        </Card>
      ) : null}

      {data ? (
        <Card>
          <h2 className="text-base font-semibold text-[var(--ros-ink)]">
            Réservations enregistrées ({data.reservations.length})
          </h2>
          <div
            role="region"
            tabIndex={0}
            aria-label="Tableau technique des réservations L04"
            className="mt-4 overflow-x-auto"
          >
            <table className="w-full min-w-[700px] border-collapse text-left text-sm">
              <thead>
                <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                  <th scope="col" className="py-2.5 pr-4">
                    Référence
                  </th>
                  <th scope="col" className="py-2.5 pr-4">
                    Client
                  </th>
                  <th scope="col" className="py-2.5 pr-4">
                    Créneau (UTC)
                  </th>
                  <th scope="col" className="py-2.5 pr-4">
                    Tables
                  </th>
                  <th scope="col" className="py-2.5 pr-4">
                    État (v)
                  </th>
                  <th scope="col" className="py-2.5 text-right">
                    Transitions
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.reservations.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="py-4 text-xs text-[var(--ros-text-muted)]">
                      Aucune réservation enregistrée.
                    </td>
                  </tr>
                ) : (
                  data.reservations.map((r) => (
                    <tr
                      key={r.id}
                      className="border-b border-[var(--ros-border)] last:border-b-0"
                    >
                      <td className="py-3 pr-4 font-mono text-xs font-semibold whitespace-nowrap text-[var(--ros-ink)]">
                        {r.publicReference}
                      </td>
                      <td className="py-3 pr-4">
                        <div className="font-medium text-[var(--ros-ink)]">{r.customer.name}</div>
                        <div className="text-xs text-[var(--ros-text-muted)]">
                          {r.partySize} couverts · {r.customer.phone ?? r.customer.email ?? "—"}
                        </div>
                      </td>
                      <td className="py-3 pr-4 text-xs whitespace-nowrap text-[var(--ros-ink)]">
                        {r.startsAt.slice(0, 16).replace("T", " ")} → {r.endsAt.slice(11, 16)}
                      </td>
                      <td className="py-3 pr-4 text-xs whitespace-nowrap text-[var(--ros-text-muted)]">
                        {r.tableLabels.length > 0 ? r.tableLabels.join(" + ") : "Libérée"}
                      </td>
                      <td className="py-3 pr-4 whitespace-nowrap">
                        <StatusBadge variant={stateBadgeVariant(r.state)}>
                          {r.state} (v{r.version})
                        </StatusBadge>
                      </td>
                      <td className="py-3 text-right">
                        <div className="inline-flex flex-wrap justify-end gap-1.5">
                          {r.state === "pending" ? (
                            <>
                              <ActionButton
                                variant="primary"
                                disabled={busy}
                                aria-label={`Confirmer ${r.publicReference}`}
                                onClick={() => handleAction(r, "confirm")}
                              >
                                Confirmer
                              </ActionButton>
                              <ActionButton
                                variant="danger"
                                disabled={busy}
                                aria-label={`Refuser ${r.publicReference}`}
                                onClick={() => handleAction(r, "reject")}
                              >
                                Refuser
                              </ActionButton>
                            </>
                          ) : null}
                          {r.state === "confirmed" ? (
                            <>
                              <ActionButton
                                variant="secondary"
                                disabled={busy}
                                aria-label={`Arrivée ${r.publicReference}`}
                                onClick={() => handleAction(r, "check-in")}
                              >
                                Arrivée
                              </ActionButton>
                              <ActionButton
                                variant="danger"
                                disabled={busy}
                                aria-label={`Annuler ${r.publicReference}`}
                                onClick={() => handleAction(r, "cancel")}
                              >
                                Annuler
                              </ActionButton>
                            </>
                          ) : null}
                          {r.state === "checked_in" ? (
                            <ActionButton
                              variant="primary"
                              disabled={busy}
                              aria-label={`Placer ${r.publicReference}`}
                              onClick={() => handleAction(r, "seat")}
                            >
                              Placer
                            </ActionButton>
                          ) : null}
                          {r.state === "seated" ? (
                            <ActionButton
                              variant="secondary"
                              disabled={busy}
                              aria-label={`Clôturer ${r.publicReference}`}
                              onClick={() => handleAction(r, "complete")}
                            >
                              Clôturer
                            </ActionButton>
                          ) : null}
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </Card>
      ) : null}
    </AppShellL02>
  );
}
