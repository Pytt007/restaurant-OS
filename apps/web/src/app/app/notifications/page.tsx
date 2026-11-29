"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { NotificationsConsole } from "@/components/l10/NotificationsConsole";
import { useMeSession } from "@/hooks/useMeSession";
import { useNotifications } from "@/hooks/useNotifications";
import { AlertBanner, Card, EmptyState, getActionButtonClassName } from "@ros/ui";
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
      <main className="mx-auto max-w-5xl px-4 py-8">
        <p className="text-sm text-[var(--ros-text-muted)]">
          Chargement des notifications et rappels...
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
        <Card>
          <p className="text-sm text-[var(--ros-text-muted)]">
            {loading
              ? "Chargement des notifications et rappels..."
              : error ?? "Données indisponibles."}
          </p>
        </Card>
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
