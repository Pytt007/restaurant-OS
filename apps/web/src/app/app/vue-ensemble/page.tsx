"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { DashboardSourceDonut } from "@/components/dashboard/DashboardSourceDonut";
import { DashboardSparkline } from "@/components/dashboard/DashboardSparkline";
import { DashboardTrendChart } from "@/components/dashboard/DashboardTrendChart";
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
  AnimatedCounter,
  Card,
  EmptyState,
  FieldInput,
  FieldSelect,
  LoadingSkeleton,
  NeutralBadge,
  PageHeader,
  ProgressBar,
  SegmentedTabs,
  StatCard,
  StatusBadge,
  getActionButtonClassName,
} from "@ros/ui";
import Link from "next/link";
import { useState } from "react";

function getGuestInitials(name: string): string {
  const parts = name.trim().split(/\s+/).filter(Boolean);
  if (parts.length === 0) return "CL";
  return parts
    .slice(0, 2)
    .map((p) => p[0]?.toUpperCase() ?? "")
    .join("");
}

/**
 * Écran Lot 6 — `/app/vue-ensemble` (Refonte Obsidian & Ambre).
 * - Données 100 % réelles issues de PostgreSQL via `GET /api/v1/restaurants/{id}/dashboard`.
 * - Zéro `fetch()` direct : toute la logique réseau vit dans `useMeSession` et `useDashboard`.
 * - 4 KPIs officiels V4.2 préservés + graphiques réels (courbe timeline + donut origines) + garde-fous RBAC/PII.
 */
