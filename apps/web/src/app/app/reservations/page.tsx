"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { ConfirmCancelDialog } from "@/components/ConfirmCancelDialog";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { StaffReservationDepositCard } from "@/components/StaffReservationDepositCard";
import { ReservationDetailPanel } from "@/components/l06/ReservationDetailPanel";
import {
  formatLocalDateShort,
  formatLocalSlotSpan,
  reservationStateLabel,
  reservationStateVariant,
} from "@/components/l06/reservation-format";
import { useMeSession } from "@/hooks/useMeSession";
import { useReservationsManager } from "@/hooks/useReservationsManager";
import { PHONE_FIELD_HINT_FR, validatePhoneInputFr } from "@/lib/phone-validation";
import type { OperationalReservationItem } from "@ros/contracts";
import { localDateTimeToUtc, utcToLocalDateString } from "@ros/domain";
import {
  ActionButton,
  AlertBanner,
  Card,
  DataTable,
  EmptyState,
  FieldInput,
  FieldSelect,
  LoadingSkeleton,
  NeutralBadge,
  PageHeader,
  StatusBadge,
} from "@ros/ui";
import { useEffect, useMemo, useState, type FormEvent } from "react";

/**
 * Écran Lot 6 — `/app/reservations` (évolution opérationnelle complète de la console L04).
 * - Recherche multi-critères & filtres date / service / zone / statut.
 * - Liste opérationnelle + panneau Détail & Historique d'événements + Transitions + Réaffectation table/zone.
 * - Toutes les mutations passent exclusivement par le moteur transactionnel L04 (`expectedVersion`, RLS, GiST).
 * - Zéro `fetch()` direct : toute la logique réseau vit dans `useMeSession` et `useReservationsManager`.
 */
