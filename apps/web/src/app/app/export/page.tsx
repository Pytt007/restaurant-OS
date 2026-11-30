"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { ExportPortabilityPanel } from "@/components/l11/ExportPortabilityPanel";
import { useDataExport } from "@/hooks/useDataExport";
import { useMeSession } from "@/hooks/useMeSession";
import { AlertBanner, Card, EmptyState, getActionButtonClassName, LoadingSkeleton } from "@ros/ui";
import Link from "next/link";

/**
 * Page mince Lot 11 — `/app/export` (maquette `19_export_portabilite.html`, Phase P1).
 * Zéro `fetch()` direct : délègue à `useMeSession` et `useDataExport`.
 */
export default function DataExportPage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const restaurantId = me?.activeRestaurantId ?? null;
  const activeRestaurant =
    me?.restaurants.find((r) => r.id === restaurantId) ?? null;
  const isPrimaryOwner = Boolean(activeRestaurant?.isPrimaryOwner);
  const exp = useDataExport(isPrimaryOwner ? restaurantId : null);

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4" aria-label="Chargement de la portabilité">
        <Card className="flex flex-col gap-3">
          <LoadingSkeleton className="h-6 w-52" />
          <LoadingSkeleton className="h-4 w-72 max-w-full" />
        </Card>
      </div>
    );
  }

  return (
    <AppShellL02 me={me}>
      {meError ? <AlertBanner variant="danger">{meError}</AlertBanner> : null}

      {!restaurantId ? (
        <Card>
          <EmptyState
            title="Aucun restaurant actif sélectionné"
            description="Sélectionnez ou créez un établissement pour exporter votre archive de portabilité."
            action={
              <Link href="/app/onboarding" className={getActionButtonClassName("primary")}>
                Configurer un établissement
              </Link>
            }
          />
        </Card>
      ) : !isPrimaryOwner || exp.forbidden ? (
        <AlertBanner variant="danger" title="Accès strictement réservé au propriétaire principal">
          {exp.error ??
            "L'export complet de portabilité est strictement réservé au propriétaire principal."}
        </AlertBanner>
      ) : (
        <ExportPortabilityPanel
          listData={exp.listData}
          latestLink={exp.latestLink}
          loading={exp.loading}
          submitting={exp.submitting}
          error={exp.error}
          feedback={exp.feedback}
          onCreateExport={(params) => void exp.handleCreateExport(params)}
          onIssueDownloadLink={(jobId, pwd) => void exp.handleIssueDownloadLink(jobId, pwd)}
        />
      )}
    </AppShellL02>
  );
}
