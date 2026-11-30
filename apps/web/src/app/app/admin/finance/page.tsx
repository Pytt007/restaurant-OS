"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { AdminFinanceConsole } from "@/components/l09/AdminFinanceConsole";
import { useAdminFinance } from "@/hooks/useAdminFinance";
import { useMeSession } from "@/hooks/useMeSession";
import { AlertBanner, Card, LoadingSkeleton, PageHeader } from "@ros/ui";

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
      <div className="flex flex-col gap-4" aria-label="Chargement de la Super Administration">
        <Card className="flex flex-col gap-3">
          <LoadingSkeleton className="h-6 w-60" />
          <LoadingSkeleton className="h-4 w-80 max-w-full" />
        </Card>
      </div>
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
        finance.loading ? (
          <div className="flex flex-col gap-4" aria-label="Chargement des dossiers financiers SaaS">
            <PageHeader
              eyebrow="Super Admin SaaS"
              title="Administration financière SaaS"
              description="Traitement supervisé des dossiers de résolution financière."
            />
            <Card className="flex flex-col gap-3">
              <LoadingSkeleton className="h-5 w-52" />
              <LoadingSkeleton className="h-16 w-full" />
              <LoadingSkeleton className="h-16 w-full" />
            </Card>
          </div>
        ) : (
          <Card>
            <p className="text-sm text-[var(--ros-text-muted)]">
              {finance.error ?? "Données indisponibles."}
            </p>
          </Card>
        )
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
