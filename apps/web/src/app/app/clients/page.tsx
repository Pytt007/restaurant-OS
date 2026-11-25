"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { CrmCustomersView } from "@/components/l12/CrmCustomersView";
import { useCrmCustomers } from "@/hooks/useCrmCustomers";
import { useMeSession } from "@/hooks/useMeSession";
import { AlertBanner, Card } from "@ros/ui";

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
      <main className="mx-auto max-w-5xl px-4 py-8">
        <p className="text-sm text-[var(--ros-text-muted)]">
          Chargement du répertoire clients...
        </p>
      </main>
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
        <Card>
          <p className="text-sm text-[var(--ros-text-muted)]">
            {crm.loading ? "Chargement des fiches clients..." : crm.error ?? "Données indisponibles."}
          </p>
        </Card>
      ) : (
        <CrmCustomersView
          data={crm.data}
          selectedDetail={crm.selectedDetail}
          search={crm.search}
          period={crm.period}
          loading={crm.loading}
          detailLoading={crm.detailLoading}
          submitting={crm.submitting}
          error={crm.error}
          feedback={crm.feedback}
          onSearchChange={crm.setSearch}
          onPeriodChange={crm.setPeriod}
          onRefresh={() => void crm.refresh()}
          onSelectCustomer={(id) => void crm.selectCustomer(id)}
          onCloseDetail={() => crm.setSelectedDetail(null)}
          onCreateCustomer={crm.handleCreateCustomer}
          onUpdateCustomer={crm.handleUpdateCustomer}
        />
      )}
    </AppShellL02>
  );
}
