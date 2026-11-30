"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { ImportWizard } from "@/components/l11/ImportWizard";
import { useDataImport } from "@/hooks/useDataImport";
import { useMeSession } from "@/hooks/useMeSession";
import { AlertBanner, Card, EmptyState, getActionButtonClassName, LoadingSkeleton } from "@ros/ui";
import Link from "next/link";

/**
 * Page mince Lot 11 — `/app/import` (maquette `18_import_donnees.html`, Phase P1).
 * Zéro `fetch()` direct : délègue à `useMeSession` et `useDataImport`.
 */
export default function DataImportPage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const restaurantId = me?.activeRestaurantId ?? null;
  const activeRestaurant =
    me?.restaurants.find((r) => r.id === restaurantId) ?? null;
  const isPrimaryOwner = Boolean(activeRestaurant?.isPrimaryOwner);
  const imp = useDataImport(isPrimaryOwner ? restaurantId : null);

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4" aria-label="Chargement de l'assistant d'import">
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
            description="Sélectionnez ou créez un établissement pour importer vos données."
            action={
              <Link href="/app/onboarding" className={getActionButtonClassName("primary")}>
                Configurer un établissement
              </Link>
            }
          />
        </Card>
      ) : !isPrimaryOwner || imp.forbidden ? (
        <AlertBanner variant="danger" title="Accès strictement réservé au propriétaire principal">
          {imp.error ??
            "L'import de données de portabilité est strictement réservé au propriétaire principal."}
        </AlertBanner>
      ) : (
        <ImportWizard
          listData={imp.listData}
          activeJob={imp.activeJob}
          resultsPage={imp.resultsPage}
          loading={imp.loading}
          submitting={imp.submitting}
          error={imp.error}
          feedback={imp.feedback}
          onStartAndUpload={(params) => void imp.handleStartAndUpload(params)}
          onSaveMappingAndPreview={(params) => void imp.handleSaveMappingAndPreview(params)}
          onRePreview={(rows) => void imp.handleRePreview(rows)}
          onCommit={(params) => void imp.handleCommit(params)}
          onSelectExistingJob={(job) => void imp.handleSelectExistingJob(job)}
          onResetWizard={imp.handleResetWizard}
        />
      )}
    </AppShellL02>
  );
}
