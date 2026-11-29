"use client";

import type {
  FloorOccupancyReservationSummary,
  FloorPayload,
  ReservationTransitionAction,
} from "@/lib/api-client";
import {
  ActionButton,
  AlertBanner,
  Card,
  DataTable,
  EmptyState,
  FieldSelect,
  NeutralBadge,
  SegmentedTabs,
  StatusBadge,
  getActionButtonClassName,
} from "@ros/ui";
import Link from "next/link";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { computeFloorPlanLayout, formatSavedTableCoordinates } from "./floorplan-layout";
import { reservationStateLabel, reservationStateVariant } from "./reservation-format";

export interface FloorPlan2DBoardProps {
  data: FloorPayload;
  selectedZoneId: string;
  onSelectZone: (zoneId: string) => void;
  selectedTableId: string | null;
  onSelectTable: (tableId: string) => void;
  busy: boolean;
  onTransition: (
    reservation: FloorOccupancyReservationSummary,
    action: ReservationTransitionAction,
  ) => Promise<boolean>;
  onAssignToTable: (
    reservation: FloorOccupancyReservationSummary,
    tableId: string,
    tableLabel: string,
  ) => Promise<boolean>;
}

function statusPillInfo(status: "inactive" | "blocked" | "occupied" | "pending" | "free"): {
  label: string;
  variant: "success" | "pending" | "danger";
  tileClass: string;
} {
  switch (status) {
    case "free":
      return {
        label: "Libre",
        variant: "success",
        tileClass:
          "border-[var(--ros-success-border)] bg-[var(--ros-success-bg)] text-[var(--ros-success)]",
      };
    case "pending":
      return {
        label: "En attente",
        variant: "pending",
        tileClass:
          "border-[var(--ros-pending-border)] bg-[var(--ros-pending-bg)] text-[var(--ros-pending)]",
      };
    case "occupied":
      return {
        label: "Occupée",
        variant: "danger",
        tileClass:
          "border-[var(--ros-danger-border)] bg-[var(--ros-danger-bg)] text-[var(--ros-danger)]",
      };
    case "blocked":
      return {
        label: "Bloquée",
        variant: "danger",
        tileClass:
          "border-[var(--ros-danger-border)] bg-[var(--ros-danger-bg)] text-[var(--ros-danger)]",
      };
    default:
      return {
        label: "Inactive",
        variant: "pending",
        tileClass:
          "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-text-muted)]",
      };
  }
}

/**
 * Composant de présentation pur pour le Plan de salle 2D opérationnel L06
 * (maquette officielle `03_plan_salle_2d.html`).
 * - Starter : vue liste uniquement (jamais de plan 2D interactif).
 * - Pro / Premium : plan 2D positionné sur coordonnées L03 + bascule vue liste mobile + panneau
 *   de détail et placement/réaffectation contrôlés côté serveur.
 */
