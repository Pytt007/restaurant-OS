"use client";

import type { StaffAvailabilityPayload, StaffAvailabilitySlot } from "@/lib/api-client";
import type { OperationalReservationItem } from "@ros/contracts";
import { utcToLocalDateString } from "@ros/domain";
import {
  ActionButton,
  AlertBanner,
  FieldInput,
  FieldSelect,
  NeutralBadge,
  StatusBadge,
} from "@ros/ui";
import { useEffect, useMemo, useState, type FormEvent } from "react";
import {
  formatLocalDateShort,
  formatLocalSlotSpan,
  formatLocalTime,
  reservationStateLabel,
  reservationStateVariant,
} from "./reservation-format";

export interface RescheduleReservationModalProps {
  open: boolean;
  reservation: OperationalReservationItem;
  timeZone: string;
  busy: boolean;
  zones: ReadonlyArray<{ id: string; name: string; isActive: boolean }>;
  tables: ReadonlyArray<{
    id: string;
    label: string;
    zoneId: string;
    zoneName: string;
    minCapacity: number;
    maxCapacity: number;
    isActive: boolean;
  }>;
  onLoadAvailability: (params: {
    date: string;
    partySize: number;
    zoneId?: string | undefined;
    excludeReservationId?: string | undefined;
  }) => Promise<StaffAvailabilityPayload | null>;
  onCancel: () => void;
  onConfirm: (payload: {
    startsAt: string;
    partySize?: number | undefined;
    preferredZoneId?: string | undefined;
    preferredTableId?: string | undefined;
    reason?: string | undefined;
  }) => Promise<boolean>;
}

/**
 * Parcours modal premium Obsidian & Ambre de replanification atomique (Part B).
 * 1. Sélection nouvelle date (+ couverts optionnels)
 * 2. Affichage des créneaux réellement disponibles (excluant la réservation courante)
 * 3. Sélection optionnelle de zone / table
 * 4. Récapitulatif Avant → Après avant confirmation
 * 5. Validation atomique via `POST /reschedule`
 */
