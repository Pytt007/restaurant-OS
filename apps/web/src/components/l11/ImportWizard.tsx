"use client";

import type {
  ImportColumnMappingEntryDto,
  ImportEntityKindDto,
  ImportJobDto,
  ImportJobsListDto,
  ImportResultsPageDto,
} from "@ros/contracts";
import { IMPORT_FIELD_WHITELIST } from "@ros/domain";
import {
  ActionButton,
  AlertBanner,
  Card,
  DataTable,
  EmptyState,
  FieldInput,
  FieldSelect,
  NeutralBadge,
  PageHeader,
  StatCard,
  StatusBadge,
  getActionButtonClassName,
} from "@ros/ui";
import Link from "next/link";
import { useEffect, useMemo, useState } from "react";

const ENTITY_LABELS: Record<ImportEntityKindDto, string> = {
  customers: "Fiches clients",
  reservations_history: "Réservations historiques (0 unité Starter)",
  reservations_future: "Réservations futures (allocation + quota)",
  zones_tables: "Zones & tables de salle (avec géométrie 2D)",
  schedules: "Horaires & services",
  zone_floor_elements: "Éléments du plan de salle 2D (décor & architecture)",
};

const FIELD_LABELS: Record<string, string> = {
  external_id: "Identifiant externe (optionnel)",
  name: "Nom complet *",
  phone: "Téléphone E.164 (+225...)",
  email: "Adresse e-mail",
  notes: "Notes ordinaires (opt-in)",
  marketing_opt_in: "Préférence marketing",
  consent_proof: "Preuve de consentement",
  customer_name: "Nom client *",
  customer_external_id: "ID client externe",
  customer_phone: "Téléphone client (+225...)",
  customer_email: "E-mail client",
  starts_at: "Date & heure début (ISO) *",
  party_size: "Couverts *",
  state: "Statut",
  duration_minutes: "Durée (60..180 min)",
  service_name: "Nom du service",
  table_label: "Table cible",
  zone_name: "Zone cible",
  min_capacity: "Capacité min *",
  max_capacity: "Capacité max *",
  is_active: "Actif (oui/non)",
  plan_width: "Largeur du plan 2D (400..5000)",
  plan_height: "Hauteur du plan 2D (300..5000)",
  shape: "Forme 2D (square / rectangle / round)",
  pos_x: "Position X (0..5000)",
  pos_y: "Position Y (0..5000)",
  width: "Largeur 2D",
  height: "Hauteur 2D",
  rotation: "Rotation (-360..360°)",
  is_locked: "Verrouillé sur le plan (oui/non)",
  kind: "Type d'élément 2D (wall, counter, plant...)",
  label: "Libellé de l'élément",
  z_index: "Ordre d'affichage (z_index)",
  weekday: "Jour (0=Dim..6=Sam) *",
  local_start: "Heure début (HH:MM) *",
  local_end: "Heure fin (HH:MM) *",
};

const WIZARD_STEPS = [
  { num: 1, label: "Fichier" },
  { num: 2, label: "Données" },
  { num: 3, label: "Correspondance" },
  { num: 4, label: "Vérification" },
  { num: 5, label: "Confirmation" },
  { num: 6, label: "Résultat" },
] as const;

function previewRowStatusLabelFr(status: string): string {
  switch (status) {
    case "ready":
      return "Prête";
    case "duplicate_potential":
      return "Doublon potentiel";
    case "duplicate_existing":
      return "Déjà présente";
    case "conflict":
      return "Conflit";
    case "invalid":
      return "Invalide";
    case "to_review":
      return "À vérifier";
    case "excluded":
      return "Exclue";
    default:
      return status;
  }
}

function importJobStatusLabelFr(status: string): string {
  switch (status) {
    case "created":
      return "Créé";
    case "uploaded":
      return "Fichier chargé";
    case "mapped":
      return "Colonnes associées";
    case "previewed":
      return "Prévisualisé";
    case "completed":
      return "Terminé";
    case "failed":
      return "Échec";
    case "expired":
      return "Expiré";
    default:
      return status;
  }
}

