"use client";

import { ConfirmCancelDialog } from "@/components/ConfirmCancelDialog";
import { RescheduleReservationModal } from "@/components/l06/RescheduleReservationModal";
import type {
  ReservationDetailPayload,
  ReservationTransitionAction,
  StaffAvailabilityPayload,
} from "@/lib/api-client";
import type { OperationalReservationItem } from "@ros/contracts";
import {
  ActionButton,
  Card,
  EmptyState,
  FieldInput,
  FieldSelect,
  NeutralBadge,
  StatusBadge,
} from "@ros/ui";
import { useEffect, useState, type FormEvent } from "react";
import {
  eventTypeLabel,
  formatLocalDateTime,
  formatLocalSlotSpan,
  reservationStateLabel,
  reservationStateVariant,
} from "./reservation-format";

export interface ReservationDetailPanelProps {
  detail: ReservationDetailPayload | null;
  loading: boolean;
  busy: boolean;
  timeZone: string;
  actorPermissions: readonly string[];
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
  onClose?: (() => void) | undefined;
  onTransition: (
    reservation: OperationalReservationItem,
    action: ReservationTransitionAction,
    extra?: { reason?: string | undefined; tableId?: string | undefined },
  ) => Promise<boolean>;
  onReassign: (
    reservation: OperationalReservationItem,
    target: { tableId?: string | undefined; destinationZoneId?: string | undefined },
  ) => Promise<boolean>;
  onUpdate?: (
    reservation: OperationalReservationItem,
    patch: { partySize?: number | undefined; notes?: string | null | undefined },
  ) => Promise<boolean>;
  onLoadAvailability?: (params: {
    date: string;
    partySize: number;
    zoneId?: string | undefined;
    excludeReservationId?: string | undefined;
  }) => Promise<StaffAvailabilityPayload | null>;
  onReschedule?: (
    reservation: OperationalReservationItem,
    payload: {
      startsAt: string;
      partySize?: number | undefined;
      preferredZoneId?: string | undefined;
      preferredTableId?: string | undefined;
      reason?: string | undefined;
    },
  ) => Promise<boolean>;
}

/**
 * Composant de présentation pur pour le détail, l'historique et les opérations contrôlées
 * d'une réservation (partagé entre `/app/reservations` et `/app/calendrier`).
 * Aucun appel `fetch()` direct : toute mutation passe par les callbacks des hooks L06.
 */
