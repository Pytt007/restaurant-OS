"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import type { MeResponseData } from "@ros/contracts";
import { ActionButton, AlertBanner, Card, FieldInput, NeutralBadge, StatusBadge } from "@ros/ui";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

interface FloorPayload {
  restaurant: {
    id: string;
    name: string;
    timezone: string;
    planCode: "starter" | "pro" | "premium";
  };
  entitlements: {
    maxActiveZones: number | null;
    floorPlan2D: boolean;
  };
  permissions: {
    canWriteTables: boolean;
    canWriteZones: boolean;
  };
  zones: Array<{
    id: string;
    name: string;
    isActive: boolean;
    sortOrder: number;
  }>;
  tables: Array<{
    id: string;
    zoneId: string;
    zoneName: string;
    zoneIsActive: boolean;
    label: string;
    minCapacity: number;
    maxCapacity: number;
    isActive: boolean;
    layout2d: {
      posX: number | null;
      posY: number | null;
      width: number | null;
      height: number | null;
      rotation: number | null;
    } | null;
  }>;
  combinations: Array<{
    id: string;
    name: string;
    minCapacity: number;
    totalCapacity: number;
    isActive: boolean;
    tableIds: string[];
    tableLabels: string[];
  }>;
  occupancyBlocks: Array<{
    id: string;
    tableId: string;
    tableLabel: string;
    startsAt: string;
    endsAt: string;
    reason: string;
    blockKind: string;
    active: boolean;
  }>;
}

/**
 * Écran L03 — Zones, tables, combinaisons explicites et blocs d'occupation [début, fin).
 * Starter : 1 zone active max + gestion en liste.
 * Pro/Premium : multi-zones + préparation des coordonnées 2D et aperçu de positionnement.
 */
