"use client";

import type {
  ReportAnalyticsSnapshotDto,
  ReportConfigDto,
  ReportsOverviewData,
  SavedReportItemDto,
} from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  AnimatedCounter,
  Card,
  EmptyState,
  FieldInput,
  FieldSelect,
  NeutralBadge,
  PageHeader,
  SegmentedTabs,
  StatusBadge,
  getActionButtonClassName,
} from "@ros/ui";
import Link from "next/link";
import { useState, type FormEvent } from "react";

export interface PremiumReportsViewProps {
  data: ReportsOverviewData;
  activeTab: "own" | "shared_with_me" | "archive";
  selectedReportId: string | null;
  loading: boolean;
  submitting: boolean;
  error: string | null;
  feedback: string | null;
  onTabChange: (tab: "own" | "shared_with_me" | "archive") => void;
  onSelectReport: (reportId: string) => void;
  onRefresh: () => void;
  onCreateReport: (title: string, config: ReportConfigDto) => Promise<boolean>;
  onUpdateReport: (
    reportId: string,
    input: { title?: string; config?: ReportConfigDto; expectedVersion: number },
  ) => Promise<boolean>;
  onShareReport: (reportId: string, recipientMembershipId: string) => Promise<boolean>;
  onRevokeShare: (reportId: string, shareId: string) => Promise<boolean>;
  onCopyReport: (reportId: string, title?: string) => Promise<boolean>;
  onExportCsv: (reportId: string) => void;
}