export function RescheduleReservationModal({
  open,
  reservation,
  timeZone,
  busy,
  zones,
  tables,
  onLoadAvailability,
  onCancel,
  onConfirm,
}: RescheduleReservationModalProps) {
  const initialDate = useMemo(
    () => utcToLocalDateString(new Date(reservation.startsAt), timeZone),
    [reservation.startsAt, timeZone],
  );

  const [targetDate, setTargetDate] = useState(initialDate);
  const [partySize, setPartySize] = useState(String(reservation.partySize));
  const [zoneId, setZoneId] = useState("");
  const [tableId, setTableId] = useState("");
  const [reason, setReason] = useState("");
  const [availability, setAvailability] = useState<StaffAvailabilityPayload | null>(null);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [slotsError, setSlotsError] = useState<string | null>(null);
  const [selectedSlot, setSelectedSlot] = useState<StaffAvailabilitySlot | null>(null);

  // Réinitialise l'état à chaque ouverture ou changement de réservation
  useEffect(() => {
    if (!open) return;
    setTargetDate(initialDate);
    setPartySize(String(reservation.partySize));
    setZoneId("");
    setTableId("");
    setReason("");
    setSelectedSlot(null);
    setSlotsError(null);
  }, [open, reservation.id, reservation.partySize, initialDate]);

  // Fermeture clavier Escape
  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        onCancel();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onCancel]);

  const numericPartySize = Math.max(1, Math.min(200, Number(partySize) || reservation.partySize));

  // Charge les créneaux réellement disponibles côté serveur
  useEffect(() => {
    if (!open || !targetDate) return;
    let cancelled = false;
    setLoadingSlots(true);
    setSlotsError(null);
    setSelectedSlot(null);

    onLoadAvailability({
      date: targetDate,
      partySize: numericPartySize,
      zoneId: zoneId || undefined,
      excludeReservationId: reservation.id,
    })
      .then((res) => {
        if (cancelled) return;
        setAvailability(res);
      })
      .catch((err) => {
        if (cancelled) return;
        setAvailability(null);
        setSlotsError(
          err instanceof Error
            ? err.message
            : "Impossible de charger les disponibilités pour cette date.",
        );
      })
      .finally(() => {
        if (!cancelled) setLoadingSlots(false);
      });

    return () => {
      cancelled = true;
    };
  }, [open, targetDate, numericPartySize, zoneId, reservation.id, onLoadAvailability]);

  const activeZones = useMemo(() => zones.filter((z) => z.isActive), [zones]);
  const eligibleTables = useMemo(
    () =>
      tables.filter(
        (t) =>
          t.isActive &&
          (!zoneId || t.zoneId === zoneId) &&
          numericPartySize >= t.minCapacity &&
          numericPartySize <= t.maxCapacity,
      ),
    [tables, zoneId, numericPartySize],
  );

  useEffect(() => {
    if (tableId && !eligibleTables.some((t) => t.id === tableId)) {
      setTableId("");
    }
  }, [tableId, eligibleTables]);

  if (!open) return null;

  const availableSlots = (availability?.slots ?? []).filter((s) => s.available);
  const selectedTableLabel = tableId
    ? eligibleTables.find((t) => t.id === tableId)?.label ?? "Table sélectionnée"
    : zoneId
      ? `Automatique (${activeZones.find((z) => z.id === zoneId)?.name ?? "zone"})`
      : "Automatique (meilleure table libre)";

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedSlot) return;
    const ok = await onConfirm({
      startsAt: selectedSlot.startsAt,
      ...(numericPartySize !== reservation.partySize ? { partySize: numericPartySize } : {}),
      ...(zoneId ? { preferredZoneId: zoneId } : {}),
      ...(tableId ? { preferredTableId: tableId } : {}),
      ...(reason.trim() ? { reason: reason.trim() } : {}),
    });
    if (ok) {
      onCancel();
    }
  }

  return (
    <div
      className="ros-anim-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[var(--ros-shell-bg)]/75 p-3 backdrop-blur-[2px] sm:p-4"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby="ros-reschedule-title"
        data-ros-reschedule-dialog="true"
        className="ros-anim-modal max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-[var(--ros-radius-card)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-5 shadow-2xl sm:p-6"
      >
        <div className="flex flex-wrap items-start justify-between gap-3 border-b border-[var(--ros-border)] pb-4">
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                Replanification atomique
              </p>
              <NeutralBadge>{reservation.publicReference}</NeutralBadge>
              <StatusBadge variant={reservationStateVariant(reservation.state)}>
                {reservationStateLabel(reservation.state)}
              </StatusBadge>
            </div>
            <h2
              id="ros-reschedule-title"
              className="mt-1.5 text-lg font-semibold text-[var(--ros-ink)]"
            >
              Modifier la date et l&apos;heure — {reservation.customer.name}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
              Créneau actuel : {formatLocalDateShort(reservation.startsAt, timeZone)} ·{" "}
              {formatLocalSlotSpan(reservation.startsAt, reservation.endsAt, timeZone)} (
              {reservation.serviceName} · {reservation.tableLabels.join(" + ") || "Table auto"})
            </p>
          </div>
          <ActionButton variant="secondary" disabled={busy} onClick={onCancel}>
            Fermer
          </ActionButton>
        </div>

        <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-5">
          {/* Étape 1 : Nouvelle date & couverts */}
          <section className="flex flex-col gap-3">
            <p className="text-xs font-semibold tracking-wide text-[var(--ros-text-muted)] uppercase">
              1. Nouvelle date et couverts ({timeZone})
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FieldInput
                id="reschedule-date"
                label="Nouvelle date"
                type="date"
                required
                value={targetDate}
                onChange={(e) => setTargetDate(e.target.value)}
              />
              <FieldInput
                id="reschedule-party"
                label="Nombre de couverts"
                type="number"
                min={1}
                max={200}
                required
                value={partySize}
                onChange={(e) => setPartySize(e.target.value)}
              />
            </div>
          </section>

          {/* Étape 2 : Créneaux réellement disponibles */}
          <section className="flex flex-col gap-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-semibold tracking-wide text-[var(--ros-text-muted)] uppercase">
                2. Créneaux réellement disponibles
              </p>
              {loadingSlots ? (
                <NeutralBadge>Calcul en cours…</NeutralBadge>
              ) : (
                <NeutralBadge>{availableSlots.length} créneau(x) libre(s)</NeutralBadge>
              )}
            </div>

            {slotsError ? <AlertBanner variant="danger">{slotsError}</AlertBanner> : null}

            {!loadingSlots && availability && !availability.withinBookingWindow ? (
              <AlertBanner variant="pending">
                {availability.reasonIfOutsideWindow ??
                  "Cette date est hors de la fenêtre de réservation autorisée."}
              </AlertBanner>
            ) : !loadingSlots && availableSlots.length === 0 ? (
              <AlertBanner variant="pending">
                Aucun créneau disponible pour {numericPartySize} couvert(s) le {targetDate}. Essayez
                une autre date ou une autre zone.
              </AlertBanner>
            ) : (
              <div
                role="radiogroup"
                aria-label="Créneaux disponibles pour la replanification"
                className="grid grid-cols-2 gap-2 sm:grid-cols-3 md:grid-cols-4"
              >
                {availableSlots.map((slot) => {
                  const isSelected =
                    selectedSlot?.startsAt === slot.startsAt &&
                    selectedSlot?.serviceId === slot.serviceId;
                  return (
                    <button
                      key={`${slot.serviceId}-${slot.startsAt}`}
                      type="button"
                      role="radio"
                      aria-checked={isSelected}
                      data-reschedule-slot={slot.startsAt}
                      onClick={() => setSelectedSlot(slot)}
                      className={`flex min-h-[54px] cursor-pointer flex-col items-start justify-center rounded-[var(--ros-radius-control)] border px-3 py-2 text-left transition-all ${
                        isSelected
                          ? "border-[var(--ros-brand-primary)] bg-[var(--ros-brand-primary)] text-white shadow-sm"
                          : "border-[var(--ros-border)] bg-[var(--ros-bg)] text-[var(--ros-ink)] hover:border-[var(--ros-brand-primary)]"
                      }`}
                    >
                      <span className="text-sm font-bold tabular-nums">
                        {formatLocalTime(slot.startsAt, timeZone)}
                      </span>
                      <span
                        className={`truncate text-[11px] ${
                          isSelected ? "text-white/90" : "text-[var(--ros-text-muted)]"
                        }`}
                      >
                        {slot.serviceName} · {slot.durationMinutes}m
                      </span>
                    </button>
                  );
                })}
              </div>
            )}
          </section>

          {/* Étape 3 : Table ou zone (optionnel) */}
          <section className="flex flex-col gap-3">
            <p className="text-xs font-semibold tracking-wide text-[var(--ros-text-muted)] uppercase">
              3. Table ou zone souhaitée (facultatif)
            </p>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
              <FieldSelect
                id="reschedule-zone"
                label="Zone cible"
                value={zoneId}
                onChange={(e) => setZoneId(e.target.value)}
              >
                <option value="">Toutes les zones (automatique)</option>
                {activeZones.map((z) => (
                  <option key={z.id} value={z.id}>
                    {z.name}
                  </option>
                ))}
              </FieldSelect>
              <FieldSelect
                id="reschedule-table"
                label="Table cible"
                value={tableId}
                onChange={(e) => setTableId(e.target.value)}
              >
                <option value="">Automatique (meilleure table libre)</option>
                {eligibleTables.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.label} · {t.zoneName} ({t.minCapacity}–{t.maxCapacity} pl.)
                  </option>
                ))}
              </FieldSelect>
            </div>
            <FieldInput
              id="reschedule-reason"
              label="Motif du report (facultatif)"
              maxLength={250}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="Ex. demande client, ajustement de service..."
            />
          </section>

          {/* Étape 4 : Récapitulatif Avant → Après */}
          {selectedSlot ? (
            <section
              aria-label="Récapitulatif avant confirmation"
              data-ros-reschedule-summary="true"
              className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4"
            >
              <p className="text-xs font-semibold tracking-wide text-[var(--ros-brand-primary)] uppercase">
                4. Récapitulatif avant confirmation
              </p>
              <div className="mt-3 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
                <div className="rounded-[var(--ros-radius-icon)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-3">
                  <p className="font-semibold text-[var(--ros-text-muted)]">Avant</p>
                  <p className="mt-1 font-semibold text-[var(--ros-ink)]">
                    {formatLocalDateShort(reservation.startsAt, timeZone)} ·{" "}
                    {formatLocalSlotSpan(reservation.startsAt, reservation.endsAt, timeZone)}
                  </p>
                  <p className="mt-0.5 text-[var(--ros-text-muted)]">
                    {reservation.serviceName} · {reservation.partySize} couvert(s) ·{" "}
                    {reservation.tableLabels.join(" + ") || "Aucune"}
                  </p>
                </div>
                <div className="rounded-[var(--ros-radius-icon)] border border-[var(--ros-success-border)] bg-[var(--ros-success-bg)] p-3">
                  <p className="font-semibold text-[var(--ros-success)]">Après</p>
                  <p className="mt-1 font-semibold text-[var(--ros-ink)]">
                    {formatLocalDateShort(selectedSlot.startsAt, timeZone)} ·{" "}
                    {formatLocalSlotSpan(selectedSlot.startsAt, selectedSlot.endsAt, timeZone)}
                  </p>
                  <p className="mt-0.5 text-[var(--ros-text-muted)]">
                    {selectedSlot.serviceName} · {numericPartySize} couvert(s) ·{" "}
                    {selectedTableLabel}
                  </p>
                </div>
              </div>
              <p className="mt-3 text-[11px] leading-relaxed text-[var(--ros-text-muted)]">
                L&apos;identifiant, la référence{" "}
                <strong className="font-mono text-[var(--ros-ink)]">
                  {reservation.publicReference}
                </strong>
                , l&apos;historique et le lien privé client sont conservés (expiration actualisée) ;
                le rappel client est automatiquement reprogrammé sans consommation supplémentaire de
                quota.
              </p>
            </section>
          ) : null}

          <div className="flex flex-col-reverse gap-2 border-t border-[var(--ros-border)] pt-4 sm:flex-row sm:justify-end">
            <ActionButton variant="secondary" disabled={busy} onClick={onCancel}>
              Annuler
            </ActionButton>
            <ActionButton type="submit" variant="primary" disabled={busy || !selectedSlot}>
              {busy ? "Replanification en cours…" : "Confirmer la nouvelle date et heure"}
            </ActionButton>
          </div>
        </form>
      </div>
    </div>
  );
}
