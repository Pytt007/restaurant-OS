"use client";

import type {
  AdminIncidentsListData,
  AdminOrganizationsListData,
  AdminRestaurantsListData,
  AuditEventFamilyDto,
  PremiumAuditListData,
} from "@ros/contracts";
import { AUDIT_FAMILY_LABELS_FR } from "@ros/domain";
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
  SegmentedTabs,
  StatCard,
  StatusBadge,
} from "@ros/ui";
import { useState } from "react";

export interface PremiumAuditViewProps {
  data: PremiumAuditListData | null;
  family: "all" | AuditEventFamilyDto;
  actorUserId: string;
  dateFrom: string;
  dateTo: string;
  loading: boolean;
  loadingMore: boolean;
  forbidden: boolean;
  error: string | null;
  isSaasAdmin: boolean;
  adminOrgs: AdminOrganizationsListData | null;
  adminRestaurants: AdminRestaurantsListData | null;
  adminIncidents: AdminIncidentsListData | null;
  adminLoading: boolean;
  adminError: string | null;
  onFamilyChange: (family: "all" | AuditEventFamilyDto) => void;
  onActorChange: (actorUserId: string) => void;
  onDateFromChange: (value: string) => void;
  onDateToChange: (value: string) => void;
  onRefresh: () => void;
  onLoadMore: () => void;
  onRefreshAdmin: () => void;
}

const AUDIT_ACTION_LABELS_FR: Record<string, string> = {
  reservation_created: "Réservation créée",
  reservation_confirmed: "Réservation confirmée",
  reservation_rejected: "Réservation refusée",
  reservation_canceled: "Réservation annulée",
  reservation_updated: "Réservation modifiée",
  reservation_reassigned: "Table ou zone réaffectée",
  reservation_checked_in: "Arrivée enregistrée",
  reservation_seated: "Placement à table",
  reservation_completed: "Service clôturé",
  reservation_no_show: "Marquée no-show",
  report_created: "Rapport créé",
  report_updated: "Rapport mis à jour",
  report_shared: "Rapport partagé",
  report_share_revoked: "Partage de rapport révoqué",
  report_copied: "Rapport copié",
  report_exported: "Rapport exporté (CSV)",
  report_exported_csv: "Rapport exporté (CSV)",
  customer_created: "Fiche client créée",
  customer_updated: "Fiche client modifiée",
  member_invited: "Collaborateur invité",
  member_role_updated: "Rôle du collaborateur modifié",
  member_suspended: "Collaborateur suspendu",
  member_reactivated: "Collaborateur réactivé",
  invitation_revoked: "Invitation révoquée",
  role_created: "Rôle personnalisé créé",
  role_updated: "Permissions du rôle modifiées",
  custom_role_updated: "Rôle personnalisé modifié",
  schedules_updated: "Horaires et services modifiés",
  restaurant_updated: "Paramètres du restaurant modifiés",
  restaurant_activated: "Établissement activé",
  ownership_transfer_initiated: "Transfert de propriété initié",
  ownership_transfer_accepted: "Transfert de propriété accepté",
  ownership_transfer_revoked: "Transfert de propriété révoqué",
  import_committed: "Import de données finalisé",
  export_created: "Archive de portabilité générée",
  export_downloaded: "Archive de portabilité téléchargée",
  downgrade_scheduled: "Descente de formule programmée",
  downgrade_canceled: "Descente de formule annulée",
};

const AUDIT_OBJECT_LABELS_FR: Record<string, string> = {
  reservation: "Réservation",
  saved_report: "Rapport sauvegardé",
  report_share: "Partage de rapport",
  customer: "Fiche client",
  member: "Collaborateur",
  membership: "Collaborateur",
  invitation: "Invitation",
  role: "Rôle",
  restaurant: "Restaurant",
  schedule: "Horaires",
  ownership_transfer: "Transfert de propriété",
  import_job: "Lot d'import",
  export_job: "Export de portabilité",
  subscription: "Abonnement",
  table: "Table",
  zone: "Zone",
};

function formatAuditActionFr(action: string): string {
  return AUDIT_ACTION_LABELS_FR[action] ?? action.replace(/_/g, " ");
}

function formatAuditObjectFr(objectKind: string): string {
  return AUDIT_OBJECT_LABELS_FR[objectKind] ?? objectKind.replace(/_/g, " ");
}

