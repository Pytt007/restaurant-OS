"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { clearCachedMeSession, useMeSession } from "@/hooks/useMeSession";
import { getIntlLocale, useI18n } from "@/lib/i18n";
import type {
  GroupConsolidatedOverviewDto,
  GroupOverviewPeriodDto,
} from "@ros/contracts";
import {
  ActionButton,
  Card,
  EmptyState,
  LoadingSkeleton,
  NeutralBadge,
  PageHeader,
  SegmentedTabs,
  StatCard,
  StatusBadge,
} from "@ros/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useState } from "react";

function formatXof(amount: number, intlLocale: string): string {
  return `${new Intl.NumberFormat(intlLocale).format(Math.round(amount))} FCFA`;
}

export default function GroupConsolidatedDashboardPage() {
  const { me, loading: meLoading, reload: reloadMe } = useMeSession();
  const { tr, locale } = useI18n();
  const intlLocale = getIntlLocale(locale);
  const router = useRouter();

  const [period, setPeriod] = useState<GroupOverviewPeriodDto>("30d");
  const [data, setData] = useState<GroupConsolidatedOverviewDto | null>(null);
  const [loading, setLoading] = useState(false);
  const [switchingId, setSwitchingId] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{
    variant: "success" | "danger";
    message: string;
  } | null>(null);

  const loadGroupOverview = useCallback(async () => {
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/group/overview?period=${period}`, {
        cache: "no-store",
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: GroupConsolidatedOverviewDto;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(
          json.error?.message ?? "Impossible de charger la vue consolidée du groupe.",
        );
      }
      setData(json.data);
    } catch (err) {
      setFeedback({
        variant: "danger",
        message: err instanceof Error ? err.message : "Erreur de chargement.",
      });
    } finally {
      setLoading(false);
    }
  }, [period]);

  useEffect(() => {
    if (me) {
      void loadGroupOverview();
    }
  }, [me, loadGroupOverview]);

  async function handleSwitchAndOpenVenue(restaurantId: string, targetPath: string) {
    setSwitchingId(restaurantId);
    setFeedback(null);
    try {
      const res = await fetch("/api/v1/me/active-restaurant", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ restaurantId }),
      });
      if (!res.ok) {
        throw new Error("Impossible de basculer sur cet établissement.");
      }
      clearCachedMeSession();
      await reloadMe({ force: true });
      router.push(targetPath);
    } catch (err) {
      setFeedback({
        variant: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
      setSwitchingId(null);
    }
  }

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4 p-6">
        <Card className="flex flex-col gap-3 p-5">
          <LoadingSkeleton className="h-6 w-60" />
          <LoadingSkeleton className="h-4 w-80 max-w-full" />
        </Card>
      </div>
    );
  }

  return (
    <AppShellL02 me={me}>
      <div className="flex flex-col gap-6">
        <FloatingFeedbackToast
          variant={feedback?.variant ?? "success"}
          message={feedback?.message}
          onDismiss={() => setFeedback(null)}
        />

        <PageHeader
          eyebrow={tr(
            "Vague 6 · Direction Générale & Multi-Lieux",
            "Wave 6 · Executive Multi-Venue Hub",
          )}
          title={tr(
            "Dashboard Consolidé Groupe & Hôtels",
            "Multi-Venue Consolidated Group Dashboard",
          )}
          description={tr(
            "Pilotez l'ensemble de vos restaurants, rooftops, bars et beach clubs sur un seul écran : CA cumulé, couverts, taux de no-show, satisfaction et reconnaissance des clients VIP inter-établissements.",
            "Monitor all your restaurants, rooftops, bars, and beach clubs on one screen: consolidated revenue, covers, no-show rates, guest satisfaction, and cross-venue VIP recognition.",
          )}
          actions={
            <div className="flex flex-wrap items-center gap-2.5">
              <SegmentedTabs
                ariaLabel={tr("Période consolidée", "Consolidated period")}
                value={period}
                onChange={(next) => setPeriod(next)}
                options={[
                  { value: "today", label: tr("24h", "24h") },
                  { value: "7d", label: tr("7 jours", "7 days") },
                  { value: "30d", label: tr("30 jours", "30 days") },
                  { value: "90d", label: tr("90 jours", "90 days") },
                ]}
              />
              <Link href="/app/onboarding">
                <ActionButton variant="primary">
                  {tr("+ Ajouter un établissement", "+ Add venue")}
                </ActionButton>
              </Link>
            </div>
          }
        />

        {loading && !data ? (
          <Card className="flex flex-col gap-3 p-5">
            <LoadingSkeleton className="h-6 w-48" />
            <LoadingSkeleton className="h-28 w-full" />
          </Card>
        ) : !data ? null : (
          <>
            {/* KPI CONSOLIDÉS GROUPE */}
            <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-3">
              <StatCard
                label={tr("Établissements du groupe", "Group venues")}
                value={String(data.totals.venuesCount)}
                detail={tr(
                  `Aujourd'hui : ${data.totals.todayBookings} résa · ${data.totals.todayCovers} couverts`,
                  `Today: ${data.totals.todayBookings} bookings · ${data.totals.todayCovers} covers`,
                )}
              />
              <StatCard
                label={tr("Couverts sur la période", "Covers in period")}
                value={new Intl.NumberFormat(intlLocale).format(data.totals.periodCovers)}
                detail={tr(
                  `${data.totals.periodBookings} réservation(s) consolidée(s)`,
                  `${data.totals.periodBookings} consolidated booking(s)`,
                )}
              />
              <StatCard
                label={tr("CA Additions POS consolidé", "Consolidated POS Revenue")}
                value={formatXof(data.totals.posRevenueXof, intlLocale)}
                detail={tr(
                  `+ ${formatXof(data.totals.depositsCollectedXof, intlLocale)} d'acomptes encaissés`,
                  `+ ${formatXof(data.totals.depositsCollectedXof, intlLocale)} deposits collected`,
                )}
              />
              <StatCard
                label={tr("Taux de No-Show Groupe", "Group No-Show Rate")}
                value={`${data.totals.noShowRatePct}%`}
                detail={tr(
                  `${data.totals.noShowCount} no-show(s) sur la période`,
                  `${data.totals.noShowCount} no-show(s) in period`,
                )}
              />
              <StatCard
                label={tr("Note Satisfaction Groupe", "Group Satisfaction Score")}
                value={
                  data.totals.averageRating !== null
                    ? `${data.totals.averageRating.toFixed(2)} ★`
                    : "—"
                }
                detail={tr(
                  `${data.totals.reviewsCount} avis · ${data.totals.privateAlertsOpenCount} alerte(s) ouverte(s)`,
                  `${data.totals.reviewsCount} reviews · ${data.totals.privateAlertsOpenCount} open alert(s)`,
                )}
              />
              <StatCard
                label={tr("Base Clients CRM Groupe", "Total Group CRM Profiles")}
                value={new Intl.NumberFormat(intlLocale).format(
                  data.totals.crmCustomersCount,
                )}
                detail={tr(
                  `${data.crossVenueGuests.length} client(s) multi-établissements détecté(s)`,
                  `${data.crossVenueGuests.length} cross-venue guest(s) identified`,
                )}
              />
            </div>

            {/* COMPARATIF CÔTE À CÔTE DES ÉTABLISSEMENTS */}
            <Card className="overflow-hidden p-5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-bold text-[var(--ros-ink)]">
                    {tr(
                      "Comparaison des performances par établissement",
                      "Side-by-side venue performance comparison",
                    )}
                  </h2>
                  <p className="text-xs text-[var(--ros-text-muted)]">
                    {tr(
                      "Cliquez sur un établissement pour basculer directement sur son planning ou son Mode Salle.",
                      "Click any venue to jump straight into its schedule or Live Floor mode.",
                    )}
                  </p>
                </div>
              </div>

              {data.venues.length === 0 ? (
                <div className="mt-4">
                  <EmptyState
                    title={tr("Aucun établissement rattaché", "No venues attached")}
                    description={tr(
                      "Créez votre premier établissement pour démarrer le suivi consolidé.",
                      "Create your first venue to start consolidated tracking.",
                    )}
                  />
                </div>
              ) : (
                <div className="mt-4 overflow-x-auto">
                  <table className="w-full min-w-[780px] border-collapse text-left text-sm">
                    <thead>
                      <tr className="border-b border-[var(--ros-border)] text-xs font-semibold text-[var(--ros-text-muted)] uppercase">
                        <th className="py-2.5 pr-3">{tr("Établissement", "Venue")}</th>
                        <th className="px-3 py-2.5">{tr("Aujourd'hui", "Today")}</th>
                        <th className="px-3 py-2.5">{tr("Couverts période", "Period covers")}</th>
                        <th className="px-3 py-2.5">{tr("No-Show", "No-Show")}</th>
                        <th className="px-3 py-2.5">{tr("CA POS & Ticket moyen", "POS Rev & Avg Ticket")}</th>
                        <th className="px-3 py-2.5">{tr("Satisfaction", "Rating")}</th>
                        <th className="py-2.5 pl-3 text-right">{tr("Accès direct", "Quick open")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--ros-border)]">
                      {data.venues.map((v) => {
                        const isCurrent = v.restaurantId === me.activeRestaurantId;
                        const noShowVariant =
                          v.noShowRatePct > 12
                            ? "danger"
                            : v.noShowRatePct > 5
                              ? "pending"
                              : "success";
                        return (
                          <tr key={v.restaurantId} className="align-middle">
                            <td className="py-3 pr-3">
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="font-bold text-[var(--ros-ink)]">
                                  {v.name}
                                </span>
                                <NeutralBadge>{v.planCode.toUpperCase()}</NeutralBadge>
                                {isCurrent ? (
                                  <StatusBadge variant="info">
                                    {tr("Actif", "Active")}
                                  </StatusBadge>
                                ) : null}
                              </div>
                              <p className="text-xs text-[var(--ros-text-muted)]">
                                /r/{v.slug} · {v.crmCustomersCount} {tr("clients CRM", "CRM guests")}
                              </p>
                            </td>
                            <td className="px-3 py-3">
                              <span className="font-semibold text-[var(--ros-ink)]">
                                {v.todayCovers} {tr("couv.", "cov.")}
                              </span>
                              <span className="block text-xs text-[var(--ros-text-muted)]">
                                {v.todayBookings} {tr("résa", "bkgs")}
                              </span>
                            </td>
                            <td className="px-3 py-3">
                              <span className="font-semibold text-[var(--ros-ink)]">
                                {new Intl.NumberFormat(intlLocale).format(v.periodCovers)}
                              </span>
                              <span className="block text-xs text-[var(--ros-text-muted)]">
                                {v.periodBookings} {tr("résa", "bkgs")}
                              </span>
                            </td>
                            <td className="px-3 py-3">
                              <StatusBadge variant={noShowVariant}>
                                {v.noShowRatePct}% ({v.noShowCount})
                              </StatusBadge>
                            </td>
                            <td className="px-3 py-3">
                              <span className="font-semibold text-[var(--ros-ink)]">
                                {formatXof(v.posRevenueXof, intlLocale)}
                              </span>
                              <span className="block text-xs text-[var(--ros-text-muted)]">
                                {tr("Ticket moy.", "Avg")}:{" "}
                                {formatXof(v.averageTicketXof, intlLocale)}
                              </span>
                            </td>
                            <td className="px-3 py-3">
                              {v.averageRating !== null ? (
                                <span className="font-semibold text-[var(--ros-ink)]">
                                  {v.averageRating.toFixed(2)} ★{" "}
                                  <span className="text-xs font-normal text-[var(--ros-text-muted)]">
                                    ({v.reviewsCount})
                                  </span>
                                </span>
                              ) : (
                                <span className="text-xs text-[var(--ros-text-muted)]">—</span>
                              )}
                              {v.privateAlertsOpenCount > 0 ? (
                                <span className="block text-xs font-semibold text-[var(--ros-danger)]">
                                  {v.privateAlertsOpenCount}{" "}
                                  {tr("alerte(s) 1–3★", "1–3★ alert(s)")}
                                </span>
                              ) : null}
                            </td>
                            <td className="py-3 pl-3 text-right">
                              <div className="inline-flex items-center gap-1.5">
                                <ActionButton
                                  variant="secondary"
                                  className="min-h-[32px] px-2.5 py-1 text-xs"
                                  disabled={switchingId === v.restaurantId}
                                  onClick={() =>
                                    void handleSwitchAndOpenVenue(
                                      v.restaurantId,
                                      "/app/service",
                                    )
                                  }
                                >
                                  {tr("Salle →", "Floor →")}
                                </ActionButton>
                                <ActionButton
                                  variant="primary"
                                  className="min-h-[32px] px-2.5 py-1 text-xs"
                                  disabled={switchingId === v.restaurantId}
                                  onClick={() =>
                                    void handleSwitchAndOpenVenue(
                                      v.restaurantId,
                                      "/app/vue-ensemble",
                                    )
                                  }
                                >
                                  {tr("Ouvrir →", "Open →")}
                                </ActionButton>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </Card>

            {/* CLIENTS VIP & HABITUÉS INTER-ÉTABLISSEMENTS */}
            <Card className="p-5">
              <h2 className="text-base font-bold text-[var(--ros-ink)]">
                {tr(
                  "Clients VIP & Habitués Multi-Établissements",
                  "Cross-Venue VIP & Multi-Location Guests",
                )}
              </h2>
              <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                {tr(
                  "Clients reconnus automatiquement à travers au moins 2 établissements de votre groupe (par mobile E.164 ou e-mail).",
                  "Guests automatically recognized across 2 or more venues in your group (matched by E.164 phone or email).",
                )}
              </p>

              {data.venues.length < 2 ? (
                <p className="mt-3 text-sm text-[var(--ros-text-muted)]">
                  {tr(
                    "Ajoutez un second établissement (ex. deuxième adresse, rooftop, bar piscine ou beach club) pour activer la détection automatique des clients fréquentant plusieurs lieux de votre groupe.",
                    "Add a second venue (e.g. second location, rooftop, pool bar, or beach club) to unlock automatic cross-venue VIP guest recognition.",
                  )}
                </p>
              ) : data.crossVenueGuests.length === 0 ? (
                <p className="mt-3 text-sm text-[var(--ros-text-muted)]">
                  {tr(
                    "Aucun client commun à plusieurs établissements détecté pour le moment.",
                    "No cross-venue guests detected yet.",
                  )}
                </p>
              ) : (
                <div className="mt-3 divide-y divide-[var(--ros-border)]">
                  {data.crossVenueGuests.map((g) => (
                    <div
                      key={g.identityKey}
                      className="flex flex-col justify-between gap-2 py-3 sm:flex-row sm:items-center"
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-bold text-[var(--ros-ink)]">
                            {g.displayName}
                          </span>
                          {g.isVipTagged ? (
                            <StatusBadge variant="pending">VIP ★</StatusBadge>
                          ) : null}
                          <NeutralBadge>{g.contactMasked}</NeutralBadge>
                          <StatusBadge variant="info">
                            {g.venuesCount} {tr("établissements", "venues")}
                          </StatusBadge>
                        </div>
                        <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                          {g.venueNames.join(" · ")}
                        </p>
                      </div>
                      <div className="flex shrink-0 items-center gap-3 text-right">
                        <div>
                          <span className="block text-sm font-bold text-[var(--ros-ink)]">
                            {formatXof(g.totalSpendAcrossGroupXof, intlLocale)}
                          </span>
                          <span className="block text-xs text-[var(--ros-text-muted)]">
                            {g.totalVisitsAcrossGroup}{" "}
                            {tr("visites cumulées", "combined visits")}
                          </span>
                        </div>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </>
        )}
      </div>
    </AppShellL02>
  );
}
