"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { ReservationDetailPanel } from "@/components/l06/ReservationDetailPanel";
import {
  formatLocalSlotSpan,
  formatLocalTime,
  reservationStateLabel,
  reservationStateVariant,
} from "@/components/l06/reservation-format";
import { useCalendarReservations } from "@/hooks/useCalendarReservations";
import { useMeSession } from "@/hooks/useMeSession";
import { PHONE_FIELD_HINT_FR, validatePhoneInputFr } from "@/lib/phone-validation";
import { addDaysToLocalDate, localDateTimeToUtc, utcToLocalDateString } from "@ros/domain";
import {
  ActionButton,
  AlertBanner,
  Card,
  EmptyState,
  FieldInput,
  FieldSelect,
  LoadingSkeleton,
  NeutralBadge,
  PageHeader,
  SegmentedTabs,
  StatusBadge,
} from "@ros/ui";
import { useState, type FormEvent } from "react";

/**
 * Écran Lot 6 — `/app/calendrier` (maquette officielle `11_calendrier_restaurant.html`).
 * - Vues Jour (grille horaire x tables + liste responsive) et Semaine (7 jours locaux).
 * - Filtres service, zone et statut.
 * - Détail + historique + transitions/réaffectations via le moteur transactionnel L04.
 * - Zéro `fetch()` direct : toute la récupération/mutation vit dans `useCalendarReservations`.
 */
