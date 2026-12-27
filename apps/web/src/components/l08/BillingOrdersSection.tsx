"use client";

import type {
  BillingDocumentStatusDto,
  OrderDetailData,
  OrderPurposeDto,
  OrderStateDto,
  OrdersListData,
  SubscriptionOverviewData,
} from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  DataTable,
  EmptyState,
  NeutralBadge,
  StatusBadge,
  type BusinessStatusVariant,
} from "@ros/ui";
import { useState } from "react";

export interface BillingOrdersSectionProps {
  overview: SubscriptionOverviewData;
  ordersData: OrdersListData | null;
  returnedOrderDetail: OrderDetailData | null;
  checkoutReturnHint: string | null;
  loading: boolean;
  submitting: boolean;
  error: string | null;
  feedback: string | null;
  onRefresh: () => void;
  onCreateRenewalOrder: (planCode?: "starter" | "pro" | "premium") => void;
  onCancelOrder: (orderId: string) => void;
}

function formatDateTimeFr(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return (
    new Intl.DateTimeFormat("fr-FR", {
      dateStyle: "medium",
      timeStyle: "short",
      timeZone: "UTC",
    }).format(d) + " UTC"
  );
}

function orderStateLabel(state: OrderStateDto): string {
  switch (state) {
    case "created":
      return "Créée";
    case "pending":
      return "En attente serveur";
    case "verified_paid":
      return "Payée (vérifiée)";
    case "failed":
      return "Échouée";
    case "expired":
      return "Expirée";
    case "canceled":
      return "Annulée";
    case "under_review":
      return "En rapprochement";
  }
}

function orderStateVariant(state: OrderStateDto): BusinessStatusVariant {
  switch (state) {
    case "verified_paid":
      return "success";
    case "created":
    case "pending":
    case "under_review":
      return "pending";
    case "failed":
    case "expired":
    case "canceled":
      return "danger";
  }
}

function purposeLabel(purpose: OrderPurposeDto): string {
  switch (purpose) {
    case "renewal":
      return "Renouvellement";
    case "trial_conversion":
      return "Conversion d'essai";
    case "grace_regularization":
      return "Régularisation grâce";
    case "late_regularization":
      return "Régularisation tardive";
    case "upgrade":
      return "Montée en gamme immédiate";
    case "admin_regularization":
      return "Reprise (dossier financier SaaS)";
  }
}

function docStatusLabel(status: BillingDocumentStatusDto): string {
  switch (status) {
    case "pending_fne_verification":
      return "En attente conformité FNE";
    case "issued":
      return "Émise (FNE)";
    case "failed":
      return "Échec émission";
  }
}

function docStatusVariant(status: BillingDocumentStatusDto): BusinessStatusVariant {
  switch (status) {
    case "issued":
      return "success";
    case "pending_fne_verification":
      return "pending";
    case "failed":
      return "danger";
  }
}

/**
 * Composant de présentation pur Lot 8 — Commandes, paiements simulés et registre de facturation.
 * - Architecture Phase P1 : zéro `fetch()`, zéro couleur hexadécimale, 100 % `@ros/ui` & tokens V0.4.
 * - Zéro tarif FCFA hypothétique (DEC-076) et zéro paiement réel (simulateur local Jèko uniquement).
 */
