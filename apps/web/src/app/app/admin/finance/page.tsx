"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { AdminFinanceConsole } from "@/components/l09/AdminFinanceConsole";
import { useAdminFinance } from "@/hooks/useAdminFinance";
import { useMeSession } from "@/hooks/useMeSession";
import { AlertBanner, Card } from "@ros/ui";

/**
 * Écran Lot 9 (L09) — `/app/admin/finance` (Super Administration Financière SaaS).
 * - Page mince conforme Phase P1 : zéro `fetch()` direct, zéro logique métier inline.
 * - Strictement réservée aux administrateurs actifs de `saas_admins`.
 */
export default function AdminFinancePage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const isSaasAdmin = Boolean(me?.isSaasAdmin);
  const finance = useAdminFinance(isSaasAdmin);

  if (meLoading || !me) {
    return (
      <main className="mx-auto max-w-5xl px-4 py-8">
        <p className="text-sm text-[var(--ros-text-muted)]">
          Vérification des droits Super Administration Financière...
        </p>
      </main>
    );
  }

  return (
    <AppShellL02 me={me}>
      {meError ? <AlertBanner variant="danger">{meError}</AlertBanner> : null}
      {!isSaasAdmin || finance.forbidden ? (
        <AlertBanner variant="danger" title="Accès strictement réservé">
          {finance.error ??
            "Cet espace est réservé aux administrateurs actifs de la Super Administration Financière SaaS."}
        </AlertBanner>
      ) : !finance.data ? (
        <Card>
          <p className="text-sm text-[var(--ros-text-muted)]">
            {finance.loading
              ? "Chargement des dossiers financiers SaaS..."
              : finance.error ?? "Données indisponibles."}
          </p>
        </Card>
      ) : (
        <AdminFinanceConsole
          data={finance.data}
          loading={finance.loading}
          submitting={finance.submitting}
          error={finance.error}
          feedback={finance.feedback}
          onRefresh={() => void finance.refresh()}
          onOpenResolution={(params) => void finance.handleOpenResolution(params)}
          onPropose={(id, params) => void finance.handlePropose(id, params)}
          onClose={(id, outcome, reason) => void finance.handleClose(id, outcome, reason)}
        />
      )}
    </AppShellL02>
  );
}
