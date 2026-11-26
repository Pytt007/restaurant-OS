"use client";

import type {
  AdminFinancialResolutionsListData,
  FinancialResolutionActionKindDto,
  FinancialResolutionCaseTypeDto,
  FinancialResolutionDto,
} from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  DataTable,
  EmptyState,
  FieldSelect,
  NeutralBadge,
  PageHeader,
  StatCard,
  StatusBadge,
} from "@ros/ui";
import { useState } from "react";

export interface AdminFinanceConsoleProps {
  data: AdminFinancialResolutionsListData;
  loading: boolean;
  submitting: boolean;
  error: string | null;
  feedback: string | null;
  onRefresh: () => void;
  onOpenResolution: (params: {
    restaurantId: string;
    caseType: FinancialResolutionCaseTypeDto;
    justification: string;
    relatedCycles: string[];
  }) => void;
  onPropose: (
    resolutionId: string,
    params: {
      actionKind: FinancialResolutionActionKindDto;
      targetPlanCode: "starter" | "pro" | "premium";
      summary: string;
    },
  ) => void;
  onClose: (
    resolutionId: string,
    outcome: "closed_resolved" | "closed_rejected",
    reason: string,
  ) => void;
}

function caseTypeLabel(caseType: FinancialResolutionCaseTypeDto): string {
  switch (caseType) {
    case "multi_cycle_unpaid":
      return "Impayés multi-cycles";
    case "prepaid_plan_change_conflict":
      return "Conflit cycle prépayé";
    case "uncertain_payment_review":
      return "Rapprochement paiement incertain";
    case "downgrade_transition_conflict":
      return "Conflit descente à l'échéance";
  }
}

function restaurantSubscriptionStateFr(state: string | null | undefined): string {
  switch (state) {
    case "trial":
      return "Essai Pro";
    case "active":
      return "Actif";
    case "grace":
      return "Grâce 72h";
    case "restricted":
      return "Restreint";
    case "closed":
      return "Fermé";
    case null:
    case undefined:
      return "Brouillon";
    default:
      return state;
  }
}

function statusLabel(status: FinancialResolutionDto["status"]): string {
  switch (status) {
    case "open":
      return "Ouvert";
    case "proposed":
      return "Proposé (attente accord client)";
    case "owner_acknowledged":
      return "Approuvé par le propriétaire";
    case "closed_resolved":
      return "Clôturé — Résolu";
    case "closed_rejected":
      return "Clôturé — Rejeté";
  }
}

/**
 * Console Super Administration Financière SaaS (Lot 9 — conforme à 06_super_administration_finance.html,
 * 100% Phase P1 / ClickUp V0.4).
 * GARDE-FOU CRITIQUE : aucun contrôle ne permet de marquer un paiement ou un cycle comme payé
 * sans preuve webhook vérifiée par le serveur.
 */