export default function SallePage() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponseData | null>(null);
  const [data, setData] = useState<FloorPayload | null>(null);
  const [selectedZoneId, setSelectedZoneId] = useState<string>("all");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "danger"; message: string } | null>(
    null,
  );

  // Zone form
  const [zoneName, setZoneName] = useState("");

  // Table form
  const [tableZoneId, setTableZoneId] = useState("");
  const [tableLabel, setTableLabel] = useState("");
  const [tableMin, setTableMin] = useState("1");
  const [tableMax, setTableMax] = useState("4");
  const [tablePosX, setTablePosX] = useState("12");
  const [tablePosY, setTablePosY] = useState("20");

  // Combination form
  const [comboName, setComboName] = useState("");
  const [comboMin, setComboMin] = useState("4");
  const [comboTotal, setComboTotal] = useState("6");
  const [comboTableIds, setComboTableIds] = useState<Set<string>>(new Set());

  // Occupancy block form
  const [blockTableId, setBlockTableId] = useState("");
  const [blockDate, setBlockDate] = useState(() =>
    new Date(Date.now() + 24 * 60 * 60 * 1000).toISOString().slice(0, 10),
  );
  const [blockStart, setBlockStart] = useState("19:00");
  const [blockEnd, setBlockEnd] = useState("20:30");
  const [blockReason, setBlockReason] = useState("Table réservée VIP / maintenance");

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

    const res = await fetch(`/api/v1/restaurants/${rid}/tables`, { cache: "no-store" });
    if (!res.ok) {
      const errJson = (await res.json().catch(() => ({}))) as { error?: { message: string } };
      setFeedback({
        type: "danger",
        message: errJson.error?.message ?? "Impossible de charger la configuration de salle.",
      });
      return;
    }

    const json = (await res.json()) as { data: FloorPayload };
    setData(json.data);
    if (json.data.zones.length > 0 && !tableZoneId) {
      setTableZoneId(json.data.zones[0]!.id);
    }
    if (json.data.tables.length > 0 && !blockTableId) {
      setBlockTableId(json.data.tables[0]!.id);
    }
  }

  useEffect(() => {
    loadAll()
      .catch(() => setFeedback({ type: "danger", message: "Erreur de chargement de la salle." }))
      .finally(() => setLoading(false));
  }, []);

  async function handleCreateZone(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!me?.activeRestaurantId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/restaurants/${me.activeRestaurantId}/zones`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: zoneName.trim(), isActive: true }),
      });
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Création de zone refusée." });
        return;
      }
      setZoneName("");
      setFeedback({ type: "success", message: "Zone ajoutée avec succès." });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleZone(zoneId: string, nextActive: boolean) {
    if (!me?.activeRestaurantId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/restaurants/${me.activeRestaurantId}/zones/${zoneId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ isActive: nextActive }),
      });
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Modification refusée." });
        return;
      }
      setFeedback({ type: "success", message: "Statut de la zone mis à jour." });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateTable(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!me?.activeRestaurantId || !tableZoneId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const body: Record<string, unknown> = {
        zoneId: tableZoneId,
        label: tableLabel.trim(),
        minCapacity: Number(tableMin) || 1,
        maxCapacity: Number(tableMax) || 2,
        isActive: true,
      };
      if (data?.entitlements.floorPlan2D) {
        body.posX = Number(tablePosX) || 0;
        body.posY = Number(tablePosY) || 0;
        body.width = 110;
        body.height = 74;
        body.rotation = 0;
      }
      const res = await fetch(`/api/v1/restaurants/${me.activeRestaurantId}/tables`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Création de table refusée." });
        return;
      }
      setTableLabel("");
      setFeedback({ type: "success", message: "Table enregistrée." });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleTable(tableId: string, nextActive: boolean) {
    if (!me?.activeRestaurantId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/restaurants/${me.activeRestaurantId}/tables/${tableId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ isActive: nextActive }),
      });
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Modification refusée." });
        return;
      }
      setFeedback({ type: "success", message: "Statut de la table mis à jour." });
      await loadAll();
    } finally {
      setBusy(false);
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
    if (!me?.activeRestaurantId) return;
    if (comboTableIds.size < 2) {
      setFeedback({
        type: "danger",
        message: "Sélectionnez au moins 2 tables pour créer une combinaison explicite.",
      });
      return;
    }
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/restaurants/${me.activeRestaurantId}/table-combinations`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: comboName.trim(),
          tableIds: Array.from(comboTableIds),
          minCapacity: Number(comboMin) || 2,
          totalCapacity: Number(comboTotal) || 4,
          isActive: true,
        }),
      });
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Combinaison refusée." });
        return;
      }
      setComboName("");
      setComboTableIds(new Set());
      setFeedback({ type: "success", message: "Combinaison explicite créée." });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleCreateBlock(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!me?.activeRestaurantId || !blockTableId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const startsAt = new Date(`${blockDate}T${blockStart}:00.000Z`).toISOString();
      const endsAt = new Date(`${blockDate}T${blockEnd}:00.000Z`).toISOString();
      const res = await fetch(`/api/v1/restaurants/${me.activeRestaurantId}/occupancy-blocks`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          tableId: blockTableId,
          startsAt,
          endsAt,
          reason: blockReason.trim(),
        }),
      });
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Blocage refusé." });
        return;
      }
      setFeedback({ type: "success", message: "Bloc d'occupation posé sur l'intervalle [début, fin)." });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleReleaseBlock(blockId: string) {
    if (!me?.activeRestaurantId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${me.activeRestaurantId}/occupancy-blocks/${blockId}`,
        { method: "DELETE" },
      );
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Libération impossible." });
        return;
      }
      setFeedback({ type: "success", message: "Bloc d'occupation levé." });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  if (loading || !me) {
    return (
      <main className="mx-auto max-w-5xl px-4 py-8">
        <p className="text-sm text-[var(--ros-text-muted)]">Chargement de la salle...</p>
      </main>
    );
  }

  const visibleTables =
    data?.tables.filter((t) => selectedZoneId === "all" || t.zoneId === selectedZoneId) ?? [];

  return (
    <AppShellL02 me={me}>
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--ros-ink)]">Salle &amp; tables</h1>
          <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
            Structurez vos zones, tables, capacités, combinaisons explicites et blocages
            d&apos;occupation.
          </p>
        </div>
        {data ? (
          <NeutralBadge>
            {data.entitlements.floorPlan2D
              ? `${data.restaurant.planCode.toUpperCase()} · Multi-zones & Plan 2D`
              : "STARTER · 1 zone · Vue liste"}
          </NeutralBadge>
        ) : null}
      </header>

      {feedback ? <AlertBanner variant={feedback.type}>{feedback.message}</AlertBanner> : null}

      {data && !data.entitlements.floorPlan2D ? (
        <AlertBanner variant="pending" title="Limites de la formule Starter (DEC-009)">
          La formule Starter autorise 1 seule zone active et une gestion des tables en liste. Les
          zones multiples et la préparation du plan de salle 2D sont incluses en Pro et Premium.
        </AlertBanner>
      ) : null}

      {data ? (
        <>
          {/* 1. Zones */}
          <Card>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">Zones de salle</h2>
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
              <button
                type="button"
                onClick={() => setSelectedZoneId("all")}
                className={`min-h-[40px] rounded-[11px] border px-3 text-sm font-medium ${
                  selectedZoneId === "all"
                    ? "border-[#DCD1FF] bg-[var(--ros-neutral-badge-bg)] text-[var(--ros-neutral-badge-text)]"
                    : "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-ink)]"
                }`}
              >
                Toutes les zones ({data.tables.length})
              </button>
              {data.zones.map((z) => (
                <div
                  key={z.id}
                  className="inline-flex items-center gap-2 rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-1.5"
                >
                  <button
                    type="button"
                    onClick={() => setSelectedZoneId(z.id)}
                    className={`text-sm font-medium ${
                      selectedZoneId === z.id
                        ? "text-[var(--ros-brand-primary)]"
                        : "text-[var(--ros-ink)]"
                    }`}
                  >
                    {z.name}
                  </button>
                  <StatusBadge variant={z.isActive ? "success" : "pending"}>
                    {z.isActive ? "Active" : "Inactive"}
                  </StatusBadge>
                  {data.permissions.canWriteZones ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => handleToggleZone(z.id, !z.isActive)}
                      className="text-xs font-medium text-[var(--ros-text-muted)] underline"
                    >
                      {z.isActive ? "Désactiver" : "Activer"}
                    </button>
                  ) : null}
                </div>
              ))}
            </div>
          </Card>

          {/* 2. Tables */}
          <Card>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">Tables &amp; capacités</h2>
            {data.permissions.canWriteTables && data.zones.length > 0 ? (
              <form
                onSubmit={handleCreateTable}
                className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-6 lg:items-end"
              >
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="table-zone" className="text-sm font-medium text-[var(--ros-ink)]">
                    Zone
                  </label>
                  <select
                    id="table-zone"
                    value={tableZoneId}
                    onChange={(e) => setTableZoneId(e.target.value)}
                    className="min-h-[42px] w-full max-w-full rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 text-sm text-[var(--ros-ink)]"
                  >
                    {data.zones.map((z) => (
                      <option key={z.id} value={z.id}>
                        {z.name}
                      </option>
                    ))}
                  </select>
                </div>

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

                {data.entitlements.floorPlan2D ? (
                  <div className="grid grid-cols-2 gap-2">
                    <FieldInput
                      id="table-x"
                      label="X (%)"
                      type="number"
                      min={0}
                      max={90}
                      value={tablePosX}
                      onChange={(e) => setTablePosX(e.target.value)}
                    />
                    <FieldInput
                      id="table-y"
                      label="Y (%)"
                      type="number"
                      min={0}
                      max={85}
                      value={tablePosY}
                      onChange={(e) => setTablePosY(e.target.value)}
                    />
                  </div>
                ) : null}

                <ActionButton type="submit" disabled={busy}>
                  + Ajouter table
                </ActionButton>
              </form>
            ) : null}

            <div
              role="region"
              tabIndex={0}
              aria-label="Liste des tables de salle"
              className="mt-4 overflow-x-auto"
            >
              <table className="w-full min-w-[540px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                    <th className="py-2.5 pr-4">Table</th>
                    <th className="py-2.5 pr-4">Zone</th>
                    <th className="py-2.5 pr-4">Capacité</th>
                    {data.entitlements.floorPlan2D ? <th className="py-2.5 pr-4">Plan 2D</th> : null}
                    <th className="py-2.5 pr-4">Statut</th>
                    <th className="py-2.5 text-right">Action</th>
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
                            {t.layout2d?.posX !== null && t.layout2d?.posY !== null
                              ? `x:${t.layout2d?.posX}% · y:${t.layout2d?.posY}%`
                              : "Non placée"}
                          </td>
                        ) : null}
                        <td className="py-3 pr-4">
                          <StatusBadge variant={t.isActive ? "success" : "pending"}>
                            {t.isActive ? "Active" : "Inactive"}
                          </StatusBadge>
                        </td>
                        <td className="py-3 text-right">
                          {data.permissions.canWriteTables ? (
                            <ActionButton
                              variant="secondary"
                              disabled={busy}
                              onClick={() => handleToggleTable(t.id, !t.isActive)}
                            >
                              {t.isActive ? "Désactiver" : "Activer"}
                            </ActionButton>
                          ) : (
                            <span className="text-xs text-[var(--ros-text-muted)]">—</span>
                          )}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </Card>

          {/* 3. Aperçu Plan de salle 2D (Pro/Premium uniquement — préparation L03 sans actions Lot 4) */}
          {data.entitlements.floorPlan2D ? (
            <Card>
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                    Aperçu du plan de salle 2D (Pro / Premium)
                  </h2>
                  <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                    Visualisation des coordonnées 2D enregistrées pour préparer le placement du Lot
                    6.
                  </p>
                </div>
                <NeutralBadge>Pro / Premium</NeutralBadge>
              </div>

              <div
                role="region"
                tabIndex={0}
                aria-label="Aperçu du plan de salle 2D"
                className="mt-4 overflow-x-auto"
              >
                <div className="relative h-72 min-w-[560px] rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-bg)]">
                  {visibleTables.map((t, idx) => {
                    const leftPct = Math.min(82, Math.max(4, t.layout2d?.posX ?? (idx % 4) * 23 + 6));
                    const topPct = Math.min(72, Math.max(8, t.layout2d?.posY ?? Math.floor(idx / 4) * 34 + 12));
                    return (
                      <div
                        key={t.id}
                        style={{ left: `${leftPct}%`, top: `${topPct}%` }}
                        className={`absolute flex w-24 flex-col items-center justify-center rounded-[11px] border px-2 py-2 text-center shadow-[var(--ros-shadow-card)] ${
                          t.isActive
                            ? "border-[#CBEAD9] bg-[var(--ros-success-bg)] text-[var(--ros-success)]"
                            : "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-text-muted)]"
                        }`}
                      >
                        <strong className="text-sm font-semibold">{t.label}</strong>
                        <span className="text-[11px]">{t.maxCapacity} pl.</span>
                      </div>
                    );
                  })}
                </div>
              </div>
            </Card>
          ) : null}

          {/* 4. Combinaisons explicites */}
          <Card>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Combinaisons explicites de tables (DEC-063)
            </h2>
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
                        className={`inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-[11px] border px-3 text-xs font-medium ${
                          checked
                            ? "border-[#DCD1FF] bg-[var(--ros-neutral-badge-bg)] text-[var(--ros-neutral-badge-text)]"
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
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 py-2.5 text-sm"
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

          {/* 5. Blocs d'occupation manuels [début, fin) */}
          <Card>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Blocs d&apos;occupation manuels [début, fin)
            </h2>
            {data.permissions.canWriteTables && data.tables.length > 0 ? (
              <form
                onSubmit={handleCreateBlock}
                className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-5 lg:items-end"
              >
                <div className="flex flex-col gap-1.5">
                  <label htmlFor="block-table" className="text-sm font-medium text-[var(--ros-ink)]">
                    Table
                  </label>
                  <select
                    id="block-table"
                    value={blockTableId}
                    onChange={(e) => setBlockTableId(e.target.value)}
                    className="min-h-[42px] w-full max-w-full rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 text-sm text-[var(--ros-ink)]"
                  >
                    {data.tables.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label} ({t.zoneName})
                      </option>
                    ))}
                  </select>
                </div>

                <FieldInput
                  id="block-date"
                  label="Date (UTC)"
                  type="date"
                  required
                  value={blockDate}
                  onChange={(e) => setBlockDate(e.target.value)}
                />

                <FieldInput
                  id="block-start"
                  label="Début"
                  type="time"
                  required
                  value={blockStart}
                  onChange={(e) => setBlockStart(e.target.value)}
                />

                <FieldInput
                  id="block-end"
                  label="Fin"
                  type="time"
                  required
                  value={blockEnd}
                  onChange={(e) => setBlockEnd(e.target.value)}
                />

                <ActionButton type="submit" disabled={busy}>
                  Poser le bloc
                </ActionButton>

                <div className="sm:col-span-2 lg:col-span-5">
                  <FieldInput
                    id="block-reason"
                    label="Motif du blocage"
                    required
                    value={blockReason}
                    onChange={(e) => setBlockReason(e.target.value)}
                  />
                </div>
              </form>
            ) : null}

            <div className="mt-4 flex flex-col gap-2">
              {data.occupancyBlocks.length === 0 ? (
                <p className="text-xs text-[var(--ros-text-muted)]">
                  Aucun bloc d&apos;occupation actif.
                </p>
              ) : (
                data.occupancyBlocks.map((b) => (
                  <div
                    key={b.id}
                    className="flex flex-wrap items-center justify-between gap-2 rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 py-2.5 text-sm"
                  >
                    <div>
                      <strong className="text-[var(--ros-ink)]">{b.tableLabel}</strong> ·{" "}
                      <span className="text-xs text-[var(--ros-text-muted)]">
                        {new Date(b.startsAt).toISOString().slice(0, 16).replace("T", " ")} →{" "}
                        {new Date(b.endsAt).toISOString().slice(0, 16).replace("T", " ")} UTC ·{" "}
                        {b.reason}
                      </span>
                    </div>
                    {data.permissions.canWriteTables ? (
                      <ActionButton
                        variant="danger"
                        disabled={busy}
                        onClick={() => handleReleaseBlock(b.id)}
                      >
                        Lever le bloc
                      </ActionButton>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </Card>
        </>
      ) : null}
    </AppShellL02>
  );
}
