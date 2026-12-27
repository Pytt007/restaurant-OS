"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { FloorPlan2DBoard } from "@/components/l06/FloorPlan2DBoard";
import {
  FLOORPLAN_COORD_MAX,
  FLOORPLAN_COORD_MIN,
  formatSavedTableCoordinates,
} from "@/components/l06/floorplan-layout";
import { formatLocalDateTime } from "@/components/l06/reservation-format";
import { useFloorPlan } from "@/hooks/useFloorPlan";
import { useMeSession } from "@/hooks/useMeSession";
import { localDateTimeToUtc } from "@ros/domain";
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
import { useEffect, useState, type FormEvent } from "react";

/**
 * Écran Lot 3 + Lot 6 — `/app/salle` (maquette officielle `03_plan_salle_2d.html`).
 * - Starter : gestion en liste uniquement, sans plan de salle 2D interactif (DEC-009, 01_PRD §3).
 * - Pro / Premium : plan de salle 2D opérationnel positionné depuis les coordonnées L03,
 *   visualisation des statuts d'occupation réels et placement/réaffectation contrôlés côté serveur.
 * - Zéro `fetch()` direct dans la page : tous les appels passent par `useMeSession` et `useFloorPlan`.
 */
export default function SallePage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const restaurantId = me?.activeRestaurantId ?? null;

  const {
    date,
    setDate,
    serviceId,
    setServiceId,
    timeSlot,
    setTimeSlot,
    data,
    loading,
    busy,
    feedback,
    setFeedback,
    refresh,
    addZone,
    toggleZone,
    addTable,
    editTable,
    toggleTable,
    quickSetupFloorPlan,
    saveZoneLayout,
    addCombination,
    addBlock,
    removeBlock,
    runReservationTransition,
    assignReservationToTable,
  } = useFloorPlan(restaurantId);

  const [selectedZoneId, setSelectedZoneId] = useState<string>("all");
  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [workspaceMode, setWorkspaceMode] = useState<"exploitation" | "edition">("exploitation");
  const [showAdvancedSettings, setShowAdvancedSettings] = useState(false);

  // Formulaires de configuration L03
  const [zoneName, setZoneName] = useState("");
  const [tableZoneId, setTableZoneId] = useState("");
  const [tableLabel, setTableLabel] = useState("");
  const [tableMin, setTableMin] = useState("1");
  const [tableMax, setTableMax] = useState("4");
  const [autoOpenedSetup, setAutoOpenedSetup] = useState(false);
  // Édition d'une table existante
  const [editingTableId, setEditingTableId] = useState<string | null>(null);
  const [editTableZoneId, setEditTableZoneId] = useState("");
  const [editTableLabel, setEditTableLabel] = useState("");
  const [editTableMin, setEditTableMin] = useState("1");
  const [editTableMax, setEditTableMax] = useState("4");
  const [editTablePosX, setEditTablePosX] = useState("100");
  const [editTablePosY, setEditTablePosY] = useState("100");
  const [comboName, setComboName] = useState("");
  const [comboMin, setComboMin] = useState("4");
  const [comboTotal, setComboTotal] = useState("6");
  const [comboTableIds, setComboTableIds] = useState<Set<string>>(new Set());
  const [blockTableId, setBlockTableId] = useState("");
  const [blockDate, setBlockDate] = useState(() =>
    new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  );
  const [blockStart, setBlockStart] = useState("19:00");
  const [blockEnd, setBlockEnd] = useState("20:30");
  const [blockReason, setBlockReason] = useState("Table réservée VIP / maintenance");

  useEffect(() => {
    if (!data) return;
    if (!autoOpenedSetup && (data.zones.length === 0 || data.tables.length === 0)) {
      setShowAdvancedSettings(true);
      setAutoOpenedSetup(true);
    }
    if (data.zones.length > 0 && !tableZoneId) {
      setTableZoneId(data.zones[0]!.id);
    }
    if (data.tables.length > 0 && !blockTableId) {
      setBlockTableId(data.tables[0]!.id);
    }
    if (data.tables.length > 0 && !selectedTableId) {
      setSelectedTableId(data.tables[0]!.id);
    }
  }, [data, autoOpenedSetup, tableZoneId, blockTableId, selectedTableId]);

  async function handleCreateZone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const ok = await addZone(zoneName.trim());
    if (ok) setZoneName("");
  }

  async function handleCreateTable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!tableZoneId) return;
    const body: Record<string, unknown> = {
      zoneId: tableZoneId,
      label: tableLabel.trim(),
      minCapacity: Number(tableMin) || 1,
      maxCapacity: Number(tableMax) || 2,
      isActive: true,
    };
    if (data?.entitlements.floorPlan2D) {
      const idx = data.tables.length;
      body.posX = 80 + (idx % 4) * 150;
      body.posY = 80 + Math.floor(idx / 4) * 120;
      body.width = 110;
      body.height = 74;
      body.rotation = 0;
    }
    const ok = await addTable(body);
    if (ok) setTableLabel("");
  }

  function startEditTable(table: {
    id: string;
    zoneId: string;
    label: string;
    minCapacity: number;
    maxCapacity: number;
    layout2d?: { posX: number | null; posY: number | null } | null;
  }) {
    setEditingTableId(table.id);
    setEditTableZoneId(table.zoneId);
    setEditTableLabel(table.label);
    setEditTableMin(String(table.minCapacity));
    setEditTableMax(String(table.maxCapacity));
    setEditTablePosX(String(table.layout2d?.posX ?? 100));
    setEditTablePosY(String(table.layout2d?.posY ?? 100));
  }

  async function handleSaveEditTable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!editingTableId) return;
    const minCap = Number(editTableMin) || 1;
    const maxCap = Number(editTableMax) || minCap;
    if (maxCap < minCap) {
      setFeedback({
        type: "danger",
        message: "La capacité maximale doit être supérieure ou égale à la capacité minimale.",
      });
      return;
    }
    const payload: Record<string, unknown> = {
      zoneId: editTableZoneId,
      label: editTableLabel.trim(),
      minCapacity: minCap,
      maxCapacity: maxCap,
    };
    if (data?.entitlements.floorPlan2D) {
      payload.posX = Number(editTablePosX) || 0;
      payload.posY = Number(editTablePosY) || 0;
    }
    const ok = await editTable(editingTableId, payload);
    if (ok) {
      setEditingTableId(null);
    }
  }

  function toggleComboMember(tableId: string) {
    setComboTableIds((prev) => {
      const next = new Set(prev);
      if (next.has(tableId)) next.delete(tableId);
      else next.add(tableId);
      return next;
    });
  }

  async function handleCreateCombination(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (comboTableIds.size < 2) {
      setFeedback({
        type: "danger",
        message: "Sélectionnez au moins 2 tables pour créer une combinaison explicite.",
      });
      return;
    }
    const ok = await addCombination({
      name: comboName.trim(),
      tableIds: Array.from(comboTableIds),
      minCapacity: Number(comboMin) || 2,
      totalCapacity: Number(comboTotal) || 4,
      isActive: true,
    });
    if (ok) {
      setComboName("");
      setComboTableIds(new Set());
    }
  }

  async function handleCreateBlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!blockTableId) return;
    const tz = data?.restaurant.timezone ?? "Africa/Abidjan";
    const startsAt = localDateTimeToUtc(blockDate, blockStart, tz).toISOString();
    const endsAt = localDateTimeToUtc(blockDate, blockEnd, tz).toISOString();
    await addBlock({
      tableId: blockTableId,
      startsAt,
      endsAt,
      reason: blockReason.trim(),
    });
  }

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4" aria-label="Chargement de la salle">
        <Card className="flex flex-col gap-3">
          <LoadingSkeleton className="h-6 w-48" />
          <LoadingSkeleton className="h-4 w-80 max-w-full" />
        </Card>
      </div>
    );
  }

  const visibleTables =
    data?.tables.filter((t) => selectedZoneId === "all" || t.zoneId === selectedZoneId) ?? [];

  return (
    <AppShellL02 me={me}>
      <PageHeader
        eyebrow="Restaurant OS / Salle & tables"
        title={
          workspaceMode === "edition" && data?.entitlements.floorPlan2D
            ? "Salle & tables — Éditeur du plan de salle"
            : "Salle & tables"
        }
        description={
          workspaceMode === "edition" && data?.entitlements.floorPlan2D
            ? "Aménagez votre salle en glisser-déposer, ajustez les tables et zones, et enregistrez votre disposition."
            : "Suivez l'occupation de votre salle en direct et placez vos clients sans risque de doublon."
        }
        actions={
          data ? (
            <>
              <NeutralBadge>
                {data.entitlements.floorPlan2D
                  ? `${data.restaurant.planCode.toUpperCase()} · Multi-zones & Plan 2D`
                  : "STARTER · 1 zone · Vue liste"}
              </NeutralBadge>
              <ActionButton variant="secondary" disabled={loading} onClick={() => void refresh()}>
                Actualiser
              </ActionButton>
            </>
          ) : undefined
        }
      />

      {meError ? <AlertBanner variant="danger">{meError}</AlertBanner> : null}
      {feedback?.type === "danger" ? (
        <AlertBanner variant="danger">{feedback.message}</AlertBanner>
      ) : null}
      {feedback ? (
        <FloatingFeedbackToast
          variant={feedback.type}
          message={feedback.message}
          onDismiss={() => setFeedback(null)}
        />
      ) : null}

      {data && !data.entitlements.floorPlan2D ? (
        <AlertBanner variant="pending" title="Limites de la formule Starter">
          La formule Starter autorise 1 seule zone active et une gestion des tables en liste (sans
          plan de salle 2D interactif). Le plan de salle 2D et le multi-zones sont inclus en Pro et
          Premium.
        </AlertBanner>
      ) : null}

      {loading && !data ? (
        <div className="flex flex-col gap-4" aria-label="Chargement du plan de salle">
          <Card className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <LoadingSkeleton className="h-10 w-full" />
            <LoadingSkeleton className="h-10 w-full" />
            <LoadingSkeleton className="h-10 w-full" />
          </Card>
          <Card className="flex flex-col gap-3">
            <LoadingSkeleton className="h-6 w-48" />
            <LoadingSkeleton className="h-[320px] w-full" />
          </Card>
        </div>
      ) : null}

      {data ? (
        <>
          {/* Démarrage rapide en 1 clic si la salle est encore vide */}
          {data.tables.length === 0 &&
          data.permissions.canWriteTables &&
          (data.zones.length > 0 || data.permissions.canWriteZones) ? (
            <Card className="border-[var(--ros-brand-accent)]/35 bg-gradient-to-br from-[#FFFDF7] to-[#FFFFFF]">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <p className="text-[11px] font-bold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                    Gain de temps
                  </p>
                  <h2 className="mt-0.5 text-base font-semibold text-[var(--ros-ink)]">
                    Démarrer votre salle en 1 clic
                  </h2>
                  <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                    Crée automatiquement{" "}
                    {data.zones.length === 0 ? "« Salle principale » et " : ""}6 tables prêtes à
                    l&apos;emploi (T01 à T06, de 2 à 6 places), modifiables ensuite.
                  </p>
                </div>
                <ActionButton
                  variant="accent"
                  disabled={busy}
                  onClick={() =>
                    void quickSetupFloorPlan(
                      data.zones[0]?.id ?? null,
                      Boolean(data.entitlements.floorPlan2D),
                    )
                  }
                >
                  {busy ? "Création en cours..." : "Créer 6 tables en 1 clic"}
                </ActionButton>
              </div>
            </Card>
          ) : null}

          {/* Sélecteur de fenêtre opérationnelle L06 (visible en Mode Exploitation) */}
          {workspaceMode !== "edition" ? (
            <Card>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3 lg:items-end">
                <FieldInput
                  id="floor-date"
                  label="Date de service"
                  type="date"
                  value={date}
                  onChange={(e) => setDate(e.target.value)}
                />
                <FieldSelect
                  id="floor-service"
                  label="Service"
                  value={serviceId}
                  onChange={(e) => setServiceId(e.target.value)}
                >
                  <option value="">Toute la journée opérationnelle</option>
                  {(data.occupancy?.services ?? []).map((svc) => (
                    <option key={svc.id} value={svc.id}>
                      {svc.serviceName} ({svc.localStart} → {svc.localEnd}
                      {svc.crossesMidnight ? " +1j" : ""})
                    </option>
                  ))}
                </FieldSelect>
                <FieldInput
                  id="floor-time"
                  label="Heure précise (facultatif)"
                  type="time"
                  value={timeSlot}
                  onChange={(e) => setTimeSlot(e.target.value)}
                />
              </div>
            </Card>
          ) : null}

          {/* Plan de salle 2D opérationnel & Éditeur (Pro/Premium) ou vue liste opérationnelle (Starter) */}
          <FloorPlan2DBoard
            data={data}
            selectedZoneId={selectedZoneId}
            onSelectZone={setSelectedZoneId}
            selectedTableId={selectedTableId}
            onSelectTable={setSelectedTableId}
            busy={busy}
            workspaceMode={workspaceMode}
            onWorkspaceModeChange={setWorkspaceMode}
            onSaveZoneLayout={saveZoneLayout}
            onAddZone={addZone}
            onTransition={runReservationTransition}
            onAssignToTable={assignReservationToTable}
          />

          {/* Séparation claire entre le pilotage du service et les réglages avancés de la salle */}
          <section
            aria-label="Réglages avancés de la salle"
            className="flex flex-col gap-4 rounded-[var(--ros-radius-card)] border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] p-4 sm:p-5"
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div className="min-w-0">
                <p className="text-[11px] font-bold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                  Réglages avancés
                </p>
                <h2 className="mt-0.5 text-base font-semibold text-[var(--ros-ink)]">
                  Configuration de la salle
                </h2>
                <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                  {data.zones.length} espace(s) · {data.tables.length} table(s) ·{" "}
                  {data.combinations.length} jumelage(s) · {data.occupancyBlocks.length} blocage(s)
                  actif(s)
                </p>
              </div>
              <ActionButton
                variant="secondary"
                aria-expanded={showAdvancedSettings}
                aria-controls="salle-advanced-settings-panel"
                onClick={() => setShowAdvancedSettings((prev) => !prev)}
              >
                {showAdvancedSettings ? "Masquer les réglages" : "Afficher les réglages"}
              </ActionButton>
            </div>

            <div
              id="salle-advanced-settings-panel"
              className="ros-collapsible"
              data-open={showAdvancedSettings ? "true" : "false"}
              aria-hidden={!showAdvancedSettings}
            >
              <div className="ros-collapsible-inner">
                <div className="flex flex-col gap-4 pt-1">
                  {/* Espaces & zones de salle */}
                  <Card>
                    <h3 className="text-base font-semibold text-[var(--ros-ink)]">
                      Espaces &amp; zones de salle
                    </h3>
            {data.permissions.canWriteZones ? (
              <form
                onSubmit={handleCreateZone}
                className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_auto] sm:items-end"
              >
                <FieldInput
                  id="zone-name"
                  label="Nom de la zone"
                  required
                  value={zoneName}
                  onChange={(e) => setZoneName(e.target.value)}
                  placeholder="Ex. Salle principale, Terrasse, Salon privé"
                />
                <ActionButton type="submit" disabled={busy}>
                  + Ajouter une zone
                </ActionButton>
              </form>
            ) : null}

            <div className="mt-4 flex flex-wrap gap-2">
              {data.zones.map((z) => (
                <div
                  key={z.id}
                  className="inline-flex items-center gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-1.5"
                >
                  <span className="text-sm font-medium text-[var(--ros-ink)]">{z.name}</span>
                  <StatusBadge variant={z.isActive ? "success" : "pending"}>
                    {z.isActive ? "Active" : "Inactive"}
                  </StatusBadge>
                  {data.permissions.canWriteZones ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void toggleZone(z.id, !z.isActive)}
                      className="text-xs font-medium text-[var(--ros-text-muted)] underline"
                    >
                      {z.isActive ? "Désactiver" : "Activer"}
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          </Card>

          {/* Tables & nombre de places */}
          <Card>
            <h3 className="text-base font-semibold text-[var(--ros-ink)]">
              Tables &amp; nombre de places
            </h3>
            {data.permissions.canWriteTables && data.zones.length > 0 ? (
              <form
                onSubmit={handleCreateTable}
                className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 xl:items-end"
              >
                <FieldSelect
                  id="table-zone"
                  label="Zone"
                  value={tableZoneId}
                  onChange={(e) => setTableZoneId(e.target.value)}
                >
                  {data.zones.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name}
                    </option>
                  ))}
                </FieldSelect>

                <FieldInput
                  id="table-label"
                  label="Libellé"
                  required
                  value={tableLabel}
                  onChange={(e) => setTableLabel(e.target.value)}
                  placeholder="T01"
                />

                <FieldInput
                  id="table-min"
                  label="Min couverts"
                  type="number"
                  min={1}
                  max={100}
                  required
                  value={tableMin}
                  onChange={(e) => setTableMin(e.target.value)}
                />

                <FieldInput
                  id="table-max"
                  label="Max couverts"
                  type="number"
                  min={1}
                  max={100}
                  required
                  value={tableMax}
                  onChange={(e) => setTableMax(e.target.value)}
                />

                <ActionButton type="submit" disabled={busy}>
                  + Ajouter table
                </ActionButton>
              </form>
            ) : null}

            {/* Formulaire d'édition d'une table existante */}
            {data.permissions.canWriteTables && editingTableId ? (
              <form
                onSubmit={handleSaveEditTable}
                aria-label="Modifier une table existante"
                className="mt-4 flex flex-col gap-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-brand-primary)] bg-[var(--ros-bg)] p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-xs font-semibold tracking-wide text-[var(--ros-brand-primary)] uppercase">
                    Modification de la table « {editTableLabel || "—"} »
                  </p>
                  <button
                    type="button"
                    onClick={() => setEditingTableId(null)}
                    className="text-xs font-medium text-[var(--ros-text-muted)] hover:underline"
                  >
                    Annuler
                  </button>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4 xl:items-end">
                  <FieldSelect
                    id="edit-table-zone"
                    label="Zone"
                    value={editTableZoneId}
                    onChange={(e) => setEditTableZoneId(e.target.value)}
                  >
                    {data.zones.map((z) => (
                      <option key={z.id} value={z.id}>
                        {z.name}
                      </option>
                    ))}
                  </FieldSelect>
                  <FieldInput
                    id="edit-table-label"
                    label="Libellé"
                    required
                    value={editTableLabel}
                    onChange={(e) => setEditTableLabel(e.target.value)}
                  />
                  <FieldInput
                    id="edit-table-min"
                    label="Min couverts"
                    type="number"
                    min={1}
                    max={100}
                    required
                    value={editTableMin}
                    onChange={(e) => setEditTableMin(e.target.value)}
                  />
                  <FieldInput
                    id="edit-table-max"
                    label="Max couverts"
                    type="number"
                    min={1}
                    max={100}
                    required
                    value={editTableMax}
                    onChange={(e) => setEditTableMax(e.target.value)}
                  />
                  {data.entitlements.floorPlan2D ? (
                    <div className="grid grid-cols-2 gap-2 sm:col-span-2">
                      <FieldInput
                        id="edit-table-x"
                        label="Position horizontale"
                        type="number"
                        min={FLOORPLAN_COORD_MIN}
                        max={FLOORPLAN_COORD_MAX}
                        step={10}
                        value={editTablePosX}
                        onChange={(e) => setEditTablePosX(e.target.value)}
                      />
                      <FieldInput
                        id="edit-table-y"
                        label="Position verticale"
                        type="number"
                        min={FLOORPLAN_COORD_MIN}
                        max={FLOORPLAN_COORD_MAX}
                        step={10}
                        value={editTablePosY}
                        onChange={(e) => setEditTablePosY(e.target.value)}
                      />
                    </div>
                  ) : null}
                  <div className="flex flex-wrap gap-2 sm:col-span-2 xl:col-span-2">
                    <ActionButton type="submit" disabled={busy}>
                      Enregistrer la table
                    </ActionButton>
                    <ActionButton
                      type="button"
                      variant="secondary"
                      disabled={busy}
                      onClick={() => setEditingTableId(null)}
                    >
                      Annuler
                    </ActionButton>
                  </div>
                </div>
              </form>
            ) : null}

            {/* Vue cartes mobile (< 640px) — FIX-09 */}
            <div className="mt-4 flex flex-col gap-2.5 sm:hidden" aria-label="Liste des tables">
              {visibleTables.length === 0 ? (
                <p className="py-3 text-xs text-[var(--ros-text-muted)]">
                  Aucune table dans cette sélection.
                </p>
              ) : (
                visibleTables.map((t) => (
                  <div
                    key={t.id}
                    className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3 text-xs"
                  >
                    <div className="flex items-start justify-between gap-2">
                      <div>
                        <p className="text-sm font-semibold text-[var(--ros-ink)]">{t.label}</p>
                        <p className="text-[var(--ros-text-muted)]">
                          {t.zoneName} · {t.minCapacity} – {t.maxCapacity} places
                        </p>
                      </div>
                      <StatusBadge variant={t.isActive ? "success" : "pending"}>
                        {t.isActive ? "Active" : "Inactive"}
                      </StatusBadge>
                    </div>
                    {data.entitlements.floorPlan2D ? (
                      <p className="mt-1.5 text-[11px] text-[var(--ros-text-muted)]">
                        Plan 2D : {formatSavedTableCoordinates(t.layout2d?.posX, t.layout2d?.posY)}
                      </p>
                    ) : null}
                    {data.permissions.canWriteTables ? (
                      <div className="mt-2.5 flex gap-2">
                        <ActionButton
                          variant="secondary"
                          disabled={busy}
                          onClick={() => startEditTable(t)}
                          className="flex-1"
                        >
                          Modifier
                        </ActionButton>
                        <ActionButton
                          variant="secondary"
                          disabled={busy}
                          onClick={() => void toggleTable(t.id, !t.isActive)}
                          className="flex-1"
                        >
                          {t.isActive ? "Désactiver" : "Activer"}
                        </ActionButton>
                      </div>
                    ) : null}
                  </div>
                ))
              )}
            </div>

            {/* Vue tableau desktop/tablette (>= 640px) */}
            <div className="hidden sm:block">
              <DataTable ariaLabel="Liste de configuration des tables" minWidthClass="min-w-[540px]">
                <thead>
                  <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                    <th scope="col" className="py-2.5 pr-4">
                      Table
                    </th>
                    <th scope="col" className="py-2.5 pr-4">
                      Zone
                    </th>
                    <th scope="col" className="py-2.5 pr-4">
                      Capacité
                    </th>
                    {data.entitlements.floorPlan2D ? (
                      <th scope="col" className="py-2.5 pr-4">
                        Plan 2D
                      </th>
                    ) : null}
                    <th scope="col" className="py-2.5 pr-4">
                      Statut
                    </th>
                    <th scope="col" className="py-2.5 text-right">
                      Action
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {visibleTables.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="py-4 text-xs text-[var(--ros-text-muted)]">
                        Aucune table dans cette sélection.
                      </td>
                    </tr>
                  ) : (
                    visibleTables.map((t) => (
                      <tr
                        key={t.id}
                        className="border-b border-[var(--ros-border)] last:border-b-0"
                      >
                        <td className="py-3 pr-4 font-semibold text-[var(--ros-ink)]">{t.label}</td>
                        <td className="py-3 pr-4 text-[var(--ros-ink)]">{t.zoneName}</td>
                        <td className="py-3 pr-4 text-[var(--ros-text-muted)]">
                          {t.minCapacity} – {t.maxCapacity} places
                        </td>
                        {data.entitlements.floorPlan2D ? (
                          <td className="py-3 pr-4 text-xs text-[var(--ros-text-muted)]">
                            {formatSavedTableCoordinates(t.layout2d?.posX, t.layout2d?.posY)}
                          </td>
                        ) : null}
                        <td className="py-3 pr-4">
                          <StatusBadge variant={t.isActive ? "success" : "pending"}>
                            {t.isActive ? "Active" : "Inactive"}
                          </StatusBadge>
                        </td>
                        <td className="py-3 text-right">
                          {data.permissions.canWriteTables ? (
                            <div className="inline-flex flex-wrap justify-end gap-2">
                              <ActionButton
                                variant="secondary"
                                disabled={busy}
                                aria-label={`Modifier ${t.label}`}
                                onClick={() => startEditTable(t)}
                              >
                                Modifier
                              </ActionButton>
                              <ActionButton
                                variant="secondary"
                                disabled={busy}
                                onClick={() => void toggleTable(t.id, !t.isActive)}
                              >
                                {t.isActive ? "Désactiver" : "Activer"}
                              </ActionButton>
                            </div>
                          ) : (
                            <span className="text-xs text-[var(--ros-text-muted)]">—</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </DataTable>
            </div>
          </Card>

          {/* Tables jumelées */}
          <Card>
            <h3 className="text-base font-semibold text-[var(--ros-ink)]">
              Tables jumelées (grands groupes)
            </h3>
            <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
              Indiquez les tables pouvant être réunies pour accueillir les grandes tablées.
            </p>
            {data.permissions.canWriteTables && data.tables.length >= 2 ? (
              <form onSubmit={handleCreateCombination} className="mt-4 flex flex-col gap-3">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                  <FieldInput
                    id="combo-name"
                    label="Nom de la combinaison"
                    required
                    value={comboName}
                    onChange={(e) => setComboName(e.target.value)}
                    placeholder="Ex. T01 + T02"
                  />
                  <FieldInput
                    id="combo-min"
                    label="Min couverts"
                    type="number"
                    min={2}
                    max={200}
                    required
                    value={comboMin}
                    onChange={(e) => setComboMin(e.target.value)}
                  />
                  <FieldInput
                    id="combo-total"
                    label="Capacité totale"
                    type="number"
                    min={2}
                    max={200}
                    required
                    value={comboTotal}
                    onChange={(e) => setComboTotal(e.target.value)}
                  />
                </div>
                <div className="flex flex-wrap gap-2">
                  {data.tables.map((t) => {
                    const checked = comboTableIds.has(t.id);
                    return (
                      <label
                        key={t.id}
                        className={`inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-[var(--ros-radius-control)] border px-3 text-xs font-medium ${
                          checked
                            ? "border-[var(--ros-neutral-active-border)] bg-[var(--ros-neutral-badge-bg)] text-[var(--ros-neutral-badge-text)]"
                            : "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-ink)]"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={checked}
                          onChange={() => toggleComboMember(t.id)}
                          className="h-4 w-4 accent-[var(--ros-brand-primary)]"
                        />
                        {t.label} ({t.maxCapacity} pl.)
                      </label>
                    );
                  })}
                </div>
                <div>
                  <ActionButton type="submit" disabled={busy}>
                    + Enregistrer la combinaison
                  </ActionButton>
                </div>
              </form>
            ) : null}

            <div className="mt-4 flex flex-col gap-2">
              {data.combinations.length === 0 ? (
                <p className="text-xs text-[var(--ros-text-muted)]">
                  Aucune combinaison explicite configurée.
                </p>
              ) : (
                data.combinations.map((c) => (
                  <div
                    key={c.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 py-2.5 text-sm"
                  >
                    <div>
                      <strong className="text-[var(--ros-ink)]">{c.name}</strong>{" "}
                      <span className="text-xs text-[var(--ros-text-muted)]">
                        ({c.tableLabels.join(" + ")} · {c.minCapacity}–{c.totalCapacity} places)
                      </span>
                    </div>
                    <StatusBadge variant={c.isActive ? "success" : "pending"}>
                      {c.isActive ? "Active" : "Inactive"}
                    </StatusBadge>
                  </div>
                ))
              )}
            </div>
          </Card>

          {/* Blocages ponctuels */}
          <Card>
            <h3 className="text-base font-semibold text-[var(--ros-ink)]">
              Bloquer une table ponctuellement
            </h3>
            <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
              Rendez une table indisponible à la réservation en ligne sur un créneau précis (table
              privatisée, réservée en interne ou en maintenance · fuseau {data.restaurant.timezone}).
            </p>
            {data.permissions.canWriteTables && data.tables.length > 0 ? (
              <form
                onSubmit={handleCreateBlock}
                className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3 xl:items-end"
              >
                <FieldSelect
                  id="block-table"
                  label="Table"
                  value={blockTableId}
                  onChange={(e) => setBlockTableId(e.target.value)}
                >
                  {data.tables.map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.label} ({t.zoneName})
                    </option>
                  ))}
                </FieldSelect>

                <FieldInput
                  id="block-date"
                  label="Date"
                  type="date"
                  required
                  value={blockDate}
                  onChange={(e) => setBlockDate(e.target.value)}
                />

                <FieldInput
                  id="block-start"
                  label="De"
                  type="time"
                  required
                  value={blockStart}
                  onChange={(e) => setBlockStart(e.target.value)}
                />

                <FieldInput
                  id="block-end"
                  label="À"
                  type="time"
                  required
                  value={blockEnd}
                  onChange={(e) => setBlockEnd(e.target.value)}
                />

                <div className="sm:col-span-2 xl:col-span-2">
                  <FieldInput
                    id="block-reason"
                    label="Motif"
                    required
                    value={blockReason}
                    onChange={(e) => setBlockReason(e.target.value)}
                  />
                </div>

                <div className="sm:col-span-2 xl:col-span-3">
                  <ActionButton type="submit" disabled={busy}>
                    Bloquer la table
                  </ActionButton>
                </div>
              </form>
            ) : null}

            <div className="mt-4 flex flex-col gap-2">
              {data.occupancyBlocks.length === 0 ? (
                <p className="text-xs text-[var(--ros-text-muted)]">
                  Aucun blocage actif.
                </p>
              ) : (
                data.occupancyBlocks.map((b) => (
                  <div
                    key={b.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 py-2.5 text-xs"
                  >
                    <div>
                      <strong className="text-[var(--ros-ink)]">{b.tableLabel}</strong> ·{" "}
                      <span className="text-[var(--ros-text-muted)]">
                        {formatLocalDateTime(b.startsAt, data.restaurant.timezone)} →{" "}
                        {formatLocalDateTime(b.endsAt, data.restaurant.timezone)}
                      </span>{" "}
                      · <span className="text-[var(--ros-ink)]">{b.reason}</span>
                    </div>
                    {data.permissions.canWriteTables ? (
                      <ActionButton
                        variant="danger"
                        disabled={busy}
                        onClick={() => void removeBlock(b.id)}
                      >
                        Lever le blocage
                      </ActionButton>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </Card>
                </div>
              </div>
            </div>
          </section>
        </>
      ) : null}

      <FloatingFeedbackToast
        variant={feedback?.type ?? (meError ? "danger" : "success")}
        message={feedback?.message ?? meError}
        onDismiss={() => setFeedback(null)}
      />
    </AppShellL02>
  );
}