export function AdminFinanceConsole({
  data,
  loading,
  submitting,
  error,
  feedback,
  onRefresh,
  onOpenResolution,
  onPropose,
  onClose,
}: AdminFinanceConsoleProps) {
  const [restaurantId, setRestaurantId] = useState(data.restaurants[0]?.restaurantId ?? "");
  const [caseType, setCaseType] = useState<FinancialResolutionCaseTypeDto>("multi_cycle_unpaid");
  const [justification, setJustification] = useState("");
  const [relatedCyclesRaw, setRelatedCyclesRaw] = useState("");

  const [proposalDrafts, setProposalDrafts] = useState<
    Record<
      string,
      {
        actionKind: FinancialResolutionActionKindDto;
        targetPlanCode: "starter" | "pro" | "premium";
        summary: string;
      }
    >
  >({});

  const openCount = data.resolutions.filter(
    (r) => r.status === "open" || r.status === "proposed" || r.status === "owner_acknowledged",
  ).length;
  const prepaidCount = data.restaurants.filter((r) => r.hasPrepaidFutureCycle).length;
  const underReviewCount = data.restaurants.reduce((acc, r) => acc + r.underReviewOrdersCount, 0);

  function getDraft(id: string) {
    return (
      proposalDrafts[id] ?? {
        actionKind: "allow_fresh_restart_order" as FinancialResolutionActionKindDto,
        targetPlanCode: "pro" as const,
        summary: "",
      }
    );
  }

  return (
    <div className="space-y-6">
      <PageHeader
        title="Super Administration Financière SaaS"
        description="Arbitrage traçable des retards multi-cycles, conflits de prépaiement et rapprochements sans activation manuelle frauduleuse."
        actions={
          <ActionButton variant="secondary" disabled={loading} onClick={onRefresh}>
            {loading ? "Actualisation..." : "Actualiser"}
          </ActionButton>
        }
      />

      <AlertBanner variant="pending" title="Garde-fou financier">
        Aucune dette rétroactive automatique, aucun remboursement ni prorata automatique, et aucune
        activation manuelle d&apos;abonnement ou de paiement sans preuve vérifiée côté serveur et
        accord explicite du propriétaire.
      </AlertBanner>

      {error ? (
        <AlertBanner variant="danger" title="Action refusée">
          {error}
        </AlertBanner>
      ) : null}
      {feedback ? (
        <AlertBanner variant="success" title="Opération journalisée">
          {feedback}
        </AlertBanner>
      ) : null}

      <div className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="Dossiers ouverts / en cours"
          value={String(openCount)}
          detail={`${data.resolutions.length} dossier(s) au total`}
        />
        <StatCard
          label="Établissements avec prépaiement"
          value={String(prepaidCount)}
          detail="Changement immédiat bloqué"
        />
        <StatCard
          label="Commandes en rapprochement"
          value={String(underReviewCount)}
          detail="Vérification fournisseur requise"
        />
      </div>

      {/* Ouverture d'un nouveau dossier */}
      <Card>
        <h2 className="text-base font-semibold text-[var(--ros-ink)]">
          Ouvrir un dossier de résolution financière
        </h2>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <FieldSelect
            id="admin-fin-restaurant"
            label="Établissement concerné"
            value={restaurantId}
            onChange={(e) => setRestaurantId(e.target.value)}
          >
            {data.restaurants.map((r) => (
              <option key={r.restaurantId} value={r.restaurantId}>
                {r.restaurantName} ({r.currentPlanCode.toUpperCase()} ·{" "}
                {restaurantSubscriptionStateFr(r.subscriptionState)})
              </option>
            ))}
          </FieldSelect>
          <FieldSelect
            id="admin-fin-casetype"
            label="Nature du dossier"
            value={caseType}
            onChange={(e) => setCaseType(e.target.value as FinancialResolutionCaseTypeDto)}
          >
            <option value="multi_cycle_unpaid">Impayés multi-cycles</option>
            <option value="prepaid_plan_change_conflict">Conflit cycle futur prépayé</option>
            <option value="uncertain_payment_review">Paiement incertain / en rapprochement</option>
            <option value="downgrade_transition_conflict">Conflit descente à l&apos;échéance</option>
          </FieldSelect>
        </div>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          <div>
            <label
              htmlFor="admin-fin-justification"
              className="block text-xs font-medium text-[var(--ros-ink)]"
            >
              Justification documentée (min. 10 caractères)
            </label>
            <textarea
              id="admin-fin-justification"
              rows={2}
              value={justification}
              onChange={(e) => setJustification(e.target.value)}
              placeholder="Décrivez objectivement la situation constatée sur l'abonnement..."
              className="mt-1 w-full rounded-md border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-2 text-sm text-[var(--ros-ink)]"
            />
          </div>
          <div>
            <label
              htmlFor="admin-fin-cycles"
              className="block text-xs font-medium text-[var(--ros-ink)]"
            >
              Cycles concernés (optionnel, séparés par virgules)
            </label>
            <input
              id="admin-fin-cycles"
              type="text"
              value={relatedCyclesRaw}
              onChange={(e) => setRelatedCyclesRaw(e.target.value)}
              placeholder="2026-06-15, 2026-07-15"
              className="mt-1 w-full rounded-md border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-2 text-sm text-[var(--ros-ink)]"
            />
          </div>
        </div>
        <div className="mt-4">
          <ActionButton
            variant="primary"
            disabled={submitting || !restaurantId || justification.trim().length < 10}
            onClick={() => {
              const relatedCycles = relatedCyclesRaw
                .split(",")
                .map((s) => s.trim())
                .filter(Boolean);
              onOpenResolution({
                restaurantId,
                caseType,
                justification: justification.trim(),
                relatedCycles,
              });
              setJustification("");
              setRelatedCyclesRaw("");
            }}
          >
            Ouvrir le dossier audité
          </ActionButton>
        </div>
      </Card>

      {/* Liste des dossiers */}
      <Card>
        <h2 className="text-base font-semibold text-[var(--ros-ink)]">
          Dossiers financiers ({data.resolutions.length})
        </h2>

        {data.resolutions.length === 0 ? (
          <div className="mt-4">
            <EmptyState
              title="Aucun dossier financier ouvert"
              description="Les dossiers ouverts manuellement ou automatiquement lors d'un conflit de descente apparaîtront ici."
            />
          </div>
        ) : (
          <div className="mt-4 space-y-4">
            {data.resolutions.map((res) => {
              const draft = getDraft(res.id);
              return (
                <div
                  key={res.id}
                  className="rounded-lg border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] p-4"
                >
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-semibold text-[var(--ros-ink)]">
                        {res.caseReference}
                      </span>
                      <NeutralBadge>{res.restaurantName}</NeutralBadge>
                      <NeutralBadge>{caseTypeLabel(res.caseType)}</NeutralBadge>
                    </div>
                    <StatusBadge
                      variant={
                        res.status === "closed_resolved"
                          ? "success"
                          : res.status === "closed_rejected"
                            ? "danger"
                            : "pending"
                      }
                    >
                      {statusLabel(res.status)}
                    </StatusBadge>
                  </div>

                  <p className="mt-2 text-sm text-[var(--ros-ink)]">{res.justification}</p>

                  {res.proposal ? (
                    <div className="mt-2 rounded-md border border-[var(--ros-border)] bg-[var(--ros-surface)] p-3 text-xs text-[var(--ros-text-muted)]">
                      <strong className="text-[var(--ros-ink)]">
                        Proposition ({res.proposal.actionKind} · {res.proposal.targetPlanCode.toUpperCase()}) :
                      </strong>{" "}
                      {res.proposal.summary}
                    </div>
                  ) : null}

                  {/* Formulaire de proposition sur dossier open */}
                  {res.status === "open" ? (
                    <div className="mt-3 space-y-3 rounded-md border border-[var(--ros-border)] bg-[var(--ros-surface)] p-3">
                      <div className="grid gap-3 md:grid-cols-2">
                        <FieldSelect
                          id={`prop-kind-${res.id}`}
                          label="Orientation proposée"
                          value={draft.actionKind}
                          onChange={(e) =>
                            setProposalDrafts((prev) => ({
                              ...prev,
                              [res.id]: {
                                ...draft,
                                actionKind: e.target.value as FinancialResolutionActionKindDto,
                              },
                            }))
                          }
                        >
                          <option value="allow_fresh_restart_order">
                            Autoriser nouveau cycle payant (via webhook)
                          </option>
                          <option value="defer_change_after_prepaid">
                            Différer changement après cycle prépayé
                          </option>
                          <option value="close_no_payment">
                            Résolution opérationnelle sans paiement
                          </option>
                        </FieldSelect>
                        <FieldSelect
                          id={`prop-plan-${res.id}`}
                          label="Formule cible"
                          value={draft.targetPlanCode}
                          onChange={(e) =>
                            setProposalDrafts((prev) => ({
                              ...prev,
                              [res.id]: {
                                ...draft,
                                targetPlanCode: e.target.value as "starter" | "pro" | "premium",
                              },
                            }))
                          }
                        >
                          <option value="starter">Starter</option>
                          <option value="pro">Pro</option>
                          <option value="premium">Premium</option>
                        </FieldSelect>
                      </div>
                      <input
                        type="text"
                        value={draft.summary}
                        onChange={(e) =>
                          setProposalDrafts((prev) => ({
                            ...prev,
                            [res.id]: { ...draft, summary: e.target.value },
                          }))
                        }
                        placeholder="Résumé clair pour accord explicite du propriétaire (min. 10 car.)..."
                        className="w-full rounded-md border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-2 text-xs text-[var(--ros-ink)]"
                      />
                      <div className="flex flex-wrap gap-2">
                        <ActionButton
                          variant="primary"
                          disabled={submitting || draft.summary.trim().length < 10}
                          onClick={() => onPropose(res.id, draft)}
                        >
                          Soumettre la proposition au propriétaire
                        </ActionButton>
                        <ActionButton
                          variant="secondary"
                          disabled={submitting}
                          onClick={() =>
                            onClose(res.id, "closed_rejected", "Clôturé sans suite par l'administrateur SaaS.")
                          }
                        >
                          Rejeter le dossier
                        </ActionButton>
                      </div>
                    </div>
                  ) : null}

                  {/* Clôture sur dossier approuvé (ou rejet sur proposé) */}
                  {res.status === "owner_acknowledged" ? (
                    <div className="mt-3 flex flex-wrap gap-2">
                      {res.proposal?.actionKind !== "allow_fresh_restart_order" ? (
                        <ActionButton
                          variant="primary"
                          disabled={submitting}
                          onClick={() =>
                            onClose(
                              res.id,
                              "closed_resolved",
                              "Accord propriétaire vérifié — résolution documentée clôturée.",
                            )
                          }
                        >
                          Clôturer comme résolu
                        </ActionButton>
                      ) : (
                        <NeutralBadge>
                          Clôture automatique uniquement après paiement webhook vérifié
                        </NeutralBadge>
                      )}
                      <ActionButton
                        variant="secondary"
                        disabled={submitting}
                        onClick={() =>
                          onClose(res.id, "closed_rejected", "Clôture annulée après réexamen.")
                        }
                      >
                        Clôturer rejeté
                      </ActionButton>
                    </div>
                  ) : null}
                </div>
              );
            })}
          </div>
        )}
      </Card>

      {/* Synthèse des établissements : cartes lisibles sur mobile (< 640px) + tableau desktop */}
      <Card>
        <h2 className="text-base font-semibold text-[var(--ros-ink)]">
          État commercial des établissements
        </h2>

        {data.restaurants.length === 0 ? (
          <p className="mt-3 text-xs text-[var(--ros-text-muted)]">
            Aucun établissement trouvé.
          </p>
        ) : (
          <>
            {/* Vue cartes mobile (< 640px) — lisible sans rognage à 360px */}
            <div
              className="mt-4 flex flex-col gap-3 sm:hidden"
              aria-label="Liste des établissements supervisés"
            >
              {data.restaurants.map((r) => (
                <article
                  key={r.restaurantId}
                  data-admin-restaurant-card={r.restaurantId}
                  className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3.5 text-xs"
                >
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <p className="text-sm font-semibold text-[var(--ros-ink)]">
                      {r.restaurantName}
                    </p>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <NeutralBadge>{r.currentPlanCode.toUpperCase()}</NeutralBadge>
                      <StatusBadge
                        variant={
                          r.subscriptionState === "active" || r.subscriptionState === "trial"
                            ? "success"
                            : r.subscriptionState === "restricted" ||
                                r.subscriptionState === "closed"
                              ? "danger"
                              : "pending"
                        }
                      >
                        {restaurantSubscriptionStateFr(r.subscriptionState)}
                      </StatusBadge>
                    </div>
                  </div>
                  <dl className="mt-3 grid grid-cols-2 gap-2 border-t border-[var(--ros-border)] pt-2.5">
                    <div>
                      <dt className="text-[11px] text-[var(--ros-text-muted)]">Prépaiement</dt>
                      <dd className="mt-0.5 font-medium text-[var(--ros-ink)]">
                        {r.hasPrepaidFutureCycle ? "Oui (bloquant)" : "Non"}
                      </dd>
                    </div>
                    <div>
                      <dt className="text-[11px] text-[var(--ros-text-muted)]">Dossiers ouverts</dt>
                      <dd className="mt-0.5 font-semibold text-[var(--ros-ink)]">
                        {r.openResolutionsCount}
                      </dd>
                    </div>
                  </dl>
                </article>
              ))}
            </div>

            {/* Vue tableau desktop / tablette (>= 640px) */}
            <div className="hidden sm:block">
              <DataTable ariaLabel="État commercial des établissements">
                <thead>
                  <tr className="border-b border-[var(--ros-border)] text-xs text-[var(--ros-text-muted)]">
                    <th className="py-2 pr-3 font-medium">Établissement</th>
                    <th className="py-2 pr-3 font-medium">Formule</th>
                    <th className="py-2 pr-3 font-medium">État abonnement</th>
                    <th className="py-2 pr-3 font-medium">Prépaiement</th>
                    <th className="py-2 font-medium">Dossiers ouverts</th>
                  </tr>
                </thead>
                <tbody>
                  {data.restaurants.map((r) => (
                    <tr key={r.restaurantId} className="border-b border-[var(--ros-border)] text-xs">
                      <td className="py-2 pr-3 font-medium text-[var(--ros-ink)]">
                        {r.restaurantName}
                      </td>
                      <td className="py-2 pr-3">{r.currentPlanCode.toUpperCase()}</td>
                      <td className="py-2 pr-3">
                        {restaurantSubscriptionStateFr(r.subscriptionState)}
                      </td>
                      <td className="py-2 pr-3">
                        {r.hasPrepaidFutureCycle ? "Oui (bloquant)" : "Non"}
                      </td>
                      <td className="py-2">{r.openResolutionsCount}</td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            </div>
          </>
        )}
      </Card>
    </div>
  );
}
