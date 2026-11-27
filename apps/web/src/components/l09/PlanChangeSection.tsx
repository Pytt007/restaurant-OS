"use client";

import type {
  DowngradeOverviewData,
  FinancialResolutionDto,
  SubscriptionOverviewData,
} from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  NeutralBadge,
  StatusBadge,
} from "@ros/ui";
import { useEffect, useState } from "react";

export interface PlanChangeSectionProps {
  subscriptionOverview: SubscriptionOverviewData;
  downgradeOverview: DowngradeOverviewData | null;
  resolutions: FinancialResolutionDto[];
  loading: boolean;
  submitting: boolean;
  error: string | null;
  feedback: string | null;
  onCreateUpgradeOrder: (targetPlanCode: "starter" | "pro" | "premium") => void;
  onScheduleDowngrade: (params: {
    targetPlanCode: "starter" | "pro" | "premium";
    retainMemberIds: string[];
    retainZoneIds: string[];
  }) => void;
  onCancelDowngrade: () => void;
  onAcknowledgeResolution: (resolutionId: string) => void;
  onStartRegularizationOrder: (resolutionId: string) => void;
}

function formatDateFr(iso: string | null): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return new Intl.DateTimeFormat("fr-FR", {
    dateStyle: "medium",
    timeStyle: "short",
    timeZone: "UTC",
  }).format(d) + " UTC";
}

function roleCodeLabelFr(roleCode: string): string {
  switch (roleCode) {
    case "owner":
      return "Propriétaire";
    case "manager":
      return "Manager";
    case "receptionist":
      return "Réceptionniste";
    case "custom":
      return "Rôle personnalisé";
    default:
      return roleCode;
  }
}

function resolutionStatusLabel(status: FinancialResolutionDto["status"]): string {
  switch (status) {
    case "open":
      return "Ouvert";
    case "proposed":
      return "Proposition SaaS en attente d'accord";
    case "owner_acknowledged":
      return "Accord propriétaire enregistré";
    case "closed_resolved":
      return "Clôturé (résolu)";
    case "closed_rejected":
      return "Clôturé (rejeté)";
  }
}

/**
 * Section L09 (100% Phase P1 / ClickUp V0.4) — Changements de formule (Upgrades immédiats,
 * Descente programmée guidée conforme à 04_abonnement_descente.html) et Accord propriétaire
 * sur les dossiers de résolution financière SaaS.
 * - Zéro tarif FCFA inventé (DEC-076) ; zéro activation sans webhook vérifié.
 */
