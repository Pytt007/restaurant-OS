"use client";

import type {
  SubscriptionCyclesResponseData,
  SubscriptionOverviewData,
} from "@ros/contracts";
import type { CyclePaidState, PlanCode, SubscriptionState } from "@ros/domain";
import {
  ActionButton,
  AlertBanner,
  Card,
  DataTable,
  EmptyState,
  NeutralBadge,
  PageHeader,
  ProgressBar,
  StatCard,
  StatusBadge,
  getActionButtonClassName,
  type BusinessStatusVariant,
} from "@ros/ui";
import Link from "next/link";

export interface SubscriptionOverviewProps {
  overview: SubscriptionOverviewData;
  cyclesData: SubscriptionCyclesResponseData | null;
  loading: boolean;
  activating: boolean;
  error: string | null;
  feedback: string | null;
  onRefresh: () => void;
  onActivate: () => void;
}

function formatDateTimeFr(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(d) + " UTC";
}

function planLabel(code: PlanCode): string {
  if (code === "starter") return "Starter";
  if (code === "pro") return "Pro";
  return "Premium";
}

function subscriptionStateLabel(state: SubscriptionState | null): string {
  if (!state) return "Brouillon (pré-activation)";
  switch (state) {
    case "trial":
      return "Essai Pro (14 jours)";
    case "active":
      return "Actif";
    case "grace":
      return "Grâce 72h";
    case "restricted":
      return "Restreint";
    case "closed":
      return "Fermé";
  }
}

function subscriptionStateVariant(state: SubscriptionState | null): BusinessStatusVariant {
  if (!state) return "pending";
  switch (state) {
    case "trial":
      return "success";
    case "active":
      return "success";
    case "grace":
      return "pending";
    case "restricted":
      return "danger";
    case "closed":
      return "danger";
  }
}

function paymentStatusLabel(status: string | null | undefined): string {
  switch (status) {
    case "paid":
      return "Payé";
    case "trial":
      return "Essai gratuit";
    case "pending":
      return "En attente";
    case "grace":
      return "Période de grâce";
    case "unpaid":
      return "Impayé";
    case "past_due":
      return "Échéance dépassée";
    case "none":
    case null:
    case undefined:
      return "Aucun";
    default:
      return status;
  }
}

function subscriptionEventLabel(eventType: string): string {
  switch (eventType) {
    case "restaurant_activated":
    case "subscription_activated":
      return "Activation de l'établissement";
    case "trial_started":
      return "Début d'essai Pro";
    case "trial_expired":
    case "trial_ended":
      return "Fin de l'essai Pro";
    case "grace_started":
      return "Entrée en grâce 72h";
    case "grace_expired":
    case "subscription_restricted":
      return "Passage en mode restreint";
    case "cycle_paid":
    case "payment_verified":
    case "renewal_paid":
      return "Cycle renouvelé (paiement vérifié)";
    case "plan_upgraded":
      return "Montée en gamme appliquée";
    case "downgrade_scheduled":
      return "Descente programmée";
    case "downgrade_canceled":
      return "Descente annulée";
    case "downgrade_applied":
      return "Descente appliquée";
    default:
      return eventType.replace(/_/g, " ");
  }
}

function actorKindLabel(actorKind: string): string {
  switch (actorKind) {
    case "user":
    case "owner":
      return "Propriétaire";
    case "system":
      return "Système";
    case "webhook":
    case "provider":
      return "Paiement vérifié";
    case "admin":
    case "saas_admin":
      return "Administration SaaS";
    default:
      return actorKind;
  }
}

function cyclePaidStateLabel(state: CyclePaidState): string {
  switch (state) {
    case "trial":
      return "Essai";
    case "paid":
      return "Payé";
    case "grace":
      return "Grâce 72h";
    case "unpaid":
      return "Impayé";
    case "prepaid_future":
      return "Futur prépayé";
  }
}

function cyclePaidStateVariant(state: CyclePaidState): BusinessStatusVariant {
  switch (state) {
    case "trial":
    case "paid":
    case "prepaid_future":
      return "success";
    case "grace":
      return "pending";
    case "unpaid":
      return "danger";
  }
}

function ratioPercent(used: number, max: number | null): number {
  if (max === null || max <= 0) return 0;
  return Math.min(100, Math.round((used / max) * 100));
}