export function ReservationDetailPanel({
  detail,
  loading,
  busy,
  timeZone,
  actorPermissions,
  zones,
  tables,
  onClose,
  onTransition,
  onReassign,
  onUpdate,
  onLoadAvailability,
  onReschedule,
}: ReservationDetailPanelProps) {
  const [targetTableId, setTargetTableId] = useState("");
  const [targetZoneId, setTargetZoneId] = useState("");
  const [cancelReason, setCancelReason] = useState("");
  const [editPartySize, setEditPartySize] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editing, setEditing] = useState(false);
  const [editingReservationId, setEditingReservationId] = useState<string | null>(null);
  const [confirmCancelOpen, setConfirmCancelOpen] = useState(false);
  const [rescheduleOpen, setRescheduleOpen] = useState(false);

  const currentReservationId = detail?.reservation.id ?? null;

  // P1-1 : réinitialise intégralement les états locaux d'édition et de formulaire au changement de fiche
  useEffect(() => {
    setTargetTableId("");
    setTargetZoneId("");
    setCancelReason("");
    setEditPartySize("");
    setEditNotes("");
    setEditing(false);
    setEditingReservationId(null);
    setConfirmCancelOpen(false);
    setRescheduleOpen(false);
  }, [currentReservationId]);

  if (loading) {
    return (
      <Card>
        <p className="text-sm text-[var(--ros-text-muted)]">
          Chargement du détail et de l&apos;historique...
        </p>
      </Card>
    );
  }

  if (!detail) {
    return (
      <Card>
        <EmptyState
          title="Sélectionnez une réservation"
          description="Cliquez sur une ligne ou un créneau pour consulter les détails, l'historique d'événements et exécuter les actions autorisées."
        />
      </Card>
    );
  }

  const { reservation: r, events } = detail;
  const hasPerm = (code: string) => actorPermissions.includes(code);
  const isActiveState =
    r.state === "pending" ||
    r.state === "confirmed" ||
    r.state === "checked_in" ||
    r.state === "seated";

  const activeTables = tables.filter((t) => t.isActive);
  const activeZones = zones.filter((z) => z.isActive);

  async function handleReassignSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!targetTableId && !targetZoneId) return;
    const ok = await onReassign(r, {
      ...(targetTableId ? { tableId: targetTableId } : {}),
      ...(targetZoneId ? { destinationZoneId: targetZoneId } : {}),
    });
    if (ok) {
      setTargetTableId("");
      setTargetZoneId("");
    }
  }

  async function handleUpdateSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    // P1-1 : interdit toute écriture si la fiche active a changé depuis l'ouverture de l'édition
    if (!onUpdate || editingReservationId !== r.id) return;
    const nextParty = Number(editPartySize);
    const ok = await onUpdate(r, {
      ...(Number.isFinite(nextParty) && nextParty >= 1 ? { partySize: nextParty } : {}),
      notes: editNotes.trim() || null,
    });
    if (ok) {
      setEditing(false);
      setEditingReservationId(null);
    }
  }

  return (
    <Card key={r.id} className="ros-anim-slide-right flex flex-col gap-5">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="font-mono text-base font-semibold text-[var(--ros-ink)]">
              {r.publicReference}
            </h2>
            <StatusBadge variant={reservationStateVariant(r.state)}>
              {reservationStateLabel(r.state)}
            </StatusBadge>
            <NeutralBadge>
              {r.source === "public"
                ? "Page publique"
                : r.source === "widget"
                  ? "Widget"
                  : r.source === "staff"
                    ? "Équipe"
                    : r.source === "imported"
                      ? "Importée"
                      : r.source}
            </NeutralBadge>
          </div>
          <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
            {r.serviceName} · {formatLocalSlotSpan(r.startsAt, r.endsAt, timeZone)} ({timeZone})
          </p>
        </div>
        {onClose ? (
          <ActionButton variant="secondary" onClick={onClose}>
            Fermer
          </ActionButton>
        ) : null}
      </div>

      {/* Coordonnées & informations métier */}
      <dl className="grid grid-cols-1 gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3 text-xs sm:grid-cols-2">
        <div>
          <dt className="text-[var(--ros-text-muted)]">Client</dt>
          <dd className="font-semibold text-[var(--ros-ink)]">{r.customer.name}</dd>
        </div>
        <div>
          <dt className="text-[var(--ros-text-muted)]">Contact</dt>
          <dd className="font-medium text-[var(--ros-ink)]">
            {r.customer.phone ?? r.customer.email ?? "—"}
          </dd>
        </div>
        <div>
          <dt className="text-[var(--ros-text-muted)]">Couverts</dt>
          <dd className="font-semibold text-[var(--ros-ink)]">{r.partySize} personnes</dd>
        </div>
        <div>
          <dt className="text-[var(--ros-text-muted)]">Tables attribuées</dt>
          <dd className="font-semibold text-[var(--ros-ink)]">
            {r.tableLabels.length > 0 ? r.tableLabels.join(" + ") : "Aucune (libérée)"}
          </dd>
        </div>
        {r.expiresAt && r.state === "pending" ? (
          <div className="sm:col-span-2">
            <dt className="text-[var(--ros-text-muted)]">Expiration de la demande en attente</dt>
            <dd className="font-semibold text-[var(--ros-pending)]">
              {formatLocalDateTime(r.expiresAt, timeZone)}
            </dd>
          </div>
        ) : null}
        {r.notes ? (
          <div className="sm:col-span-2">
            <dt className="text-[var(--ros-text-muted)]">Notes</dt>
            <dd className="text-[var(--ros-ink)]">{r.notes}</dd>
          </div>
        ) : null}
        {r.cancelReason ? (
          <div className="sm:col-span-2">
            <dt className="text-[var(--ros-text-muted)]">Motif</dt>
            <dd className="text-[var(--ros-danger)]">{r.cancelReason}</dd>
          </div>
        ) : null}
      </dl>

      {/* Transitions de statut autorisées */}
      {isActiveState ? (
        <div className="flex flex-col gap-3">
          <h3 className="text-xs font-semibold tracking-wide text-[var(--ros-text-muted)] uppercase">
            Actions sur le statut
          </h3>
          <div className="flex flex-wrap gap-2">
            {r.state === "pending" && hasPerm("reservation:confirm") ? (
              <ActionButton
                variant="primary"
                disabled={busy}
                onClick={() => void onTransition(r, "confirm")}
              >
                Confirmer
              </ActionButton>
            ) : null}
            {r.state === "pending" && hasPerm("reservation:reject") ? (
              <ActionButton
                variant="danger"
                disabled={busy}
                onClick={() =>
                  void onTransition(r, "reject", { reason: cancelReason.trim() || undefined })
                }
              >
                Refuser
              </ActionButton>
            ) : null}
            {r.state === "confirmed" && hasPerm("reservation:checkin") ? (
              <ActionButton
                variant="primary"
                disabled={busy}
                onClick={() => void onTransition(r, "check-in")}
              >
                Enregistrer arrivée
              </ActionButton>
            ) : null}
            {r.state === "checked_in" && hasPerm("reservation:seat") ? (
              <ActionButton
                variant="primary"
                disabled={busy}
                onClick={() => void onTransition(r, "seat")}
              >
                Placer à table
              </ActionButton>
            ) : null}
            {(r.state === "seated" || r.state === "confirmed") && hasPerm("reservation:complete") ? (
              <ActionButton
                variant="secondary"
                disabled={busy}
                onClick={() => void onTransition(r, "complete")}
              >
                Clôturer le service
              </ActionButton>
            ) : null}
            {(r.state === "confirmed" || r.state === "checked_in") &&
            hasPerm("reservation:no_show") ? (
              <ActionButton
                variant="danger"
                disabled={busy}
                onClick={() => void onTransition(r, "no-show")}
              >
                No-show
              </ActionButton>
            ) : null}
            {(r.state === "pending" || r.state === "confirmed" || r.state === "checked_in") &&
            hasPerm("reservation:cancel") ? (
              <ActionButton
                variant="danger"
                disabled={busy}
                onClick={() => setConfirmCancelOpen(true)}
              >
                Annuler
              </ActionButton>
            ) : null}
          </div>

          {(r.state === "pending" || r.state === "confirmed" || r.state === "checked_in") &&
          (hasPerm("reservation:cancel") || hasPerm("reservation:reject")) ? (
            <FieldInput
              id={`detail-reason-${r.id}`}
              label="Motif d'annulation / refus (optionnel)"
              value={cancelReason}
              onChange={(e) => setCancelReason(e.target.value)}
              placeholder="Ex. demande client, service complet"
            />
          ) : null}
        </div>
      ) : null}

      {/* Réaffectation contrôlée côté serveur (POST /reassign) */}
      {isActiveState && hasPerm("reservation:reassign") && activeTables.length > 0 ? (
        <form
          onSubmit={handleReassignSubmit}
          className="flex flex-col gap-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] p-3"
        >
          <h3 className="text-xs font-semibold tracking-wide text-[var(--ros-text-muted)] uppercase">
            Réaffectation de table / zone (validation serveur)
          </h3>
          <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            <FieldSelect
              id={`reassign-table-${r.id}`}
              label="Table cible"
              labelSize="xs"
              value={targetTableId}
              onChange={(e) => setTargetTableId(e.target.value)}
            >
              <option value="">Automatique selon zone</option>
              {activeTables.map((t) => {
                const isSoleCurrent = r.tableIds.length === 1 && r.tableIds[0] === t.id;
                return (
                  <option key={t.id} value={t.id} disabled={isSoleCurrent}>
                    {t.label} · {t.zoneName} ({t.minCapacity}–{t.maxCapacity} pl.)
                    {isSoleCurrent ? " — table actuelle" : ""}
                  </option>
                );
              })}
            </FieldSelect>
            <FieldSelect
              id={`reassign-zone-${r.id}`}
              label="Zone cible (optionnel)"
              labelSize="xs"
              value={targetZoneId}
              onChange={(e) => setTargetZoneId(e.target.value)}
            >
              <option value="">Zone actuelle / auto</option>
              {activeZones.map((z) => (
                <option key={z.id} value={z.id}>
                  {z.name}
                </option>
              ))}
            </FieldSelect>
          </div>
          <div>
            <ActionButton
              type="submit"
              variant="secondary"
              disabled={busy || (!targetTableId && !targetZoneId)}
            >
              Réaffecter
            </ActionButton>
          </div>
        </form>
      ) : null}

      {/* Replanification (date/heure) & modification couverts / notes */}
      {isActiveState && hasPerm("reservation:update") && (onUpdate || onReschedule) ? (
        <div className="flex flex-col gap-2">
          {!editing || editingReservationId !== r.id ? (
            <div className="flex flex-wrap gap-2">
              {(r.state === "pending" || r.state === "confirmed") &&
              onReschedule &&
              onLoadAvailability ? (
                <ActionButton
                  variant="primary"
                  disabled={busy}
                  onClick={() => setRescheduleOpen(true)}
                >
                  Modifier la date et l&apos;heure
                </ActionButton>
              ) : null}
              {onUpdate ? (
                <ActionButton
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setEditPartySize(String(r.partySize));
                    setEditNotes(r.notes ?? "");
                    setEditingReservationId(r.id);
                    setEditing(true);
                  }}
                >
                  Modifier couverts / notes
                </ActionButton>
              ) : null}
            </div>
          ) : (
            <form
              onSubmit={handleUpdateSubmit}
              className="flex flex-col gap-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] p-3"
            >
              <h3 className="text-xs font-semibold tracking-wide text-[var(--ros-text-muted)] uppercase">
                Modifier la réservation
              </h3>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                <FieldInput
                  id={`edit-party-${r.id}`}
                  label="Couverts"
                  type="number"
                  min={1}
                  max={200}
                  required
                  value={editPartySize}
                  onChange={(e) => setEditPartySize(e.target.value)}
                />
                <FieldInput
                  id={`edit-notes-${r.id}`}
                  label="Notes"
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                  placeholder="Allergies, demande particulière"
                />
              </div>
              <div className="flex flex-wrap gap-2">
                <ActionButton type="submit" disabled={busy}>
                  Enregistrer
                </ActionButton>
                <ActionButton
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    setEditing(false);
                    setEditingReservationId(null);
                  }}
                >
                  Annuler
                </ActionButton>
              </div>
            </form>
          )}
        </div>
      ) : null}

      {/* Historique chronologique des événements */}
      <div>
        <h3 className="text-xs font-semibold tracking-wide text-[var(--ros-text-muted)] uppercase">
          Historique des événements ({events.length})
        </h3>
        {events.length === 0 ? (
          <p className="mt-2 text-xs text-[var(--ros-text-muted)]">Aucun événement enregistré.</p>
        ) : (
          <ol className="mt-2 flex flex-col gap-2">
            {events.map((ev) => (
              <li
                key={ev.id}
                className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 py-2 text-xs"
              >
                <div>
                  <span className="font-semibold text-[var(--ros-ink)]">
                    {eventTypeLabel(ev.eventType)}
                  </span>{" "}
                  <span className="text-[var(--ros-text-muted)]">
                    ({ev.fromState ? `${reservationStateLabel(ev.fromState)} → ` : ""}
                    {reservationStateLabel(ev.toState)})
                  </span>
                </div>
                <time className="text-[var(--ros-text-muted)]">
                  {formatLocalDateTime(ev.occurredAt, timeZone)}
                </time>
              </li>
            ))}
          </ol>
        )}
      </div>
      <ConfirmCancelDialog
        open={confirmCancelOpen}
        reservationReference={r.publicReference}
        customerName={r.customer.name}
        slotLabel={`${r.serviceName} · ${formatLocalSlotSpan(r.startsAt, r.endsAt, timeZone)}`}
        initialReason={cancelReason}
        busy={busy}
        onCancel={() => setConfirmCancelOpen(false)}
        onConfirm={async (reason) => {
          const ok = await onTransition(r, "cancel", { reason });
          if (ok) {
            setConfirmCancelOpen(false);
            setCancelReason("");
          }
        }}
      />
      {onReschedule && onLoadAvailability ? (
        <RescheduleReservationModal
          open={rescheduleOpen}
          reservation={r}
          timeZone={timeZone}
          busy={busy}
          zones={zones}
          tables={tables}
          onLoadAvailability={onLoadAvailability}
          onCancel={() => setRescheduleOpen(false)}
          onConfirm={(payload) => onReschedule(r, payload)}
        />
      ) : null}
    </Card>
  );
}