export function FloorPlan2DBoard({
  data,
  selectedZoneId,
  onSelectZone,
  selectedTableId,
  onSelectTable,
  busy,
  onTransition,
  onAssignToTable,
}: FloorPlan2DBoardProps) {
  const [displayMode, setDisplayMode] = useState<"map" | "list">("map");
  const userToggledModeRef = useRef(false);
  const [selectedReservationToPlace, setSelectedReservationToPlace] = useState<string>("");
  const [reassignTargetTableId, setReassignTargetTableId] = useState<string>("");

  // Vue liste par défaut sur smartphone (< 640px) pour une lisibilité immédiate sans scroll horizontal forcé
  useEffect(() => {
    if (typeof window === "undefined" || userToggledModeRef.current) return;
    if (window.matchMedia?.("(max-width: 639px)").matches) {
      setDisplayMode("list");
    }
  }, []);

  const allow2D = data.entitlements.floorPlan2D;
  const effectiveMode = allow2D ? displayMode : "list";
  const occupancy = data.occupancy;
  const visibleTables = useMemo(
    () => data.tables.filter((t) => selectedZoneId === "all" || t.zoneId === selectedZoneId),
    [data.tables, selectedZoneId],
  );
  // Chaque zone dispose de son propre repère 2D (0..5000) pour éviter toute superposition entre salles distinctes
  const zoneMapGroups = useMemo(() => {
    const groups = new Map<
      string,
      { zoneId: string; zoneName: string; tables: typeof visibleTables }
    >();
    for (const t of visibleTables) {
      const existing = groups.get(t.zoneId);
      if (existing) {
        existing.tables.push(t);
      } else {
        groups.set(t.zoneId, { zoneId: t.zoneId, zoneName: t.zoneName, tables: [t] });
      }
    }
    return Array.from(groups.values()).map((group) => ({
      ...group,
      layout: computeFloorPlanLayout(
        group.tables.map((t) => ({
          id: t.id,
          posX: t.layout2d?.posX ?? null,
          posY: t.layout2d?.posY ?? null,
        })),
      ),
    }));
  }, [visibleTables]);
  const activeSelectedTable =
    visibleTables.find((t) => t.id === selectedTableId) ?? visibleTables[0] ?? null;

  const selectedStatus = activeSelectedTable
    ? occupancy?.tableStatuses[activeSelectedTable.id] ?? {
        status: activeSelectedTable.isActive && activeSelectedTable.zoneIsActive ? ("free" as const) : ("inactive" as const),
        overlappingReservationCount: 0,
        block: null,
        reservation: null,
      }
    : null;

  const actorPerms = data.permissions.actorPermissions ?? [];
  const hasPerm = (code: string) => actorPerms.includes(code);
  const canOperateTablePlacement = Boolean(
    data.permissions.canReassign || data.permissions.canSeat,
  );

  const activeReservations = occupancy?.activeReservations ?? [];
  const freeOtherTables = data.tables.filter((t) => {
    if (!t.isActive || !t.zoneIsActive) return false;
    if (activeSelectedTable && t.id === activeSelectedTable.id) return false;
    const st = occupancy?.tableStatuses[t.id]?.status ?? "free";
    return st === "free";
  });

  async function handleAssignSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!activeSelectedTable || !selectedReservationToPlace) return;
    const resObj = activeReservations.find((r) => r.id === selectedReservationToPlace);
    if (!resObj) return;
    const ok = await onAssignToTable(resObj, activeSelectedTable.id, activeSelectedTable.label);
    if (ok) {
      setSelectedReservationToPlace("");
    }
  }

  async function handleReassignFromTable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedStatus?.reservation || !reassignTargetTableId) return;
    const targetTable = data.tables.find((t) => t.id === reassignTargetTableId);
    if (!targetTable) return;
    const ok = await onAssignToTable(selectedStatus.reservation, targetTable.id, targetTable.label);
    if (ok) {
      setReassignTargetTableId("");
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {/* Filtres de zones + bascule Plan 2D / Liste (Pro/Premium) */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap gap-2">
          <button
            type="button"
            onClick={() => onSelectZone("all")}
            className={`min-h-[38px] rounded-[var(--ros-radius-control)] border px-3 text-xs font-medium ${
              selectedZoneId === "all"
                ? "border-[var(--ros-neutral-active-border)] bg-[var(--ros-neutral-badge-bg)] text-[var(--ros-neutral-badge-text)]"
                : "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-ink)]"
            }`}
          >
            Toutes zones ({data.tables.length})
          </button>
          {data.zones.map((z) => (
            <button
              key={z.id}
              type="button"
              onClick={() => onSelectZone(z.id)}
              className={`min-h-[38px] rounded-[var(--ros-radius-control)] border px-3 text-xs font-medium ${
                selectedZoneId === z.id
                  ? "border-[var(--ros-neutral-active-border)] bg-[var(--ros-neutral-badge-bg)] text-[var(--ros-neutral-badge-text)]"
                  : "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-ink)]"
              }`}
            >
              {z.name}
            </button>
          ))}
        </div>

        {allow2D ? (
          <SegmentedTabs
            ariaLabel="Mode d'affichage de la salle"
            value={displayMode}
            onChange={(next) => {
              userToggledModeRef.current = true;
              setDisplayMode(next);
            }}
            options={[
              { value: "map", label: "Plan 2D" },
              { value: "list", label: "Vue liste (mobile)" },
            ]}
          />
        ) : (
          <NeutralBadge>STARTER · Vue liste uniquement</NeutralBadge>
        )}
      </div>

      {/* Grille principale : Plan 2D / Liste + Panneau de détail contrôlé */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.75fr)_minmax(290px,1fr)]">
        <Card className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                {effectiveMode === "map"
                  ? "Plan de salle 2D"
                  : "Occupation des tables (vue liste)"}
              </h2>
              <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                {visibleTables.length} table(s) ·{" "}
                {visibleTables.reduce((acc, t) => acc + (t.isActive ? t.maxCapacity : 0), 0)}{" "}
                places actives
                {occupancy?.serviceName ? ` · ${occupancy.serviceName}` : ""}
                {occupancy?.time ? ` · Créneau ${occupancy.time}` : ""}
              </p>
            </div>
            <NeutralBadge>{allow2D ? "Pro / Premium" : "Starter"}</NeutralBadge>
          </div>

          {visibleTables.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                title="Aucune table dans cette zone"
                description="Créez une table dans l'onglet Configuration ou sélectionnez une autre zone."
              />
            </div>
          ) : effectiveMode === "map" ? (
            <>
              <p className="mt-2 text-[11px] text-[var(--ros-text-muted)] sm:hidden">
                Faites glisser le plan horizontalement ou basculez en Vue liste pour parcourir les
                tables.
              </p>
              <div className="mt-3 flex flex-col gap-4">
                {zoneMapGroups.map((group) => (
                  <section
                    key={group.zoneId}
                    aria-label={`Plan 2D — ${group.zoneName}`}
                    className="flex flex-col gap-2"
                  >
                    {zoneMapGroups.length > 1 ? (
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold tracking-wide text-[var(--ros-text-muted)] uppercase">
                          {group.zoneName}
                        </h3>
                        <span className="text-[11px] text-[var(--ros-text-muted)]">
                          {group.tables.length} table(s)
                        </span>
                      </div>
                    ) : null}
                    <div
                      role="region"
                      tabIndex={0}
                      aria-label={`Plan de salle 2D — ${group.zoneName}`}
                      className="overflow-x-auto pb-1"
                    >
                      <div
                        data-floorplan-mode={group.layout.mode}
                        data-floorplan-zone={group.zoneName}
                        style={{
                          minWidth: `${group.layout.canvasMinWidthPx}px`,
                          height: `${group.layout.canvasHeightPx}px`,
                          backgroundImage:
                            "radial-gradient(#DEDED9 0.75px, transparent 0.75px)",
                          backgroundSize: "17px 17px",
                        }}
                        className="relative rounded-[var(--ros-radius-card)] border border-[var(--ros-border)] bg-[#F9F9F7]"
                      >
                        {group.tables.map((t) => {
                          const placement = group.layout.placementsById[t.id] ?? {
                            leftPercent: 3,
                            topPercent: 8,
                            isAutoPlaced: true,
                            savedX: null,
                            savedY: null,
                          };
                          const st =
                            occupancy?.tableStatuses[t.id]?.status ??
                            (t.isActive && t.zoneIsActive ? "free" : "inactive");
                          const pill = statusPillInfo(st);
                          const isSelected = activeSelectedTable?.id === t.id;
                          const resLabel = occupancy?.tableStatuses[t.id]?.reservation?.customerName;

                          return (
                            <button
                              key={t.id}
                              type="button"
                              onClick={() => onSelectTable(t.id)}
                              aria-pressed={isSelected}
                              data-table-id={t.id}
                              data-saved-x={t.layout2d?.posX ?? ""}
                              data-saved-y={t.layout2d?.posY ?? ""}
                              aria-label={`Table ${t.label}, ${t.maxCapacity} places, ${pill.label}, ${formatSavedTableCoordinates(t.layout2d?.posX, t.layout2d?.posY)}`}
                              // Exception justifiée P1 : projection responsive 2D proportionnelle par zone depuis le contrat API 0..5000
                              style={{
                                left: `${placement.leftPercent}%`,
                                top: `${placement.topPercent}%`,
                              }}
                              className={`absolute flex min-h-[70px] w-[104px] flex-col items-center justify-center rounded-[var(--ros-radius-control)] border px-2 py-2 text-center shadow-[var(--ros-shadow-card)] transition-[transform,box-shadow,opacity,border-color] duration-[180ms] ease-[cubic-bezier(0.22,1,0.36,1)] motion-safe:active:scale-[0.98] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--ros-brand-primary)] sm:w-28 sm:px-2.5 ${
                                pill.tileClass
                              } ${
                                isSelected
                                  ? "z-10 shadow-md ring-2 ring-[var(--ros-brand-accent)] ring-offset-2 motion-safe:-translate-y-0.5"
                                  : "hover:shadow-md motion-safe:hover:-translate-y-0.5"
                              }`}
                            >
                              <strong className="text-sm font-semibold">{t.label}</strong>
                              <span className="text-[11px]">
                                {t.maxCapacity} pl. · {pill.label}
                              </span>
                              {resLabel ? (
                                <span className="mt-0.5 max-w-full truncate text-[10px] font-medium">
                                  {resLabel}
                                </span>
                              ) : null}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  </section>
                ))}
              </div>

              {/* Légende sémantique stricte V0.4 */}
              <div className="mt-4 flex flex-wrap items-center gap-4 text-xs text-[var(--ros-text-muted)]">
                <span className="inline-flex items-center gap-1.5">
                  <StatusBadge variant="success">Libre</StatusBadge>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <StatusBadge variant="pending">En attente</StatusBadge>
                </span>
                <span className="inline-flex items-center gap-1.5">
                  <StatusBadge variant="danger">Occupée / Bloquée</StatusBadge>
                </span>
              </div>
            </>
          ) : (
            <>
              {/* Vue cartes mobile (< 640px) — FIX-09 */}
              <div className="mt-4 flex flex-col gap-2.5 sm:hidden" aria-label="Occupation des tables">
                {visibleTables.map((t) => {
                  const st =
                    occupancy?.tableStatuses[t.id]?.status ??
                    (t.isActive && t.zoneIsActive ? "free" : "inactive");
                  const pill = statusPillInfo(st);
                  const resObj = occupancy?.tableStatuses[t.id]?.reservation ?? null;
                  const isSelected = activeSelectedTable?.id === t.id;
                  return (
                    <div
                      key={t.id}
                      className={`rounded-[var(--ros-radius-control)] border p-3 text-xs ${
                        isSelected
                          ? "border-[var(--ros-brand-primary)] bg-[var(--ros-neutral-badge-bg)]"
                          : "border-[var(--ros-border)] bg-[var(--ros-bg)]"
                      }`}
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div>
                          <p className="text-sm font-semibold text-[var(--ros-ink)]">{t.label}</p>
                          <p className="text-[var(--ros-text-muted)]">
                            {t.zoneName} · {t.minCapacity}–{t.maxCapacity} places
                          </p>
                        </div>
                        <StatusBadge variant={pill.variant}>{pill.label}</StatusBadge>
                      </div>
                      {resObj ? (
                        <p className="mt-1.5 text-[var(--ros-ink)]">
                          {resObj.localStartTime} · {resObj.customerName} ({resObj.partySize}p)
                        </p>
                      ) : null}
                      <div className="mt-2.5">
                        <ActionButton
                          variant={isSelected ? "primary" : "secondary"}
                          onClick={() => onSelectTable(t.id)}
                          className="w-full"
                        >
                          {isSelected ? "Sélectionnée" : "Inspecter"}
                        </ActionButton>
                      </div>
                    </div>
                  );
                })}
              </div>

              {/* Vue tableau desktop/tablette (>= 640px) */}
              <div className="hidden sm:block">
                <DataTable ariaLabel="État opérationnel des tables en liste" minWidthClass="min-w-[520px]">
                  <thead>
                    <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                      <th scope="col" className="py-2.5 pr-3">
                        Table
                      </th>
                      <th scope="col" className="py-2.5 pr-3">
                        Zone
                      </th>
                      <th scope="col" className="py-2.5 pr-3">
                        Places
                      </th>
                      <th scope="col" className="py-2.5 pr-3">
                        Occupation
                      </th>
                      <th scope="col" className="py-2.5 text-right">
                        Détail
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleTables.map((t) => {
                      const st =
                        occupancy?.tableStatuses[t.id]?.status ??
                        (t.isActive && t.zoneIsActive ? "free" : "inactive");
                      const pill = statusPillInfo(st);
                      const resObj = occupancy?.tableStatuses[t.id]?.reservation ?? null;
                      const isSelected = activeSelectedTable?.id === t.id;
                      return (
                        <tr
                          key={t.id}
                          className={`border-b border-[var(--ros-border)] last:border-b-0 ${
                            isSelected ? "bg-[var(--ros-bg)]" : ""
                          }`}
                        >
                          <td className="py-3 pr-3 font-semibold text-[var(--ros-ink)]">{t.label}</td>
                          <td className="py-3 pr-3 text-xs text-[var(--ros-text-muted)]">
                            {t.zoneName}
                          </td>
                          <td className="py-3 pr-3 text-xs text-[var(--ros-ink)]">
                            {t.minCapacity}–{t.maxCapacity}
                          </td>
                          <td className="py-3 pr-3">
                            <div className="flex flex-wrap items-center gap-1.5">
                              <StatusBadge variant={pill.variant}>{pill.label}</StatusBadge>
                              {resObj ? (
                                <span className="text-xs text-[var(--ros-text-muted)]">
                                  {resObj.localStartTime} · {resObj.customerName} ({resObj.partySize}p)
                                </span>
                              ) : null}
                            </div>
                          </td>
                          <td className="py-3 text-right">
                            <ActionButton
                              variant={isSelected ? "primary" : "secondary"}
                              onClick={() => onSelectTable(t.id)}
                            >
                              {isSelected ? "Sélectionnée" : "Inspecter"}
                            </ActionButton>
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

        {/* Panneau latéral de détail et placement contrôlé (maquette 03) */}
        <div className="flex min-w-0 flex-col gap-4">
          <Card className="flex flex-col gap-4">
            {activeSelectedTable && selectedStatus ? (
              <div
                key={activeSelectedTable.id}
                className="ros-anim-panel-swap flex flex-col gap-4"
              >
                <div className="flex items-center justify-between gap-2">
                  <div>
                    <h3 className="text-base font-semibold text-[var(--ros-ink)]">
                      Table {activeSelectedTable.label}
                    </h3>
                    <p className="text-xs text-[var(--ros-text-muted)]">
                      {activeSelectedTable.minCapacity}–{activeSelectedTable.maxCapacity} places ·{" "}
                      {activeSelectedTable.zoneName}
                      {allow2D
                        ? ` · ${formatSavedTableCoordinates(activeSelectedTable.layout2d?.posX, activeSelectedTable.layout2d?.posY)}`
                        : ""}
                    </p>
                  </div>
                  <StatusBadge variant={statusPillInfo(selectedStatus.status).variant}>
                    {statusPillInfo(selectedStatus.status).label}
                  </StatusBadge>
                </div>

                {selectedStatus.block ? (
                  <AlertBanner variant="danger" title="Bloc d'occupation actif">
                    {selectedStatus.block.reason}
                  </AlertBanner>
                ) : null}

                {selectedStatus.reservation ? (
                  <div className="flex flex-col gap-3">
                    <dl className="divide-y divide-[var(--ros-border)] text-xs">
                      <div className="flex justify-between py-2">
                        <dt className="text-[var(--ros-text-muted)]">Réservation</dt>
                        <dd className="font-mono font-semibold text-[var(--ros-ink)]">
                          {selectedStatus.reservation.publicReference}
                        </dd>
                      </div>
                      <div className="flex justify-between py-2">
                        <dt className="text-[var(--ros-text-muted)]">Client</dt>
                        <dd className="font-semibold text-[var(--ros-ink)]">
                          {selectedStatus.reservation.customerName}
                        </dd>
                      </div>
                      <div className="flex justify-between py-2">
                        <dt className="text-[var(--ros-text-muted)]">Couverts</dt>
                        <dd className="font-semibold text-[var(--ros-ink)]">
                          {selectedStatus.reservation.partySize}
                        </dd>
                      </div>
                      <div className="flex justify-between py-2">
                        <dt className="text-[var(--ros-text-muted)]">Horaire</dt>
                        <dd className="font-semibold text-[var(--ros-ink)]">
                          {selectedStatus.reservation.localStartTime} →{" "}
                          {selectedStatus.reservation.localEndTime}
                        </dd>
                      </div>
                      <div className="flex justify-between py-2">
                        <dt className="text-[var(--ros-text-muted)]">Statut</dt>
                        <dd>
                          <StatusBadge
                            variant={reservationStateVariant(selectedStatus.reservation.state)}
                          >
                            {reservationStateLabel(selectedStatus.reservation.state)}
                          </StatusBadge>
                        </dd>
                      </div>
                    </dl>

                    {/* Actions autorisées sur cette réservation */}
                    <div className="flex flex-wrap gap-2">
                      {selectedStatus.reservation.state === "pending" &&
                      hasPerm("reservation:confirm") ? (
                        <ActionButton
                          variant="primary"
                          disabled={busy}
                          onClick={() =>
                            void onTransition(selectedStatus.reservation!, "confirm")
                          }
                        >
                          Confirmer
                        </ActionButton>
                      ) : null}
                      {selectedStatus.reservation.state === "pending" &&
                      hasPerm("reservation:reject") ? (
                        <ActionButton
                          variant="danger"
                          disabled={busy}
                          onClick={() =>
                            void onTransition(selectedStatus.reservation!, "reject")
                          }
                        >
                          Refuser
                        </ActionButton>
                      ) : null}
                      {selectedStatus.reservation.state === "confirmed" &&
                      hasPerm("reservation:checkin") ? (
                        <ActionButton
                          variant="primary"
                          disabled={busy}
                          onClick={() =>
                            void onTransition(selectedStatus.reservation!, "check-in")
                          }
                        >
                          Arrivée
                        </ActionButton>
                      ) : null}
                      {selectedStatus.reservation.state === "checked_in" &&
                      hasPerm("reservation:seat") ? (
                        <ActionButton
                          variant="primary"
                          disabled={busy}
                          onClick={() => void onTransition(selectedStatus.reservation!, "seat")}
                        >
                          Placer
                        </ActionButton>
                      ) : null}
                      {selectedStatus.reservation.state === "seated" &&
                      hasPerm("reservation:complete") ? (
                        <ActionButton
                          variant="secondary"
                          disabled={busy}
                          onClick={() =>
                            void onTransition(selectedStatus.reservation!, "complete")
                          }
                        >
                          Clôturer
                        </ActionButton>
                      ) : null}
                    </div>

                    {/* Réaffectation rapide vers une autre table libre */}
                    {hasPerm("reservation:reassign") && freeOtherTables.length > 0 ? (
                      <form
                        onSubmit={handleReassignFromTable}
                        className="flex flex-col gap-2 border-t border-[var(--ros-border)] pt-3"
                      >
                        <FieldSelect
                          id="floor-reassign-target"
                          label="Déplacer vers une autre table libre"
                          labelSize="xs"
                          value={reassignTargetTableId}
                          onChange={(e) => setReassignTargetTableId(e.target.value)}
                        >
                          <option value="">Choisir une table...</option>
                          {freeOtherTables.map((ft) => (
                            <option key={ft.id} value={ft.id}>
                              {ft.label} · {ft.zoneName} ({ft.minCapacity}–{ft.maxCapacity} pl.)
                            </option>
                          ))}
                        </FieldSelect>
                        <ActionButton
                          type="submit"
                          variant="secondary"
                          disabled={busy || !reassignTargetTableId}
                        >
                          Réaffecter (contrôle serveur)
                        </ActionButton>
                      </form>
                    ) : null}

                    <div className="flex flex-wrap gap-2 border-t border-[var(--ros-border)] pt-3">
                      <Link
                        href={`/app/reservations?reservationId=${selectedStatus.reservation.id}`}
                        className={getActionButtonClassName("secondary", "flex-1")}
                      >
                        Consulter la fiche
                      </Link>
                      <Link
                        href="/app/calendrier"
                        className={getActionButtonClassName("secondary", "flex-1")}
                      >
                        Calendrier
                      </Link>
                    </div>
                  </div>
                ) : selectedStatus.status === "free" ? (
                  <div className="flex flex-col gap-3">
                    <p className="text-xs text-[var(--ros-text-muted)]">
                      Table libre sur la fenêtre sélectionnée.
                    </p>
                    {canOperateTablePlacement && activeReservations.length > 0 ? (
                      <form onSubmit={handleAssignSubmit} className="flex flex-col gap-2">
                        <FieldSelect
                          id="floor-place-reservation"
                          label="Placer ou réaffecter une réservation ici"
                          labelSize="xs"
                          value={selectedReservationToPlace}
                          onChange={(e) => setSelectedReservationToPlace(e.target.value)}
                        >
                          <option value="">Sélectionner une réservation active...</option>
                          {activeReservations.map((resItem) => (
                            <option key={resItem.id} value={resItem.id}>
                              {resItem.localStartTime} · {resItem.customerName} (
                              {resItem.partySize}p · {resItem.tableLabels.join("+") || "sans table"}
                              )
                            </option>
                          ))}
                        </FieldSelect>
                        <ActionButton
                          type="submit"
                          variant="primary"
                          disabled={busy || !selectedReservationToPlace}
                        >
                          Affecter sur {activeSelectedTable.label}
                        </ActionButton>
                      </form>
                    ) : (
                      <Link
                        href="/app/reservations"
                        className={getActionButtonClassName("secondary")}
                      >
                        Ouvrir les réservations
                      </Link>
                    )}
                  </div>
                ) : !data.permissions.canReadReservations &&
                  (selectedStatus.status === "occupied" || selectedStatus.status === "pending") ? (
                  <p className="text-xs text-[var(--ros-text-muted)]">
                    Table réservée sur ce créneau. Les coordonnées client sont masquées faute de
                    permission <code className="font-mono">reservation:read</code>.
                  </p>
                ) : null}
              </div>
            ) : (
              <EmptyState
                title="Aucune table sélectionnée"
                description="Cliquez sur une table du plan ou de la liste pour consulter son occupation."
              />
            )}
          </Card>

          <AlertBanner variant="pending" title="Attribution sécurisée des tables">
            Chaque placement vérifie automatiquement le nombre de places et empêche toute double
            réservation sur la même table.
          </AlertBanner>
        </div>
      </div>
    </div>
  );
}
