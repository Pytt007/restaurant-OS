"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import type { MeResponseData } from "@ros/contracts";
import { ActionButton, AlertBanner, Card, FieldInput, NeutralBadge, StatusBadge } from "@ros/ui";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

const WEEKDAY_LABELS = [
  "Dimanche",
  "Lundi",
  "Mardi",
  "Mercredi",
  "Jeudi",
  "Vendredi",
  "Samedi",
] as const;

const COMMON_TIMEZONES = [
  "Africa/Abidjan",
  "Africa/Dakar",
  "Africa/Douala",
  "Africa/Casablanca",
  "Europe/Paris",
  "UTC",
] as const;

const ALLOWED_DURATIONS = [60, 90, 120, 150, 180] as const;

interface ServiceItem {
  id?: string;
  weekday: number;
  serviceName: string;
  localStart: string;
  localEnd: string;
  durationMinutes: 60 | 90 | 120 | 150 | 180;
  slotStepMinutes: 15;
  isActive: boolean;
}

interface ExceptionItem {
  id?: string;
  localDate: string;
  serviceId: string | null;
  closed: boolean;
  overrideStart: string | null;
  overrideEnd: string | null;
  reason: string | null;
}

interface AvailabilitySlot {
  serviceId: string;
  serviceName: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  available: boolean;
  crossesMidnight: boolean;
  candidateCount: number;
}

function getDefaultLocalDate(): string {
  const next = new Date(Date.now() + 24 * 60 * 60 * 1000);
  return next.toISOString().slice(0, 10);
}

/**
 * Écran L03 — Services, horaires, exceptions & vérification des disponibilités.
 * Conforme DEC-062 (pas 15min, durées 60..180, horizon 90j, préavis 30min) et DEC-064 (UTC/IANA, [début, fin)).
 * Aucune création de réservation ici (périmètre Lot 4 strictement séparé).
 */