/**
 * Composant de présentation pur Lot 7 — `/app/abonnement`.
 * - Architecture Phase P1 : zéro `fetch()`, zéro couleur hexadécimale ni dimension figée, 100 % `@ros/ui` & tokens V0.4.
 * - Zéro tarif FCFA hypothétique (DEC-076) : affiche exclusivement le catalogue officiel V4.2 issu de PostgreSQL.
 */
export function SubscriptionOverview({
  overview,
  cyclesData,
  loading,
  activating,
  error,
  feedback,
  onRefresh,
  onActivate,
}: SubscriptionOverviewProps) {
  const sub = overview.subscription;
  const eff = overview.effectiveAccess;
  const usage = overview.usage;

  const seatsPct = ratioPercent(usage.seatsUsed, usage.seatsMax);
  const zonesPct = ratioPercent(usage.activeZonesCount, usage.zonesMax);
  const quotaPct = ratioPercent(usage.reservationsUsed, usage.reservationsMax);

  return (
    <div className="flex flex-col gap-5">
      <PageHeader
        eyebrow="Restaurant OS / Abonnement & droits"
        title="Abonnement, cycles et formule"
        description={`${overview.restaurant.name} · Organisation ${overview.organization.name}`}
        actions={
          <>
            <NeutralBadge>{planLabel(eff.effectivePlanCode).toUpperCase()}</NeutralBadge>
            <StatusBadge variant={subscriptionStateVariant(sub?.state ?? null)}>
              {subscriptionStateLabel(sub?.state ?? null)}
            </StatusBadge>
            <ActionButton variant="secondary" disabled={loading} onClick={onRefresh}>
              {loading ? "Actualisation..." : "Actualiser"}
            </ActionButton>
          </>
        }
      />

      {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}
      {feedback ? <AlertBanner variant="success">{feedback}</AlertBanner> : null}

      {/* Bandeaux d'état commercial officiels V4.2 */}
      {!sub ? (
        <Card className="flex flex-col gap-4">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                Activation commerciale en attente (établissement en brouillon)
              </h2>
              <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
                L&apos;essai gratuit Pro de 14 jours sans carte bancaire ne démarre qu&apos;à
                l&apos;activation explicite après configuration minimale (horaires, zone, table).
              </p>
            </div>
            <StatusBadge variant={overview.readiness.isConfiguredForActivation ? "success" : "pending"}>
              {overview.readiness.isConfiguredForActivation
                ? "Prêt à activer"
                : "Configuration incomplète"}
            </StatusBadge>
          </div>

          {overview.organization.trialAlreadyClaimed ? (
            <AlertBanner variant="pending" title="Essai Pro déjà consommé par l'organisation">
              Votre organisation a déjà bénéficié de son essai Pro de 14 jours
              {overview.organization.trialClaimedAt
                ? ` le ${formatDateTimeFr(overview.organization.trialClaimedAt)}`
                : ""}
              . L&apos;activation de cet établissement ouvrira un état restreint sans nouvel essai
              automatique (1 essai automatique par organisation).
            </AlertBanner>
          ) : (
            <AlertBanner variant="success" title="Essai Pro 14 jours éligible sans carte bancaire">
              Cet établissement bénéficiera automatiquement de 14 jours complets en formule Pro dès
              son activation par le propriétaire principal.
            </AlertBanner>
          )}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
            <div className="rounded-[var(--ros-radius-btn)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3 text-xs">
              <p className="font-semibold text-[var(--ros-ink)]">Services actifs</p>
              <p className="mt-1 text-[var(--ros-text-muted)]">
                {overview.readiness.activeSchedulesCount} configuré(s) (minimum 1)
              </p>
            </div>
            <div className="rounded-[var(--ros-radius-btn)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3 text-xs">
              <p className="font-semibold text-[var(--ros-ink)]">Zones actives</p>
              <p className="mt-1 text-[var(--ros-text-muted)]">
                {overview.readiness.activeZonesCount} configurée(s) (minimum 1)
              </p>
            </div>
            <div className="rounded-[var(--ros-radius-btn)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3 text-xs">
              <p className="font-semibold text-[var(--ros-ink)]">Tables actives</p>
              <p className="mt-1 text-[var(--ros-text-muted)]">
                {overview.readiness.activeTablesCount} configurée(s) (minimum 1)
              </p>
            </div>
          </div>

          {overview.readiness.missingSteps.length > 0 ? (
            <AlertBanner variant="pending" title="Étapes requises avant activation">
              <ul className="list-disc pl-4">
                {overview.readiness.missingSteps.map((step) => (
                  <li key={step}>{step}</li>
                ))}
              </ul>
            </AlertBanner>
          ) : null}

          <div className="flex flex-wrap items-center gap-3">
            {overview.permissions.canActivate ? (
              <ActionButton
                variant="primary"
                disabled={activating || !overview.readiness.isConfiguredForActivation}
                onClick={onActivate}
              >
                {activating
                  ? "Activation en cours..."
                  : overview.organization.trialAlreadyClaimed
                    ? "Activer l'établissement (sans nouvel essai)"
                    : "Activer et démarrer l'essai Pro 14 jours"}
              </ActionButton>
            ) : (
              <p className="text-xs text-[var(--ros-text-muted)]">
                Seul le propriétaire principal peut activer l&apos;établissement.
              </p>
            )}
            {!overview.readiness.isConfiguredForActivation ? (
              <Link href="/app/horaires" className={getActionButtonClassName("secondary")}>
                Configurer horaires &amp; salle
              </Link>
            ) : null}
          </div>
        </Card>
      ) : sub.state === "restricted" ? (
        <AlertBanner variant="danger" title="Abonnement en mode restreint">
          Les nouvelles créations de réservations (publiques, widget et équipe) sont temporairement
          bloquées jusqu&apos;à régularisation commerciale. Toutes vos réservations existantes,
          votre historique et vos exports de portabilité restent intégralement accessibles et
          gérables.
          {sub.requiresAdminRegularization
            ? " Un retard multi-cycles a été détecté : une régularisation administrative dédiée est requise (aucune facturation rétroactive automatique)."
            : ""}
        </AlertBanner>
      ) : sub.state === "grace" ? (
        <AlertBanner variant="pending" title="Période de grâce de 72 heures active">
          Votre cycle précédent est arrivé à échéance. Les droits de la formule applicable (
          {planLabel(eff.effectivePlanCode)}) restent actifs jusqu&apos;au{" "}
          <strong>{formatDateTimeFr(sub.graceEndsAt)}</strong>.
          {eff.quotaMode === "grace_provisional_next_cycle"
            ? ` Les réservations Starter créées pendant cette grâce sont imputées provisoirement sur le prochain cycle (${eff.quotaCycleKey}) sans double comptage lors du renouvellement.`
            : ""}
        </AlertBanner>
      ) : sub.state === "trial" ? (
        <AlertBanner variant="success" title="Essai gratuit Pro 14 jours actif">
          Vous bénéficiez de l&apos;ensemble des fonctionnalités Pro jusqu&apos;au{" "}
          <strong>{formatDateTimeFr(sub.trialEndsAt)}</strong>. Sans souscription à
          l&apos;échéance, l&apos;établissement bascule en mode restreint en conservant
          l&apos;accès complet aux réservations existantes.
        </AlertBanner>
      ) : null}

      {/* 4 cartes KPI commerciales */}
      <section
        aria-label="Synthèse de l'abonnement"
        className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
      >
        <StatCard
          label="Formule effective"
          value={planLabel(eff.effectivePlanCode)}
          detail={
            sub?.scheduledPlanCode
              ? `Descente programmée : ${planLabel(sub.scheduledPlanCode)} au prochain cycle`
              : "Appliquée côté serveur sur toutes les API"
          }
          badge={<NeutralBadge>{eff.effectivePlanCode.toUpperCase()}</NeutralBadge>}
        />
        <StatCard
          label="État commercial"
          value={subscriptionStateLabel(sub?.state ?? null)}
          detail={
            sub
              ? `Ancre mensuelle : jour ${sub.billingAnchorDay} · Paiement : ${paymentStatusLabel(sub.paymentStatus)}`
              : "Aucun cycle démarré tant que brouillon"
          }
          badge={
            <StatusBadge variant={subscriptionStateVariant(sub?.state ?? null)}>
              {subscriptionStateLabel(sub?.state ?? null)}
            </StatusBadge>
          }
        />
        <StatCard
          label="Sièges équipe"
          value={
            usage.seatsMax !== null
              ? `${usage.seatsUsed} / ${usage.seatsMax}`
              : `${usage.seatsUsed} (Illimité)`
          }
          detail={`${usage.activeMembers} actif(s) · ${usage.pendingInvitations} invitation(s) en attente`}
        />
        <StatCard
          label="Quota réservations"
          value={
            usage.reservationsMax !== null
              ? `${usage.reservationsUsed} / ${usage.reservationsMax}`
              : "Sans plafond fixe"
          }
          detail={
            usage.reservationsMax !== null
              ? `Cycle ${eff.quotaCycleKey} · ${usage.reservationsRemaining ?? 0} restante(s)`
              : `Cycle ${eff.quotaCycleKey} · Formule ${planLabel(eff.effectivePlanCode)}`
          }
        />
      </section>

      {/* Consommation détaillée & limites de la formule */}
      <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
        <Card className="flex flex-col gap-4">
          <div>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Consommation &amp; garde-fous serveur
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
              Toutes les limites ci-dessous sont vérifiées automatiquement côté serveur.
            </p>
          </div>

          <div className="flex flex-col gap-3 text-xs">
            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="font-medium text-[var(--ros-ink)]">Sièges actifs + invitations</span>
                <span className="text-[var(--ros-text-muted)]">
                  {usage.seatsUsed} / {usage.seatsMax ?? "Illimité"}
                </span>
              </div>
              {usage.seatsMax !== null ? (
                <ProgressBar
                  valuePercent={seatsPct}
                  ariaLabel="Utilisation des sièges équipe"
                  variant={seatsPct >= 100 ? "danger" : seatsPct >= 80 ? "pending" : "success"}
                />
              ) : (
                <p className="text-[var(--ros-text-muted)]">Sièges illimités en formule Premium.</p>
              )}
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="font-medium text-[var(--ros-ink)]">Zones actives de salle</span>
                <span className="text-[var(--ros-text-muted)]">
                  {usage.activeZonesCount} / {usage.zonesMax ?? "Illimité"}
                </span>
              </div>
              {usage.zonesMax !== null ? (
                <ProgressBar
                  valuePercent={zonesPct}
                  ariaLabel="Utilisation des zones actives"
                  variant={zonesPct >= 100 ? "danger" : "success"}
                />
              ) : (
                <p className="text-[var(--ros-text-muted)]">Zones multiples autorisées sur cette formule.</p>
              )}
            </div>

            <div>
              <div className="mb-1 flex items-center justify-between">
                <span className="font-medium text-[var(--ros-ink)]">
                  Réservations sur le cycle ({eff.quotaCycleKey})
                </span>
                <span className="text-[var(--ros-text-muted)]">
                  {usage.reservationsMax !== null
                    ? `${usage.reservationsUsed} / ${usage.reservationsMax}`
                    : "Sans plafond mensuel fixe"}
                </span>
              </div>
              {usage.reservationsMax !== null ? (
                <ProgressBar
                  valuePercent={quotaPct}
                  ariaLabel="Utilisation du quota Starter"
                  variant={quotaPct >= 100 ? "danger" : quotaPct >= 80 ? "pending" : "success"}
                />
              ) : null}
              {usage.provisionalGraceUnits > 0 ? (
                <p className="mt-1 text-[var(--ros-text-muted)]">
                  Dont <strong>{usage.provisionalGraceUnits}</strong> réservation(s) imputée(s) à
                  titre provisoire pendant la grâce 72h sur le prochain cycle.
                </p>
              ) : null}
            </div>
          </div>
        </Card>

        <Card className="flex flex-col gap-3">
          <div>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Capacités actives de la formule {planLabel(eff.effectivePlanCode)}
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
              Création de nouvelles réservations :{" "}
              <strong>{eff.canCreateNewReservations ? "Autorisée" : "Bloquée (mode restreint)"}</strong>{" "}
              · Gestion de l&apos;existant :{" "}
              <strong>{eff.canManageExistingReservations ? "Autorisée" : "Fermée"}</strong>
            </p>
          </div>

          <ul className="divide-y divide-[var(--ros-border)] text-xs">
            <li className="flex items-center justify-between py-2">
              <span className="text-[var(--ros-ink)]">Plan de salle 2D interactif</span>
              <StatusBadge variant={eff.entitlements.floorPlan2D ? "success" : "pending"}>
                {eff.entitlements.floorPlan2D ? "Inclus" : "Liste uniquement"}
              </StatusBadge>
            </li>
            <li className="flex items-center justify-between py-2">
              <span className="text-[var(--ros-ink)]">Widget intégrable site externe</span>
              <StatusBadge variant={eff.entitlements.publicWidget ? "success" : "pending"}>
                {eff.entitlements.publicWidget ? "Inclus" : "Pro / Premium"}
              </StatusBadge>
            </li>
            <li className="flex items-center justify-between py-2">
              <span className="text-[var(--ros-ink)]">Rapports avancés &amp; exports analytiques</span>
              <StatusBadge variant={eff.entitlements.advancedReportsAndExport ? "success" : "pending"}>
                {eff.entitlements.advancedReportsAndExport ? "Inclus" : "Pro / Premium"}
              </StatusBadge>
            </li>
            <li className="flex items-center justify-between py-2">
              <span className="text-[var(--ros-ink)]">Rôles personnalisés &amp; audit Premium</span>
              <StatusBadge variant={eff.entitlements.customRolesPremium ? "success" : "pending"}>
                {eff.entitlements.customRolesPremium ? "Inclus" : "Premium uniquement"}
              </StatusBadge>
            </li>
            <li className="flex items-center justify-between py-2">
              <span className="text-[var(--ros-ink)]">Portabilité complète propriétaire</span>
              <StatusBadge variant="success">Universelle</StatusBadge>
            </li>
          </ul>
        </Card>
      </div>

      {/* Comparatif officiel des 3 formules V4.2 (zéro tarif hypothétique — DEC-076) */}
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Matrice officielle des formules
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
              {overview.plansCatalog.some((p) => p.priceApproved && p.priceAmount !== null)
                ? "Tarifs mensuels officiels en FCFA (XOF). Aucun débit automatique sans votre validation explicite."
                : "Les tarifs commerciaux seront publiés uniquement après validation officielle. Aucun paiement en ligne n'est requis à cette étape."}
            </p>
          </div>
          <NeutralBadge>Catalogue officiel</NeutralBadge>
        </div>

        <DataTable ariaLabel="Comparatif des formules Starter, Pro et Premium" minWidthClass="min-w-[640px]">
          <thead>
            <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
              <th scope="col" className="py-2.5 pr-3">Formule</th>
              <th scope="col" className="py-2.5 pr-3">Tarification</th>
              <th scope="col" className="py-2.5 pr-3">Réservations / cycle</th>
              <th scope="col" className="py-2.5 pr-3">Sièges</th>
              <th scope="col" className="py-2.5 pr-3">Zones</th>
              <th scope="col" className="py-2.5 pr-3">Plan 2D &amp; Widget</th>
              <th scope="col" className="py-2.5">Rôles personnalisés</th>
            </tr>
          </thead>
          <tbody>
            {overview.plansCatalog.map((plan) => {
              const isCurrent = plan.code === eff.effectivePlanCode;
              return (
                <tr
                  key={plan.code}
                  className="border-b border-[var(--ros-border)] last:border-b-0"
                >
                  <td className="py-3 pr-3 font-medium text-[var(--ros-ink)]">
                    <span className="mr-2">{plan.label}</span>
                    {isCurrent ? <StatusBadge variant="success">Actuelle</StatusBadge> : null}
                  </td>
                  <td className="py-3 pr-3 text-xs font-medium text-[var(--ros-ink)]">
                    {plan.priceApproved && plan.priceAmount !== null
                      ? `${plan.priceAmount.toLocaleString("fr-FR")} FCFA/mois`
                      : "Sur validation commerciale"}
                  </td>
                  <td className="py-3 pr-3 text-xs text-[var(--ros-ink)]">
                    {plan.entitlements.maxReservationsPerCycle !== null
                      ? `${plan.entitlements.maxReservationsPerCycle} max`
                      : "Sans plafond fixe"}
                  </td>
                  <td className="py-3 pr-3 text-xs text-[var(--ros-ink)]">
                    {plan.entitlements.maxSeats !== null
                      ? `${plan.entitlements.maxSeats}`
                      : "Illimités"}
                  </td>
                  <td className="py-3 pr-3 text-xs text-[var(--ros-ink)]">
                    {plan.entitlements.maxActiveZones !== null
                      ? `${plan.entitlements.maxActiveZones} max`
                      : "Multi-zones"}
                  </td>
                  <td className="py-3 pr-3 text-xs text-[var(--ros-ink)]">
                    {plan.entitlements.floorPlan2D && plan.entitlements.publicWidget
                      ? "Inclus"
                      : "Non inclus"}
                  </td>
                  <td className="py-3 text-xs text-[var(--ros-ink)]">
                    {plan.entitlements.customRolesPremium ? "Inclus" : "Non inclus"}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </DataTable>
      </Card>

      {/* Historique des cycles & transitions (propriétaire principal uniquement) */}
      <Card className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Cycles commerciaux &amp; journal des transitions
            </h2>
            <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
              Ancre mensuelle conservée (jour 1 à 31, sans dérive en cascade) et au plus un cycle
              futur prépayé simultané.
            </p>
          </div>
          {sub ? <NeutralBadge>Ancre : jour {sub.billingAnchorDay}</NeutralBadge> : null}
        </div>

        {!overview.permissions.canReadCycles ? (
          <AlertBanner variant="pending" title="Accès réservé au propriétaire principal">
            L&apos;historique détaillé des cycles et des opérations de facturation nécessite la
            permission protégée <code className="font-mono">billing:change</code>.
          </AlertBanner>
        ) : !cyclesData || cyclesData.cycles.length === 0 ? (
          <EmptyState
            title="Aucun cycle enregistré"
            description="Les cycles apparaissent automatiquement dès l'activation de l'établissement."
          />
        ) : (
          <div className="flex flex-col gap-4">
            <DataTable ariaLabel="Historique des cycles d'abonnement" minWidthClass="min-w-[600px]">
              <thead>
                <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                  <th scope="col" className="py-2 pr-3">Clé cycle</th>
                  <th scope="col" className="py-2 pr-3">Formule</th>
                  <th scope="col" className="py-2 pr-3">Début</th>
                  <th scope="col" className="py-2 pr-3">Fin</th>
                  <th scope="col" className="py-2 pr-3">Statut</th>
                  <th scope="col" className="py-2">Fin de grâce</th>
                </tr>
              </thead>
              <tbody>
                {cyclesData.cycles.map((c) => (
                  <tr
                    key={c.id}
                    className="border-b border-[var(--ros-border)] last:border-b-0"
                  >
                    <td className="py-2.5 pr-3 font-mono text-xs text-[var(--ros-ink)]">
                      {c.cycleKey}
                    </td>
                    <td className="py-2.5 pr-3 text-xs font-medium text-[var(--ros-ink)]">
                      {planLabel(c.planCode)}
                    </td>
                    <td className="py-2.5 pr-3 text-xs text-[var(--ros-text-muted)]">
                      {formatDateTimeFr(c.startsAt)}
                    </td>
                    <td className="py-2.5 pr-3 text-xs text-[var(--ros-text-muted)]">
                      {formatDateTimeFr(c.endsAt)}
                    </td>
                    <td className="py-2.5 pr-3">
                      <StatusBadge variant={cyclePaidStateVariant(c.paidState)}>
                        {cyclePaidStateLabel(c.paidState)}
                      </StatusBadge>
                    </td>
                    <td className="py-2.5 text-xs text-[var(--ros-text-muted)]">
                      {formatDateTimeFr(c.graceEndsAt)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTable>

            {cyclesData.events.length > 0 ? (
              <div>
                <h3 className="mb-2 text-sm font-semibold text-[var(--ros-ink)]">
                  Journal immuable des transitions ({cyclesData.events.length})
                </h3>
                <DataTable ariaLabel="Journal des événements d'abonnement" minWidthClass="min-w-[540px]">
                  <thead>
                    <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                      <th scope="col" className="py-2 pr-3">Horodatage</th>
                      <th scope="col" className="py-2 pr-3">Événement</th>
                      <th scope="col" className="py-2 pr-3">Transition</th>
                      <th scope="col" className="py-2">Origine</th>
                    </tr>
                  </thead>
                  <tbody>
                    {cyclesData.events.map((ev) => (
                      <tr
                        key={ev.id}
                        className="border-b border-[var(--ros-border)] last:border-b-0"
                      >
                        <td className="py-2 pr-3 text-xs text-[var(--ros-text-muted)]">
                          {formatDateTimeFr(ev.occurredAt)}
                        </td>
                        <td className="py-2 pr-3 text-xs font-medium text-[var(--ros-ink)]">
                          {subscriptionEventLabel(ev.eventType)}
                        </td>
                        <td className="py-2 pr-3 text-xs text-[var(--ros-ink)]">
                          {ev.fromState
                            ? subscriptionStateLabel(ev.fromState as SubscriptionState)
                            : "Initial"}{" "}
                          → {subscriptionStateLabel(ev.toState as SubscriptionState)}
                        </td>
                        <td className="py-2 text-xs text-[var(--ros-text-muted)]">
                          {actorKindLabel(ev.actorKind)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </DataTable>
              </div>
            ) : null}
          </div>
        )}
      </Card>
    </div>
  );
}
