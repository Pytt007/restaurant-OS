"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { PremiumAuditView } from "@/components/l12/PremiumAuditView";
import { useMeSession } from "@/hooks/useMeSession";
import { usePremiumAudit } from "@/hooks/usePremiumAudit";
import { AlertBanner, Card, LoadingSkeleton } from "@ros/ui";

/**
 * Écran Lot 12 (L12) — `/app/audit` (Supervision & Journal d'Audit Premium — maquette `14_supervision_premium.html`).
 * Page mince Phase P1 : zéro `fetch()` direct, toute orchestration déléguée au hook `usePremiumAudit`.
 */
export default function AuditPage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const activeRestaurantId = me?.activeRestaurantId ?? null;
  const activeRestaurant =
    me?.restaurants.find((r) => r.id === activeRestaurantId) ?? null;
  const hasAuditReadPermission =
    !activeRestaurant ||
    activeRestaurant.permissions.length === 0 ||
    activeRestaurant.permissions.includes("audit:read");
  const canQueryTenantAudit = Boolean(
    activeRestaurantId &&
      activeRestaurant?.currentPlanCode === "premium" &&
      hasAuditReadPermission,
  );
  const audit = usePremiumAudit(
    canQueryTenantAudit ? activeRestaurantId : null,
    Boolean(me?.isSaasAdmin),
  );

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4" aria-label="Chargement de la supervision et de l'audit">
        <Card className="flex flex-col gap-3">
          <LoadingSkeleton className="h-6 w-56" />
          <LoadingSkeleton className="h-4 w-72 max-w-full" />
        </Card>
      </div>
    );
  }

  const isTenantAuditForbidden =
    audit.forbidden || Boolean(activeRestaurantId && !canQueryTenantAudit);

  return (
    <AppShellL02 me={me}>
      {meError ? <AlertBanner variant="danger">{meError}</AlertBanner> : null}
      {!activeRestaurantId && !me.isSaasAdmin ? (
        <AlertBanner variant="pending" title="Aucun établissement actif">
          Sélectionnez ou créez un restaurant pour consulter la supervision Premium.
        </AlertBanner>
      ) : (
        <PremiumAuditView
          data={audit.data}
          family={audit.family}
          actorUserId={audit.actorUserId}
          dateFrom={audit.dateFrom}
          dateTo={audit.dateTo}
          loading={audit.loading}
          loadingMore={audit.loadingMore}
          forbidden={isTenantAuditForbidden}
          error={audit.error}
          isSaasAdmin={me.isSaasAdmin}
          adminOrgs={audit.adminOrgs}
          adminRestaurants={audit.adminRestaurants}
          adminIncidents={audit.adminIncidents}
          adminLoading={audit.adminLoading}
          adminError={audit.adminError}
          onFamilyChange={audit.setFamily}
          onActorChange={audit.setActorUserId}
          onDateFromChange={audit.setDateFrom}
          onDateToChange={audit.setDateTo}
          onRefresh={() => void audit.refresh()}
          onLoadMore={() => void audit.loadMore()}
          onRefreshAdmin={() => void audit.refreshAdminSupervision()}
        />
      )}
    </AppShellL02>
  );
}