export function BillingOrdersSection({
  overview,
  ordersData,
  returnedOrderDetail,
  checkoutReturnHint,
  loading,
  submitting,
  error,
  feedback,
  onRefresh,
  onCreateRenewalOrder,
  onCancelOrder,
}: BillingOrdersSectionProps) {
  const [acknowledged, setAcknowledged] = useState(false);

  if (!overview.permissions.canChangeBilling) {
    return (
      <Card className="mt-5 flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="text-base font-semibold text-[var(--ros-ink)]">
            Commandes, paiements &amp; facturation
          </h2>
          <NeutralBadge>Accès protégé</NeutralBadge>
        </div>
        <AlertBanner variant="pending" title="Réservé au propriétaire principal">
          Les commandes d&apos;abonnement, le suivi des paiements et l&apos;historique de facturation
          exigent la permission protégée <code className="font-mono">billing:change</code>.
        </AlertBanner>
      </Card>
    );
  }

  const effectivePlanCode =
    overview.subscription?.scheduledPlanCode ?? overview.effectiveAccess.effectivePlanCode;
  const activeCatalogPlan =
    overview.plansCatalog.find((p) => p.code === effectivePlanCode) ?? null;
  const hasApprovedPrice = Boolean(
    activeCatalogPlan?.priceApproved && activeCatalogPlan.priceAmount !== null,
  );
  const canInitiateOrder = Boolean(
    overview.subscription &&
      hasApprovedPrice &&
      !overview.subscription.requiresAdminRegularization &&
      !overview.subscription.nextPrepaidCycle,
  );

  return (
    <div className="mt-5 flex flex-col gap-4">
      {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}
      {feedback ? <AlertBanner variant="success">{feedback}</AlertBanner> : null}

      {/* PAY-004 : Bandeau de retour navigateur sans jamais activer côté client */}
      {returnedOrderDetail ? (
        <AlertBanner
          variant={returnedOrderDetail.order.state === "verified_paid" ? "success" : "pending"}
          title={`Suivi retour checkout (${checkoutReturnHint ?? "return"}) — Commande ${returnedOrderDetail.order.orderReference}`}
        >
          Statut vérifié côté serveur :{" "}
          <strong>{orderStateLabel(returnedOrderDetail.order.state)}</strong>. Aucun droit
          commercial n&apos;est accordé sur simple redirection du navigateur : seule la confirmation
          webhook signée et vérifiée par le serveur fait foi.
        </AlertBanner>
      ) : null}

      {/* Bloc d'initialisation de commande (Jèko Mobile Money) */}
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Commandes d&apos;abonnement &amp; paiement Jèko
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
              Paiement sécurisé en FCFA (XOF) via Jèko : votre cycle est activé automatiquement
              dès confirmation serveur du règlement.
            </p>
          </div>
          <div className="flex items-center gap-2">
            <NeutralBadge>Paiement sécurisé Jèko</NeutralBadge>
            <ActionButton variant="secondary" disabled={loading} onClick={onRefresh}>
              {loading ? "Synchronisation..." : "Rafraîchir"}
            </ActionButton>
          </div>
        </div>

        {!overview.subscription ? (
          <AlertBanner variant="pending" title="Activation préalable requise">
            Activez d&apos;abord votre établissement avant d&apos;initier une commande de
            renouvellement.
          </AlertBanner>
        ) : !hasApprovedPrice ? (
          <AlertBanner variant="pending" title="Tarification commerciale en attente de validation">
            Aucun tarif commercial approuvé n&apos;est publié dans le catalogue pour la formule{" "}
            <strong>{effectivePlanCode.toUpperCase()}</strong>. Conformément au référentiel
            officiel, aucune commande ni montant hypothétique ne peut être émis avant validation
            formelle de la grille tarifaire.
          </AlertBanner>
        ) : overview.subscription.requiresAdminRegularization ? (
          <AlertBanner variant="danger" title="Régularisation administrative requise">
            Plusieurs cycles mensuels sont impayés : aucune commande automatique ni dette
            rétroactive ne peut être générée (dossier de régularisation dédié requis).
          </AlertBanner>
        ) : overview.subscription.nextPrepaidCycle ? (
          <AlertBanner variant="success" title="Prochain cycle déjà prépayé">
            Un cycle futur prépayé est déjà enregistré ({overview.subscription.nextPrepaidCycle.cycleKey}).
            La limite stricte d&apos;un seul cycle futur prépayé interdit toute commande
            supplémentaire simultanée.
          </AlertBanner>
        ) : (
          <div className="flex flex-col gap-3 rounded-[var(--ros-radius-btn)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3 text-xs">
            <p className="text-[var(--ros-ink)]">
              Formule applicable : <strong>{effectivePlanCode.toUpperCase()}</strong> · Montant
              catalogue approuvé :{" "}
              <strong>
                {activeCatalogPlan?.priceAmount !== null && activeCatalogPlan?.priceAmount !== undefined
                  ? `${activeCatalogPlan.priceAmount.toLocaleString("fr-FR")} FCFA (${activeCatalogPlan.currency})`
                  : "—"}
              </strong>{" "}
              par cycle mensuel.
            </p>
            <label className="flex items-start gap-2 text-[var(--ros-ink)]">
              <input
                type="checkbox"
                checked={acknowledged}
                onChange={(e) => setAcknowledged(e.target.checked)}
                className="mt-0.5"
              />
              <span>
                Je confirme le montant, la devise XOF et la période de cycle mensuel affichés
                ci-dessus.
              </span>
            </label>
            <div>
              <ActionButton
                variant="primary"
                disabled={!canInitiateOrder || !acknowledged || submitting}
                onClick={() => onCreateRenewalOrder(effectivePlanCode)}
              >
                {submitting
                  ? "Initialisation en cours..."
                  : "Payer mon renouvellement via Jèko"}
              </ActionButton>
            </div>
          </div>
        )}
      </Card>

      {/* Historique des commandes & tentatives */}
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h3 className="text-base font-semibold text-[var(--ros-ink)]">
            Historique des commandes &amp; paiements ({ordersData?.orders.length ?? 0})
          </h3>
          <NeutralBadge>Vérifié serveur</NeutralBadge>
        </div>

        {!ordersData || ordersData.orders.length === 0 ? (
          <EmptyState
            title="Aucune commande enregistrée"
            description="Les commandes de renouvellement, leur suivi fournisseur et les rapprochements webhook apparaissent ici."
          />
        ) : (
          <DataTable ariaLabel="Historique des commandes d'abonnement" minWidthClass="min-w-[680px]">
            <thead>
              <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                <th scope="col" className="py-2 pr-3">Référence</th>
                <th scope="col" className="py-2 pr-3">Objet &amp; formule</th>
                <th scope="col" className="py-2 pr-3">Cycle cible</th>
                <th scope="col" className="py-2 pr-3">Montant</th>
                <th scope="col" className="py-2 pr-3">Statut</th>
                <th scope="col" className="py-2">Action</th>
              </tr>
            </thead>
            <tbody>
              {ordersData.orders.map((ord) => {
                const latestAttempt = ordersData.attemptsByOrderId[ord.id]?.[0] ?? null;
                return (
                  <tr
                    key={ord.id}
                    className="border-b border-[var(--ros-border)] last:border-b-0"
                  >
                    <td className="py-2.5 pr-3">
                      <div className="font-mono text-xs font-medium text-[var(--ros-ink)]">
                        {ord.orderReference}
                      </div>
                      <div className="text-[11px] text-[var(--ros-text-muted)]">
                        {formatDateTimeFr(ord.createdAt)}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 text-xs text-[var(--ros-ink)]">
                      <div>{purposeLabel(ord.purpose)}</div>
                      <div className="text-[11px] text-[var(--ros-text-muted)]">
                        {ord.planCode.toUpperCase()}
                        {ord.isPrepaidFutureTarget ? " · Cycle futur prépayé" : ""}
                      </div>
                    </td>
                    <td className="py-2.5 pr-3 font-mono text-xs text-[var(--ros-text-muted)]">
                      {ord.targetCycleKey}
                    </td>
                    <td className="py-2.5 pr-3 text-xs font-medium text-[var(--ros-ink)]">
                      {ord.amountMinor.toLocaleString("fr-FR")} FCFA
                    </td>
                    <td className="py-2.5 pr-3">
                      <StatusBadge variant={orderStateVariant(ord.state)}>
                        {orderStateLabel(ord.state)}
                      </StatusBadge>
                      {latestAttempt?.incidentReason ? (
                        <div className="mt-1 text-[11px] text-[var(--ros-text-muted)]">
                          Incident : {latestAttempt.incidentReason}
                        </div>
                      ) : null}
                    </td>
                    <td className="py-2.5 text-xs">
                      {ord.state === "pending" || ord.state === "created" ? (
                        <div className="flex flex-wrap items-center gap-2">
                          {latestAttempt?.provider === "jeko" &&
                          latestAttempt.checkoutUrl.startsWith("https://") ? (
                            <a
                              href={latestAttempt.checkoutUrl}
                              className="inline-flex items-center rounded-[var(--ros-radius-btn)] bg-[var(--ros-action-primary-bg)] px-2.5 py-1.5 text-xs font-semibold text-white hover:opacity-90"
                            >
                              Payer via Jèko
                            </a>
                          ) : null}
                          <ActionButton
                            variant="secondary"
                            disabled={submitting}
                            onClick={() => onCancelOrder(ord.id)}
                          >
                            Annuler
                          </ActionButton>
                        </div>
                      ) : (
                        <span className="text-[var(--ros-text-muted)]">—</span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </DataTable>
        )}
      </Card>

      {/* Registre des documents de facturation (08_Paiement §3 — aucune FNE fictive) */}
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h3 className="text-base font-semibold text-[var(--ros-ink)]">
              Registre de facturation &amp; statut FNE ({ordersData?.billingDocuments.length ?? 0})
            </h3>
            <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
              Un reçu interne de suivi ne constitue pas une Facture Normalisée Électronique (FNE
              DGI) tant que le régime fiscal et l&apos;intégration FNE ne sont pas formellement
              validés.
            </p>
          </div>
          <NeutralBadge>Conformité FNE suivie</NeutralBadge>
        </div>

        {!ordersData || ordersData.billingDocuments.length === 0 ? (
          <EmptyState
            title="Aucun document de facturation enregistré"
            description="Un document interne en attente de référence FNE est généré uniquement après paiement vérifié côté serveur."
          />
        ) : (
          <DataTable ariaLabel="Documents de facturation et références FNE" minWidthClass="min-w-[600px]">
            <thead>
              <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                <th scope="col" className="py-2 pr-3">Référence interne</th>
                <th scope="col" className="py-2 pr-3">Référence FNE</th>
                <th scope="col" className="py-2 pr-3">Montant</th>
                <th scope="col" className="py-2 pr-3">Statut</th>
                <th scope="col" className="py-2">Date</th>
              </tr>
            </thead>
            <tbody>
              {ordersData.billingDocuments.map((doc) => (
                <tr
                  key={doc.id}
                  className="border-b border-[var(--ros-border)] last:border-b-0"
                >
                  <td className="py-2.5 pr-3 font-mono text-xs font-medium text-[var(--ros-ink)]">
                    {doc.documentReference}
                  </td>
                  <td className="py-2.5 pr-3 font-mono text-xs text-[var(--ros-text-muted)]">
                    {doc.fneReference ?? "En attente FNE"}
                  </td>
                  <td className="py-2.5 pr-3 text-xs font-medium text-[var(--ros-ink)]">
                    {doc.amountMinor.toLocaleString("fr-FR")} FCFA
                  </td>
                  <td className="py-2.5 pr-3">
                    <StatusBadge variant={docStatusVariant(doc.status)}>
                      {docStatusLabel(doc.status)}
                    </StatusBadge>
                  </td>
                  <td className="py-2.5 text-xs text-[var(--ros-text-muted)]">
                    {formatDateTimeFr(doc.createdAt)}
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
