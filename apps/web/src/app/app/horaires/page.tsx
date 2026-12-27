"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import {
  clearCachedMeSession,
  getCachedMeSession,
  setCachedMeSession,
} from "@/hooks/useMeSession";
import type { MeResponseData } from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  DataTable,
  FieldInput,
  FieldSelect,
  LoadingSkeleton,
  NeutralBadge,
  PageHeader,
  StatusBadge,
} from "@ros/ui";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState, type FormEvent } from "react";

const WEEKDAY_LABELS = [
  "Dimanche",
  "Lundi",
  "Mardi",
  "Mercredi",
  "Jeudi",
  "Vendredi",
  "Samedi",
] as const;

/** Ordre naturel en français : Lundi (1) -> Dimanche (0) */
const WEEKDAY_ORDER = [1, 2, 3, 4, 5, 6, 0] as const;
const WEEKDAY_SHORT: Record<number, string> = {
  1: "Lun",
  2: "Mar",
  3: "Mer",
  4: "Jeu",
  5: "Ven",
  6: "Sam",
  0: "Dim",
};

const FRIENDLY_TIMEZONES = [
  { value: "Africa/Abidjan", label: "Abidjan (GMT+0)" },
  { value: "Africa/Dakar", label: "Dakar (GMT+0)" },
  { value: "Africa/Accra", label: "Accra (GMT+0)" },
  { value: "Africa/Douala", label: "Douala / Yaoundé (GMT+1)" },
  { value: "Africa/Casablanca", label: "Casablanca (GMT+1)" },
  { value: "Europe/Paris", label: "Paris (CET/CEST)" },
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

function sortServicesByFrenchWeek(list: ServiceItem[]): ServiceItem[] {
  const rank = (d: number) => (d === 0 ? 7 : d);
  return [...list].sort((a, b) => {
    const rDiff = rank(a.weekday) - rank(b.weekday);
    if (rDiff !== 0) return rDiff;
    return a.localStart.localeCompare(b.localStart);
  });
}

export default function HorairesPage() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponseData | null>(() => getCachedMeSession());
  const [timezone, setTimezone] = useState("Africa/Abidjan");
  const [confirmationMode, setConfirmationMode] = useState<"auto" | "manual">("auto");
  const [pendingTtlMinutes, setPendingTtlMinutes] = useState<15 | 30 | 60 | 120>(30);
  const [selfCancelCutoffHours, setSelfCancelCutoffHours] = useState<0 | 2 | 6 | 24>(2);
  const [canWrite, setCanWrite] = useState(false);
  const [services, setServices] = useState<ServiceItem[]>([]);
  const [exceptions, setExceptions] = useState<ExceptionItem[]>([]);
  const [savedSnapshot, setSavedSnapshot] = useState<string>("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "danger"; message: string } | null>(
    null,
  );

  // Ajout multi-jours simple
  const [selectedDays, setSelectedDays] = useState<number[]>([2, 3, 4, 5, 6, 0]);
  const [newServiceName, setNewServiceName] = useState("Dîner");
  const [newStart, setNewStart] = useState("19:00");
  const [newEnd, setNewEnd] = useState("23:00");
  const [newDuration, setNewDuration] = useState<60 | 90 | 120 | 150 | 180>(90);

  // Exceptions (repliables si vides)
  const [exDate, setExDate] = useState(getDefaultLocalDate());
  const [exClosed, setExClosed] = useState(true);
  const [exStart, setExStart] = useState("18:00");
  const [exEnd, setExEnd] = useState("22:00");
  const [exReason, setExReason] = useState("");

  // Test rapide des créneaux (repliable)
  const [simDate, setSimDate] = useState(getDefaultLocalDate());
  const [simPartySize, setSimPartySize] = useState(2);
  const [simSlots, setSimSlots] = useState<AvailabilitySlot[] | null>(null);
  const [simReason, setSimReason] = useState<string | null>(null);

  async function loadAll() {
    const cached = getCachedMeSession();
    const mePromise = fetch("/api/v1/me", { cache: "no-store" });
    const initialRid = cached?.activeRestaurantId ?? null;
    const initialSchedulesPromise = initialRid
      ? fetch(`/api/v1/restaurants/${initialRid}/schedules`, { cache: "no-store" })
      : null;

    const meRes = await mePromise;
    if (meRes.status === 401) {
      clearCachedMeSession();
      router.push("/connexion");
      return;
    }
    const meJson = (await meRes.json()) as { data: MeResponseData };
    setCachedMeSession(meJson.data);
    setMe(meJson.data);

    const rid = meJson.data.activeRestaurantId;
    if (!rid) return;

    const res =
      initialSchedulesPromise && rid === initialRid
        ? await initialSchedulesPromise
        : await fetch(`/api/v1/restaurants/${rid}/schedules`, { cache: "no-store" });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: { message: string } };
      setFeedback({
        type: "danger",
        message: errJson.error?.message ?? "Impossible de charger vos horaires.",
      });
      return;
    }
    const json = (await res.json()) as {
      data: {
        restaurant: { timezone: string };
        reservationPolicy?: {
          confirmationMode: "auto" | "manual";
          pendingTtlMinutes: 15 | 30 | 60 | 120;
          selfCancelCutoffHours: 0 | 2 | 6 | 24;
        };
        canWrite: boolean;
        services: ServiceItem[];
        exceptions: ExceptionItem[];
      };
    };
    const nextTz = json.data.restaurant.timezone;
    const nextMode = json.data.reservationPolicy?.confirmationMode ?? "auto";
    const nextTtl = json.data.reservationPolicy?.pendingTtlMinutes ?? 30;
    const nextCutoff = json.data.reservationPolicy?.selfCancelCutoffHours ?? 2;
    const ordered = sortServicesByFrenchWeek(json.data.services);
    setTimezone(nextTz);
    setConfirmationMode(nextMode);
    setPendingTtlMinutes(nextTtl);
    setSelfCancelCutoffHours(nextCutoff);
    setCanWrite(json.data.canWrite);
    setServices(ordered);
    setExceptions(json.data.exceptions);
    setSavedSnapshot(
      JSON.stringify({
        timezone: nextTz,
        confirmationMode: nextMode,
        pendingTtlMinutes: nextTtl,
        selfCancelCutoffHours: nextCutoff,
        services: ordered,
        exceptions: json.data.exceptions,
      }),
    );
  }

  const currentSnapshot = useMemo(
    () =>
      JSON.stringify({
        timezone,
        confirmationMode,
        pendingTtlMinutes,
        selfCancelCutoffHours,
        services,
        exceptions,
      }),
    [timezone, confirmationMode, pendingTtlMinutes, selfCancelCutoffHours, services, exceptions],
  );
  const hasUnsavedChanges = Boolean(canWrite && savedSnapshot && currentSnapshot !== savedSnapshot);

  useEffect(() => {
    if (!hasUnsavedChanges) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasUnsavedChanges]);

  useEffect(() => {
    loadAll()
      .catch(() => setFeedback({ type: "danger", message: "Erreur de chargement des horaires." }))
      .finally(() => setLoading(false));
  }, []);

  function applyQuickPreset(preset: "midi-soir" | "continu" | "soiree") {
    const next: ServiceItem[] = [];
    if (preset === "midi-soir") {
      // Mardi à Dimanche : Déjeuner + Dîner
      for (const day of [2, 3, 4, 5, 6, 0]) {
        next.push(
          {
            weekday: day,
            serviceName: "Déjeuner",
            localStart: "12:00",
            localEnd: "15:00",
            durationMinutes: 90,
            slotStepMinutes: 15,
            isActive: true,
          },
          {
            weekday: day,
            serviceName: "Dîner",
            localStart: "19:00",
            localEnd: "23:00",
            durationMinutes: 90,
            slotStepMinutes: 15,
            isActive: true,
          },
        );
      }
    } else if (preset === "continu") {
      // 7j/7 service continu
      for (const day of WEEKDAY_ORDER) {
        next.push({
          weekday: day,
          serviceName: "Service continu",
          localStart: "11:00",
          localEnd: "23:00",
          durationMinutes: 90,
          slotStepMinutes: 15,
          isActive: true,
        });
      }
    } else {
      // 7j/7 soirée / maquis (traverse minuit)
      for (const day of WEEKDAY_ORDER) {
        next.push({
          weekday: day,
          serviceName: "Soirée",
          localStart: "18:00",
          localEnd: "01:00",
          durationMinutes: 120,
          slotStepMinutes: 15,
          isActive: true,
        });
      }
    }
    setServices(sortServicesByFrenchWeek(next));
    setFeedback({
      type: "success",
      message:
        "Modèle appliqué ! Ajustez si besoin puis cliquez sur « Enregistrer » en haut à droite.",
    });
  }

  function toggleDaySelection(day: number) {
    setSelectedDays((prev) =>
      prev.includes(day) ? prev.filter((d) => d !== day) : [...prev, day],
    );
  }

  function handleAddServiceDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (selectedDays.length === 0) {
      setFeedback({ type: "danger", message: "Sélectionnez au moins un jour de la semaine." });
      return;
    }
    if (!newServiceName.trim() || newStart === newEnd) {
      setFeedback({
        type: "danger",
        message: "Indiquez un nom de service et des heures de début et de fin différentes.",
      });
      return;
    }
    setFeedback(null);
    setServices((prev) => {
      const additions: ServiceItem[] = selectedDays.map((day) => ({
        weekday: day,
        serviceName: newServiceName.trim(),
        localStart: newStart,
        localEnd: newEnd,
        durationMinutes: newDuration,
        slotStepMinutes: 15,
        isActive: true,
      }));
      return sortServicesByFrenchWeek([...prev, ...additions]);
    });
  }

  function handleAddExceptionDraft(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!exDate) return;
    if (!exClosed && exStart === exEnd) {
      setFeedback({
        type: "danger",
        message: "Choisissez des heures de début et de fin différentes.",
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
          confirmationMode,
          pendingTtlMinutes,
          selfCancelCutoffHours,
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
          message: json.error?.message ?? "Impossible d'enregistrer vos horaires.",
        });
        return;
      }
      setFeedback({
        type: "success",
        message: "Vos horaires d'ouverture ont bien été enregistrés.",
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
          message: json.error?.message ?? "Impossible de vérifier les créneaux.",
        });
        return;
      }
      setSimSlots(json.data.slots);
      setSimReason(json.data.reasonIfOutsideWindow);
    } finally {
      setBusy(false);
    }
  }

  if (!me) {
    return (
      <div className="flex flex-col gap-4" aria-label="Chargement des horaires">
        <Card className="flex flex-col gap-3">
          <LoadingSkeleton className="h-6 w-52" />
          <LoadingSkeleton className="h-4 w-80 max-w-full" />
        </Card>
      </div>
    );
  }

  if (loading && !savedSnapshot) {
    return (
      <AppShellL02 me={me}>
        <PageHeader
          eyebrow="Mon restaurant"
          title="Horaires d'ouverture"
          description="Définissez quand vos clients peuvent réserver en ligne."
        />
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2" aria-label="Chargement des services">
          <Card className="flex flex-col gap-3">
            <LoadingSkeleton className="h-5 w-48" />
            <LoadingSkeleton className="h-10 w-full" />
            <LoadingSkeleton className="h-10 w-full" />
          </Card>
          <Card className="flex flex-col gap-3">
            <LoadingSkeleton className="h-5 w-56" />
            <LoadingSkeleton className="h-28 w-full" />
          </Card>
        </div>
      </AppShellL02>
    );
  }

  const hasTimezoneInList = FRIENDLY_TIMEZONES.some((tz) => tz.value === timezone);

  return (
    <AppShellL02 me={me}>
      <PageHeader
        eyebrow="Mon restaurant"
        title="Horaires d'ouverture"
        description="Définissez vos jours et horaires d'ouverture pour recevoir vos réservations."
        actions={
          canWrite ? (
            <>
              {hasUnsavedChanges ? (
                <StatusBadge variant="pending">Non enregistré</StatusBadge>
              ) : null}
              <ActionButton variant={hasUnsavedChanges ? "accent" : "primary"} onClick={handleSaveAll} disabled={busy}>
                {busy ? "Enregistrement..." : "Enregistrer"}
              </ActionButton>
            </>
          ) : (
            <NeutralBadge>Lecture seule</NeutralBadge>
          )
        }
      />

      {hasUnsavedChanges ? (
        <AlertBanner variant="pending" title="Pensez à enregistrer">
          Cliquez sur <strong>« Enregistrer »</strong> pour valider vos nouveaux horaires.
        </AlertBanner>
      ) : null}

      {feedback?.type === "danger" ? (
        <AlertBanner variant="danger">{feedback.message}</AlertBanner>
      ) : null}

      {/* 1. Démarrage rapide en 1 clic */}
      {canWrite ? (
        <Card className="border-[var(--ros-brand-accent)]/35 bg-gradient-to-br from-[#FFFDF7] to-[#FFFFFF]">
          <div className="flex flex-col gap-3">
            <div>
              <p className="text-[11px] font-bold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                Gain de temps
              </p>
              <h2 className="mt-0.5 text-base font-semibold text-[var(--ros-ink)]">
                Remplir toute la semaine en 1 clic
              </h2>
              <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                Choisissez le modèle le plus proche de votre établissement, puis ajustez librement
                si besoin.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <ActionButton variant="secondary" onClick={() => applyQuickPreset("midi-soir")}>
                Midi &amp; Soir (Mar–Dim · 12h–15h / 19h–23h)
              </ActionButton>
              <ActionButton variant="secondary" onClick={() => applyQuickPreset("continu")}>
                Service continu 7j/7 (11h–23h)
              </ActionButton>
              <ActionButton variant="secondary" onClick={() => applyQuickPreset("soiree")}>
                Soirée / Maquis 7j/7 (18h–01h)
              </ActionButton>
            </div>
          </div>
        </Card>
      ) : null}

      {/* 2. Services de la semaine */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Vos horaires de la semaine ({services.length})
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
              Les services qui ferment après minuit (ex. 19:00 → 01:00) sont gérés automatiquement.
            </p>
          </div>
          {canWrite && services.length > 0 ? (
            <ActionButton
              variant="secondary"
              className="min-h-[34px] px-3 py-1 text-xs"
              onClick={() => setServices([])}
            >
              Tout effacer
            </ActionButton>
          ) : null}
        </div>

        {canWrite ? (
          <form onSubmit={handleAddServiceDraft} className="mt-4 flex flex-col gap-3 rounded-[var(--ros-radius-panel)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-xs font-semibold text-[var(--ros-ink)]">
                Jours concernés
              </span>
              <div className="flex flex-wrap gap-1.5">
                <button
                  type="button"
                  onClick={() => setSelectedDays([...WEEKDAY_ORDER])}
                  className="rounded-full border border-[var(--ros-border)] bg-[var(--ros-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ros-ink)] hover:border-[var(--ros-brand-primary)]"
                >
                  7j/7
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedDays([2, 3, 4, 5, 6, 0])}
                  className="rounded-full border border-[var(--ros-border)] bg-[var(--ros-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ros-ink)] hover:border-[var(--ros-brand-primary)]"
                >
                  Mar–Dim
                </button>
                <button
                  type="button"
                  onClick={() => setSelectedDays([5, 6, 0])}
                  className="rounded-full border border-[var(--ros-border)] bg-[var(--ros-surface)] px-2.5 py-1 text-[11px] font-semibold text-[var(--ros-ink)] hover:border-[var(--ros-brand-primary)]"
                >
                  Week-end
                </button>
              </div>
            </div>

            <div className="flex flex-wrap gap-1.5">
              {WEEKDAY_ORDER.map((day) => {
                const active = selectedDays.includes(day);
                return (
                  <button
                    key={day}
                    type="button"
                    aria-pressed={active}
                    onClick={() => toggleDaySelection(day)}
                    className={`min-h-[36px] rounded-[var(--ros-radius-control)] border px-3 py-1.5 text-xs font-semibold transition-colors ${
                      active
                        ? "border-[var(--ros-action-primary-bg)] bg-[var(--ros-action-primary-bg)] text-[var(--ros-action-primary-text)]"
                        : "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-text-muted)] hover:border-[var(--ros-brand-primary)] hover:text-[var(--ros-ink)]"
                    }`}
                  >
                    {WEEKDAY_SHORT[day]}
                  </button>
                );
              })}
            </div>

            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[1.3fr_1fr_1fr_1fr_auto] lg:items-end">
              <FieldInput
                id="svc-name"
                label="Service"
                required
                value={newServiceName}
                onChange={(e) => setNewServiceName(e.target.value)}
                placeholder="Déjeuner, Dîner, Continu..."
              />

              <FieldInput
                id="svc-start"
                label="Ouverture"
                type="time"
                required
                value={newStart}
                onChange={(e) => setNewStart(e.target.value)}
              />

              <FieldInput
                id="svc-end"
                label="Fermeture"
                type="time"
                required
                value={newEnd}
                onChange={(e) => setNewEnd(e.target.value)}
              />

              <FieldSelect
                id="svc-duration"
                label="Durée d'un repas"
                value={newDuration}
                onChange={(e) =>
                  setNewDuration(Number(e.target.value) as 60 | 90 | 120 | 150 | 180)
                }
              >
                {ALLOWED_DURATIONS.map((d) => (
                  <option key={d} value={d}>
                    {d === 60
                      ? "1 h"
                      : d === 90
                        ? "1 h 30"
                        : d === 120
                          ? "2 h"
                          : d === 150
                            ? "2 h 30"
                            : "3 h"}
                  </option>
                ))}
              </FieldSelect>

              <ActionButton type="submit" variant="primary">
                + Ajouter ({selectedDays.length} j)
              </ActionButton>
            </div>
          </form>
        ) : null}

        <DataTable ariaLabel="Tableau des horaires hebdomadaires" minWidthClass="min-w-[540px]">
          <thead>
            <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
              <th className="py-2.5 pr-4">Jour</th>
              <th className="py-2.5 pr-4">Service</th>
              <th className="py-2.5 pr-4">Horaires</th>
              <th className="py-2.5 pr-4">Durée repas</th>
              <th className="py-2.5 pr-4">Statut</th>
              <th className="py-2.5 text-right">Action</th>
            </tr>
          </thead>
          <tbody>
            {services.length === 0 ? (
              <tr>
                <td colSpan={6} className="py-5 text-center text-xs text-[var(--ros-text-muted)]">
                  Aucun horaire configuré. Utilisez un modèle 1-clic ci-dessus pour démarrer en 5
                  secondes.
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
                      {overnight ? <NeutralBadge>Après minuit</NeutralBadge> : null}
                    </td>
                    <td className="py-3 pr-4 text-[var(--ros-text-muted)]">
                      {svc.durationMinutes === 60
                        ? "1 h"
                        : svc.durationMinutes === 90
                          ? "1 h 30"
                          : svc.durationMinutes === 120
                            ? "2 h"
                            : svc.durationMinutes === 150
                              ? "2 h 30"
                              : "3 h"}
                    </td>
                    <td className="py-3 pr-4">
                      <StatusBadge variant={svc.isActive ? "success" : "pending"}>
                        {svc.isActive ? "Ouvert" : "En pause"}
                      </StatusBadge>
                    </td>
                    <td className="py-3 text-right">
                      {canWrite ? (
                        <div className="inline-flex gap-2">
                          <ActionButton
                            variant="secondary"
                            className="min-h-[34px] px-3 py-1 text-xs"
                            onClick={() =>
                              setServices((prev) =>
                                prev.map((item, i) =>
                                  i === idx ? { ...item, isActive: !item.isActive } : item,
                                ),
                              )
                            }
                          >
                            {svc.isActive ? "Pause" : "Activer"}
                          </ActionButton>
                          <ActionButton
                            variant="danger"
                            className="min-h-[34px] px-3 py-1 text-xs"
                            onClick={() => setServices((prev) => prev.filter((_, i) => i !== idx))}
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
        </DataTable>
      </Card>

      {/* 3. Règles de réservation simples */}
      <Card>
        <h2 className="text-base font-semibold text-[var(--ros-ink)]">
          Règles de réservation
        </h2>
        <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
          Choisissez comment les réservations en ligne sont confirmées et annulées.
        </p>

        <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-3">
          <FieldSelect
            id="policy-confirmation-mode"
            label="Validation des réservations"
            value={confirmationMode}
            disabled={!canWrite}
            onChange={(e) => setConfirmationMode(e.target.value as "auto" | "manual")}
          >
            <option value="auto">Automatique (confirmé tout de suite)</option>
            <option value="manual">Manuelle (vous validez chaque demande)</option>
          </FieldSelect>

          {confirmationMode === "manual" ? (
            <FieldSelect
              id="policy-pending-ttl"
              label="Temps pour répondre à une demande"
              value={String(pendingTtlMinutes)}
              disabled={!canWrite}
              onChange={(e) =>
                setPendingTtlMinutes(Number(e.target.value) as 15 | 30 | 60 | 120)
              }
            >
              <option value="15">15 minutes</option>
              <option value="30">30 minutes</option>
              <option value="60">1 heure</option>
              <option value="120">2 heures</option>
            </FieldSelect>
          ) : null}

          <FieldSelect
            id="policy-self-cancel-cutoff"
            label="Annulation par le client"
            value={String(selfCancelCutoffHours)}
            disabled={!canWrite}
            onChange={(e) =>
              setSelfCancelCutoffHours(Number(e.target.value) as 0 | 2 | 6 | 24)
            }
          >
            <option value="0">Jusqu&apos;à l&apos;heure du repas</option>
            <option value="2">Jusqu&apos;à 2 h avant</option>
            <option value="6">Jusqu&apos;à 6 h avant</option>
            <option value="24">Jusqu&apos;à 24 h avant</option>
          </FieldSelect>

          <FieldSelect
            id="restaurant-timezone"
            label="Fuseau horaire"
            value={timezone}
            disabled={!canWrite}
            onChange={(e) => setTimezone(e.target.value)}
          >
            {FRIENDLY_TIMEZONES.map((tz) => (
              <option key={tz.value} value={tz.value}>
                {tz.label}
              </option>
            ))}
            {!hasTimezoneInList ? <option value={timezone}>{timezone}</option> : null}
          </FieldSelect>
        </div>
      </Card>

      {/* 4. Fermetures exceptionnelles & jours fériés (repliable si vide) */}
      <Card>
        <details open={exceptions.length > 0}>
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                Jours de fermeture &amp; horaires spéciaux ({exceptions.length})
              </h2>
              <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                Jours fériés, congés ou privatisations.
              </p>
            </div>
            <NeutralBadge>Optionnel</NeutralBadge>
          </summary>

          <div className="mt-4">
            {canWrite ? (
              <form
                onSubmit={handleAddExceptionDraft}
                className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5 lg:items-end"
              >
                <FieldInput
                  id="ex-date"
                  label="Date"
                  type="date"
                  required
                  value={exDate}
                  onChange={(e) => setExDate(e.target.value)}
                />

                <FieldSelect
                  id="ex-mode"
                  label="Situation"
                  value={exClosed ? "closed" : "override"}
                  onChange={(e) => setExClosed(e.target.value === "closed")}
                >
                  <option value="closed">Fermé toute la journée</option>
                  <option value="override">Horaires spéciaux</option>
                </FieldSelect>

                {!exClosed ? (
                  <>
                    <FieldInput
                      id="ex-start"
                      label="Ouverture"
                      type="time"
                      required
                      value={exStart}
                      onChange={(e) => setExStart(e.target.value)}
                    />
                    <FieldInput
                      id="ex-end"
                      label="Fermeture"
                      type="time"
                      required
                      value={exEnd}
                      onChange={(e) => setExEnd(e.target.value)}
                    />
                  </>
                ) : (
                  <FieldInput
                    id="ex-reason"
                    label="Motif (facultatif)"
                    value={exReason}
                    onChange={(e) => setExReason(e.target.value)}
                    placeholder="Ex. Jour férié, Privatisation"
                  />
                )}

                <ActionButton type="submit" variant="secondary">
                  + Ajouter
                </ActionButton>
              </form>
            ) : null}

            <div className="mt-4 flex flex-col gap-2">
              {exceptions.length === 0 ? (
                <p className="text-xs text-[var(--ros-text-muted)]">
                  Aucune fermeture exceptionnelle enregistrée.
                </p>
              ) : (
                exceptions.map((ex, idx) => (
                  <div
                    key={`${ex.localDate}-${ex.serviceId ?? "all"}-${idx}`}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 py-2.5 text-sm"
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
                        className="min-h-[34px] px-3 py-1 text-xs"
                        onClick={() => setExceptions((prev) => prev.filter((_, i) => i !== idx))}
                      >
                        Supprimer
                      </ActionButton>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </div>
        </details>
      </Card>

      {/* 5. Test rapide des créneaux (repliable) */}
      <Card>
        <details>
          <summary className="flex cursor-pointer list-none items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                Tester les créneaux visibles par vos clients
              </h2>
              <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                Vérifiez les heures proposées pour une date et un nombre de personnes donnés.
              </p>
            </div>
            <NeutralBadge>Aperçu</NeutralBadge>
          </summary>

          <form
            onSubmit={handleSimulateAvailability}
            className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_140px_auto] sm:items-end"
          >
            <FieldInput
              id="sim-date"
              label="Date"
              type="date"
              required
              value={simDate}
              onChange={(e) => setSimDate(e.target.value)}
            />
            <FieldInput
              id="sim-party"
              label="Personnes"
              type="number"
              min={1}
              max={200}
              required
              value={String(simPartySize)}
              onChange={(e) => setSimPartySize(Math.max(1, Number(e.target.value) || 1))}
            />
            <ActionButton type="submit" disabled={busy}>
              Voir les créneaux
            </ActionButton>
          </form>

          {simReason ? (
            <div className="mt-4">
              <AlertBanner variant="pending">
                {simReason === "HORIZON_EXCEEDED"
                  ? "Les réservations sont ouvertes jusqu'à 90 jours à l'avance."
                  : "Aucun créneau disponible sur ce délai (préavis minimal de 30 minutes)."}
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
                      className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-2.5 text-xs"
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
                          {slot.available ? "Disponible" : "Complet"}
                        </StatusBadge>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>
          ) : null}
        </details>
      </Card>

      {feedback ? (
        <FloatingFeedbackToast
          variant={feedback.type}
          message={feedback.message}
          onDismiss={() => setFeedback(null)}
        />
      ) : null}
    </AppShellL02>
  );
}