export function PlanChangeSection({
  subscriptionOverview,
  downgradeOverview,
  resolutions,
  loading,
  submitting,
  error,
  feedback,
  onCreateUpgradeOrder,
  onScheduleDowngrade,
  onCancelDowngrade,
  onAcknowledgeResolution,
  onStartRegularizationOrder,
}: PlanChangeSectionProps) {
  const canChangeBilling = subscriptionOverview.permissions.canChangeBilling;
  const [targetDowngrade, setTargetDowngrade] = useState<"starter" | "pro">("starter");
  const [selectedMemberIds, setSelectedMemberIds] = useState<string[]>([]);
  const [selectedZoneIds, setSelectedZoneIds] = useState<string[]>([]);
  const [ackUpgrade, setAckUpgrade] = useState(false);
  const [ackDowngrade, setAckDowngrade] = useState(false);

  useEffect(() => {
    if (!downgradeOverview) return;
    const defaultTarget = downgradeOverview.eligibleDowngradeTargets[0];
    if (defaultTarget === "pro" || defaultTarget === "starter") {
      setTargetDowngrade(defaultTarget);
    }
    const primaryOwner = downgradeOverview.activeMembers.find((m) => m.isPrimaryOwner);
    if (primaryOwner) {
      setSelectedMemberIds([primaryOwner.membershipId]);
    }
    if (downgradeOverview.activeZones.length > 0) {
      setSelectedZoneIds([downgradeOverview.activeZones[0]!.zoneId]);
    }
  }, [downgradeOverview]);

  if (!canChangeBilling) {
    return null;
  }

  const catalogByCode = new Map(
    subscriptionOverview.plansCatalog.map((p) => [p.code, p] as const),
  );

  const maxSeatsTarget = targetDowngrade === "starter" ? 1 : 5;
  const maxZonesTarget = targetDowngrade === "starter" ? 1 : null;

  const deactivatedZoneIds = new Set(
    (downgradeOverview?.activeZones ?? [])
      .filter((z) => maxZonesTarget !== null && !selectedZoneIds.includes(z.zoneId))
      .map((z) => z.zoneId),
  );

  const impactedReservations = (downgradeOverview?.futureActiveReservations ?? []).filter((r) =>
    deactivatedZoneIds.has(r.zoneId),
  );

  function toggleMember(membershipId: string, isPrimaryOwner: boolean) {
    if (isPrimaryOwner) return;
    setSelectedMemberIds((prev) => {
      if (prev.includes(membershipId)) {
        return prev.filter((id) => id !== membershipId);
      }
      if (prev.length >= maxSeatsTarget) {
        return prev;
      }
      return [...prev, membershipId];
    });
  }

  function toggleZone(zoneId: string) {
    if (maxZonesTarget === 1) {
      setSelectedZoneIds([zoneId]);
      return;
    }
    setSelectedZoneIds((prev) =>
      prev.includes(zoneId) ? prev.filter((id) => id !== zoneId) : [...prev, zoneId],
    );
  }

  return (
    <section className="mt-6 space-y-6" aria-label="Changements de formule et dossiers financiers">
      {error ? (
        <AlertBanner variant="danger" title="Action refusée côté serveur">
          {error}
        </AlertBanner>
      ) : null}
      {feedback ? (
        <AlertBanner variant="success" title="Mise à jour enregistrée">
          {feedback}
        </AlertBanner>
      ) : null}

      {/* 1. Dossiers de résolution financière SaaS nécessitant l'accord propriétaire (DEC-028, DEC-049, DEC-059) */}
      {resolutions.length > 0 ? (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                Dossiers de résolution financière SaaS
              </h2>
              <p className="text-xs text-[var(--ros-text-muted)]">
                Aucune action financière n&apos;est appliquée sans votre accord explicite ni sans paiement vérifié par webhook.
              </p>
            </div>
            <NeutralBadge>{resolutions.length} dossier(s)</NeutralBadge>
          </div>

          <div className="mt-4 space-y-3">
            {resolutions.map((res) => (
              <div
                key={res.id}
                className="rounded-lg border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] p-4"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs font-semibold text-[var(--ros-ink)]">
                      {res.caseReference}
                    </span>
                    <StatusBadge
                      variant={
                        res.status === "closed_resolved"
                          ? "success"
                          : res.status === "closed_rejected"
                            ? "danger"
                            : "pending"
                      }
                    >
                      {resolutionStatusLabel(res.status)}
                    </StatusBadge>
                  </div>
                  <span className="text-xs text-[var(--ros-text-muted)]">
                    Ouvert le {formatDateFr(res.createdAt)}
                  </span>
                </div>

                <p className="mt-2 text-sm text-[var(--ros-ink)]">{res.justification}</p>

                {res.proposal ? (
                  <div className="mt-3 rounded-md border border-[var(--ros-border)] bg-[var(--ros-surface)] p-3 text-xs">
                    <p className="font-semibold text-[var(--ros-ink)]">
                      Proposition SaaS — formule cible {res.proposal.targetPlanCode.toUpperCase()}
                    </p>
                    <p className="mt-1 text-[var(--ros-text-muted)]">{res.proposal.summary}</p>
                    <p className="mt-1 text-[var(--ros-text-muted)]">
                      Aucune dette rétroactive automatique · Aucun remboursement ni prorata automatique
                    </p>
                  </div>
                ) : null}

                <div className="mt-3 flex flex-wrap gap-2">
                  {res.status === "proposed" ? (
                    <ActionButton
                      variant="primary"
                      disabled={submitting}
                      onClick={() => onAcknowledgeResolution(res.id)}
                    >
                      Accepter la proposition
                    </ActionButton>
                  ) : null}
                  {res.status === "owner_acknowledged" &&
                  res.proposal?.actionKind === "allow_fresh_restart_order" ? (
                    <ActionButton
                      variant="primary"
                      disabled={submitting}
                      onClick={() => onStartRegularizationOrder(res.id)}
                    >
                      Initier le paiement du nouveau cycle (simulateur local)
                    </ActionButton>
                  ) : null}
                </div>
              </div>
            ))}
          </div>
        </Card>
      ) : null}

      {/* 2. Montée en gamme immédiate sans prorata (PLAN-011, PLAN-012) */}
      {downgradeOverview && downgradeOverview.eligibleUpgradeTargets.length > 0 ? (
        <Card>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                Monter en gamme immédiatement (sans prorata)
              </h2>
              <p className="text-xs text-[var(--ros-text-muted)]">
                Un nouveau cycle mensuel complet démarre uniquement après paiement vérifié par webhook.
              </p>
            </div>
            <NeutralBadge>Actuel : {downgradeOverview.currentPlanCode.toUpperCase()}</NeutralBadge>
          </div>

          {downgradeOverview.hasPrepaidFutureCycle ? (
            <div className="mt-3">
              <AlertBanner variant="pending" title="Cycle futur prépayé détecté">
                Un changement de formule immédiat est bloqué tant qu&apos;un cycle futur prépayé est actif (aucun remboursement ni prorata automatique). Contactez la Super Administration Financière SaaS.
              </AlertBanner>
            </div>
          ) : (
            <>
              <label className="mt-4 flex items-start gap-2 text-xs text-[var(--ros-ink)]">
                <input
                  type="checkbox"
                  checked={ackUpgrade}
                  onChange={(e) => setAckUpgrade(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  J&apos;accepte le démarrage immédiat d&apos;un nouveau cycle mensuel complet sans prorata après confirmation de paiement serveur.
                </span>
              </label>

              <div className="mt-4 grid gap-3 md:grid-cols-2">
                {downgradeOverview.eligibleUpgradeTargets.map((planCode) => {
                  const cat = catalogByCode.get(planCode);
                  const priceApproved = Boolean(cat?.priceApproved && cat.priceAmount !== null);
                  return (
                    <div
                      key={planCode}
                      className="flex flex-col justify-between rounded-lg border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] p-4"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-sm font-semibold text-[var(--ros-ink)]">
                            Passer à {planCode.toUpperCase()}
                          </span>
                          <NeutralBadge>
                            {priceApproved && cat?.priceAmount
                              ? `${cat.priceAmount.toLocaleString("fr-FR")} XOF / mois`
                              : "Tarif en attente de validation"}
                          </NeutralBadge>
                        </div>
                        <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                          {planCode === "pro"
                            ? "Réservations sans plafond fixe, 5 sièges, zones illimitées, plan 2D et widget public."
                            : "Sièges illimités, rôles personnalisés Premium, rapports partagés et journal d'audit."}
                        </p>
                      </div>
                      <div className="mt-3">
                        <ActionButton
                          variant="primary"
                          disabled={submitting || !ackUpgrade || !priceApproved}
                          onClick={() => onCreateUpgradeOrder(planCode)}
                        >
                          {priceApproved
                            ? `Commander l'upgrade ${planCode.toUpperCase()}`
                            : "Commande indisponible (tarif en attente de validation)"}
                        </ActionButton>
                      </div>
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </Card>
      ) : null}

      {/* 3. Descente programmée guidée pour la fin du cycle courant (04_abonnement_descente.html) */}
      {downgradeOverview && downgradeOverview.eligibleDowngradeTargets.length > 0 ? (
        <Card>
          <div className="flex flex-wrap items-start justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                Descente de formule programmée (fin de cycle)
              </h2>
              <p className="text-xs text-[var(--ros-text-muted)]">
                La descente s&apos;applique à l&apos;échéance du {formatDateFr(downgradeOverview.effectiveAt)}. Aucune réservation, zone ou compte membre n&apos;est jamais supprimé.
              </p>
            </div>
            <NeutralBadge>
              {downgradeOverview.scheduledRequest ? "Programmée" : "Aucune descente programmée"}
            </NeutralBadge>
          </div>

          {downgradeOverview.scheduledRequest ? (
            <div className="mt-4 rounded-lg border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-sm font-semibold text-[var(--ros-ink)]">
                  Descente programmée : {downgradeOverview.scheduledRequest.fromPlanCode.toUpperCase()}{" "}
                  → {downgradeOverview.scheduledRequest.targetPlanCode.toUpperCase()}
                </p>
                <StatusBadge variant="pending">Effectif le {formatDateFr(downgradeOverview.scheduledRequest.effectiveAt)}</StatusBadge>
              </div>
              <p className="mt-2 text-xs text-[var(--ros-text-muted)]">
                Membres conservés : {downgradeOverview.scheduledRequest.retainMemberIds.length} · Zones conservées :{" "}
                {downgradeOverview.scheduledRequest.retainZoneIds.length}. Les accès excédentaires seront suspendus sans perte de données à l&apos;échéance.
              </p>
              <div className="mt-3">
                <ActionButton
                  variant="secondary"
                  disabled={submitting}
                  onClick={onCancelDowngrade}
                >
                  Annuler la descente programmée
                </ActionButton>
              </div>
            </div>
          ) : downgradeOverview.hasPrepaidFutureCycle ? (
            <div className="mt-3">
              <AlertBanner variant="pending" title="Cycle futur prépayé existant">
                La programmation d&apos;une descente est bloquée tant qu&apos;un cycle futur prépayé est actif. Ouvrez un dossier auprès de la Super Administration Financière SaaS.
              </AlertBanner>
            </div>
          ) : (
            <div className="mt-4 space-y-4">
              {/* Étape 1 : Choix de la formule cible */}
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ros-text-muted)]">
                  1. Formule cible à l&apos;échéance
                </p>
                <div className="mt-2 flex flex-wrap gap-2">
                  {downgradeOverview.eligibleDowngradeTargets.map((code) => (
                    <ActionButton
                      key={code}
                      variant={targetDowngrade === code ? "primary" : "secondary"}
                      onClick={() => {
                        if (code === "pro" || code === "starter") {
                          setTargetDowngrade(code);
                          const primary = downgradeOverview.activeMembers.find((m) => m.isPrimaryOwner);
                          if (code === "starter" && primary) {
                            setSelectedMemberIds([primary.membershipId]);
                          }
                          if (code === "starter" && downgradeOverview.activeZones[0]) {
                            setSelectedZoneIds([downgradeOverview.activeZones[0].zoneId]);
                          }
                        }
                      }}
                    >
                      Descendre vers {code.toUpperCase()}
                    </ActionButton>
                  ))}
                </div>
              </div>

              {/* Étape 2 : Sélection des membres conservés (DEC-029, DEC-053) */}
              <div>
                <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ros-text-muted)]">
                  2. Sièges conservés ({selectedMemberIds.length} / {maxSeatsTarget} max — propriétaire principal obligatoire)
                </p>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {downgradeOverview.activeMembers.map((m) => {
                    const checked = selectedMemberIds.includes(m.membershipId);
                    return (
                      <label
                        key={m.membershipId}
                        className="flex items-center justify-between gap-2 rounded-md border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] px-3 py-2 text-xs"
                      >
                        <span className="flex items-center gap-2">
                          <input
                            type="checkbox"
                            checked={checked}
                            disabled={m.isPrimaryOwner}
                            onChange={() => toggleMember(m.membershipId, m.isPrimaryOwner)}
                          />
                          <span>
                            <strong className="text-[var(--ros-ink)]">{m.name}</strong>{" "}
                            <span className="text-[var(--ros-text-muted)]">
                              ({roleCodeLabelFr(m.roleCode)})
                            </span>
                          </span>
                        </span>
                        {m.isPrimaryOwner ? <NeutralBadge>Propriétaire</NeutralBadge> : null}
                      </label>
                    );
                  })}
                </div>
              </div>

              {/* Étape 3 : Sélection des zones conservées (DEC-035, PLAN-013) */}
              {maxZonesTarget !== null ? (
                <div>
                  <p className="text-xs font-semibold uppercase tracking-wide text-[var(--ros-text-muted)]">
                    3. Zone active conservée (1 max en Starter — les autres seront désactivées sans suppression)
                  </p>
                  <div className="mt-2 grid gap-2 sm:grid-cols-2">
                    {downgradeOverview.activeZones.map((z) => {
                      const checked = selectedZoneIds.includes(z.zoneId);
                      return (
                        <label
                          key={z.zoneId}
                          className="flex items-center justify-between gap-2 rounded-md border border-[var(--ros-border)] bg-[var(--ros-surface-subtle)] px-3 py-2 text-xs"
                        >
                          <span className="flex items-center gap-2">
                            <input
                              type="radio"
                              name="retain-zone-starter"
                              checked={checked}
                              onChange={() => toggleZone(z.zoneId)}
                            />
                            <strong className="text-[var(--ros-ink)]">{z.name}</strong>
                          </span>
                          <span className="text-[var(--ros-text-muted)]">
                            {z.activeTablesCount} table(s) · {z.futureActiveReservationsCount} résa future(s)
                          </span>
                        </label>
                      );
                    })}
                  </div>
                </div>
              ) : null}

              {/* Étape 4 : Vérification des réservations futures impactées (PLAN-013) */}
              {impactedReservations.length > 0 ? (
                <AlertBanner
                  variant="danger"
                  title={`${impactedReservations.length} réservation(s) future(s) à réaffecter avant descente`}
                >
                  Réaffectez ces réservations vers la zone conservée depuis /app/reservations avant de programmer la descente :{" "}
                  {impactedReservations
                    .slice(0, 5)
                    .map((r) => `${r.reference} (${r.zoneName})`)
                    .join(", ")}
                </AlertBanner>
              ) : null}

              <label className="flex items-start gap-2 text-xs text-[var(--ros-ink)]">
                <input
                  type="checkbox"
                  checked={ackDowngrade}
                  onChange={(e) => setAckDowngrade(e.target.checked)}
                  className="mt-0.5"
                />
                <span>
                  Je confirme que les membres excédentaires seront suspendus (sans remplacement automatique en cas de départ) et que les zones excédentaires seront désactivées sans perte de données à l&apos;échéance.
                </span>
              </label>

              <div>
                <ActionButton
                  variant="primary"
                  disabled={
                    submitting ||
                    loading ||
                    !ackDowngrade ||
                    impactedReservations.length > 0 ||
                    selectedMemberIds.length === 0
                  }
                  onClick={() =>
                    onScheduleDowngrade({
                      targetPlanCode: targetDowngrade,
                      retainMemberIds: selectedMemberIds,
                      retainZoneIds:
                        maxZonesTarget === null
                          ? downgradeOverview.activeZones.map((z) => z.zoneId)
                          : selectedZoneIds,
                    })
                  }
                >
                  Programmer la descente vers {targetDowngrade.toUpperCase()}
                </ActionButton>
              </div>
            </div>
          )}
        </Card>
      ) : null}
    </section>
  );
}
