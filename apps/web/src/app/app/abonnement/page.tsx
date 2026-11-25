"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { SubscriptionOverview } from "@/components/l07/SubscriptionOverview";
import { useMeSession } from "@/hooks/useMeSession";
import { useSubscription } from "@/hooks/useSubscription";
import { AlertBanner, Card, EmptyState, getActionButtonClassName } from "@ros/ui";
import Link from "next/link";

/**
 * Écran Lot 7 — `/app/abonnement`.
 * - Page mince conforme Phase P1 : zéro `fetch()` direct, zéro logique métier inline.
 * - Délègue le chargement à `useMeSession` + `useSubscription` et le rendu pur à `SubscriptionOverview`.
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

  if (meLoading || !me) {
    return (
      <main className="mx-auto max-w-5xl px-4 py-8">
        <p className="text-sm text-[var(--ros-text-muted)]">
          Chargement de l&apos;abonnement...
        </p>
      </main>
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
        <Card>
          <p className="text-sm text-[var(--ros-text-muted)]">
            {loading ? "Chargement des données d'abonnement..." : error ?? "Données indisponibles."}
          </p>
        </Card>
      ) : (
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
      )}
    </AppShellL02>
  );
}