export default function CalendrierPage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const restaurantId = me?.activeRestaurantId ?? null;
  const {
    date,
    setDate,
    viewMode,
    setViewMode,
    weekStart,
    weekEnd,
    serviceId,
    setServiceId,
    zoneId,
    setZoneId,
    stateFilter,
    setStateFilter,
    listData,
    floorData,
    schedulesData,
    loading,
    busy,
    feedback,
    setFeedback,
    selectedId,
    detail,
    detailLoading,
    loadDetail,
    closeDetail,
    stepDate,
    goToday,
    refresh,
    runTransition,
    runReassign,
    runCreate,
    runUpdate,
    loadAvailability,
    runReschedule,
  } = useCalendarReservations(restaurantId);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [guestName, setGuestName] = useState("");
  const [guestPhone, setGuestPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [phoneSuggestion, setPhoneSuggestion] = useState<string | null>(null);
  const [guestEmail, setGuestEmail] = useState("");
  const [partySize, setPartySize] = useState("2");
  const [createTime, setCreateTime] = useState("19:30");

  // P1-2 : réinitialisation complète de tous les champs après création et à chaque nouvelle ouverture
  function resetCreateForm() {
    setGuestName("");
    setGuestPhone("");
    setPhoneError(null);
    setPhoneSuggestion(null);
    setGuestEmail("");
    setPartySize("2");
    setCreateTime("19:30");
  }

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4" aria-label="Chargement du calendrier">
        <Card className="flex flex-col gap-3">
          <LoadingSkeleton className="h-6 w-56" />
          <LoadingSkeleton className="h-4 w-80 max-w-full" />
        </Card>
      </div>
    );
  }

  const timeZone = listData?.restaurant.timezone ?? "Africa/Abidjan";
  const reservations = listData?.reservations ?? [];
  const zones = floorData?.zones ?? [];
  const tables = floorData?.tables ?? [];
  const activeTables = tables.filter(
    (t) => t.isActive && t.zoneIsActive && (!zoneId || t.zoneId === zoneId),
  );
  const actorPermissions = listData?.actorPermissions ?? [];
  const canCreate = actorPermissions.includes("reservation:create");

  // Liste unique des services configurés pour le sélecteur
  const serviceOptions = Array.from(
    new Map(
      (schedulesData?.services ?? [])
        .filter((s) => s.isActive)
        .map((s) => [s.id, s]),
    ).values(),
  );

  // Créneaux horaires distincts présents sur la journée pour la grille Jour
  const dayTimeBuckets = Array.from(
    new Set(reservations.map((r) => formatLocalTime(r.startsAt, timeZone))),
  ).sort();

  const weekDays = Array.from({ length: 7 }, (_, i) => addDaysToLocalDate(weekStart, i));

  async function handleQuickCreate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setPhoneError(null);
    setPhoneSuggestion(null);

    if (!guestPhone.trim() && !guestEmail.trim()) {
      const msg =
        "Renseignez un numéro de téléphone international (ex. +2250701020304) ou une adresse e-mail.";
      setPhoneError(msg);
      setFeedback({ type: "danger", message: msg });
      return;
    }

    let normalizedPhone: string | undefined;
    if (guestPhone.trim()) {
      const phoneCheck = validatePhoneInputFr(guestPhone);
      if (!phoneCheck.valid) {
        setPhoneError(phoneCheck.message);
        setPhoneSuggestion(phoneCheck.suggestion ?? null);
        setFeedback({ type: "danger", message: phoneCheck.message });
        return;
      }
      normalizedPhone = phoneCheck.normalized;
    }

    const startsAtUtc = localDateTimeToUtc(date, createTime, timeZone);
    const created = await runCreate({
      name: guestName.trim(),
      ...(normalizedPhone ? { phone: normalizedPhone } : {}),
      ...(guestEmail.trim() ? { email: guestEmail.trim() } : {}),
      partySize: Number(partySize) || 2,
      startsAt: startsAtUtc.toISOString(),
      ...(zoneId ? { preferredZoneId: zoneId } : {}),
    });
    if (created) {
      resetCreateForm();
      setShowCreateForm(false);
      await loadDetail(created.id);
    }
  }

  return (
    <AppShellL02 me={me}>
      <PageHeader
        eyebrow="Restaurant OS / Exploitation"
        title="Calendrier des réservations"
        description={`Organisez votre service et ajustez vos tables sans conflit (${timeZone}).`}
        actions={
          <>
            <ActionButton variant="secondary" disabled={loading} onClick={() => void refresh()}>
              Actualiser
            </ActionButton>
            {canCreate ? (
              <ActionButton
                variant="primary"
                onClick={() =>
                  setShowCreateForm((prev) => {
                    const next = !prev;
                    if (next) resetCreateForm();
                    return next;
                  })
                }
              >
                {showCreateForm ? "Masquer le formulaire" : "+ Réservation"}
              </ActionButton>
            ) : null}
          </>
        }
      />

      {meError ? <AlertBanner variant="danger">{meError}</AlertBanner> : null}
      {feedback ? <AlertBanner variant={feedback.type}>{feedback.message}</AlertBanner> : null}

      {/* Création rapide depuis le calendrier (moteur transactionnel L04) */}
      {showCreateForm && canCreate ? (
        <Card>
          <h2 className="text-base font-semibold text-[var(--ros-ink)]">
            Nouvelle réservation ({date} · fuseau {timeZone})
          </h2>
          <form
            onSubmit={handleQuickCreate}
            className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 lg:items-end"
          >
            <FieldInput
              id="cal-guest-name"
              label="Nom du client"
              required
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
              placeholder="Ex. Awa Koné"
            />
            <div className="flex flex-col gap-1">
              <FieldInput
                id="cal-guest-phone"
                label="Téléphone (format international)"
                type="tel"
                value={guestPhone}
                onChange={(e) => {
                  setGuestPhone(e.target.value);
                  if (phoneError) {
                    setPhoneError(null);
                    setPhoneSuggestion(null);
                  }
                }}
                hint={PHONE_FIELD_HINT_FR}
                {...(phoneError ? { error: phoneError } : {})}
                placeholder="+225 07 01 02 03 04"
              />
              {phoneSuggestion ? (
                <button
                  type="button"
                  onClick={() => {
                    setGuestPhone(phoneSuggestion);
                    setPhoneError(null);
                    setPhoneSuggestion(null);
                  }}
                  className="self-start text-xs font-semibold text-[var(--ros-brand-primary)] underline-offset-2 hover:underline"
                >
                  Appliquer {phoneSuggestion}
                </button>
              ) : null}
            </div>
            <FieldInput
              id="cal-guest-email"
              label="E-mail (optionnel)"
              type="email"
              value={guestEmail}
              onChange={(e) => setGuestEmail(e.target.value)}
            />
            <FieldInput
              id="cal-party-size"
              label="Couverts"
              type="number"
              min={1}
              max={200}
              required
              value={partySize}
              onChange={(e) => setPartySize(e.target.value)}
            />
            <FieldInput
              id="cal-time"
              label={`Heure locale (${timeZone})`}
              type="time"
              required
              value={createTime}
              onChange={(e) => setCreateTime(e.target.value)}
            />
            <ActionButton type="submit" disabled={busy}>
              Enregistrer
            </ActionButton>
          </form>
        </Card>
      ) : null}

      {/* Navigation temporelle, bascule Jour/Semaine et filtres */}
      <Card className="flex flex-col gap-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-2">
            <ActionButton variant="secondary" onClick={() => stepDate(-1)}>
              ← Précédent
            </ActionButton>
            <ActionButton variant="secondary" onClick={goToday}>
              Aujourd&apos;hui
            </ActionButton>
            <ActionButton variant="secondary" onClick={() => stepDate(1)}>
              Suivant →
            </ActionButton>
            <NeutralBadge>
              {viewMode === "day" ? date : `${weekStart} → ${weekEnd}`}
            </NeutralBadge>
          </div>

          <SegmentedTabs
            ariaLabel="Vue du calendrier"
            value={viewMode}
            onChange={setViewMode}
            options={[
              { value: "day", label: "Jour" },
              { value: "week", label: "Semaine" },
            ]}
          />
        </div>

        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <FieldInput
            id="cal-date-input"
            label="Date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
          />
          <FieldSelect
            id="cal-service-filter"
            label="Service"
            value={serviceId}
            onChange={(e) => setServiceId(e.target.value)}
          >
            <option value="">Tous les services</option>
            {serviceOptions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.serviceName} ({s.localStart}→{s.localEnd}
                {s.crossesMidnight ? " +1j" : ""})
              </option>
            ))}
          </FieldSelect>
          <FieldSelect
            id="cal-zone-filter"
            label="Zone"
            value={zoneId}
            onChange={(e) => setZoneId(e.target.value)}
          >
            <option value="">Toutes les zones</option>
            {zones.map((z) => (
              <option key={z.id} value={z.id}>
                {z.name}
              </option>
            ))}
          </FieldSelect>
          <FieldSelect
            id="cal-state-filter"
            label="Statut"
            value={stateFilter}
            onChange={(e) => setStateFilter(e.target.value)}
          >
            <option value="all">Tous statuts</option>
            <option value="active">Actives (en attente → placées)</option>
            <option value="pending">En attente</option>
            <option value="confirmed">Confirmées</option>
            <option value="checked_in">Arrivées</option>
            <option value="seated">Placées</option>
            <option value="completed">Clôturées</option>
            <option value="canceled">Annulées</option>
            <option value="rejected">Refusées</option>
            <option value="expired">Expirées</option>
            <option value="no_show">No-show</option>
          </FieldSelect>
        </div>

        {serviceId || zoneId || stateFilter !== "all" ? (
          <div>
            <ActionButton
              variant="secondary"
              onClick={() => {
                setServiceId("");
                setZoneId("");
                setStateFilter("all");
                if (typeof window !== "undefined" && window.location.search) {
                  window.history.replaceState(null, "", window.location.pathname);
                }
              }}
            >
              Réinitialiser les filtres
            </ActionButton>
          </div>
        ) : null}
      </Card>

      {/* Corps du calendrier + Panneau de détail latéral */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.65fr)_minmax(310px,1fr)]">
        <Card className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              {viewMode === "day"
                ? `Planning du ${date} (${reservations.length} réservation(s))`
                : `Semaine du ${weekStart} au ${weekEnd} (${reservations.length} réservation(s))`}
            </h2>
            {loading ? <NeutralBadge>Synchronisation...</NeutralBadge> : null}
          </div>

          {loading && !listData ? (
            <div className="mt-4 flex flex-col gap-3" aria-label="Chargement du planning">
              <LoadingSkeleton className="h-10 w-full" />
              <LoadingSkeleton className="h-14 w-full" />
              <LoadingSkeleton className="h-14 w-full" />
              <LoadingSkeleton className="h-14 w-full" />
            </div>
          ) : reservations.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                title="Aucune réservation sur cette fenêtre"
                description="Ajustez les filtres de date, service, zone ou statut, ou enregistrez une nouvelle réservation."
              />
            </div>
          ) : viewMode === "day" ? (
            <div className="mt-4 flex flex-col gap-4">
              {/* Grille Horaire x Tables (fidèle à la maquette 11) si tables présentes */}
              {activeTables.length > 0 && dayTimeBuckets.length > 0 ? (
                <div
                  role="region"
                  tabIndex={0}
                  aria-label="Grille horaire des tables du jour"
                  className="overflow-x-auto"
                >
                  <table className="w-full min-w-[540px] border-collapse text-left text-xs">
                    <thead>
                      <tr className="border-b border-[var(--ros-border)] text-[var(--ros-text-muted)]">
                        <th scope="col" className="w-20 py-2 pr-2 font-semibold">
                          Horaire
                        </th>
                        {activeTables.slice(0, 6).map((t) => (
                          <th key={t.id} scope="col" className="px-2 py-2 font-semibold">
                            {t.label} · {t.maxCapacity}p
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {dayTimeBuckets.map((slotLabel) => (
                        <tr key={slotLabel} className="border-b border-[var(--ros-border)]">
                          <td className="py-2 pr-2 align-top font-semibold text-[var(--ros-text-muted)]">
                            {slotLabel}
                          </td>
                          {activeTables.slice(0, 6).map((t) => {
                            const matching = reservations.filter(
                              (r) =>
                                formatLocalTime(r.startsAt, timeZone) === slotLabel &&
                                r.tableIds.includes(t.id),
                            );
                            return (
                              <td key={t.id} className="p-1 align-top">
                                {matching.length === 0 ? (
                                  <div className="min-h-[52px] rounded-[var(--ros-radius-icon)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-2 text-[var(--ros-text-muted)]">
                                    —
                                  </div>
                                ) : (
                                  <div className="flex flex-col gap-1">
                                    {matching.map((r) => {
                                      const variant = reservationStateVariant(r.state);
                                      const isSelected = selectedId === r.id;
                                      const boxClass =
                                        variant === "success"
                                          ? "border-[var(--ros-success-border)] bg-[var(--ros-success-bg)] text-[var(--ros-success)]"
                                          : variant === "pending"
                                            ? "border-[var(--ros-pending-border)] bg-[var(--ros-pending-bg)] text-[var(--ros-pending)]"
                                            : "border-[var(--ros-danger-border)] bg-[var(--ros-danger-bg)] text-[var(--ros-danger)]";
                                      return (
                                        <button
                                          key={r.id}
                                          type="button"
                                          onClick={() => void loadDetail(r.id)}
                                          className={`w-full rounded-[var(--ros-radius-icon)] border p-2 text-left transition-all ${boxClass} ${
                                            isSelected
                                              ? "ring-2 ring-[var(--ros-brand-primary)]"
                                              : ""
                                          }`}
                                        >
                                          <div className="truncate font-semibold">
                                            {r.customer.name} ({r.partySize}p)
                                          </div>
                                          <div className="text-[10px]">
                                            {reservationStateLabel(r.state)}
                                          </div>
                                        </button>
                                      );
                                    })}
                                  </div>
                                )}
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              ) : null}

              {/* Liste chronologique complète (inclut aussi les annulées sans table & tables > 6) */}
              <div className="flex flex-col gap-2">
                <h3 className="text-xs font-semibold tracking-wide text-[var(--ros-text-muted)] uppercase">
                  Chronologie complète du jour
                </h3>
                {reservations.map((r) => {
                  const isSelected = selectedId === r.id;
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => void loadDetail(r.id)}
                      className={`flex flex-wrap items-center justify-between gap-2 rounded-[var(--ros-radius-control)] border px-3 py-2.5 text-left text-xs transition-colors ${
                        isSelected
                          ? "border-[var(--ros-neutral-active-border)] bg-[var(--ros-neutral-badge-bg)]"
                          : "border-[var(--ros-border)] bg-[var(--ros-surface)] hover:bg-[var(--ros-bg)]"
                      }`}
                    >
                      <div className="min-w-0">
                        <span className="font-semibold text-[var(--ros-ink)]">
                          {formatLocalSlotSpan(r.startsAt, r.endsAt, timeZone)}
                        </span>{" "}
                        · <span className="font-semibold text-[var(--ros-ink)]">{r.customer.name}</span>{" "}
                        <span className="text-[var(--ros-text-muted)]">
                          ({r.partySize}p · {r.serviceName} ·{" "}
                          {r.tableLabels.length > 0 ? r.tableLabels.join(" + ") : "Libérée"})
                        </span>
                      </div>
                      <StatusBadge variant={reservationStateVariant(r.state)}>
                        {reservationStateLabel(r.state)}
                      </StatusBadge>
                    </button>
                  );
                })}
              </div>
            </div>
          ) : (
            /* Vue Semaine (7 jours locaux) */
            <div className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2">
              {weekDays.map((dayStr) => {
                const dayItems = reservations.filter(
                  (r) => utcToLocalDateString(new Date(r.startsAt), timeZone) === dayStr,
                );
                const totalCovers = dayItems
                  .filter(
                    (r) =>
                      r.state !== "canceled" &&
                      r.state !== "rejected" &&
                      r.state !== "expired" &&
                      r.state !== "no_show",
                  )
                  .reduce((sum, r) => sum + r.partySize, 0);
                return (
                  <div
                    key={dayStr}
                    className="flex flex-col gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <button
                        type="button"
                        onClick={() => {
                          setDate(dayStr);
                          setViewMode("day");
                        }}
                        className="text-xs font-semibold text-[var(--ros-ink)] hover:text-[var(--ros-brand-primary)] hover:underline"
                      >
                        {dayStr}
                      </button>
                      <NeutralBadge>
                        {dayItems.length} rés. · {totalCovers} couv.
                      </NeutralBadge>
                    </div>
                    {dayItems.length === 0 ? (
                      <p className="text-[11px] text-[var(--ros-text-muted)]">Aucune réservation.</p>
                    ) : (
                      <div className="flex flex-col gap-1.5">
                        {dayItems.map((r) => (
                          <button
                            key={r.id}
                            type="button"
                            onClick={() => void loadDetail(r.id)}
                            className={`flex items-center justify-between gap-2 rounded-[var(--ros-radius-icon)] border px-2.5 py-2 text-left text-xs ${
                              selectedId === r.id
                                ? "border-[var(--ros-neutral-active-border)] bg-[var(--ros-neutral-badge-bg)]"
                                : "border-[var(--ros-border)] bg-[var(--ros-surface)]"
                            }`}
                          >
                            <span className="truncate font-medium text-[var(--ros-ink)]">
                              {formatLocalTime(r.startsAt, timeZone)} · {r.customer.name} (
                              {r.partySize}p)
                            </span>
                            <StatusBadge variant={reservationStateVariant(r.state)}>
                              {reservationStateLabel(r.state)}
                            </StatusBadge>
                          </button>
                        ))}
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
        </Card>

        {/* Panneau latéral de détail & actions L04 */}
        <div className="min-w-0">
          <ReservationDetailPanel
            key={detail?.reservation.id ?? "empty"}
            detail={detail}
            loading={detailLoading}
            busy={busy}
            timeZone={timeZone}
            actorPermissions={actorPermissions}
            zones={zones}
            tables={tables}
            onClose={selectedId ? closeDetail : undefined}
            onTransition={runTransition}
            onReassign={runReassign}
            onUpdate={runUpdate}
            onLoadAvailability={loadAvailability}
            onReschedule={runReschedule}
          />
        </div>
      </div>

      <FloatingFeedbackToast
        variant={feedback?.type ?? "success"}
        message={feedback?.message ?? meError}
        onDismiss={() => setFeedback(null)}
      />
    </AppShellL02>
  );
}