function AnalyticsChart({ analytics }: { analytics: ReportAnalyticsSnapshotDto }) {
  const maxVal = Math.max(1, ...analytics.buckets.map((b) => b.reservations));
  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
          <p className="text-xs text-[var(--ros-text-muted)]">Réservations</p>
          <p className="mt-1 text-2xl font-semibold text-[var(--ros-ink)]">
            <AnimatedCounter value={analytics.totalReservations} />
          </p>
        </div>
        <div className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
          <p className="text-xs text-[var(--ros-text-muted)]">Couverts</p>
          <p className="mt-1 text-2xl font-semibold text-[var(--ros-ink)]">
            <AnimatedCounter value={analytics.totalCovers} />
          </p>
        </div>
        <div className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
          <p className="text-xs text-[var(--ros-text-muted)]">Annulations</p>
          <p className="mt-1 text-2xl font-semibold text-[var(--ros-ink)]">
            <AnimatedCounter value={analytics.cancellations} />
          </p>
        </div>
      </div>

      <div>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-sm font-semibold text-[var(--ros-ink)]">
            Répartition ({analytics.periodLabel})
          </h3>
          {analytics.buckets.length > 0 ? (
            <span className="text-[11px] text-[var(--ros-text-muted)]">
              Pic : {maxVal} réservation(s)
            </span>
          ) : null}
        </div>
        {analytics.buckets.length === 0 ? (
          <p className="mt-2 text-xs text-[var(--ros-text-muted)]">
            Aucune donnée sur la période sélectionnée.
          </p>
        ) : (
          <div className="mt-3 overflow-x-auto pb-1">
            <div className="flex min-w-[280px] items-end gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 pt-4 pb-2">
              {analytics.buckets.slice(-14).map((bucket, idx) => {
                const hasValue = bucket.reservations > 0;
                const heightPct = hasValue
                  ? Math.max(12, Math.round((bucket.reservations / maxVal) * 100))
                  : 0;
                return (
                  <div
                    key={bucket.label}
                    data-report-bucket={bucket.label}
                    className="flex min-w-[36px] flex-1 flex-col items-center gap-1"
                    title={`${bucket.label} : ${bucket.reservations} rés. / ${bucket.covers} couverts`}
                  >
                    <span className="h-4 text-[10px] font-semibold tabular-nums text-[var(--ros-ink)]">
                      {bucket.reservations}
                    </span>
                    <div className="flex h-28 w-full items-end justify-center border-b border-[var(--ros-border)] pb-0.5">
                      <div
                        role="img"
                        aria-label={`${bucket.label} : ${bucket.reservations} réservation(s), ${bucket.covers} couvert(s)`}
                        className={`ros-anim-bar-grow w-full max-w-[36px] rounded-t-md transition-[height,background-color] duration-200 ${
                          hasValue
                            ? "bg-[var(--ros-brand-primary)]"
                            : "bg-[var(--ros-border)]"
                        }`}
                        style={{
                          height: hasValue ? `${heightPct}%` : "2px",
                          animationDelay: `${Math.min(idx * 18, 160)}ms`,
                        }}
                      />
                    </div>
                    <span className="max-w-full truncate text-[10px] tabular-nums text-[var(--ros-text-muted)]">
                      {bucket.label.slice(-5)}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

/**
 * Composant pur Lot 12 (L12) — Rapports Premium & Statistiques Pro
 * (conforme maquette `05_rapports_premium.html` & REPORT-001..005).
 */
export function PremiumReportsView({
  data,
  activeTab,
  selectedReportId,
  loading,
  submitting,
  error,
  feedback,
  onTabChange,
  onSelectReport,
  onRefresh,
  onCreateReport,
  onUpdateReport,
  onShareReport,
  onRevokeShare,
  onCopyReport,
  onExportCsv,
}: PremiumReportsViewProps) {
  const [showCreate, setShowCreate] = useState(false);
  const [newTitle, setNewTitle] = useState("");
  const [newPeriodDays, setNewPeriodDays] = useState<7 | 14 | 30 | 90>(7);
  const [newGroupBy, setNewGroupBy] = useState<"day" | "service" | "source">("day");
  const [newZoneId, setNewZoneId] = useState("");

  const [shareRecipientId, setShareRecipientId] = useState("");
  const [editMode, setEditMode] = useState(false);
  const [editTitle, setEditTitle] = useState("");
  const [editPeriodDays, setEditPeriodDays] = useState<7 | 14 | 30 | 90>(7);

  const tabReports = data.reports.filter((r) => r.scope === activeTab);
  const activeReport: SavedReportItemDto | null =
    tabReports.find((r) => r.id === selectedReportId) ?? tabReports[0] ?? null;

  async function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    const ok = await onCreateReport(newTitle, {
      periodDays: newPeriodDays,
      stateFilter: "all",
      groupBy: newGroupBy,
      zoneId: newZoneId || null,
    });
    if (ok) {
      setNewTitle("");
      setShowCreate(false);
    }
  }

  function startEdit(report: SavedReportItemDto) {
    setEditMode(true);
    setEditTitle(report.title);
    setEditPeriodDays(report.config.periodDays);
  }

  async function handleEditSubmit(e: FormEvent, report: SavedReportItemDto) {
    e.preventDefault();
    const ok = await onUpdateReport(report.id, {
      title: editTitle,
      config: { ...report.config, periodDays: editPeriodDays },
      expectedVersion: report.version,
    });
    if (ok) {
      setEditMode(false);
    }
  }

  async function handleShareSubmit(e: FormEvent, reportId: string) {
    e.preventDefault();
    if (!shareRecipientId) return;
    const ok = await onShareReport(reportId, shareRecipientId);
    if (ok) setShareRecipientId("");
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={data.entitlements.savedAndSharedReports ? "Analytique Premium" : "Analytique Pro"}
        title={data.entitlements.savedAndSharedReports ? "Rapports Premium" : "Rapports & Statistiques"}
        description="Analysez l’activité et partagez les rapports en toute sécurité."
        actions={
          <>
            <NeutralBadge>{data.restaurant.planCode.toUpperCase()}</NeutralBadge>
            <ActionButton variant="secondary" onClick={onRefresh} disabled={loading}>
              {loading ? "Actualisation..." : "Actualiser"}
            </ActionButton>
            {data.entitlements.savedAndSharedReports && data.permissions.canCreate ? (
              <ActionButton
                variant="primary"
                onClick={() => setShowCreate((v) => !v)}
                disabled={submitting}
              >
                {showCreate ? "Fermer" : "+ Nouveau rapport"}
              </ActionButton>
            ) : null}
          </>
        }
      />

      {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}
      {feedback ? <AlertBanner variant="success">{feedback}</AlertBanner> : null}

      {/* Formule Pro : accès stats & export CSV basique, sauvegarde/partage réservés Premium */}
      {!data.entitlements.savedAndSharedReports ? (
        <div className="space-y-4">
          <AlertBanner variant="pending" title="Sauvegarde et partage réservés à la formule Premium">
            Votre formule Pro inclut les statistiques en direct et l’export CSV sécurisé (distinct de la portabilité propriétaire). Passez à Premium pour sauvegarder des configurations privées, partager en lecture seule et consulter les archives historiques.{" "}
            <Link href="/app/abonnement" className="font-semibold underline">
              Voir mon abonnement
            </Link>
          </AlertBanner>
          <Card>
            <div className="flex flex-wrap items-center justify-between gap-3">
              <div>
                <p className="text-xs font-semibold uppercase tracking-wider text-[var(--ros-brand-primary)]">
                  Statistiques en direct
                </p>
                <h2 className="mt-1 text-lg font-semibold text-[var(--ros-ink)]">
                  Activité des 7 derniers jours
                </h2>
              </div>
              {data.permissions.canExport ? (
                <ActionButton
                  variant="primary"
                  onClick={() => onExportCsv("live")}
                  disabled={submitting}
                >
                  Exporter CSV sécurisé
                </ActionButton>
              ) : null}
            </div>
            <div className="mt-5">
              <AnalyticsChart analytics={data.liveAnalytics} />
            </div>
          </Card>
        </div>
      ) : (
        <>
          {showCreate && data.permissions.canCreate ? (
            <Card>
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                Nouveau rapport sauvegardé (privé par défaut)
              </h2>
              <form
                onSubmit={(e) => void handleCreateSubmit(e)}
                className="mt-4 grid gap-4 sm:grid-cols-2 lg:grid-cols-4"
              >
                <FieldInput
                  id="report-create-title"
                  label="Titre du rapport"
                  value={newTitle}
                  onChange={(e) => setNewTitle(e.target.value)}
                  placeholder="Ex. Activité du week-end"
                  required
                />
                <FieldSelect
                  id="report-create-period"
                  label="Période"
                  value={String(newPeriodDays)}
                  onChange={(e) =>
                    setNewPeriodDays(Number(e.target.value) as 7 | 14 | 30 | 90)
                  }
                >
                  <option value="7">7 jours</option>
                  <option value="14">14 jours</option>
                  <option value="30">30 jours</option>
                  <option value="90">90 jours</option>
                </FieldSelect>
                <FieldSelect
                  id="report-create-groupby"
                  label="Regroupement"
                  value={newGroupBy}
                  onChange={(e) =>
                    setNewGroupBy(e.target.value as "day" | "service" | "source")
                  }
                >
                  <option value="day">Par jour</option>
                  <option value="service">Par service</option>
                  <option value="source">Par source</option>
                </FieldSelect>
                <FieldSelect
                  id="report-create-zone"
                  label="Zone"
                  value={newZoneId}
                  onChange={(e) => setNewZoneId(e.target.value)}
                >
                  <option value="">Toutes les zones</option>
                  {data.zones.map((z) => (
                    <option key={z.id} value={z.id}>
                      {z.name}
                    </option>
                  ))}
                </FieldSelect>
                <div className="flex flex-wrap gap-2 sm:col-span-2 lg:col-span-4">
                  <ActionButton type="submit" disabled={submitting}>
                    {submitting ? "Création..." : "Créer le rapport privé"}
                  </ActionButton>
                  <ActionButton variant="secondary" onClick={() => setShowCreate(false)}>
                    Annuler
                  </ActionButton>
                </div>
              </form>
            </Card>
          ) : null}

          <div className="flex flex-wrap items-center justify-between gap-3">
            <SegmentedTabs
              ariaLabel="Filtre des rapports Premium"
              value={activeTab}
              onChange={(val) => {
                setEditMode(false);
                onTabChange(val);
              }}
              options={[
                {
                  value: "own",
                  label: `Mes rapports (${data.reports.filter((r) => r.scope === "own").length})`,
                },
                {
                  value: "shared_with_me",
                  label: `Partagés avec moi (${data.reports.filter((r) => r.scope === "shared_with_me").length})`,
                },
                {
                  value: "archive",
                  label: `Archives (${data.reports.filter((r) => r.scope === "archive").length})`,
                },
              ]}
            />
            {data.permissions.canExport ? (
              <ActionButton
                variant="secondary"
                onClick={() => onExportCsv("live")}
                disabled={submitting}
              >
                Exporter vue globale CSV
              </ActionButton>
            ) : null}
          </div>

          <div className="grid grid-cols-1 gap-5 lg:grid-cols-[minmax(0,320px)_minmax(0,1fr)]">
            <Card>
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                Configurations sauvegardées
              </h2>
              <div className="mt-4 space-y-2.5">
                {tabReports.length === 0 ? (
                  <EmptyState
                    title="Aucun rapport dans cet onglet"
                    description={
                      activeTab === "own"
                        ? "Créez votre premier rapport privé pour suivre vos services."
                        : activeTab === "shared_with_me"
                          ? "Les rapports explicitement partagés avec vous apparaîtront ici en lecture seule."
                          : "Les rapports historiques de créateurs partis ou suspendus apparaîtront ici."
                    }
                  />
                ) : (
                  tabReports.map((report) => {
                    const selected = activeReport?.id === report.id;
                    return (
                      <button
                        key={report.id}
                        type="button"
                        onClick={() => {
                          setEditMode(false);
                          onSelectReport(report.id);
                        }}
                        className={`w-full rounded-[var(--ros-radius-control)] border p-3.5 text-left transition-colors ${
                          selected
                            ? "border-[var(--ros-brand-primary)] bg-[var(--ros-neutral-badge-bg)]"
                            : "border-[var(--ros-border)] bg-[var(--ros-surface)] hover:bg-[var(--ros-bg)]"
                        }`}
                      >
                        <p className="font-semibold text-[var(--ros-ink)]">{report.title}</p>
                        <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                          {report.historicalReadonly
                            ? `Lecture seule · Créateur parti (${report.creatorName})`
                            : report.scope === "shared_with_me"
                              ? `Partagé par ${report.creatorName} · Lecture seule`
                              : report.shares.length > 0
                                ? `Privé · Partagé avec ${report.shares.length} membre(s)`
                                : "Privé · Créé par vous"}
                        </p>
                      </button>
                    );
                  })
                )}
              </div>
            </Card>

            <Card>
              {!activeReport ? (
                <div className="space-y-4">
                  <div>
                    <p className="text-xs font-semibold uppercase tracking-wider text-[var(--ros-brand-primary)]">
                      Aperçu temps réel
                    </p>
                    <h2 className="mt-1 text-lg font-semibold text-[var(--ros-ink)]">
                      Activité récente du restaurant
                    </h2>
                  </div>
                  <AnalyticsChart analytics={data.liveAnalytics} />
                </div>
              ) : (
                <div className="space-y-5">
                  <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                      <div className="flex flex-wrap items-center gap-2">
                        <NeutralBadge>
                          {activeReport.historicalReadonly
                            ? "Archive lecture seule"
                            : activeReport.scope === "shared_with_me"
                              ? "Partagé · Lecture seule"
                              : "Rapport privé"}
                        </NeutralBadge>
                        {activeReport.originalReportId ? (
                          <StatusBadge variant="success">Copie modifiable</StatusBadge>
                        ) : null}
                      </div>
                      <h2 className="mt-2 text-xl font-semibold text-[var(--ros-ink)]">
                        {activeReport.title}
                      </h2>
                      <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                        Créé par {activeReport.creatorName} · Version {activeReport.version}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {activeReport.capabilities.canEdit ? (
                        <ActionButton
                          variant="secondary"
                          onClick={() => startEdit(activeReport)}
                          disabled={submitting}
                        >
                          Modifier
                        </ActionButton>
                      ) : null}
                      {activeReport.capabilities.canCopy && activeReport.historicalReadonly ? (
                        <ActionButton
                          variant="primary"
                          onClick={() => void onCopyReport(activeReport.id)}
                          disabled={submitting}
                        >
                          Créer une copie modifiable
                        </ActionButton>
                      ) : null}
                      {activeReport.capabilities.canExport ? (
                        <ActionButton
                          variant="primary"
                          onClick={() => onExportCsv(activeReport.id)}
                          disabled={submitting}
                        >
                          Exporter CSV
                        </ActionButton>
                      ) : null}
                    </div>
                  </div>

                  {editMode && activeReport.capabilities.canEdit ? (
                    <form
                      onSubmit={(e) => void handleEditSubmit(e, activeReport)}
                      className="grid gap-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4 sm:grid-cols-2"
                    >
                      <FieldInput
                        id="report-edit-title"
                        label="Titre"
                        value={editTitle}
                        onChange={(e) => setEditTitle(e.target.value)}
                        required
                      />
                      <FieldSelect
                        id="report-edit-period"
                        label="Période"
                        value={String(editPeriodDays)}
                        onChange={(e) =>
                          setEditPeriodDays(Number(e.target.value) as 7 | 14 | 30 | 90)
                        }
                      >
                        <option value="7">7 jours</option>
                        <option value="14">14 jours</option>
                        <option value="30">30 jours</option>
                        <option value="90">90 jours</option>
                      </FieldSelect>
                      <div className="flex flex-wrap gap-2 sm:col-span-2">
                        <ActionButton type="submit" disabled={submitting}>
                          Enregistrer les filtres
                        </ActionButton>
                        <ActionButton variant="secondary" onClick={() => setEditMode(false)}>
                          Annuler
                        </ActionButton>
                      </div>
                    </form>
                  ) : null}

                  <AnalyticsChart analytics={activeReport.analytics} />

                  {/* Gestion explicite des partages (créateur actif ou propriétaire) */}
                  {(activeReport.capabilities.canShare ||
                    activeReport.capabilities.canRevokeShare) ? (
                    <div className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
                      <h3 className="text-sm font-semibold text-[var(--ros-ink)]">
                        Partages explicites (lecture seule uniquement)
                      </h3>
                      <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                        Les destinataires ne peuvent jamais modifier l’original ; toute perte de rôle révoque l’accès immédiatement côté serveur.
                      </p>

                      {activeReport.shares.length === 0 ? (
                        <p className="mt-3 text-xs text-[var(--ros-text-muted)]">
                          Aucun partage actif : ce rapport reste strictement privé.
                        </p>
                      ) : (
                        <ul className="mt-3 space-y-2">
                          {activeReport.shares.map((share) => (
                            <li
                              key={share.id}
                              className="flex flex-wrap items-center justify-between gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-2 text-xs"
                            >
                              <span>
                                <strong className="text-[var(--ros-ink)]">
                                  {share.recipientName}
                                </strong>{" "}
                                <span className="text-[var(--ros-text-muted)]">
                                  ({share.recipientRoleLabel})
                                </span>
                              </span>
                              {activeReport.capabilities.canRevokeShare ? (
                                <ActionButton
                                  variant="secondary"
                                  onClick={() => void onRevokeShare(activeReport.id, share.id)}
                                  disabled={submitting}
                                >
                                  Révoquer
                                </ActionButton>
                              ) : null}
                            </li>
                          ))}
                        </ul>
                      )}

                      {activeReport.capabilities.canShare && data.shareableMembers.length > 0 ? (
                        <form
                          onSubmit={(e) => void handleShareSubmit(e, activeReport.id)}
                          className="mt-4 flex flex-col gap-3 sm:flex-row sm:items-end"
                        >
                          <div className="flex-1">
                            <FieldSelect
                              id="report-share-recipient"
                              label="Partager avec un collaborateur habilité"
                              labelSize="xs"
                              value={shareRecipientId}
                              onChange={(e) => setShareRecipientId(e.target.value)}
                            >
                              <option value="">Sélectionner un collaborateur...</option>
                              {data.shareableMembers.map((m) => (
                                <option key={m.membershipId} value={m.membershipId}>
                                  {m.name} — {m.roleLabel}
                                </option>
                              ))}
                            </FieldSelect>
                          </div>
                          <ActionButton
                            type="submit"
                            variant="primary"
                            disabled={submitting || !shareRecipientId}
                          >
                            Partager en lecture seule
                          </ActionButton>
                        </form>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              )}
            </Card>
          </div>
        </>
      )}

      {!data.entitlements.advancedReportsAndExport ? (
        <div className="flex">
          <Link href="/app/abonnement" className={getActionButtonClassName("primary")}>
            Découvrir les formules Pro et Premium
          </Link>
        </div>
      ) : null}
    </div>
  );
}