function resolveWizardStep(job: ImportJobDto | null, confirming: boolean): number {
  if (!job) return 1;
  if (job.status === "completed") return 6;
  if (job.status === "previewed") return confirming ? 5 : 4;
  if (job.status === "uploaded" || job.status === "mapped") return 3;
  return 1;
}

function autoSuggestMapping(
  entityKind: ImportEntityKindDto,
  headers: readonly string[],
): Record<string, string> {
  const spec = IMPORT_FIELD_WHITELIST[entityKind];
  const allFields = [...spec.required, ...spec.optional];
  const result: Record<string, string> = {};
  for (const field of allFields) {
    const exact = headers.find((h) => h.trim().toLowerCase() === field);
    if (exact) {
      result[field] = exact;
      continue;
    }
    const partial = headers.find((h) => {
      const low = h.trim().toLowerCase();
      if (field === "name" || field === "customer_name") {
        return low.includes("nom") || low.includes("name") || low.includes("client");
      }
      if (field === "phone" || field === "customer_phone") {
        return low.includes("tel") || low.includes("phone") || low.includes("mobile");
      }
      if (field === "email" || field === "customer_email") {
        return low.includes("mail");
      }
      if (field === "starts_at") {
        return low.includes("date") || low.includes("debut") || low.includes("start");
      }
      if (field === "party_size") {
        return low.includes("couvert") || low.includes("pers") || low.includes("party") || low.includes("pax");
      }
      if (field === "state") {
        return low.includes("statut") || low.includes("etat") || low.includes("status");
      }
      if (field === "external_id") {
        return low.includes("ref") || low === "id" || low.includes("external");
      }
      if (field === "table_label" && entityKind === "zones_tables") {
        return low === "label" || low.includes("table");
      }
      if (field === "zone_name") {
        return low === "zone" || low.includes("zone_name");
      }
      return false;
    });
    if (partial) result[field] = partial;
  }
  return result;
}

export interface ImportWizardProps {
  listData: ImportJobsListDto | null;
  activeJob: ImportJobDto | null;
  resultsPage: ImportResultsPageDto | null;
  loading: boolean;
  submitting: boolean;
  error: string | null;
  feedback: string | null;
  onStartAndUpload: (params: {
    sourceLabel: string;
    entityKind: ImportEntityKindDto;
    sourceTimezone: string;
    file?: File | null;
    pastedCsv?: string;
  }) => void;
  onSaveMappingAndPreview: (params: {
    entityKind: ImportEntityKindDto;
    sourceTimezone: string;
    includeOrdinaryNotes: boolean;
    mappings: ImportColumnMappingEntryDto[];
  }) => void;
  onRePreview: (excludeRowNumbers: number[]) => void;
  onCommit: (params: { selectedRowNumbers: number[]; currentPassword?: string }) => void;
  onSelectExistingJob: (job: ImportJobDto) => void;
  onResetWizard: () => void;
}

/**
 * Assistant d'import 6 étapes V4.2 (maquette `18_import_donnees.html`, DEC-082..090).
 * Composant pur sans `fetch()` direct, 100 % tokenisé ClickUp V0.4.
 */
