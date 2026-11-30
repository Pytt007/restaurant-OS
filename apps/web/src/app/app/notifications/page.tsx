"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { NotificationsConsole } from "@/components/l10/NotificationsConsole";
import { useMeSession } from "@/hooks/useMeSession";
import { useNotifications } from "@/hooks/useNotifications";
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
 * Écran Lot 10 — `/app/notifications` (maquette `15_notifications_rappels.html`).
 * Page mince Phase P1 : zéro `fetch()` direct, zéro logique métier inline.
 */
export default function NotificationsPage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const restaurantId = me?.activeRestaurantId ?? null;
  const {
    data,
    stateFilter,
    setStateFilter,
    loading,
    processing,
    forbidden,
    error,
    feedback,
    refresh,
    handleProcessOutbox,
  } = useNotifications(restaurantId);

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4" aria-label="Chargement des notifications">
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
            description="Sélectionnez ou créez un établissement pour consulter les notifications et rappels."
            action={
              <Link href="/app/onboarding" className={getActionButtonClassName("primary")}>
                Configurer un établissement
              </Link>
            }
          />
        </Card>
      ) : forbidden ? (
        <AlertBanner variant="danger" title="Accès non autorisé">
          {error ??
            "Vous ne disposez pas de la permission dashboard:read requise pour consulter les notifications."}
        </AlertBanner>
      ) : !data ? (
        loading ? (
          <div className="flex flex-col gap-4" aria-label="Chargement des notifications et rappels">
            <PageHeader
              eyebrow="Restaurant OS / Exploitation"
              title="Notifications & rappels"
              description="Consultez la file locale d'expédition et l'état des rappels automatiques."
            />
            <Card className="flex flex-col gap-3">
              <LoadingSkeleton className="h-5 w-48" />
              <LoadingSkeleton className="h-12 w-full" />
              <LoadingSkeleton className="h-12 w-full" />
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
        <NotificationsConsole
          data={data}
          stateFilter={stateFilter}
          loading={loading}
          processing={processing}
          error={error}
          feedback={feedback}
          onStateFilterChange={setStateFilter}
          onRefresh={() => void refresh()}
          onProcessOutbox={(opts) => void handleProcessOutbox(opts)}
        />
      )}

      <FloatingFeedbackToast
        variant={error || meError ? "danger" : "success"}
        message={error ?? meError ?? feedback}
      />
    </AppShellL02>
  );
}