export default function VueEnsemblePage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const restaurantId = me?.activeRestaurantId ?? null;
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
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
      <div className="flex flex-col gap-4" aria-label="Chargement de la vue d'ensemble">
        <Card className="flex flex-col gap-3">
          <LoadingSkeleton className="h-6 w-52" />
          <LoadingSkeleton className="h-4 w-80 max-w-full" />
        </Card>
      </div>
    );
  }

  const periodSummary = data
    ? data.period.endLocalDate !== data.period.startLocalDate
      ? `Du ${data.period.startLocalDate} au ${data.period.endLocalDate}`
      : `Journée du ${data.period.startLocalDate}`
    : "";

  const reservationsSeries = data?.timeline.map((b) => b.reservationsCount) ?? [];
  const coversSeries = data?.timeline.map((b) => b.coversCount) ?? [];

  return (
    <AppShellL02 me={me}>
      <PageHeader
        eyebrow="DJI' / Exploitation"
        title="Tableau de bord"
        description={
          data
            ? `${data.restaurant.name} · Fuseau ${data.restaurant.timezone}${
                data.period.crossesMidnight ? " · Service traversant minuit inclus" : ""
              }`
            : "Une vision claire de votre restaurant, pour un service serein."
        }
        actions={
          <>
            {data ? <NeutralBadge>{data.restaurant.planCode.toUpperCase()}</NeutralBadge> : null}
            <ActionButton variant="secondary" disabled={dashLoading} onClick={() => void refresh()}>
              {dashLoading ? "Actualisation..." : "Actualiser"}
            </ActionButton>
            {data?.canCreateReservations ? (
              <Link href="/app/reservations" className={getActionButtonClassName("primary")}>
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
        <AlertBanner
          variant="danger"
          title={
            data
              ? "Actualisation incomplète — données affichées non confirmées"
              : "Chargement du tableau de bord indisponible"
          }
        >
          <div className="flex flex-wrap items-center justify-between gap-3">
            <span>
              {dashError}
              {data
                ? ` Les indicateurs ci-dessous proviennent du relevé précédent (${formatLocalDateTime(
                    data.generatedAt,
                    data.restaurant.timezone,
                  )}) et peuvent être incomplets.`
                : ""}
            </span>
            <ActionButton
              variant="secondary"
              disabled={dashLoading}
              onClick={() => void refresh()}
            >
              {dashLoading ? "Nouvelle tentative..." : "Réessayer"}
            </ActionButton>
          </div>
        </AlertBanner>
      ) : null}

      {restaurantId && !forbidden ? (
        <>
          {/* Barre de filtres conforme V4.2 — repliable sur mobile (< 640px) pour afficher les KPIs dès le premier écran */}
          <Card className="bg-[var(--ros-surface-subtle)]">
            <div className="flex items-center justify-between gap-2 sm:hidden">
              <div className="min-w-0">
                <p className="text-xs font-bold text-[var(--ros-ink)]">Filtres du service</p>
                <p className="truncate text-[11px] text-[var(--ros-text-muted)]">
                  {date || data?.period.startLocalDate || "Aujourd'hui"} ·{" "}
                  {range === "day" ? "Jour" : "Semaine"} ·{" "}
                  {serviceId
                    ? (data?.services.find((s) => s.id === serviceId)?.serviceName ?? "Service")
                    : "Tous services"}
                </p>
              </div>
              <button
                type="button"
                aria-expanded={mobileFiltersOpen}
                aria-controls="dash-filters-panel"
                onClick={() => setMobileFiltersOpen((prev) => !prev)}
                className="inline-flex min-h-[38px] shrink-0 items-center gap-1.5 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-1.5 text-xs font-semibold text-[var(--ros-ink)] hover:bg-[var(--ros-bg)]"
              >
                <span>{mobileFiltersOpen ? "Masquer" : "Filtrer"}</span>
                <svg
                  aria-hidden="true"
                  width="14"
                  height="14"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="2"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className={`transition-transform duration-150 ${mobileFiltersOpen ? "rotate-180" : ""}`}
                >
                  <path d="m6 9 6 6 6-6" />
                </svg>
              </button>
            </div>

            <div
              id="dash-filters-panel"
              className="ros-collapsible ros-collapsible-mobile"
              data-open={mobileFiltersOpen ? "true" : "false"}
            >
              <div className="ros-collapsible-inner">
                <div className="pt-3 sm:pt-0">
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-[185px_1fr_auto] lg:items-end">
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
                      <span className="text-xs font-semibold text-[var(--ros-ink)]">Période</span>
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
                </div>
              </div>
            </div>
          </Card>

          {dashLoading && !data ? (
            <div className="flex flex-col gap-4" aria-label="Chargement des indicateurs en cours">
              <div className="grid grid-cols-1 gap-3 min-[390px]:grid-cols-2 sm:gap-4 xl:grid-cols-4">
                {[0, 1, 2, 3].map((idx) => (
                  <Card key={idx} className="flex flex-col gap-3">
                    <LoadingSkeleton className="h-7 w-7 rounded-[9px]" />
                    <LoadingSkeleton className="h-3.5 w-24" />
                    <LoadingSkeleton className="h-8 w-16" />
                    <LoadingSkeleton className="h-3 w-36" />
                  </Card>
                ))}
              </div>
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]">
                <Card className="flex flex-col gap-3">
                  <LoadingSkeleton className="h-5 w-48" />
                  <LoadingSkeleton className="h-[160px] w-full" />
                </Card>
                <Card className="flex flex-col items-center gap-3">
                  <LoadingSkeleton className="h-5 w-40 self-start" />
                  <LoadingSkeleton className="h-[132px] w-[132px] rounded-full" />
                </Card>
              </div>
            </div>
          ) : null}

          {!dashLoading && !data && dashError ? (
            <Card>
              <EmptyState
                title="Les indicateurs du service n'ont pas pu être chargés"
                description="Le serveur n'a pas répondu à temps ou a rencontré une surcharge temporaire. Aucune donnée partielle n'est affichée."
                action={
                  <ActionButton variant="primary" onClick={() => void refresh()}>
                    Réessayer le chargement
                  </ActionButton>
                }
              />
            </Card>
          ) : null}

          {data ? (
            <div className={`flex flex-col gap-4 ${dashError ? "opacity-65" : ""}`}>
              {/* 4 cartes KPI officielles V4.2 — transition d'opacité discrète au changement de période (sans ré-animer chaque rafraîchissement) */}
              <section
                aria-label="Indicateurs opérationnels du service"
                className={`grid grid-cols-1 gap-3 transition-opacity duration-200 min-[390px]:grid-cols-2 sm:gap-4 xl:grid-cols-4 ${
                  dashLoading ? "opacity-75" : "opacity-100"
                }`}
              >
                <StatCard
                  tone="dark"
                  sensitive
                  label="Réservations"
                  value={data.kpis.reservationsTotal}
                  detail={`${
                    data.kpis.confirmedCount +
                    data.kpis.checkedInCount +
                    data.kpis.seatedCount +
                    data.kpis.completedCount
                  } confirmées · ${data.kpis.pendingCount} en attente`}
                  badge={
                    <span className="inline-flex rounded-full border border-[#FF8604]/35 bg-[#FF8604]/15 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--ros-brand-gold)]">
                      {range === "day" ? "Jour" : "Semaine"}
                    </span>
                  }
                  icon={
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M4 3v18h17M9 16v-5m5 5V6m5 10v-7" />
                    </svg>
                  }
                  sparkline={
                    <DashboardSparkline id="spark-res" values={reservationsSeries} dark />
                  }
                />

                <StatCard
                  sensitive
                  label="Couverts prévus"
                  value={data.kpis.expectedCovers}
                  detail="Somme des réservations prévues et en cours"
                  icon={
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <rect x="3" y="5" width="18" height="16" rx="3" />
                      <path d="M7 3v4M17 3v4M3 11h18m-14 5 3 3 6-5" />
                    </svg>
                  }
                  sparkline={<DashboardSparkline id="spark-cov" values={coversSeries} />}
                />

                <StatCard
                  sensitive
                  label="Demandes en attente"
                  value={data.kpis.pendingCount}
                  detail={
                    data.nextPendingExpiresAt
                      ? `Prochaine expiration : ${formatLocalDateTime(
                          data.nextPendingExpiresAt,
                          data.restaurant.timezone,
                        )}`
                      : "Aucune demande en attente d'action"
                  }
                  badge={
                    data.kpis.pendingCount > 0 ? (
                      <StatusBadge variant="pending">À traiter</StatusBadge>
                    ) : (
                      <StatusBadge variant="success">À jour</StatusBadge>
                    )
                  }
                  icon={
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <circle cx="12" cy="12" r="9" />
                      <path d="M12 7v5l3 2" />
                    </svg>
                  }
                />

                <StatCard
                  sensitive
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
                    ) : (
                      <NeutralBadge>0 alerte</NeutralBadge>
                    )
                  }
                  icon={
                    <svg
                      width="16"
                      height="16"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth="1.8"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <circle cx="12" cy="12" r="9" />
                      <path d="m15 9-6 6m0-6 6 6" />
                    </svg>
                  }
                />
              </section>

              {/* Ligne centrale 2 colonnes : Courbe d'évolution + Donut origines */}
              <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1.8fr)_minmax(0,1fr)]">
                <DashboardTrendChart
                  timeline={data.timeline}
                  range={range}
                  timezone={data.restaurant.timezone}
                  periodSummary={periodSummary}
                />

                <DashboardSourceDonut
                  sourceBreakdown={data.sourceBreakdown}
                  kpis={data.kpis}
                  periodLabel={range === "day" ? "Jour" : "Semaine"}
                />
              </div>

              {/* Grille basse 3 colonnes : Priorités & quota | Prochaines arrivées | Occupation salle */}
              <div className="grid grid-cols-1 gap-4 md:grid-cols-2 xl:grid-cols-[minmax(0,1fr)_minmax(0,1.2fr)_minmax(0,1fr)]">
                {/* Colonne 1 : Priorités & suivi opérationnel */}
                <Card className="flex flex-col justify-between gap-4">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-sm font-bold tracking-tight text-[var(--ros-ink)] sm:text-base">
                        À traiter en priorité
                      </h2>
                      <StatusBadge variant={data.kpis.pendingCount > 0 ? "pending" : "success"}>
                        {data.kpis.pendingCount} demande(s)
                      </StatusBadge>
                    </div>

                    <ul className="mt-3 divide-y divide-[var(--ros-border-subtle)] text-xs">
                      <li className="py-2.5">
                        <p className="font-semibold text-[var(--ros-ink)]">
                          Validation des demandes
                        </p>
                        <p className="mt-0.5 text-[var(--ros-text-muted)]">
                          {data.kpis.pendingCount > 0
                            ? `${data.kpis.pendingCount} demande(s) en attente à confirmer ou refuser avant expiration.`
                            : "Aucune demande en attente sur cette période."}
                        </p>
                      </li>
                      <li className="py-2.5">
                        <p className="font-semibold text-[var(--ros-ink)]">
                          Suivi de salle &amp; placements
                        </p>
                        <p className="mt-0.5 text-[var(--ros-text-muted)]">
                          {data.kpis.checkedInCount} arrivée(s) · {data.kpis.seatedCount} table(s)
                          en cours · {data.kpis.completedCount} clôturée(s).
                        </p>
                      </li>
                      {data.quota.maxPerCycle !== null ? (
                        <li className="py-2.5">
                          <p className="font-semibold text-[var(--ros-ink)]">
                            Quota Starter (cycle {data.quota.cycleKey})
                          </p>
                          <p className="mt-0.5 text-[var(--ros-text-muted)]">
                            {data.quota.usedUnits} / {data.quota.maxPerCycle} réservations utilisées
                            ({data.quota.remainingUnits} restantes).
                          </p>
                        </li>
                      ) : null}
                    </ul>
                  </div>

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

                {/* Colonne 2 : Prochaines arrivées (style booking-row + minimisation PII) */}
                <Card className="flex flex-col">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-sm font-bold tracking-tight text-[var(--ros-ink)] sm:text-base">
                      Prochaines arrivées
                    </h2>
                    <Link
                      href="/app/calendrier"
                      className="text-xs font-semibold text-[var(--ros-brand-primary)] hover:underline"
                    >
                      Calendrier ↗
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
                    <ul
                      className="mt-3 divide-y divide-[var(--ros-border-subtle)]"
                      aria-label="Prochaines arrivées"
                    >
                      {data.upcomingArrivals.slice(0, 6).map((item, idx) => (
                        <li key={item.id}>
                          <Link
                            href={`/app/reservations?reservationId=${item.id}`}
                            className="ros-booking-row flex items-start gap-3 rounded-[10px] px-1.5 py-2.5 transition-colors hover:bg-[var(--ros-bg)]"
                          >
                            <span
                              aria-hidden="true"
                              className={`mt-0.5 grid h-8 w-8 shrink-0 place-items-center rounded-full text-xs font-bold ${
                                idx % 2 === 0
                                  ? "bg-[#FCE8EF] text-[#9A4E61]"
                                  : "bg-[#FFE6DA] text-[#A8593E]"
                              }`}
                            >
                              {getGuestInitials(item.customerName)}
                            </span>
                            <div className="min-w-0 flex-1">
                              <p className="ros-sensitive line-clamp-2 text-sm font-bold leading-snug text-[var(--ros-ink)]">
                                {item.customerName}
                              </p>
                              <div className="mt-1.5 flex flex-wrap items-center justify-between gap-x-2.5 gap-y-1.5">
                                <p className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-xs text-[var(--ros-text-muted)]">
                                  <span className="font-semibold tabular-nums text-[var(--ros-ink)]">
                                    {item.localStartTime}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    {item.partySize}{" "}
                                    {item.partySize > 1 ? "couverts" : "couvert"}
                                  </span>
                                  <span aria-hidden="true">·</span>
                                  <span>
                                    {item.tableLabels.length > 0
                                      ? item.tableLabels.join(" + ")
                                      : "À attribuer"}
                                  </span>
                                </p>
                                <StatusBadge variant={reservationStateVariant(item.state)}>
                                  {reservationStateLabel(item.state)}
                                </StatusBadge>
                              </div>
                            </div>
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                </Card>

                {/* Colonne 3 : Occupation réelle de la salle */}
                <Card className="flex flex-col justify-between gap-4 md:col-span-2 xl:col-span-1">
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <h2 className="text-sm font-bold tracking-tight text-[var(--ros-ink)] sm:text-base">
                        Occupation de la salle
                      </h2>
                      {data.canReadTables ? (
                        <Link
                          href="/app/salle"
                          className="text-xs font-semibold text-[var(--ros-brand-primary)] hover:underline"
                        >
                          Explorer ↗
                        </Link>
                      ) : null}
                    </div>

                    <div className="mt-4 rounded-[12px] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
                      <div className="flex flex-wrap items-baseline justify-between gap-2">
                        <span className="text-xs font-medium text-[var(--ros-text-muted)]">
                          Taux d&apos;occupation réel
                        </span>
                        <strong className="ros-sensitive text-2xl font-extrabold tabular-nums text-[var(--ros-ink)]">
                          <AnimatedCounter value={data.occupancy.ratioPercent} suffix="%" />
                        </strong>
                      </div>
                      <div className="mt-3">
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
                      </div>
                      <div className="mt-3 flex flex-wrap items-center justify-between gap-2 text-xs text-[var(--ros-text-muted)]">
                        <span>
                          <strong className="text-[var(--ros-ink)]">
                            {data.occupancy.assignedCovers}
                          </strong>{" "}
                          / {data.occupancy.totalActiveCapacity} couverts
                        </span>
                        <span>{data.occupancy.activeTablesCount} table(s) active(s)</span>
                      </div>
                    </div>

                    <p className="mt-3 text-xs leading-relaxed text-[var(--ros-text-muted)]">
                      Calcul serveur basé sur la capacité active des tables et les allocations
                      confirmées ou en attente.
                    </p>
                  </div>

                  {data.canReadTables ? (
                    <Link
                      href="/app/salle"
                      className={getActionButtonClassName("secondary", "w-full")}
                    >
                      {data.restaurant.planCode === "starter"
                        ? "Gérer les tables (vue liste) →"
                        : "Ouvrir le plan de salle 2D →"}
                    </Link>
                  ) : null}
                </Card>
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </AppShellL02>
  );
}
