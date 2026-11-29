"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { PremiumReportsView } from "@/components/l12/PremiumReportsView";
import { useMeSession } from "@/hooks/useMeSession";
import { usePremiumReports } from "@/hooks/usePremiumReports";
import { AlertBanner, Card } from "@ros/ui";
import Link from "next/link";

/**
 * Écran Lot 12 (L12) — `/app/rapports` (Rapports Premium & Stats Pro — maquette `05_rapports_premium.html`).
 * Page mince Phase P1 : zéro `fetch()` direct, toute orchestration déléguée au hook `usePremiumReports`.
 */
export default function RapportsPage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const activeRestaurantId = me?.activeRestaurantId ?? null;
  const activeRestaurant =
    me?.restaurants.find((r) => r.id === activeRestaurantId) ?? null;
  const planAllowsReports = Boolean(
    activeRestaurant && activeRestaurant.currentPlanCode !== "starter",
  );
  const reports = usePremiumReports(planAllowsReports ? activeRestaurantId : null);

  if (meLoading || !me) {
    return (
      <main className="mx-auto max-w-5xl px-4 py-8">
        <p className="text-sm text-[var(--ros-text-muted)]">
          Chargement des rapports analytiques...
        </p>
      </main>
    );
  }

  return (
    <AppShellL02 me={me}>
      {meError ? <AlertBanner variant="danger">{meError}</AlertBanner> : null}
      {!activeRestaurantId ? (
        <AlertBanner variant="pending" title="Aucun établissement actif">
          Sélectionnez ou créez un restaurant pour accéder aux rapports.
        </AlertBanner>
      ) : !planAllowsReports || reports.forbidden ? (
        <AlertBanner variant="pending" title="Rapports non disponibles sur votre formule ou rôle">
          {reports.error ??
            "Les rapports analytiques nécessitent la formule Pro ou Premium ainsi que la permission report:read."}
          {activeRestaurant?.permissions?.includes("billing:change") ||
          activeRestaurant?.isPrimaryOwner ? (
            <>
              {" "}
              <Link href="/app/abonnement" className="font-semibold underline">
                Gérer mon abonnement
              </Link>
            </>
          ) : null}
        </AlertBanner>
      ) : !reports.data ? (
        <Card>
          <p className="text-sm text-[var(--ros-text-muted)]">
            {reports.loading
              ? "Chargement des configurations de rapports..."
              : reports.error ?? "Données indisponibles."}
          </p>
        </Card>
      ) : (
        <PremiumReportsView
          data={reports.data}
          activeTab={reports.activeTab}
          selectedReportId={reports.selectedReportId}
          loading={reports.loading}
          submitting={reports.submitting}
          error={reports.error}
          feedback={reports.feedback}
          onTabChange={reports.setActiveTab}
          onSelectReport={reports.setSelectedReportId}
          onRefresh={() => void reports.refresh()}
          onCreateReport={reports.handleCreateReport}
          onUpdateReport={reports.handleUpdateReport}
          onShareReport={reports.handleShareReport}
          onRevokeShare={reports.handleRevokeShare}
          onCopyReport={reports.handleCopyReport}
          onExportCsv={(id) => void reports.handleExportCsv(id)}
        />
      )}

      <FloatingFeedbackToast
        variant={reports.error || meError ? "danger" : "success"}
        message={reports.error ?? meError ?? reports.feedback}
      />
    </AppShellL02>
  );
}
