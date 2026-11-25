"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import {
  formatLocalDateTime,
  reservationStateLabel,
  reservationStateVariant,
} from "@/components/l06/reservation-format";
import { useDashboard } from "@/hooks/useDashboard";
import { useMeSession } from "@/hooks/useMeSession";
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
  ProgressBar,
  SegmentedTabs,
  StatCard,
  StatusBadge,
  getActionButtonClassName,
} from "@ros/ui";
import Link from "next/link";

/**
 * Écran Lot 6 — `/app/vue-ensemble` (maquettes officielles `01_dashboard_pro_desktop.html` & `10_dashboard_mobile.html`).
 * - Données 100 % réelles issues de PostgreSQL via `GET /api/v1/restaurants/{id}/dashboard`.
 * - Zéro `fetch()` direct : toute la logique de chargement vit dans `useMeSession` et `useDashboard`.
 * - Zéro KPI inventé : uniquement les indicateurs autorisés par V4.2 (`07_Parcours_UX §4` & maquette 01).
 */
export default function VueEnsemblePage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const restaurantId = me?.activeRestaurantId ?? null;
  const {
    data,
    loading: dashLoading,
    error: dashError,
    forbidden,
    date,
    setDate,
    serviceId,
    setServiceId,
    range,
    setRange,
    refresh,
  } = useDashboard(restaurantId);

  if (meLoading || !me) {
    return (
      <main className="mx-auto max-w-5xl px-4 py-8">
        <p className="text-sm text-[var(--ros-text-muted)]">Chargement de la vue d&apos;ensemble...</p>
      </main>
    );
  }

  const maxBucketCovers =
    data?.timeline.reduce((acc, b) => Math.max(acc, b.coversCount), 0) ?? 0;

  return (
    <AppShellL02 me={me}>
      <PageHeader
        eyebrow="Restaurant OS / Exploitation"
        title="Votre service en un coup d'œil"
        description={
          data
            ? `${data.restaurant.name} · Fuseau ${data.restaurant.timezone}${
                data.period.crossesMidnight ? " · Service traversant minuit inclus" : ""
              }`
            : "Indicateurs opérationnels en temps réel depuis PostgreSQL."
        }
        actions={
          <>
            {data ? (
              <NeutralBadge>{data.restaurant.planCode.toUpperCase()}</NeutralBadge>
            ) : null}
            <ActionButton variant="secondary" disabled={dashLoading} onClick={() => void refresh()}>
              {dashLoading ? "Actualisation..." : "Actualiser"}
            </ActionButton>
            {data?.canCreateReservations ? (
              <Link
                href="/app/reservations"
                className={getActionButtonClassName("primary")}
              >
                + Nouvelle réservation
              </Link>
            ) : null}
          </>
        }
      />

      {meError ? <AlertBanner variant="danger">{meError}</AlertBanner> : null}

      {!restaurantId ? (
        <Card>
          <EmptyState
            title="Aucun restaurant actif sélectionné"
            description="Créez ou sélectionnez un restaurant dans le contexte pour consulter votre tableau de bord opérationnel."
            action={
              <Link href="/app/onboarding" className={getActionButtonClassName("primary")}>
                Configurer un établissement
              </Link>
            }
          />
        </Card>
      ) : null}

      {forbidden ? (
        <AlertBanner variant="danger" title="Accès non autorisé au tableau de bord">
          {dashError ?? "La permission dashboard:read est requise pour consulter cet écran."}
        </AlertBanner>
      ) : dashError ? (
        <AlertBanner variant="danger">{dashError}</AlertBanner>
      ) : null}

      {restaurantId && !forbidden ? (
        <>
          {/* Barre de filtres conforme V4.2 (date, période Jour/Semaine, service) */}
          <Card>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[180px_1fr_auto] lg:items-end">
              <FieldInput
                id="dash-date"
                label="Date de service"
                type="date"
                value={date}
                onChange={(e) => setDate(e.target.value)}
              />
              <FieldSelect
                id="dash-service"
                label="Service"
                value={serviceId}
                onChange={(e) => setServiceId(e.target.value)}
              >
                <option value="">Tous les services</option>
                {(data?.services ?? []).map((svc) => (
                  <option key={svc.id} value={svc.id}>
                    {svc.serviceName} ({svc.localStart} → {svc.localEnd}
                    {svc.crossesMidnight ? " +1j" : ""})
                  </option>
                ))}
              </FieldSelect>
              <div className="flex flex-col gap-1.5">
                <span className="text-sm font-medium text-[var(--ros-ink)]">Période</span>
                <SegmentedTabs
                  ariaLabel="Période du tableau de bord"
                  value={range}
                  onChange={setRange}
                  options={[
                    { value: "day", label: "Jour" },
                    { value: "week", label: "Semaine" },
                  ]}
                />
              </div>
            </div>
            {data ? (
              <p className="mt-3 text-xs text-[var(--ros-text-muted)]">
                Période affichée : {data.period.startLocalDate}
                {data.period.endLocalDate !== data.period.startLocalDate
                  ? ` au ${data.period.endLocalDate}`
                  : ""}{" "}
                · Dernière mise à jour :{" "}
                {formatLocalDateTime(data.generatedAt, data.restaurant.timezone)}
              </p>
            ) : null}
          </Card>

          {dashLoading && !data ? (
            <Card>
              <p className="text-sm text-[var(--ros-text-muted)]">
                Calcul des indicateurs opérationnels en cours...
              </p>
            </Card>
          ) : null}

          {data ? (
            <>
              {/* 4 cartes KPI officielles V4.2 (maquettes 01 & 10) */}
              <section
                aria-label="Indicateurs opérationnels du service"
                className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4"
              >
                <StatCard
                  label="Réservations"
                  value={data.kpis.reservationsTotal}
                  detail={`${data.kpis.confirmedCount + data.kpis.checkedInCount + data.kpis.seatedCount + data.kpis.completedCount} confirmées/actives · ${data.kpis.pendingCount} en attente`}
                  badge={<NeutralBadge>{range === "day" ? "Jour" : "Semaine"}</NeutralBadge>}
                />
                <StatCard
                  label="Couverts prévus"
                  value={data.kpis.expectedCovers}
                  detail="Somme des réservations prévues et en cours"
                />
                <StatCard
                  label="Demandes en attente"
                  value={data.kpis.pendingCount}
                  detail={
                    data.nextPendingExpiresAt
                      ? `Prochaine expiration : ${formatLocalDateTime(data.nextPendingExpiresAt, data.restaurant.timezone)}`
                      : "Aucune demande en attente d'action"
                  }
                  badge={
                    data.kpis.pendingCount > 0 ? (
                      <StatusBadge variant="pending">À traiter</StatusBadge>
                    ) : (
                      <StatusBadge variant="success">À jour</StatusBadge>
                    )
                  }
                />
                <StatCard
                  label="Annulations"
                  value={data.kpis.canceledCount}
                  detail={
                    data.kpis.noShowCount > 0 || data.kpis.rejectedCount > 0
                      ? `${data.kpis.noShowCount} no-show · ${data.kpis.rejectedCount} refusées`
                      : "Enregistrées sur la période"
                  }
                  badge={
                    data.kpis.canceledCount > 0 ? (
                      <StatusBadge variant="danger">{data.kpis.canceledCount}</StatusBadge>
                    ) : undefined
                  }
                />
              </section>

              {/* Grille principale 2 colonnes desktop (maquette 01) */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.6fr)_minmax(290px,1fr)]">
                <div className="flex min-w-0 flex-col gap-4">
                  {/* Flux d'arrivées réelles */}
                  <Card>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                          Flux des réservations ({range === "day" ? "par heure locale" : "par jour"})
                        </h2>
                        <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                          Répartition réelle des couverts attendus ({data.restaurant.timezone})
                        </p>
                      </div>
                      <NeutralBadge>Données PostgreSQL</NeutralBadge>
                    </div>

                    {data.timeline.length === 0 || maxBucketCovers === 0 ? (
                      <div className="mt-4">
                        <EmptyState
                          title="Aucune arrivée prévue sur cette période"
                          description="Les barres horaires apparaissent automatiquement dès qu'une réservation active est enregistrée."
                        />
                      </div>
                    ) : (
                      <div className="mt-5">
                        <div
                          role="img"
                          aria-label="Répartition des couverts par tranche horaire"
                          className="flex h-40 items-end gap-2 border-b border-[var(--ros-border)] pb-1"
                        >
                          {data.timeline.map((bucket) => {
                            const heightPct =
                              maxBucketCovers > 0
                                ? Math.max(
                                    bucket.coversCount > 0 ? 12 : 3,
                                    Math.round((bucket.coversCount / maxBucketCovers) * 100),
                                  )
                                : 3;
                            return (
                              <div
                                key={bucket.startsAtUtc}
                                title={`${bucket.label} : ${bucket.coversCount} couverts (${bucket.reservationsCount} rés.)`}
                                className="flex h-full min-w-0 flex-1 flex-col items-center justify-end gap-1"
                              >
                                {bucket.coversCount > 0 ? (
                                  <span className="text-[10px] font-semibold text-[var(--ros-ink)]">
                                    {bucket.coversCount}
                                  </span>
                                ) : null}
                                <div
                                  style={{ height: `${heightPct}%` }}
                                  className={`w-full rounded-t-[var(--ros-radius-icon)] transition-all duration-150 ${
                                    bucket.isPeak
                                      ? "bg-[var(--ros-brand-primary)]"
                                      : bucket.coversCount > 0
                                        ? "bg-[var(--ros-neutral-badge-border)]"
                                        : "bg-[var(--ros-bg)]"
                                  }`}
                                />
                              </div>
                            );
                          })}
                        </div>
                        <div className="mt-2 flex justify-between gap-1 overflow-x-auto text-[11px] text-[var(--ros-text-muted)]">
                          {data.timeline.map((bucket) => (
                            <span key={bucket.startsAtUtc} className="shrink-0">
                              {bucket.label}
                            </span>
                          ))}
                        </div>
                      </div>
                    )}
                  </Card>

                  {/* Prochaines arrivées */}
                  <Card>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                        Prochaines arrivées
                      </h2>
                      <Link
                        href="/app/calendrier"
                        className="text-xs font-medium text-[var(--ros-brand-primary)] underline"
                      >
                        Voir le calendrier →
                      </Link>
                    </div>

                    {!data.canReadReservations ? (
                      <div className="mt-4">
                        <AlertBanner variant="pending" title="Liste masquée (minimisation PII)">
                          Votre rôle ne dispose pas de la permission{" "}
                          <code className="font-mono">reservation:read</code>. Seuls les indicateurs
                          agrégés sont affichés.
                        </AlertBanner>
                      </div>
                    ) : data.upcomingArrivals.length === 0 ? (
                      <div className="mt-4">
                        <EmptyState
                          title="Aucune arrivée en attente ou confirmée"
                          description="Créez une réservation ou sélectionnez une autre date de service."
                          action={
                            data.canCreateReservations ? (
                              <Link
                                href="/app/reservations"
                                className={getActionButtonClassName("primary")}
                              >
                                + Nouvelle réservation
                              </Link>
                            ) : undefined
                          }
                        />
                      </div>
                    ) : (
                      <DataTable ariaLabel="Prochaines arrivées du service" minWidthClass="min-w-[520px]">
                        <thead>
                          <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                            <th scope="col" className="py-2.5 pr-3">
                              Heure
                            </th>
                            <th scope="col" className="py-2.5 pr-3">
                              Client
                            </th>
                            <th scope="col" className="py-2.5 pr-3">
                              Couverts
                            </th>
                            <th scope="col" className="py-2.5 pr-3">
                              Statut
                            </th>
                            <th scope="col" className="py-2.5 text-right">
                              Table
                            </th>
                          </tr>
                        </thead>
                        <tbody>
                          {data.upcomingArrivals.map((item) => (
                            <tr
                              key={item.id}
                              className="border-b border-[var(--ros-border)] last:border-b-0"
                            >
                              <td className="py-3 pr-3 font-medium whitespace-nowrap text-[var(--ros-ink)]">
                                {item.localStartTime}
                              </td>
                              <td className="py-3 pr-3">
                                <Link
                                  href={`/app/reservations?reservationId=${item.id}`}
                                  className="font-medium text-[var(--ros-ink)] hover:text-[var(--ros-brand-primary)] hover:underline"
                                >
                                  {item.customerName}
                                </Link>
                                <div className="font-mono text-[11px] text-[var(--ros-text-muted)]">
                                  {item.publicReference}
                                </div>
                              </td>
                              <td className="py-3 pr-3 text-[var(--ros-ink)]">{item.partySize}</td>
                              <td className="py-3 pr-3 whitespace-nowrap">
                                <StatusBadge variant={reservationStateVariant(item.state)}>
                                  {reservationStateLabel(item.state)}
                                </StatusBadge>
                              </td>
                              <td className="py-3 text-right text-xs text-[var(--ros-text-muted)]">
                                {item.tableLabels.length > 0
                                  ? item.tableLabels.join(" + ")
                                  : "À attribuer"}
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </DataTable>
                    )}
                  </Card>
                </div>

                {/* Colonne droite : Priorités & Disponibilité des tables */}
                <div className="flex min-w-0 flex-col gap-4">
                  <Card className="flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                        À traiter en priorité
                      </h2>
                      <StatusBadge variant={data.kpis.pendingCount > 0 ? "pending" : "success"}>
                        {data.kpis.pendingCount} demande(s)
                      </StatusBadge>
                    </div>

                    <ul className="divide-y divide-[var(--ros-border)] text-xs">
                      <li className="py-2.5">
                        <p className="font-semibold text-[var(--ros-ink)]">
                          Demandes en attente de validation
                        </p>
                        <p className="mt-0.5 text-[var(--ros-text-muted)]">
                          {data.kpis.pendingCount > 0
                            ? `${data.kpis.pendingCount} demande(s) pending à confirmer ou refuser avant expiration.`
                            : "Aucune demande pending sur cette période."}
                        </p>
                      </li>
                      <li className="py-2.5">
                        <p className="font-semibold text-[var(--ros-ink)]">
                          Suivi de salle &amp; placements
                        </p>
                        <p className="mt-0.5 text-[var(--ros-text-muted)]">
                          {data.kpis.checkedInCount} arrivée(s) enregistrée(s) ·{" "}
                          {data.kpis.seatedCount} table(s) en cours de service ·{" "}
                          {data.kpis.completedCount} clôturée(s).
                        </p>
                      </li>
                      {data.quota.maxPerCycle !== null ? (
                        <li className="py-2.5">
                          <p className="font-semibold text-[var(--ros-ink)]">
                            Quota mensuel Starter (cycle {data.quota.cycleKey})
                          </p>
                          <p className="mt-0.5 text-[var(--ros-text-muted)]">
                            {data.quota.usedUnits} / {data.quota.maxPerCycle} réservations utilisées
                            ({data.quota.remainingUnits} restantes).
                          </p>
                        </li>
                      ) : null}
                    </ul>

                    <Link
                      href={
                        data.kpis.pendingCount > 0
                          ? "/app/reservations?state=pending"
                          : "/app/reservations"
                      }
                      className={getActionButtonClassName("primary", "w-full")}
                    >
                      Ouvrir les réservations →
                    </Link>
                  </Card>

                  <Card className="flex flex-col gap-3">
                    <div className="flex items-center justify-between gap-2">
                      <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                        Occupation des tables
                      </h2>
                      {data.canReadTables ? (
                        <Link
                          href="/app/salle"
                          className="text-xs font-medium text-[var(--ros-brand-primary)] underline"
                        >
                          Plan de salle →
                        </Link>
                      ) : null}
                    </div>
                    <div className="flex items-center justify-between text-xs">
                      <span className="text-[var(--ros-text-muted)]">
                        Couverts actifs / capacité active ({data.occupancy.activeTablesCount}{" "}
                        tables)
                      </span>
                      <strong className="text-[var(--ros-ink)]">
                        {data.occupancy.assignedCovers} / {data.occupancy.totalActiveCapacity} (
                        {data.occupancy.ratioPercent}%)
                      </strong>
                    </div>
                    <ProgressBar
                      valuePercent={data.occupancy.ratioPercent}
                      ariaLabel="Taux d'occupation des couverts sur la capacité active"
                      variant={
                        data.occupancy.ratioPercent >= 90
                          ? "danger"
                          : data.occupancy.ratioPercent >= 70
                            ? "pending"
                            : "success"
                      }
                    />
                    <p className="text-xs text-[var(--ros-text-muted)]">
                      Calcul serveur réel basé sur les tables actives et les allocations en cours.
                    </p>
                  </Card>
                </div>
              </div>
            </>
          ) : null}
        </>
      ) : null}
    </AppShellL02>
  );
}