export function ImportWizard({
  listData,
  activeJob,
  resultsPage,
  loading,
  submitting,
  error,
  feedback,
  onStartAndUpload,
  onSaveMappingAndPreview,
  onRePreview,
  onCommit,
  onSelectExistingJob,
  onResetWizard,
}: ImportWizardProps) {
  const defaultTz = listData?.restaurant.timezone ?? "Africa/Abidjan";
  const [sourceLabel, setSourceLabel] = useState("Migration fichier CSV");
  const [entityKind, setEntityKind] = useState<ImportEntityKindDto>("customers");
  const [sourceTimezone, setSourceTimezone] = useState(defaultTz);
  const [includeOrdinaryNotes, setIncludeOrdinaryNotes] = useState(false);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [pastedCsv, setPastedCsv] = useState("");
  const [mappingMap, setMappingMap] = useState<Record<string, string>>({});
  const [confirming, setConfirming] = useState(false);
  const [confirmNoNotifications, setConfirmNoNotifications] = useState(false);
  const [confirmOwnerResponsibility, setConfirmOwnerResponsibility] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");

  useEffect(() => {
    if (activeJob?.entityKind) {
      setEntityKind(activeJob.entityKind);
    }
    if (activeJob?.sourceTimezone) {
      setSourceTimezone(activeJob.sourceTimezone);
    }
    if (activeJob && activeJob.detectedHeaders.length > 0) {
      if (activeJob.mappings.length > 0) {
        const next: Record<string, string> = {};
        for (const m of activeJob.mappings) {
          next[m.targetField] = m.sourceColumn;
        }
        setMappingMap(next);
      } else {
        setMappingMap(
          autoSuggestMapping(activeJob.entityKind ?? entityKind, activeJob.detectedHeaders),
        );
      }
    }
    if (activeJob?.status !== "previewed") {
      setConfirming(false);
    }
  }, [activeJob, entityKind]);

  const currentStep = resolveWizardStep(activeJob, confirming);
  const fieldSpec = IMPORT_FIELD_WHITELIST[entityKind];
  const allAllowedFields = useMemo(
    () => [...fieldSpec.required, ...fieldSpec.optional],
    [fieldSpec],
  );

  const actionableRowNumbers = useMemo(() => {
    if (!resultsPage) return [];
    return resultsPage.rows
      .filter(
        (r) =>
          r.previewStatus === "ready" ||
          r.previewStatus === "duplicate_potential" ||
          r.previewStatus === "duplicate_existing",
      )
      .map((r) => r.rowNumber);
  }, [resultsPage]);

  const problematicRowNumbers = useMemo(() => {
    if (!resultsPage) return [];
    return resultsPage.rows
      .filter(
        (r) =>
          r.previewStatus === "conflict" ||
          r.previewStatus === "invalid" ||
          r.previewStatus === "to_review",
      )
      .map((r) => r.rowNumber);
  }, [resultsPage]);

  const previewSummary = activeJob?.previewSummary ?? null;
  const commitSummary = activeJob?.commitSummary ?? null;

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Paramètres / Données"
        title="Importer des données"
        description="Migrez vos clients, réservations, tables et horaires depuis un fichier CSV UTF-8 ou Excel (.xlsx)."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <NeutralBadge>Disponible sur toutes les formules</NeutralBadge>
            <Link href="/app/export" className={getActionButtonClassName("secondary")}>
              Exporter les données
            </Link>
          </div>
        }
      />

      <nav
        aria-label="Navigation portabilité"
        className="flex flex-wrap items-center gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-2"
      >
        <Link
          href="/app/import"
          aria-current="page"
          className="rounded-[var(--ros-radius-icon)] bg-[var(--ros-neutral-badge-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--ros-neutral-badge-text)]"
        >
          Importer
        </Link>
        <Link
          href="/app/export"
          className="rounded-[var(--ros-radius-icon)] px-3 py-1.5 text-xs font-medium text-[var(--ros-text-muted)] hover:text-[var(--ros-ink)]"
        >
          Exporter les données
        </Link>
        {activeJob ? (
          <ActionButton
            variant="secondary"
            onClick={onResetWizard}
            className="ml-auto min-h-[32px] px-3 py-1 text-xs"
          >
            Nouvel import
          </ActionButton>
        ) : null}
      </nav>

      <AlertBanner variant="success">
        Import guidé CSV / Excel — Prévisualisez vos données avant tout ajout. Aucun e-mail ni
        WhatsApp ne sera envoyé automatiquement. Plafond : 10 Mo / 20 000 lignes.
      </AlertBanner>

      {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}
      {feedback ? <AlertBanner variant="success">{feedback}</AlertBanner> : null}

      {/* Stepper 6 étapes (maquette 18_import_donnees.html) */}
      <ol
        aria-label="Étapes de l'assistant d'import"
        className="flex flex-wrap gap-2"
      >
        {WIZARD_STEPS.map((step) => {
          const isDone = step.num < currentStep;
          const isCurrent = step.num === currentStep;
          return (
            <li
              key={step.num}
              className={`flex items-center gap-2 rounded-[var(--ros-radius-control)] border px-3 py-2 text-xs font-semibold ${
                isCurrent
                  ? "border-[var(--ros-brand-primary)] bg-[var(--ros-surface)] text-[var(--ros-brand-primary)]"
                  : isDone
                    ? "border-[var(--ros-success-border)] bg-[var(--ros-success-bg)] text-[var(--ros-success)]"
                    : "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-text-muted)]"
              }`}
            >
              <span className="inline-flex h-5 w-5 items-center justify-center rounded-full border border-current text-[11px]">
                {isDone ? "✓" : step.num}
              </span>
              <span>{step.label}</span>
            </li>
          );
        })}
      </ol>

      <div className="grid gap-6 lg:grid-cols-[1.65fr_1fr]">
        {/* Colonne principale */}
        <Card className="min-w-0">
          {currentStep === 1 ? (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-[var(--ros-ink)]">
                  1. Source et fichier CSV / XLSX
                </h2>
                <NeutralBadge>Étape 1 sur 6</NeutralBadge>
              </div>
              <p className="text-xs text-[var(--ros-text-muted)]">
                Formats acceptés : .csv UTF-8 (BOM accepté) et .xlsx standard sans macro. Les
                classeurs .xlsm, macros VBA, formules exécutables et archives imbriquées sont
                refusés.
              </p>

              <div className="grid gap-4 sm:grid-cols-2">
                <FieldInput
                  id="l11-source-label"
                  label="Nom de la source déclarée"
                  value={sourceLabel}
                  onChange={(e) => setSourceLabel(e.target.value)}
                  placeholder="Ex. Export ancien logiciel"
                />
                <FieldSelect
                  id="l11-entity-kind"
                  label="2. Type de données"
                  value={entityKind}
                  onChange={(e) => setEntityKind(e.target.value as ImportEntityKindDto)}
                >
                  {(Object.keys(ENTITY_LABELS) as ImportEntityKindDto[]).map((k) => (
                    <option key={k} value={k}>
                      {ENTITY_LABELS[k]}
                    </option>
                  ))}
                </FieldSelect>
              </div>

              <FieldInput
                id="l11-source-timezone"
                label="Fuseau horaire du fichier (IANA)"
                value={sourceTimezone}
                onChange={(e) => setSourceTimezone(e.target.value)}
                hint={`Fuseau du restaurant : ${defaultTz}`}
              />

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="l11-file-input"
                  className="text-sm font-medium text-[var(--ros-ink)]"
                >
                  Fichier local (.csv ou .xlsx)
                </label>
                <input
                  id="l11-file-input"
                  type="file"
                  accept=".csv,.xlsx,text/csv,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet"
                  onChange={(e) => setSelectedFile(e.target.files?.[0] ?? null)}
                  className="min-h-[42px] w-full rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 py-2 text-sm text-[var(--ros-ink)]"
                />
              </div>

              <div className="flex flex-col gap-1.5">
                <label
                  htmlFor="l11-csv-paste"
                  className="text-sm font-medium text-[var(--ros-ink)]"
                >
                  Ou coller un extrait CSV UTF-8
                </label>
                <textarea
                  id="l11-csv-paste"
                  rows={5}
                  value={pastedCsv}
                  onChange={(e) => setPastedCsv(e.target.value)}
                  placeholder="external_id,name,phone,email&#10;CLI-001,Kouamé Yao,+2250701020304,kouame@example.ci"
                  className="w-full rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-3 font-mono text-xs text-[var(--ros-ink)]"
                />
              </div>

              <div className="flex flex-wrap gap-2">
                <ActionButton
                  disabled={submitting}
                  onClick={() =>
                    onStartAndUpload({
                      sourceLabel,
                      entityKind,
                      sourceTimezone,
                      file: selectedFile,
                      pastedCsv,
                    })
                  }
                >
                  {submitting ? "Analyse en cours..." : "Analyser le fichier"}
                </ActionButton>
              </div>
            </div>
          ) : null}

          {currentStep === 3 && activeJob ? (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-[var(--ros-ink)]">
                  3. Correspondance des colonnes (liste blanche)
                </h2>
                <NeutralBadge>Étape 3 sur 6</NeutralBadge>
              </div>
              <p className="text-xs text-[var(--ros-text-muted)]">
                Fichier : {activeJob.sourceFilename} · {activeJob.totalRows} ligne(s) détectée(s) ·
                Colonnes : {activeJob.detectedHeaders.join(", ")}
              </p>

              <div className="grid gap-4 sm:grid-cols-2">
                <FieldSelect
                  id="l11-map-entity-kind"
                  label="Type de données cible"
                  value={entityKind}
                  onChange={(e) => {
                    const nextKind = e.target.value as ImportEntityKindDto;
                    setEntityKind(nextKind);
                    setMappingMap(autoSuggestMapping(nextKind, activeJob.detectedHeaders));
                  }}
                >
                  {(Object.keys(ENTITY_LABELS) as ImportEntityKindDto[]).map((k) => (
                    <option key={k} value={k}>
                      {ENTITY_LABELS[k]}
                    </option>
                  ))}
                </FieldSelect>
                <FieldInput
                  id="l11-map-tz"
                  label="Fuseau horaire source (IANA)"
                  value={sourceTimezone}
                  onChange={(e) => setSourceTimezone(e.target.value)}
                />
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                {allAllowedFields.map((field) => (
                  <FieldSelect
                    key={field}
                    id={`l11-map-${field}`}
                    label={FIELD_LABELS[field] ?? field}
                    labelSize="xs"
                    value={mappingMap[field] ?? ""}
                    onChange={(e) =>
                      setMappingMap((prev) => ({
                        ...prev,
                        [field]: e.target.value,
                      }))
                    }
                  >
                    <option value="">— Ignorer —</option>
                    {activeJob.detectedHeaders.map((h) => (
                      <option key={h} value={h}>
                        {h}
                      </option>
                    ))}
                  </FieldSelect>
                ))}
              </div>

              <label className="flex items-center gap-2 text-xs text-[var(--ros-ink)]">
                <input
                  type="checkbox"
                  checked={includeOrdinaryNotes}
                  onChange={(e) => setIncludeOrdinaryNotes(e.target.checked)}
                />
                <span>
                  Inclure les notes ordinaires non sensibles (les notes sensibles sont toujours
                  exclues)
                </span>
              </label>

              <div className="flex flex-wrap gap-2">
                <ActionButton
                  disabled={submitting}
                  onClick={() => {
                    const mappings: ImportColumnMappingEntryDto[] = Object.entries(mappingMap)
                      .filter(([, col]) => col.trim().length > 0)
                      .map(([targetField, sourceColumn]) => ({
                        targetField,
                        sourceColumn,
                      }));
                    onSaveMappingAndPreview({
                      entityKind,
                      sourceTimezone,
                      includeOrdinaryNotes,
                      mappings,
                    });
                  }}
                >
                  {submitting ? "Prévisualisation..." : "Lancer la prévisualisation (dry-run)"}
                </ActionButton>
              </div>
            </div>
          ) : null}

          {currentStep === 4 && activeJob && previewSummary ? (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-[var(--ros-ink)]">
                  Aperçu de votre importation
                </h2>
                <StatusBadge variant="pending">Étape 4 sur 6</StatusBadge>
              </div>
              <p className="text-xs text-[var(--ros-text-muted)]">
                Fichier : {activeJob.sourceFilename} · {previewSummary.totalRows} lignes analysées ·
                Fuseau : {activeJob.sourceTimezone}
              </p>

              <div className="grid gap-3 sm:grid-cols-3">
                <StatCard label="Prêtes à importer" value={previewSummary.readyCount} />
                <StatCard
                  label="Doublons possibles"
                  value={
                    previewSummary.duplicatePotentialCount + previewSummary.duplicateExistingCount
                  }
                />
                <StatCard
                  label="Conflits / erreurs"
                  value={
                    previewSummary.conflictCount +
                    previewSummary.invalidCount +
                    previewSummary.toReviewCount
                  }
                />
              </div>

              {previewSummary.starterQuotaExceeded ? (
                <AlertBanner variant="danger" title="Quota Starter dépassé">
                  {previewSummary.estimatedQuotaUnits} réservation(s) future(s) pour seulement{" "}
                  {previewSummary.starterQuotaRemaining} unité(s) disponible(s). Aucune importation
                  partielle silencieuse n&apos;est possible.
                </AlertBanner>
              ) : null}

              {resultsPage && resultsPage.rows.length > 0 ? (
                <DataTable ariaLabel="Aperçu des lignes analysées">
                  <thead>
                    <tr className="border-b border-[var(--ros-border)] text-xs text-[var(--ros-text-muted)]">
                      <th className="px-3 py-2">#</th>
                      <th className="px-3 py-2">Référence source</th>
                      <th className="px-3 py-2">Analyse</th>
                      <th className="px-3 py-2">Diagnostic expurgé</th>
                    </tr>
                  </thead>
                  <tbody>
                    {resultsPage.rows.map((row) => (
                      <tr key={row.id} className="border-b border-[var(--ros-border)] text-xs">
                        <td className="px-3 py-2 font-medium text-[var(--ros-ink)]">
                          {row.rowNumber}
                        </td>
                        <td className="px-3 py-2 text-[var(--ros-text-muted)]">
                          {row.sourceExternalId ?? "—"}
                        </td>
                        <td className="px-3 py-2">
                          <StatusBadge
                            variant={
                              row.previewStatus === "ready"
                                ? "success"
                                : row.previewStatus === "duplicate_potential" ||
                                    row.previewStatus === "duplicate_existing" ||
                                    row.previewStatus === "excluded"
                                  ? "pending"
                                  : "danger"
                            }
                          >
                            {previewRowStatusLabelFr(row.previewStatus)}
                          </StatusBadge>
                        </td>
                        <td className="px-3 py-2 text-[var(--ros-text-muted)]">
                          {typeof row.redactedDetails.reason === "string"
                            ? row.redactedDetails.reason
                            : row.errorCode ?? "Valide"}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </DataTable>
              ) : null}

              <div className="flex flex-wrap gap-2">
                {problematicRowNumbers.length > 0 ? (
                  <ActionButton
                    variant="secondary"
                    disabled={submitting}
                    onClick={() => onRePreview(problematicRowNumbers)}
                  >
                    Exclure les {problematicRowNumbers.length} anomalie(s) et recalculer
                  </ActionButton>
                ) : null}
                <ActionButton
                  disabled={
                    submitting ||
                    actionableRowNumbers.length === 0 ||
                    problematicRowNumbers.length > 0 ||
                    previewSummary.starterQuotaExceeded
                  }
                  onClick={() => setConfirming(true)}
                >
                  Passer à la confirmation ({actionableRowNumbers.length} ligne(s))
                </ActionButton>
              </div>
              <p className="text-xs text-[var(--ros-text-muted)]">
                Le contrôle final des disponibilités et du quota est répété à la confirmation. Les
                lignes en conflit ne sont jamais ajoutées silencieusement.
              </p>
            </div>
          ) : null}

          {currentStep === 5 && activeJob && previewSummary ? (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-[var(--ros-ink)]">
                  5. Confirmation propriétaire et commit atomique
                </h2>
                <StatusBadge variant="pending">Étape 5 sur 6</StatusBadge>
              </div>
              <p className="text-xs text-[var(--ros-text-muted)]">
                Version de prévisualisation verrouillée :{" "}
                <code className="break-all">{activeJob.previewVersion?.slice(0, 16)}...</code>
              </p>

              <label className="flex items-start gap-2 text-xs text-[var(--ros-ink)]">
                <input
                  type="checkbox"
                  checked={confirmNoNotifications}
                  onChange={(e) => setConfirmNoNotifications(e.target.checked)}
                />
                <span>
                  Je confirme que cet import n&apos;enverra aucun e-mail ni message WhatsApp
                  automatique aux clients.
                </span>
              </label>

              <label className="flex items-start gap-2 text-xs text-[var(--ros-ink)]">
                <input
                  type="checkbox"
                  checked={confirmOwnerResponsibility}
                  onChange={(e) => setConfirmOwnerResponsibility(e.target.checked)}
                />
                <span>
                  En tant que propriétaire principal, je confirme disposer du droit licite
                  d&apos;importer ces données.
                </span>
              </label>

              <FieldInput
                id="l11-commit-password"
                type="password"
                label="Mot de passe propriétaire (réauthentification optionnelle)"
                value={currentPassword}
                onChange={(e) => setCurrentPassword(e.target.value)}
                placeholder="Laisser vide si session récente vérifiée"
              />

              <div className="flex flex-wrap gap-2">
                <ActionButton variant="secondary" onClick={() => setConfirming(false)}>
                  Retour à la vérification
                </ActionButton>
                <ActionButton
                  disabled={
                    submitting || !confirmNoNotifications || !confirmOwnerResponsibility
                  }
                  onClick={() =>
                    onCommit({
                      selectedRowNumbers: actionableRowNumbers,
                      currentPassword,
                    })
                  }
                >
                  {submitting ? "Importation en cours..." : "Confirmer et importer le lot"}
                </ActionButton>
              </div>
            </div>
          ) : null}

          {currentStep === 6 && activeJob && commitSummary ? (
            <div className="flex flex-col gap-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h2 className="text-lg font-semibold text-[var(--ros-ink)]">
                  6. Compte rendu d&apos;importation
                </h2>
                <StatusBadge variant="success">Terminé</StatusBadge>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <StatCard label="Importées" value={commitSummary.importedCount} />
                <StatCard
                  label="Doublons ignorés"
                  value={commitSummary.skippedDuplicateCount}
                />
                <StatCard
                  label="Notifications auto"
                  value={commitSummary.notificationsSent}
                  detail="Aucun envoi automatique"
                />
              </div>

              <p className="text-xs text-[var(--ros-text-muted)]">
                Unités Starter consommées : <strong>{commitSummary.quotaUnitsConsumed}</strong> ·
                Lignes exclues : <strong>{commitSummary.skippedExcludedCount}</strong>.
              </p>

              <div className="flex flex-wrap gap-2">
                <ActionButton onClick={onResetWizard}>Démarrer un nouvel import</ActionButton>
              </div>
            </div>
          ) : null}
        </Card>

        {/* Colonne latérale : Impact Quota Starter & Confidentialité (maquette 18) */}
        <aside className="flex min-w-0 flex-col gap-4">
          <Card>
            <p className="text-xs font-semibold tracking-wider text-[var(--ros-text-muted)] uppercase">
              Quota Starter
            </p>
            <h2 className="mt-1 text-base font-semibold text-[var(--ros-ink)]">
              Impact prévisionnel
            </h2>
            <dl className="mt-4 divide-y divide-[var(--ros-border)] text-xs">
              <div className="flex justify-between py-2">
                <dt className="text-[var(--ros-text-muted)]">Réservations historiques</dt>
                <dd className="font-semibold text-[var(--ros-ink)]">
                  {previewSummary?.historicalCount ?? 0}
                </dd>
              </div>
              <div className="flex justify-between py-2">
                <dt className="text-[var(--ros-text-muted)]">Quota consommé (historique)</dt>
                <dd className="font-semibold text-[var(--ros-success)]">0</dd>
              </div>
              <div className="flex justify-between py-2">
                <dt className="text-[var(--ros-text-muted)]">Réservations futures retenues</dt>
                <dd className="font-semibold text-[var(--ros-ink)]">
                  {previewSummary?.futureCount ?? 0}
                </dd>
              </div>
              <div className="flex justify-between py-2">
                <dt className="text-[var(--ros-text-muted)]">Unités disponibles</dt>
                <dd className="font-semibold text-[var(--ros-ink)]">
                  {previewSummary
                    ? previewSummary.starterQuotaRemaining === null
                      ? "Illimité"
                      : `${previewSummary.starterQuotaRemaining} / ${previewSummary.starterQuotaMax}`
                    : listData?.restaurant.planCode === "starter"
                      ? "Plafond 100 / cycle"
                      : "Illimité"}
                </dd>
              </div>
            </dl>
          </Card>

          <Card>
            <p className="text-xs font-semibold tracking-wider text-[var(--ros-text-muted)] uppercase">
              Confidentialité & garde-fous
            </p>
            <ul className="mt-3 flex flex-col gap-2 text-xs text-[var(--ros-ink)]">
              <li>✓ Aucun envoi automatique aux clients importés</li>
              <li>✓ Pas de consentement marketing supposé sans preuve</li>
              <li>✓ Notes sensibles exclues par défaut</li>
              <li>✓ Confirmation propriétaire & revalidation atomique avant ajout</li>
            </ul>
          </Card>
        </aside>
      </div>

      {/* Historique des lots d'import */}
      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--ros-ink)]">
            Historique des lots d&apos;import
          </h2>
          <NeutralBadge>{listData?.jobs.length ?? 0} lot(s)</NeutralBadge>
        </div>
        {loading && !listData ? (
          <p className="mt-3 text-xs text-[var(--ros-text-muted)]">Chargement...</p>
        ) : !listData || listData.jobs.length === 0 ? (
          <div className="mt-4">
            <EmptyState
              title="Aucun lot d'import enregistré"
              description="Créez votre premier import guidé CSV ou XLSX ci-dessus."
            />
          </div>
        ) : (
          <DataTable ariaLabel="Historique des imports">
            <thead>
              <tr className="border-b border-[var(--ros-border)] text-xs text-[var(--ros-text-muted)]">
                <th className="px-3 py-2">Source</th>
                <th className="px-3 py-2">Type</th>
                <th className="px-3 py-2">Lignes</th>
                <th className="px-3 py-2">Statut</th>
                <th className="px-3 py-2">Action</th>
              </tr>
            </thead>
            <tbody>
              {listData.jobs.map((job) => (
                <tr key={job.id} className="border-b border-[var(--ros-border)] text-xs">
                  <td className="px-3 py-2 font-medium text-[var(--ros-ink)]">
                    {job.sourceLabel}
                  </td>
                  <td className="px-3 py-2 text-[var(--ros-text-muted)]">
                    {job.entityKind ? ENTITY_LABELS[job.entityKind] : "Non défini"}
                  </td>
                  <td className="px-3 py-2 text-[var(--ros-ink)]">{job.totalRows}</td>
                  <td className="px-3 py-2">
                    <StatusBadge
                      variant={
                        job.status === "completed"
                          ? "success"
                          : job.status === "failed" || job.status === "expired"
                            ? "danger"
                            : "pending"
                      }
                    >
                      {importJobStatusLabelFr(job.status)}
                    </StatusBadge>
                  </td>
                  <td className="px-3 py-2">
                    <ActionButton
                      variant="secondary"
                      onClick={() => onSelectExistingJob(job)}
                      className="min-h-[32px] px-3 py-1 text-xs"
                    >
                      Ouvrir
                    </ActionButton>
                  </td>
                </tr>
              ))}
            </tbody>
          </DataTable>
        )}
      </Card>
    </div>
  );
}
