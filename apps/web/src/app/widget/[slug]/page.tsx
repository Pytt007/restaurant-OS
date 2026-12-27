import { PublicBookingFlow } from "@/components/PublicBookingFlow";
import { loadPublicRestaurantBySlug } from "@/lib/widget-cors";
import { AVAILABILITY_POLICY_V42, isWidgetEnabledForPlan } from "@ros/domain";
import { AlertBanner, Card, getActionButtonClassName, NeutralBadge } from "@ros/ui";
import type { Metadata } from "next";
import Link from "next/link";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const ctx = await loadPublicRestaurantBySlug(slug);
  return {
    title: ctx ? `Réserver — ${ctx.name}` : "Module de réservation",
  };
}

/**
 * Widget intégrable `/widget/{slug}` (Lot 5 — DEC-009).
 * - Starter : widget strictement interdit (`frame-ancestors 'none'` + blocage UI & API).
 * - Pro / Premium : interface compacte, responsive, même moteur transactionnel L04 (`source='widget'`).
 * - Zéro donnée interne (IDs de tables/zones, équipe, CRM, quotas) exposée.
 */
export default async function PublicWidgetBookingPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const ctx = await loadPublicRestaurantBySlug(slug);

  if (!ctx) {
    return (
      <main className="mx-auto max-w-xl p-4">
        <Card>
          <h1 className="text-lg font-semibold text-[var(--ros-ink)]">
            Établissement introuvable
          </h1>
          <p className="mt-2 text-xs text-[var(--ros-text-muted)]">
            Ce module de réservation ne correspond à aucun établissement actif.
          </p>
        </Card>
      </main>
    );
  }

  const widgetEnabled = isWidgetEnabledForPlan(ctx.planCode);

  if (!widgetEnabled) {
    return (
      <main className="mx-auto max-w-xl p-4">
        <Card>
          <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
            {ctx.name}
          </p>
          <h1 className="mt-1 text-lg font-semibold text-[var(--ros-ink)]">
            Widget de réservation indisponible
          </h1>
          <div className="mt-3">
            <AlertBanner variant="pending">
              Le widget intégrable n&apos;est pas inclus dans la formule actuelle de cet
              établissement. Vous pouvez réserver directement sur sa page publique dédiée.
            </AlertBanner>
          </div>
          <div className="mt-4">
            <Link
              href={`/r/${ctx.slug}`}
              target="_blank"
              rel="noopener noreferrer"
              className={getActionButtonClassName("primary")}
            >
              Ouvrir la page de réservation →
            </Link>
          </div>
        </Card>
      </main>
    );
  }

  return (
    <main className="mx-auto flex max-w-2xl flex-col gap-4 p-3 sm:p-4">
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-lg font-semibold text-[var(--ros-ink)]">
            Réserver — {ctx.name}
          </h1>
          <p className="text-xs text-[var(--ros-text-muted)]">
            Disponibilités réelles · {ctx.timezone}
          </p>
        </div>
        <NeutralBadge>Propulsé par DJI&apos;DÈDI</NeutralBadge>
      </header>

      <PublicBookingFlow
        source="widget"
        compact
        restaurant={{
          slug: ctx.slug,
          name: ctx.name,
          timezone: ctx.timezone,
          publicDescription: ctx.publicDescription,
          confirmationMode: ctx.confirmationMode,
          pendingTtlMinutes: ctx.pendingTtlMinutes,
          selfCancelCutoffHours: ctx.selfCancelCutoffHours,
          widgetEnabled: true,
          bookingHorizonDays: AVAILABILITY_POLICY_V42.bookingHorizonDays,
          minNoticeMinutes: AVAILABILITY_POLICY_V42.minNoticeMinutes,
        }}
      />
    </main>
  );
}
