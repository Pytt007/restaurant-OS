"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { PosWebhookSettingsCard } from "@/components/PosWebhookSettingsCard";
import { CrmCustomersView } from "@/components/l12/CrmCustomersView";
import { useCrmCustomers } from "@/hooks/useCrmCustomers";
import { useMeSession } from "@/hooks/useMeSession";
import { AlertBanner, Card, LoadingSkeleton, PageHeader } from "@ros/ui";

/**
 * Écran Lot 12 (L12) — `/app/clients` (CRM Clients — maquette `13_crm_clients.html`).
 * Page mince Phase P1 : zéro `fetch()` direct, toute orchestration déléguée au hook `useCrmCustomers`.
 */
export default function ClientsPage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const activeRestaurantId = me?.activeRestaurantId ?? null;
  const crm = useCrmCustomers(activeRestaurantId);

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4" aria-label="Chargement du répertoire clients">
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
      {!activeRestaurantId ? (
        <AlertBanner variant="pending" title="Aucun établissement actif">
          Sélectionnez ou créez un restaurant pour consulter le répertoire clients.
        </AlertBanner>
      ) : crm.forbidden ? (
        <AlertBanner variant="danger" title="Accès non autorisé">
          {crm.error ?? "La permission customer:read est requise pour consulter les clients."}
        </AlertBanner>
      ) : !crm.data ? (
        crm.loading ? (
          <div className="flex flex-col gap-4" aria-label="Chargement des fiches clients">
            <PageHeader
              eyebrow="DJI'DÈDI / Salle & clients"
              title="Répertoire clients"
              description="Consultez l'historique de visites et les préférences opérationnelles."
            />
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
              {[0, 1, 2].map((idx) => (
                <Card key={idx} className="flex flex-col gap-3">
                  <LoadingSkeleton className="h-3.5 w-28" />
                  <LoadingSkeleton className="h-8 w-16" />
                </Card>
              ))}
            </div>
            <Card className="flex flex-col gap-3">
              <LoadingSkeleton className="h-10 w-full" />
              <LoadingSkeleton className="h-12 w-full" />
              <LoadingSkeleton className="h-12 w-full" />
            </Card>
          </div>
        ) : (
          <Card>
            <p className="text-sm text-[var(--ros-text-muted)]">
              {crm.error ?? "Données indisponibles."}
            </p>
          </Card>
        )
      ) : (
        <>
          <CrmCustomersView
            data={crm.data}
            selectedDetail={crm.selectedDetail}
            search={crm.search}
            period={crm.period}
            tag={crm.tag}
            loading={crm.loading}
            detailLoading={crm.detailLoading}
            submitting={crm.submitting}
            error={crm.error}
            feedback={crm.feedback}
            onSearchChange={crm.setSearch}
            onPeriodChange={crm.setPeriod}
            onTagChange={crm.setTag}
            onRefresh={() => void crm.refresh()}
            onSelectCustomer={(id) => void crm.selectCustomer(id)}
            onCloseDetail={() => crm.setSelectedDetail(null)}
            onCreateCustomer={crm.handleCreateCustomer}
            onUpdateCustomer={crm.handleUpdateCustomer}
          />
          <PosWebhookSettingsCard restaurantId={activeRestaurantId} />
        </>
      )}
    </AppShellL02>
  );
}