export default function HorairesPage() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponseData | null>(null);
  const [timezone, setTimezone] = useState("Africa/Abidjan");
  const [canWrite, setCanWrite] = useState(false);
  const [services, setServices] = useState<ServiceItem[]>([]);
  const [exceptions, setExceptions] = useState<ExceptionItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "danger"; message: string } | null>(
    null,
  );

  // Formulaire ajout service
  const [newWeekday, setNewWeekday] = useState(2);
  const [newServiceName, setNewServiceName] = useState("Dîner");
  const [newStart, setNewStart] = useState("19:00");
  const [newEnd, setNewEnd] = useState("23:00");
  const [newDuration, setNewDuration] = useState<60 | 90 | 120 | 150 | 180>(90);

  // Formulaire ajout exception
  const [exDate, setExDate] = useState(getDefaultLocalDate());
  const [exClosed, setExClosed] = useState(true);
  const [exStart, setExStart] = useState("18:00");
  const [exEnd, setExEnd] = useState("22:00");
  const [exReason, setExReason] = useState("");

  // Simulateur de disponibilité L03 (lecture seule)
  const [simDate, setSimDate] = useState(getDefaultLocalDate());
  const [simPartySize, setSimPartySize] = useState(2);
  const [simSlots, setSimSlots] = useState<AvailabilitySlot[] | null>(null);
  const [simReason, setSimReason] = useState<string | null>(null);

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

    const res = await fetch(`/api/v1/restaurants/${rid}/schedules`, { cache: "no-store" });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: { message: string } };
      setFeedback({
        type: "danger",
        message: errJson.error?.message ?? "Impossible de lire les horaires.",
      });
      return;
    }
    const json = (await res.json()) as {
      data: {
        restaurant: { timezone: string };
        canWrite: boolean;
        services: ServiceItem[];
        exceptions: ExceptionItem[];
      };
    };
    setTimezone(json.data.restaurant.timezone);
    setCanWrite(json.data.canWrite);
    setServices(json.data.services);
    setExceptions(json.data.exceptions);
  }

  useEffect(() => {
    loadAll()
      .catch(() => setFeedback({ type: "danger", message: "Erreur de chargement des horaires." }))
      .finally(() => setLoading(false));
  }, []);

  function handleAddServiceDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!newServiceName.trim() || newStart === newEnd) {
      setFeedback({
        type: "danger",
        message: "Renseignez un libellé et des horaires de début/fin distincts.",
      });
      return;
    }
    setFeedback(null);
    setServices((prev) => [
      ...prev,
      {
        weekday: newWeekday,
        serviceName: newServiceName.trim(),
        localStart: newStart,
        localEnd: newEnd,
        durationMinutes: newDuration,
        slotStepMinutes: 15,
        isActive: true,
      },
    ]);
  }

  function handleAddExceptionDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!exDate) return;
    if (!exClosed && exStart === exEnd) {
      setFeedback({
        type: "danger",
        message: "Une ouverture dérogatoire exige un début et une fin distincts.",
      });
      return;
    }
    setFeedback(null);
    setExceptions((prev) => [
      ...prev.filter((e) => !(e.localDate === exDate && e.serviceId === null)),
      {
        localDate: exDate,
        serviceId: null,
        closed: exClosed,
        overrideStart: exClosed ? null : exStart,
        overrideEnd: exClosed ? null : exEnd,
        reason: exReason.trim() || null,
      },
    ]);
    setExReason("");
  }

  async function handleSaveAll() {
    if (!me?.activeRestaurantId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/restaurants/${me.activeRestaurantId}/schedules`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          timezone: timezone.trim(),
          services: services.map((s) => ({
            ...(s.id ? { id: s.id } : {}),
            weekday: s.weekday,
            serviceName: s.serviceName,
            localStart: s.localStart,
            localEnd: s.localEnd,
            durationMinutes: s.durationMinutes,
            slotStepMinutes: 15,
            isActive: s.isActive,
          })),
          exceptions: exceptions.map((e) => ({
            localDate: e.localDate,
            serviceId: e.serviceId,
            closed: e.closed,
            overrideStart: e.closed ? null : e.overrideStart,
            overrideEnd: e.closed ? null : e.overrideEnd,
            reason: e.reason,
          })),
        }),
      });
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({
          type: "danger",
          message: json.error?.message ?? "Échec de l'enregistrement des horaires.",
        });
        return;
      }
      setFeedback({
        type: "success",
        message: "Horaires, fuseau IANA et exceptions enregistrés avec succès.",
      });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleSimulateAvailability(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!me?.activeRestaurantId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const qs = new URLSearchParams({
        date: simDate,
        partySize: String(simPartySize),
      });
      const res = await fetch(
        `/api/v1/restaurants/${me.activeRestaurantId}/availability?${qs.toString()}`,
        { cache: "no-store" },
      );
      const json = (await res.json()) as {
        data?: {
          slots: AvailabilitySlot[];
          reasonIfOutsideWindow: string | null;
        };
        error?: { message: string };
      };
      if (!res.ok || !json.data) {
        setFeedback({
          type: "danger",
          message: json.error?.message ?? "Calcul de disponibilité impossible.",
        });
        return;
      }
      setSimSlots(json.data.slots);
      setSimReason(json.data.reasonIfOutsideWindow);
    } finally {
      setBusy(false);
    }
  }

  if (loading || !me) {
    return (
      <main className="mx-auto max-w-5xl px-4 py-8">
        <p className="text-sm text-[var(--ros-text-muted)]">Chargement des horaires...</p>
      </main>
    );
  }

  return (
    <AppShellL02 me={me}>
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--ros-ink)]">Horaires &amp; services</h1>
          <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
            Configurez vos services journaliers, passages à minuit, exceptions calendaires et fuseau
            IANA.
          </p>
        </div>
        {canWrite ? (
          <ActionButton onClick={handleSaveAll} disabled={busy}>
            {busy ? "Enregistrement..." : "Enregistrer la configuration"}
          </ActionButton>
        ) : (
          <NeutralBadge>Lecture seule</NeutralBadge>
        )}
      </header>

      {feedback ? <AlertBanner variant={feedback.type}>{feedback.message}</AlertBanner> : null}

      <Card>
        <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
          <div className="flex-1">
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Fuseau horaire &amp; règles V4.2
            </h2>
            <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
              Règles métier figées (DEC-062, DEC-064) : pas de 15 min, préavis 30 min, horizon 90
              jours, intervalles semi-ouverts [début, fin).
            </p>
            <div className="mt-3 flex flex-wrap gap-2">
              <NeutralBadge>Pas : 15 min</NeutralBadge>
              <NeutralBadge>Préavis : 30 min</NeutralBadge>
              <NeutralBadge>Horizon : 90 jours</NeutralBadge>
              <NeutralBadge>Défaut : 90 min</NeutralBadge>
            </div>
          </div>

          <div className="w-full sm:w-64">
            <label
              htmlFor="restaurant-timezone"
              className="mb-1.5 block text-sm font-medium text-[var(--ros-ink)]"
            >
              Fuseau horaire IANA
            </label>
            <select
              id="restaurant-timezone"
              value={timezone}
              disabled={!canWrite}
              onChange={(e) => setTimezone(e.target.value)}
              className="min-h-[42px] w-full max-w-full rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 text-sm text-[var(--ros-ink)]"
            >
              {COMMON_TIMEZONES.map((tz) => (
                <option key={tz} value={tz}>
                  {tz}
                </option>
              ))}
              {!COMMON_TIMEZONES.includes(timezone as (typeof COMMON_TIMEZONES)[number]) ? (
                <option value={timezone}>{timezone}</option>
              ) : null}
            </select>
          </div>
        </div>
      </Card>

      <Card>
        <h2 className="text-base font-semibold text-[var(--ros-ink)]">Services hebdomadaires</h2>
        <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
          Si l&apos;heure de fin est antérieure à l&apos;heure de début (ex. 22:00 → 02:00), le
          service traverse automatiquement minuit (J+1 local).
        </p>

        {canWrite ? (
          <form
            onSubmit={handleAddServiceDraft}
            className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6 lg:items-end"
          >
            <div className="flex flex-col gap-1.5">
              <label htmlFor="svc-day" className="text-sm font-medium text-[var(--ros-ink)]">
                Jour
              </label>
              <select
                id="svc-day"
                value={newWeekday}
                onChange={(e) => setNewWeekday(Number(e.target.value))}
                className="min-h-[42px] w-full max-w-full rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 text-sm text-[var(--ros-ink)]"
              >
                {WEEKDAY_LABELS.map((label, idx) => (
                  <option key={label} value={idx}>
                    {label}
                  </option>
                ))}
              </select>
            </div>

            <FieldInput
              id="svc-name"
              label="Nom du service"
              required
              value={newServiceName}
              onChange={(e) => setNewServiceName(e.target.value)}
              placeholder="Déjeuner / Dîner"
            />

            <FieldInput
              id="svc-start"
              label="Début"
              type="time"
              required
              value={newStart}
              onChange={(e) => setNewStart(e.target.value)}
            />

            <FieldInput
              id="svc-end"
              label="Fin"
              type="time"
              required
              value={newEnd}
              onChange={(e) => setNewEnd(e.target.value)}
            />

            <div className="flex flex-col gap-1.5">
              <label htmlFor="svc-duration" className="text-sm font-medium text-[var(--ros-ink)]">
                Durée (min)
              </label>
              <select
                id="svc-duration"
                value={newDuration}
                onChange={(e) =>
                  setNewDuration(Number(e.target.value) as 60 | 90 | 120 | 150 | 180)
                }
                className="min-h-[42px] w-full max-w-full rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 text-sm text-[var(--ros-ink)]"
              >
                {ALLOWED_DURATIONS.map((d) => (
                  <option key={d} value={d}>
                    {d} min
                  </option>
                ))}
              </select>
            </div>

            <ActionButton type="submit" variant="secondary">
              + Ajouter
            </ActionButton>
          </form>
        ) : null}

        <div
          role="region"
          tabIndex={0}
          aria-label="Tableau des services hebdomadaires"
          className="mt-4 overflow-x-auto"
        >
          <table className="w-full min-w-[580px] border-collapse text-left text-sm">
            <thead>
              <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                <th className="py-2.5 pr-4">Jour</th>
                <th className="py-2.5 pr-4">Service</th>
                <th className="py-2.5 pr-4">Plage locale</th>
                <th className="py-2.5 pr-4">Durée</th>
                <th className="py-2.5 pr-4">Statut</th>
                <th className="py-2.5 text-right">Action</th>
              </tr>
            </thead>
            <tbody>
              {services.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-4 text-xs text-[var(--ros-text-muted)]">
                    Aucun service configuré pour le moment.
                  </td>
                </tr>
              ) : (
                services.map((svc, idx) => {
                  const overnight = svc.localEnd < svc.localStart;
                  return (
                    <tr
                      key={`${svc.id ?? "draft"}-${svc.weekday}-${svc.serviceName}-${idx}`}
                      className="border-b border-[var(--ros-border)] last:border-b-0"
                    >
                      <td className="py-3 pr-4 font-medium text-[var(--ros-ink)]">
                        {WEEKDAY_LABELS[svc.weekday]}
                      </td>
                      <td className="py-3 pr-4 text-[var(--ros-ink)]">{svc.serviceName}</td>
                      <td className="py-3 pr-4 text-[var(--ros-ink)]">
                        {svc.localStart} → {svc.localEnd}{" "}
                        {overnight ? <NeutralBadge>Minuit (J+1)</NeutralBadge> : null}
                      </td>
                      <td className="py-3 pr-4 text-[var(--ros-text-muted)]">
                        {svc.durationMinutes} min
                      </td>
                      <td className="py-3 pr-4">
                        <StatusBadge variant={svc.isActive ? "success" : "pending"}>
                          {svc.isActive ? "Actif" : "Inactif"}
                        </StatusBadge>
                      </td>
                      <td className="py-3 text-right">
                        {canWrite ? (
                          <div className="inline-flex gap-2">
                            <ActionButton
                              variant="secondary"
                              onClick={() =>
                                setServices((prev) =>
                                  prev.map((item, i) =>
                                    i === idx ? { ...item, isActive: !item.isActive } : item,
                                  ),
                                )
                              }
                            >
                              {svc.isActive ? "Désactiver" : "Activer"}
                            </ActionButton>
                            <ActionButton
                              variant="danger"
                              onClick={() =>
                                setServices((prev) => prev.filter((_, i) => i !== idx))
                              }
                            >
                              Retirer
                            </ActionButton>
                          </div>
                        ) : (
                          <span className="text-xs text-[var(--ros-text-muted)]">—</span>
                        )}
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>
      </Card>

      <Card>
        <h2 className="text-base font-semibold text-[var(--ros-ink)]">
          Exceptions calendaires (fermetures &amp; horaires spéciaux)
        </h2>

        {canWrite ? (
          <form
            onSubmit={handleAddExceptionDraft}
            className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5 lg:items-end"
          >
            <FieldInput
              id="ex-date"
              label="Date locale"
              type="date"
              required
              value={exDate}
              onChange={(e) => setExDate(e.target.value)}
            />

            <div className="flex flex-col gap-1.5">
              <label htmlFor="ex-mode" className="text-sm font-medium text-[var(--ros-ink)]">
                Type
              </label>
              <select
                id="ex-mode"
                value={exClosed ? "closed" : "override"}
                onChange={(e) => setExClosed(e.target.value === "closed")}
                className="min-h-[42px] w-full max-w-full rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 text-sm text-[var(--ros-ink)]"
              >
                <option value="closed">Fermeture exceptionnelle</option>
                <option value="override">Horaires modifiés</option>
              </select>
            </div>

            {!exClosed ? (
              <>
                <FieldInput
                  id="ex-start"
                  label="Début spécial"
                  type="time"
                  required
                  value={exStart}
                  onChange={(e) => setExStart(e.target.value)}
                />
                <FieldInput
                  id="ex-end"
                  label="Fin spéciale"
                  type="time"
                  required
                  value={exEnd}
                  onChange={(e) => setExEnd(e.target.value)}
                />
              </>
            ) : (
              <FieldInput
                id="ex-reason"
                label="Motif (optionnel)"
                value={exReason}
                onChange={(e) => setExReason(e.target.value)}
                placeholder="Ex. Jour férié / Privatisation"
              />
            )}

            <ActionButton type="submit" variant="secondary">
              + Exception
            </ActionButton>
          </form>
        ) : null}

        <div className="mt-4 flex flex-col gap-2">
          {exceptions.length === 0 ? (
            <p className="text-xs text-[var(--ros-text-muted)]">Aucune exception enregistrée.</p>
          ) : (
            exceptions.map((ex, idx) => (
              <div
                key={`${ex.localDate}-${ex.serviceId ?? "all"}-${idx}`}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 py-2.5 text-sm"
              >
                <div className="flex flex-wrap items-center gap-2">
                  <strong className="text-[var(--ros-ink)]">{ex.localDate}</strong>
                  <StatusBadge variant={ex.closed ? "danger" : "pending"}>
                    {ex.closed
                      ? "Fermé"
                      : `Ouverture spéciale ${ex.overrideStart} → ${ex.overrideEnd}`}
                  </StatusBadge>
                  {ex.reason ? (
                    <span className="text-xs text-[var(--ros-text-muted)]">{ex.reason}</span>
                  ) : null}
                </div>
                {canWrite ? (
                  <ActionButton
                    variant="secondary"
                    onClick={() => setExceptions((prev) => prev.filter((_, i) => i !== idx))}
                  >
                    Supprimer
                  </ActionButton>
                ) : null}
              </div>
            ))
          )}
        </div>
      </Card>

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Vérification des disponibilités (lecture seule L03)
            </h2>
            <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
              Simule le moteur serveur à partir des horaires enregistrés, tables, combinaisons et
              blocs d&apos;occupation.
            </p>
          </div>
          <NeutralBadge>Moteur L03</NeutralBadge>
        </div>

        <form
          onSubmit={handleSimulateAvailability}
          className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px_auto] sm:items-end"
        >
          <FieldInput
            id="sim-date"
            label="Date à vérifier"
            type="date"
            required
            value={simDate}
            onChange={(e) => setSimDate(e.target.value)}
          />
          <FieldInput
            id="sim-party"
            label="Couverts"
            type="number"
            min={1}
            max={200}
            required
            value={String(simPartySize)}
            onChange={(e) => setSimPartySize(Math.max(1, Number(e.target.value) || 1))}
          />
          <ActionButton type="submit" disabled={busy}>
            Calculer les créneaux
          </ActionButton>
        </form>

        {simReason ? (
          <div className="mt-4">
            <AlertBanner variant="pending">
              {simReason === "HORIZON_EXCEEDED"
                ? "Date au-delà de l'horizon de réservation de 90 jours (DEC-062)."
                : "Aucun créneau réservable en raison du préavis minimal de 30 minutes."}
            </AlertBanner>
          </div>
        ) : null}

        {simSlots !== null ? (
          <div className="mt-4">
            {simSlots.length === 0 ? (
              <p className="text-xs text-[var(--ros-text-muted)]">
                Aucun créneau ouvert pour cette date.
              </p>
            ) : (
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4">
                {simSlots.map((slot) => (
                  <div
                    key={`${slot.serviceId}-${slot.startsAt}`}
                    className="rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-2.5 text-xs"
                  >
                    <p className="font-semibold text-[var(--ros-ink)]">
                      {new Date(slot.startsAt).toLocaleTimeString("fr-FR", {
                        hour: "2-digit",
                        minute: "2-digit",
                        timeZone: timezone,
                      })}{" "}
                      –{" "}
                      {new Date(slot.endsAt).toLocaleTimeString("fr-FR", {
                        hour: "2-digit",
                        minute: "2-digit",
                        timeZone: timezone,
                      })}
                    </p>
                    <p className="mt-0.5 truncate text-[11px] text-[var(--ros-text-muted)]">
                      {slot.serviceName}
                    </p>
                    <div className="mt-2">
                      <StatusBadge variant={slot.available ? "success" : "danger"}>
                        {slot.available
                          ? `Libre (${slot.candidateCount})`
                          : "Complet"}
                      </StatusBadge>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </Card>
    </AppShellL02>
  );
}
