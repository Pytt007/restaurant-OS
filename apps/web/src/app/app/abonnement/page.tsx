"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { SubscriptionOverview } from "@/components/l07/SubscriptionOverview";
import { BillingOrdersSection } from "@/components/l08/BillingOrdersSection";
import { PlanChangeSection } from "@/components/l09/PlanChangeSection";
import { useBillingOrders } from "@/hooks/useBillingOrders";
import { useMeSession } from "@/hooks/useMeSession";
import { usePlanChanges } from "@/hooks/usePlanChanges";
import { useSubscription } from "@/hooks/useSubscription";
import {
  AlertBanner,
  Card,
  EmptyState,
  getActionButtonClassName,
  LoadingSkeleton,
  PageHeader,
} from "@ros/ui";
import Link from "next/link";

/**
 * Écran Lots 7 & 8 — `/app/abonnement`.
 * - Page mince conforme Phase P1 : zéro `fetch()` direct, zéro logique métier inline.
 * - Délègue le chargement à `useMeSession`, `useSubscription` et `useBillingOrders`.
 */
export default function AbonnementPage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const restaurantId = me?.activeRestaurantId ?? null;
  const {
    overview,
    cyclesData,
    loading,
    activating,
    error,
    feedback,
    forbidden,
    refresh,
    handleActivate,
  } = useSubscription(restaurantId);

  const billing = useBillingOrders(
    restaurantId,
    Boolean(overview?.permissions.canChangeBilling),
    () => void refresh(),
  );

  const planChanges = usePlanChanges(
    restaurantId,
    Boolean(overview?.permissions.canChangeBilling && overview?.subscription),
    () => {
      void refresh();
      void billing.refresh();
    },
  );

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4" aria-label="Chargement de l'abonnement">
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
            description="Sélectionnez ou créez un établissement pour consulter son abonnement et ses droits."
            action={
              <Link href="/app/onboarding" className={getActionButtonClassName("primary")}>
                Configurer un établissement
              </Link>
            }
          />
        </Card>
      ) : forbidden ? (
        <AlertBanner variant="danger" title="Accès non autorisé">
          {error ?? "Vous ne disposez pas des permissions requises pour consulter l'abonnement."}
        </AlertBanner>
      ) : !overview ? (
        loading ? (
          <div className="flex flex-col gap-4" aria-label="Chargement des données d'abonnement">
            <PageHeader
              eyebrow="DJI'DÈDI / Administration"
              title="Abonnement & facturation"
              description="Consultez votre formule active, vos quotas et vos cycles d'abonnement."
            />
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              {[0, 1, 2].map((idx) => (
                <Card key={idx} className="flex flex-col gap-3">
                  <LoadingSkeleton className="h-3.5 w-28" />
                  <LoadingSkeleton className="h-8 w-20" />
                </Card>
              ))}
            </div>
            <Card className="flex flex-col gap-3">
              <LoadingSkeleton className="h-5 w-48" />
              <LoadingSkeleton className="h-24 w-full" />
            </Card>
          </div>
        ) : (
          <Card>
            <p className="text-sm text-[var(--ros-text-muted)]">
              {error ?? "Données indisponibles."}
            </p>
          </Card>
        )
      ) : (
        <>
          <SubscriptionOverview
            overview={overview}
            cyclesData={cyclesData}
            loading={loading}
            activating={activating}
            error={error}
            feedback={feedback}
            onRefresh={() => void refresh()}
            onActivate={() => void handleActivate()}
          />
          <BillingOrdersSection
            overview={overview}
            restaurantLogoUrl={
              me.restaurants.find((r) => r.id === restaurantId)?.logoUrl ?? null
            }
            ordersData={billing.ordersData}
            returnedOrderDetail={billing.returnedOrderDetail}
            checkoutReturnHint={billing.checkoutReturnHint}
            loading={billing.loading}
            submitting={billing.submitting}
            error={billing.error}
            feedback={billing.feedback}
            onRefresh={() => void billing.refresh()}
            onCreateRenewalOrder={(planCode) => void billing.handleCreateRenewalOrder(planCode)}
            onCancelOrder={(orderId) => void billing.handleCancelOrder(orderId)}
          />
          <PlanChangeSection
            subscriptionOverview={overview}
            downgradeOverview={planChanges.overview}
            resolutions={planChanges.resolutions}
            loading={planChanges.loading}
            submitting={planChanges.submitting}
            error={planChanges.error}
            feedback={planChanges.feedback}
            onCreateUpgradeOrder={(code) => void planChanges.handleCreateUpgradeOrder(code)}
            onScheduleDowngrade={(params) => void planChanges.handleScheduleDowngrade(params)}
            onCancelDowngrade={() => void planChanges.handleCancelDowngrade()}
            onAcknowledgeResolution={(id) => void planChanges.handleAcknowledgeResolution(id)}
            onStartRegularizationOrder={(id) => void planChanges.handleStartRegularizationOrder(id)}
          />
        </>
      )}

      <FloatingFeedbackToast
        variant={error || billing.error || planChanges.error || meError ? "danger" : "success"}
        message={
          error ??
          billing.error ??
          planChanges.error ??
          meError ??
          feedback ??
          billing.feedback ??
          planChanges.feedback
        }
      />
    </AppShellL02>
  );
}