export default function ReservationsPage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const restaurantId = me?.activeRestaurantId ?? null;

  const [urlFilters] = useState<{
    state?: string | undefined;
    date?: string | undefined;
    reservationId?: string | undefined;
    search?: string | undefined;
  }>(() => {
    if (typeof window === "undefined") return {};
    const sp = new URLSearchParams(window.location.search);
    return {
      state: sp.get("state") || undefined,
      date: sp.get("date") || undefined,
      reservationId: sp.get("reservationId") || undefined,
      search: sp.get("search") || undefined,
    };
  });

  const {
    data,
    floorData,
    schedulesData,
    loading,
    busy,
    loadError,
    feedback,
    setFeedback,
    lastPrivateLinkNotice,
    dateFilter,
    setDateFilter,
    serviceFilter,
    setServiceFilter,
    zoneFilter,
    setZoneFilter,
    stateFilter,
    setStateFilter,
    searchQuery,
    setSearchQuery,
    selectedId,
    detail,
    detailLoading,
    loadDetail,
    closeDetail,
    refresh,
    handleCreate,
    handleTransition,
    handleReassign,
    handleUpdate,
    loadAvailability,
    handleReschedule,
  } = useReservationsManager(restaurantId, urlFilters);

  // Formulaire de création staff — champs vides avec exemples en placeholder (FIX-05)
  const [guestName, setGuestName] = useState("");
  const [guestPhone, setGuestPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [phoneSuggestion, setPhoneSuggestion] = useState<string | null>(null);
  const [guestEmail, setGuestEmail] = useState("");
  const [partySize, setPartySize] = useState("2");
  const [dateInput, setDateInput] = useState(() =>
    utcToLocalDateString(new Date(Date.now() + 2 * 24 * 60 * 60 * 1000), "Africa/Abidjan"),
  );
  const [timeInput, setTimeInput] = useState("19:00");
  // P2-1 : confirmation explicite avant toute annulation manuelle depuis la liste
  const [cancelCandidate, setCancelCandidate] = useState<OperationalReservationItem | null>(null);

  // Pré-sélectionne automatiquement la première réservation si aucune sélection après chargement
  useEffect(() => {
    if (!selectedId && data && data.reservations.length > 0 && urlFilters.reservationId) {
      void loadDetail(urlFilters.reservationId);
    }
  }, [selectedId, data, urlFilters.reservationId, loadDetail]);

  const serviceOptions = useMemo(
    () =>
      Array.from(
        new Map(
          (schedulesData?.services ?? [])
            .filter((s) => s.isActive)
            .map((s) => [s.id, s]),
        ).values(),
      ),
    [schedulesData],
  );

  async function onSubmitCreate(event: FormEvent<HTMLFormElement>) {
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

    const restaurantTz = data?.restaurant.timezone ?? "Africa/Abidjan";
    const startsAt = localDateTimeToUtc(dateInput, timeInput, restaurantTz).toISOString();
    const created = await handleCreate({
      name: guestName.trim(),
      ...(normalizedPhone ? { phone: normalizedPhone } : {}),
      ...(guestEmail.trim() ? { email: guestEmail.trim() } : {}),
      partySize: Number(partySize) || 2,
      startsAt,
    });
    if (created) {
      setGuestName("");
      setGuestPhone("");
      setPhoneError(null);
      setPhoneSuggestion(null);
      setGuestEmail("");
      setPartySize("2");
      await loadDetail(created.id);
    }
  }

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4" aria-label="Chargement des réservations">
        <Card className="flex flex-col gap-3">
          <LoadingSkeleton className="h-6 w-48" />
          <LoadingSkeleton className="h-4 w-80 max-w-full" />
        </Card>
      </div>
    );
  }

  const timeZone = data?.restaurant.timezone ?? "Africa/Abidjan";
  const zones = floorData?.zones ?? [];
  const tables = floorData?.tables ?? [];
  const actorPermissions = data?.actorPermissions ?? [];
  const hasPerm = (code: string) => actorPermissions.includes(code);

  return (
    <AppShellL02 me={me}>
      <PageHeader
        eyebrow="DJI' / Exploitation"
        title="Réservations"
        description={`Suivi opérationnel, filtres, détail, historique et réaffectations (${timeZone}).`}
        actions={
          <>
            {data ? (
              <>
                <NeutralBadge>
                  Confirmation :{" "}
                  {data.restaurant.confirmationMode === "auto"
                    ? "Automatique"
                    : `Manuelle (${data.restaurant.pendingTtlMinutes} min)`}
                </NeutralBadge>
                <NeutralBadge>
                  Quota :{" "}
                  {data.quota.maxPerCycle === null
                    ? "Illimité (sans plafond mensuel)"
                    : `${data.quota.usedUnits} / ${data.quota.maxPerCycle}`}
                </NeutralBadge>
              </>
            ) : null}
            <ActionButton variant="secondary" disabled={loading} onClick={() => void refresh()}>
              {loading ? "Actualisation..." : "Actualiser"}
            </ActionButton>
          </>
        }
      />

      {meError ? <AlertBanner variant="danger">{meError}</AlertBanner> : null}
      {loadError ? (
        <AlertBanner
          variant="danger"
          title={
            data
              ? "Actualisation des réservations échouée"
              : "Impossible de charger les réservations"
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              {loadError}
              {data ? " La liste affichée ci-dessous correspond au dernier chargement réussi." : ""}
            </span>
            <ActionButton variant="secondary" disabled={loading} onClick={() => void refresh()}>
              {loading ? "Nouvelle tentative..." : "Réessayer"}
            </ActionButton>
          </div>
        </AlertBanner>
      ) : null}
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

      {/* Création staff */}
      {data && hasPerm("reservation:create") ? (
        <Card>
          <h2 className="text-base font-semibold text-[var(--ros-ink)]">
            + Nouvelle réservation
          </h2>
          <form
            onSubmit={onSubmitCreate}
            className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 lg:items-end"
          >
            <FieldInput
              id="res-name"
              label="Client"
              required
              value={guestName}
              onChange={(e) => setGuestName(e.target.value)}
              placeholder="Ex. Awa Koné"
            />
            <div className="flex flex-col gap-1">
              <FieldInput
                id="res-phone"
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
              id="res-email"
              label="E-mail (optionnel)"
              type="email"
              value={guestEmail}
              onChange={(e) => setGuestEmail(e.target.value)}
              placeholder="client@exemple.ci"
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
              label={`Date (${timeZone})`}
              type="date"
              required
              value={dateInput}
              onChange={(e) => setDateInput(e.target.value)}
            />
            <FieldInput
              id="res-time"
              label={`Heure locale (${timeZone})`}
              type="time"
              required
              value={timeInput}
              onChange={(e) => setTimeInput(e.target.value)}
            />
            <div className="sm:col-span-2 lg:col-span-3">
              <ActionButton type="submit" disabled={busy}>
                Enregistrer la réservation
              </ActionButton>
            </div>
          </form>
        </Card>
      ) : null}

      {loading && !data ? (
        <div className="flex flex-col gap-4" aria-label="Chargement de la liste des réservations">
          <Card className="flex flex-col gap-3">
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
              {[0, 1, 2, 3, 4].map((idx) => (
                <LoadingSkeleton key={idx} className="h-10 w-full" />
              ))}
            </div>
          </Card>
          <Card className="flex flex-col gap-3">
            <LoadingSkeleton className="h-5 w-52" />
            <LoadingSkeleton className="h-12 w-full" />
            <LoadingSkeleton className="h-12 w-full" />
            <LoadingSkeleton className="h-12 w-full" />
          </Card>
        </div>
      ) : null}

      {!loading && !data && loadError ? (
        <Card>
          <EmptyState
            title="Chargement des réservations temporairement indisponible"
            description="Le serveur n'a pas pu répondre à la requête. Cliquez ci-dessous pour relancer le chargement."
            action={
              <ActionButton variant="primary" onClick={() => void refresh()}>
                Réessayer
              </ActionButton>
            }
          />
        </Card>
      ) : null}

      {/* Barre de recherche et filtres opérationnels L06 */}
      {data ? (
        <Card>
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5">
            <FieldInput
              id="filter-search"
              label="Recherche"
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              placeholder="Réf. ROS-, nom, tél..."
            />
            <FieldInput
              id="filter-date"
              label="Date locale"
              type="date"
              value={dateFilter}
              onChange={(e) => setDateFilter(e.target.value)}
            />
            <FieldSelect
              id="filter-service"
              label="Service"
              value={serviceFilter}
              onChange={(e) => setServiceFilter(e.target.value)}
            >
              <option value="">Tous services</option>
              {serviceOptions.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.serviceName} ({s.localStart}→{s.localEnd})
                </option>
              ))}
            </FieldSelect>
            <FieldSelect
              id="filter-zone"
              label="Zone"
              value={zoneFilter}
              onChange={(e) => setZoneFilter(e.target.value)}
            >
              <option value="">Toutes zones</option>
              {zones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.name}
                </option>
              ))}
            </FieldSelect>
            <FieldSelect
              id="filter-state"
              label="Statut"
              value={stateFilter}
              onChange={(e) => setStateFilter(e.target.value)}
            >
              <option value="all">Tous statuts</option>
              <option value="active">Actives</option>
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
          {dateFilter || serviceFilter || zoneFilter || stateFilter !== "all" || searchQuery ? (
            <div className="mt-3">
              <ActionButton
                variant="secondary"
                onClick={() => {
                  setDateFilter("");
                  setServiceFilter("");
                  setZoneFilter("");
                  setStateFilter("all");
                  setSearchQuery("");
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
      ) : null}

      {/* Liste des réservations + Panneau Détail & Historique */}
      {data ? (
        <div className="flex flex-col gap-4">
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                Réservations enregistrées ({data.reservations.length})
              </h2>
              {loading ? <NeutralBadge>Synchronisation...</NeutralBadge> : null}
            </div>

            {data.reservations.length === 0 ? (
              <div className="mt-4">
                <EmptyState
                  title="Aucune réservation trouvée"
                  description="Aucune réservation ne correspond aux filtres sélectionnés."
                />
              </div>
            ) : (
              <>
                {/* Vue cartes mobile (< 640px) — FIX-09 */}
                <div className="mt-4 flex flex-col gap-3 sm:hidden" aria-label="Liste des réservations">
                  {data.reservations.map((r) => {
                    const isSelected = selectedId === r.id;
                    return (
                      <article
                        key={r.id}
                        data-reservation-card={r.id}
                        className={`rounded-[var(--ros-radius-control)] border p-3.5 text-xs transition-colors ${
                          isSelected
                            ? "border-[var(--ros-brand-primary)] bg-[var(--ros-neutral-badge-bg)]"
                            : "border-[var(--ros-border)] bg-[var(--ros-bg)]"
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <button
                              type="button"
                              onClick={() => void loadDetail(r.id)}
                              className="text-left font-mono text-xs font-semibold text-[var(--ros-brand-primary)] hover:underline"
                            >
                              {r.publicReference}
                            </button>
                            <p className="mt-0.5 truncate text-sm font-semibold text-[var(--ros-ink)]">
                              {r.customer.name}
                            </p>
                          </div>
                          <StatusBadge variant={reservationStateVariant(r.state)}>
                            {reservationStateLabel(r.state)}
                          </StatusBadge>
                        </div>

                        <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[var(--ros-text-muted)]">
                          <span>
                            {formatLocalDateShort(r.startsAt, timeZone)} ·{" "}
                            {formatLocalSlotSpan(r.startsAt, r.endsAt, timeZone)}
                          </span>
                          <span>{r.partySize} couverts</span>
                          <span>
                            Tables : {r.tableLabels.length > 0 ? r.tableLabels.join(" + ") : "Libérée"}
                          </span>
                        </div>

                        <div className="mt-3 flex flex-wrap gap-2">
                          <ActionButton
                            variant="secondary"
                            disabled={busy}
                            aria-label={`Détail ${r.publicReference}`}
                            onClick={() => void loadDetail(r.id)}
                          >
                            Détail
                          </ActionButton>
                          {r.state === "pending" && hasPerm("reservation:confirm") ? (
                            <ActionButton
                              variant="primary"
                              disabled={busy}
                              onClick={() => void handleTransition(r, "confirm")}
                            >
                              Confirmer
                            </ActionButton>
                          ) : null}
                          {r.state === "confirmed" && hasPerm("reservation:checkin") ? (
                            <ActionButton
                              variant="secondary"
                              disabled={busy}
                              onClick={() => void handleTransition(r, "check-in")}
                            >
                              Arrivée
                            </ActionButton>
                          ) : null}
                          {r.state === "checked_in" && hasPerm("reservation:seat") ? (
                            <ActionButton
                              variant="primary"
                              disabled={busy}
                              onClick={() => void handleTransition(r, "seat")}
                            >
                              Placer
                            </ActionButton>
                          ) : null}
                          {r.state === "seated" && hasPerm("reservation:complete") ? (
                            <ActionButton
                              variant="secondary"
                              disabled={busy}
                              onClick={() => void handleTransition(r, "complete")}
                            >
                              Clôturer
                            </ActionButton>
                          ) : null}
                        </div>
                      </article>
                    );
                  })}
                </div>

                {/* Vue tableau desktop/tablette (>= 640px) — clic ligne + clavier cohérent (FIX-05) */}
                <div className="hidden sm:block">
                  <DataTable
                    ariaLabel="Tableau opérationnel des réservations"
                    minWidthClass="min-w-[740px]"
                  >
                    <thead>
                      <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                        <th scope="col" className="py-2.5 pr-4">
                          Référence
                        </th>
                        <th scope="col" className="py-2.5 pr-4">
                          Client
                        </th>
                        <th scope="col" className="py-2.5 pr-4">
                          Créneau ({timeZone})
                        </th>
                        <th scope="col" className="py-2.5 pr-4">
                          Tables
                        </th>
                        <th scope="col" className="py-2.5 pr-4">
                          Statut
                        </th>
                        <th scope="col" className="py-2.5 text-right">
                          Actions
                        </th>
                      </tr>
                    </thead>
                    <tbody>
                      {data.reservations.map((r) => {
                        const isSelected = selectedId === r.id;
                        return (
                          <tr
                            key={r.id}
                            data-reservation-row={r.id}
                            tabIndex={0}
                            aria-selected={isSelected}
                            onClick={(e) => {
                              const target = e.target as HTMLElement | null;
                              if (target?.closest("button, a, input, select")) return;
                              void loadDetail(r.id);
                            }}
                            onKeyDown={(e) => {
                              const target = e.target as HTMLElement | null;
                              if (target?.closest("button, a, input, select")) return;
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                void loadDetail(r.id);
                              }
                            }}
                            className={`cursor-pointer border-b border-[var(--ros-border)] transition-colors last:border-b-0 focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-[var(--ros-brand-primary)] ${
                              isSelected
                                ? "bg-[var(--ros-bg)]"
                                : "hover:bg-[var(--ros-bg)]"
                            }`}
                          >
                            <td className="py-3 pr-4 font-mono text-xs font-semibold whitespace-nowrap text-[var(--ros-ink)]">
                              <button
                                type="button"
                                onClick={() => void loadDetail(r.id)}
                                className="min-h-[36px] text-left font-mono font-semibold text-[var(--ros-brand-primary)] hover:underline"
                              >
                                {r.publicReference}
                              </button>
                            </td>
                            <td className="py-3 pr-4">
                              <div className="font-medium text-[var(--ros-ink)]">
                                {r.customer.name}
                              </div>
                              <div className="text-xs text-[var(--ros-text-muted)]">
                                {r.partySize} couverts ·{" "}
                                {r.customer.phone ?? r.customer.email ?? "—"}
                              </div>
                            </td>
                            <td className="py-3 pr-4 text-xs whitespace-nowrap text-[var(--ros-ink)]">
                              <div>{formatLocalDateShort(r.startsAt, timeZone)}</div>
                              <div className="text-[var(--ros-text-muted)]">
                                {formatLocalSlotSpan(r.startsAt, r.endsAt, timeZone)}
                              </div>
                            </td>
                            <td className="py-3 pr-4 text-xs whitespace-nowrap text-[var(--ros-text-muted)]">
                              {r.tableLabels.length > 0 ? r.tableLabels.join(" + ") : "Libérée"}
                            </td>
                            <td className="py-3 pr-4 whitespace-nowrap">
                              <StatusBadge variant={reservationStateVariant(r.state)}>
                                {reservationStateLabel(r.state)}
                              </StatusBadge>
                            </td>
                            <td className="py-3 text-right">
                              <div className="inline-flex flex-wrap justify-end gap-1.5">
                                <ActionButton
                                  variant="secondary"
                                  disabled={busy}
                                  aria-label={`Détail ${r.publicReference}`}
                                  onClick={() => void loadDetail(r.id)}
                                >
                                  Détail
                                </ActionButton>
                                {r.state === "pending" && hasPerm("reservation:confirm") ? (
                                  <ActionButton
                                    variant="primary"
                                    disabled={busy}
                                    aria-label={`Confirmer ${r.publicReference}`}
                                    onClick={() => void handleTransition(r, "confirm")}
                                  >
                                    Confirmer
                                  </ActionButton>
                                ) : null}
                                {r.state === "pending" && hasPerm("reservation:reject") ? (
                                  <ActionButton
                                    variant="danger"
                                    disabled={busy}
                                    aria-label={`Refuser ${r.publicReference}`}
                                    onClick={() => void handleTransition(r, "reject")}
                                  >
                                    Refuser
                                  </ActionButton>
                                ) : null}
                                {r.state === "confirmed" && hasPerm("reservation:checkin") ? (
                                  <ActionButton
                                    variant="secondary"
                                    disabled={busy}
                                    aria-label={`Arrivée ${r.publicReference}`}
                                    onClick={() => void handleTransition(r, "check-in")}
                                  >
                                    Arrivée
                                  </ActionButton>
                                ) : null}
                                {r.state === "confirmed" && hasPerm("reservation:cancel") ? (
                                  <ActionButton
                                    variant="danger"
                                    disabled={busy}
                                    aria-label={`Annuler ${r.publicReference}`}
                                    onClick={() => setCancelCandidate(r)}
                                  >
                                    Annuler
                                  </ActionButton>
                                ) : null}
                                {r.state === "checked_in" && hasPerm("reservation:seat") ? (
                                  <ActionButton
                                    variant="primary"
                                    disabled={busy}
                                    aria-label={`Placer ${r.publicReference}`}
                                    onClick={() => void handleTransition(r, "seat")}
                                  >
                                    Placer
                                  </ActionButton>
                                ) : null}
                                {r.state === "seated" && hasPerm("reservation:complete") ? (
                                  <ActionButton
                                    variant="secondary"
                                    disabled={busy}
                                    aria-label={`Clôturer ${r.publicReference}`}
                                    onClick={() => void handleTransition(r, "complete")}
                                  >
                                    Clôturer
                                  </ActionButton>
                                ) : null}
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </DataTable>
                </div>
              </>
            )}
          </Card>

          <div>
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
              onTransition={handleTransition}
              onReassign={handleReassign}
              onUpdate={handleUpdate}
              onLoadAvailability={loadAvailability}
              onReschedule={handleReschedule}
            />
            {restaurantId && detail?.reservation.id ? (
              <StaffReservationDepositCard
                restaurantId={restaurantId}
                reservationId={detail.reservation.id}
                canManage={hasPerm("reservation:confirm")}
                onReservationChanged={async () => {
                  await refresh();
                  await loadDetail(detail.reservation.id);
                }}
              />
            ) : null}
          </div>
        </div>
      ) : null}

      <ConfirmCancelDialog
        open={Boolean(cancelCandidate)}
        reservationReference={cancelCandidate?.publicReference ?? ""}
        customerName={cancelCandidate?.customer.name ?? ""}
        slotLabel={
          cancelCandidate
            ? `${formatLocalDateShort(cancelCandidate.startsAt, timeZone)} · ${formatLocalSlotSpan(cancelCandidate.startsAt, cancelCandidate.endsAt, timeZone)}`
            : undefined
        }
        busy={busy}
        onCancel={() => setCancelCandidate(null)}
        onConfirm={async (reason) => {
          if (!cancelCandidate) return;
          const ok = await handleTransition(cancelCandidate, "cancel", { reason });
          if (ok) setCancelCandidate(null);
        }}
      />

      <FloatingFeedbackToast
        variant={feedback?.type ?? "success"}
        message={feedback?.message ?? meError}
        onDismiss={() => setFeedback(null)}
      />
    </AppShellL02>
  );
}