function formatTimeFr(iso: string): string {
  try {
    return new Intl.DateTimeFormat("fr-FR", {
      day: "2-digit",
      month: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16);
  }
}

/**
 * Composant pur Lot 12 (L12) — Supervision & Journal d'Audit Premium
 * + Onglet Super Administration Opérationnelle lecture seule pour `saas_admins` actifs
 * (conforme maquette `14_supervision_premium.html` & AUDIT-001..002).
 */
export function PremiumAuditView({
  data,
  family,
  actorUserId,
  dateFrom,
  dateTo,
  loading,
  loadingMore,
  forbidden,
  error,
  isSaasAdmin,
  adminOrgs,
  adminRestaurants,
  adminIncidents,
  adminLoading,
  adminError,
  onFamilyChange,
  onActorChange,
  onDateFromChange,
  onDateToChange,
  onRefresh,
  onLoadMore,
  onRefreshAdmin,
}: PremiumAuditViewProps) {
  const [section, setSection] = useState<"tenant_audit" | "saas_supervision">(
    forbidden && isSaasAdmin ? "saas_supervision" : "tenant_audit",
  );

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Traçabilité & Gouvernance"
        title="Supervision Premium"
        description="Suivez les opérations importantes sans exposer de données sensibles."
        actions={
          <>
            {data ? <NeutralBadge>{data.restaurant.planCode.toUpperCase()}</NeutralBadge> : null}
            <ActionButton
              variant="secondary"
              onClick={section === "tenant_audit" ? onRefresh : onRefreshAdmin}
              disabled={loading || adminLoading}
            >
              {loading || adminLoading ? "Actualisation..." : "Actualiser"}
            </ActionButton>
          </>
        }
      />

      {isSaasAdmin ? (
        <SegmentedTabs
          ariaLabel="Mode de supervision"
          value={section}
          onChange={setSection}
          options={[
            { value: "tenant_audit", label: "Journal d’audit Premium" },
            { value: "saas_supervision", label: "Super Admin SaaS (lecture seule)" },
          ]}
        />
      ) : null}

      {section === "tenant_audit" ? (
        forbidden ? (
          <AlertBanner variant="pending" title="Journal d’audit réservé à la formule Premium">
            {error ??
              "La consultation du journal d’audit détaillé nécessite la formule Premium et la permission audit:read."}
          </AlertBanner>
        ) : !data ? (
          <Card>
            <p className="text-sm text-[var(--ros-text-muted)]">
              {loading
                ? "Chargement du journal d’audit Premium..."
                : error ?? "Aucune donnée disponible."}
            </p>
          </Card>
        ) : (
          <>
            {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}

            <section aria-label="Indicateurs d'audit Premium" className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <StatCard label="Actions aujourd’hui" value={data.kpis.actionsToday} />
              <StatCard label="Modifications de réservation" value={data.kpis.reservationActions} />
              <StatCard label="Réaffectations" value={data.kpis.reassignmentActions} />
              <StatCard label="Modifications de droits" value={data.kpis.permissionActions} />
            </section>

            <Card>
              <div className="flex flex-col gap-4 lg:flex-row lg:items-end lg:justify-between">
                <div>
                  <h2 className="text-lg font-semibold text-[var(--ros-ink)]">
                    Journal des actions importantes
                  </h2>
                  <p className="text-xs text-[var(--ros-text-muted)]">
                    Historique immuable des opérations sensibles isolé à {data.restaurant.name}.
                  </p>
                </div>

                <div className="grid gap-3 sm:grid-cols-2 lg:flex lg:flex-wrap lg:items-end">
                  <div className="min-w-[165px]">
                    <FieldSelect
                      id="audit-family"
                      label="Catégorie"
                      labelSize="xs"
                      value={family}
                      onChange={(e) =>
                        onFamilyChange(e.target.value as "all" | AuditEventFamilyDto)
                      }
                    >
                      <option value="all">Toutes</option>
                      <option value="reservation">Réservation</option>
                      <option value="reassignment">Réaffectation</option>
                      <option value="staff">Collaborateurs</option>
                      <option value="permissions">Permissions</option>
                      <option value="sensitive_settings">Réglages sensibles</option>
                      <option value="reports">Rapports</option>
                      <option value="crm">CRM Clients</option>
                    </FieldSelect>
                  </div>

                  <div className="min-w-[185px]">
                    <FieldSelect
                      id="audit-actor"
                      label="Acteur"
                      labelSize="xs"
                      value={actorUserId}
                      onChange={(e) => onActorChange(e.target.value)}
                    >
                      <option value="">Tous les acteurs</option>
                      {data.actors.map((a) => (
                        <option key={a.userId} value={a.userId}>
                          {a.name}
                        </option>
                      ))}
                    </FieldSelect>
                  </div>

                  <FieldInput
                    id="audit-date-from"
                    label="Du"
                    type="date"
                    value={dateFrom}
                    onChange={(e) => onDateFromChange(e.target.value)}
                  />
                  <FieldInput
                    id="audit-date-to"
                    label="Au"
                    type="date"
                    value={dateTo}
                    onChange={(e) => onDateToChange(e.target.value)}
                  />
                </div>
              </div>

              {data.events.length === 0 ? (
                <EmptyState
                  className="mt-4"
                  title="Aucun événement d’audit sur ce filtre"
                  description="Les actions sensibles (réservations, réaffectations, collaborateurs, permissions, rapports) sont tracées automatiquement."
                />
              ) : (
                <>
                  {/* Vue cartes mobile (< 640px) — FIX-09 */}
                  <div className="mt-4 flex flex-col gap-2.5 sm:hidden" aria-label="Événements d'audit">
                    {data.events.map((ev) => (
                      <article
                        key={ev.id}
                        className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3 text-xs"
                      >
                        <div className="flex items-start justify-between gap-2">
                          <div className="min-w-0">
                            <p className="font-semibold text-[var(--ros-ink)]">
                              {formatAuditActionFr(ev.action)}
                            </p>
                            <p className="mt-0.5 text-[var(--ros-text-muted)]">
                              {formatAuditObjectFr(ev.objectKind)} · {ev.actorName}
                            </p>
                          </div>
                          <StatusBadge variant="success">Enregistré</StatusBadge>
                        </div>
                        <div className="mt-2 flex flex-wrap items-center justify-between gap-2">
                          <NeutralBadge>
                            {AUDIT_FAMILY_LABELS_FR[ev.eventFamily] ?? ev.eventFamily}
                          </NeutralBadge>
                          <span className="text-[11px] text-[var(--ros-text-muted)]">
                            {formatTimeFr(ev.occurredAt)}
                          </span>
                        </div>
                      </article>
                    ))}
                  </div>

                  {/* Vue tableau desktop/tablette (>= 640px) */}
                  <div className="hidden sm:block">
                    <DataTable ariaLabel="Journal d'audit Premium">
                      <thead>
                        <tr className="border-b border-[var(--ros-border)] text-xs uppercase text-[var(--ros-text-muted)]">
                          <th className="py-3 pr-3 font-medium">Heure</th>
                          <th className="py-3 px-3 font-medium">Acteur</th>
                          <th className="py-3 px-3 font-medium">Action</th>
                          <th className="py-3 px-3 font-medium">Catégorie</th>
                          <th className="py-3 pl-3 font-medium">Résultat</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-[var(--ros-border)]">
                        {data.events.map((ev) => (
                          <tr key={ev.id}>
                            <td className="py-3 pr-3 whitespace-nowrap text-xs text-[var(--ros-text-muted)]">
                              {formatTimeFr(ev.occurredAt)}
                            </td>
                            <td className="py-3 px-3 font-semibold text-[var(--ros-ink)]">
                              {ev.actorName}
                            </td>
                            <td className="py-3 px-3 text-[var(--ros-ink)]">
                              <span>{formatAuditActionFr(ev.action)}</span>
                              <span className="ml-2 text-xs text-[var(--ros-text-muted)]">
                                ({formatAuditObjectFr(ev.objectKind)})
                              </span>
                            </td>
                            <td className="py-3 px-3">
                              <NeutralBadge>
                                {AUDIT_FAMILY_LABELS_FR[ev.eventFamily] ?? ev.eventFamily}
                              </NeutralBadge>
                            </td>
                            <td className="py-3 pl-3">
                              <StatusBadge variant="success">Enregistré</StatusBadge>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </DataTable>
                  </div>
                </>
              )}

              {data.pagination.nextCursor ? (
                <div className="mt-4">
                  <ActionButton variant="secondary" onClick={onLoadMore} disabled={loadingMore}>
                    {loadingMore ? "Chargement..." : "Charger les événements suivants"}
                  </ActionButton>
                </div>
              ) : null}

              <div className="mt-5">
                <AlertBanner variant="success">
                  Les droits, secrets et périmètres d’accès sont vérifiés côté serveur pour chaque consultation.
                </AlertBanner>
              </div>
            </Card>
          </>
        )
      ) : (
        /* Super Administration Opérationnelle lecture seule (04_Contrats §H) */
        <div className="space-y-5">
          {adminError ? <AlertBanner variant="danger">{adminError}</AlertBanner> : null}
          <AlertBanner variant="pending" title="Super Administration Opérationnelle — Lecture seule">
            {adminIncidents?.policyNotice ??
              "Vue transversale strictement réservée aux administrateurs actifs : aucun contournement financier ni modification directe d’abonnement."}
          </AlertBanner>

          <section aria-label="Indicateurs Super Admin SaaS" className="grid gap-4 sm:grid-cols-3">
            <StatCard
              label="Organisations SaaS"
              value={adminOrgs?.totalCount ?? 0}
            />
            <StatCard
              label="Restaurants supervisés"
              value={adminRestaurants?.totalCount ?? 0}
            />
            <StatCard
              label="Incidents actifs / récents"
              value={adminIncidents?.totalCount ?? 0}
            />
          </section>

          <Card>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Organisations ({adminOrgs?.organizations.length ?? 0})
            </h2>
            <DataTable ariaLabel="Organisations SaaS lecture seule">
              <thead>
                <tr className="border-b border-[var(--ros-border)] text-xs uppercase text-[var(--ros-text-muted)]">
                  <th className="py-2.5 pr-3 font-medium">Organisation</th>
                  <th className="py-2.5 px-3 font-medium">Statut</th>
                  <th className="py-2.5 px-3 font-medium">Restaurants</th>
                  <th className="py-2.5 pl-3 font-medium">Essai Pro réclamé</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--ros-border)]">
                {(adminOrgs?.organizations ?? []).map((org) => (
                  <tr key={org.id}>
                    <td className="py-2.5 pr-3 font-medium text-[var(--ros-ink)]">{org.name}</td>
                    <td className="py-2.5 px-3">
                      <StatusBadge variant={org.status === "active" ? "success" : "danger"}>
                        {org.status}
                      </StatusBadge>
                    </td>
                    <td className="py-2.5 px-3 text-[var(--ros-ink)]">{org.restaurantsCount}</td>
                    <td className="py-2.5 pl-3 text-xs text-[var(--ros-text-muted)]">
                      {org.trialClaimedAt ? formatTimeFr(org.trialClaimedAt) : "Non réclamé"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          </Card>

          <Card>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Restaurants ({adminRestaurants?.restaurants.length ?? 0})
            </h2>
            <DataTable ariaLabel="Restaurants SaaS lecture seule">
              <thead>
                <tr className="border-b border-[var(--ros-border)] text-xs uppercase text-[var(--ros-text-muted)]">
                  <th className="py-2.5 pr-3 font-medium">Restaurant</th>
                  <th className="py-2.5 px-3 font-medium">Organisation</th>
                  <th className="py-2.5 px-3 font-medium">Formule</th>
                  <th className="py-2.5 pl-3 font-medium">État commercial</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-[var(--ros-border)]">
                {(adminRestaurants?.restaurants ?? []).map((r) => (
                  <tr key={r.id}>
                    <td className="py-2.5 pr-3 font-medium text-[var(--ros-ink)]">
                      {r.name} <span className="text-xs text-[var(--ros-text-muted)]">({r.slug})</span>
                    </td>
                    <td className="py-2.5 px-3 text-[var(--ros-text-muted)]">
                      {r.organizationName}
                    </td>
                    <td className="py-2.5 px-3">
                      <NeutralBadge>{r.currentPlanCode.toUpperCase()}</NeutralBadge>
                    </td>
                    <td className="py-2.5 pl-3">
                      <StatusBadge
                        variant={
                          r.subscriptionState === "active" || r.subscriptionState === "trial"
                            ? "success"
                            : r.subscriptionState === "grace"
                              ? "pending"
                              : "danger"
                        }
                      >
                        {r.subscriptionState ?? r.status}
                      </StatusBadge>
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          </Card>

          <Card>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Incidents opérationnels & sécurité ({adminIncidents?.incidents.length ?? 0})
            </h2>
            {(adminIncidents?.incidents ?? []).length === 0 ? (
              <EmptyState
                className="mt-3"
                title="Aucun incident ouvert"
                description="Les dossiers financiers, anomalies webhook, événements sécurité critiques et transferts exceptionnels s’affichent ici."
              />
            ) : (
              <DataTable ariaLabel="Incidents SaaS lecture seule">
                <thead>
                  <tr className="border-b border-[var(--ros-border)] text-xs uppercase text-[var(--ros-text-muted)]">
                    <th className="py-2.5 pr-3 font-medium">Date</th>
                    <th className="py-2.5 px-3 font-medium">Catégorie</th>
                    <th className="py-2.5 px-3 font-medium">Résumé</th>
                    <th className="py-2.5 pl-3 font-medium">Statut</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--ros-border)]">
                  {(adminIncidents?.incidents ?? []).map((inc) => (
                    <tr key={inc.id}>
                      <td className="py-2.5 pr-3 whitespace-nowrap text-xs text-[var(--ros-text-muted)]">
                        {formatTimeFr(inc.occurredAt)}
                      </td>
                      <td className="py-2.5 px-3">
                        <NeutralBadge>{inc.category}</NeutralBadge>
                      </td>
                      <td className="py-2.5 px-3 text-[var(--ros-ink)]">{inc.summary}</td>
                      <td className="py-2.5 pl-3">
                        <StatusBadge variant={inc.severity === "critical" ? "danger" : "pending"}>
                          {inc.status}
                        </StatusBadge>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            )}
          </Card>
        </div>
      )}
    </div>
  );
}
