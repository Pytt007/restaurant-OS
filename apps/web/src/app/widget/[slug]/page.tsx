import { PreferenceControls } from "@/components/PreferencesProvider";
import { PublicBookingFlow } from "@/components/PublicBookingFlow";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import { loadPublicRestaurantBySlug } from "@/lib/widget-cors";
import { AVAILABILITY_POLICY_V42, isWidgetEnabledForPlan } from "@ros/domain";
import { AlertBanner, Card, getActionButtonClassName } from "@ros/ui";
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
          <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
            DJI&apos;DÈDI
          </p>
          <h1 className="mt-1 text-lg font-bold text-[var(--ros-ink)]">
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
          <h1 className="mt-1 text-lg font-bold text-[var(--ros-ink)]">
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
      <header className="relative overflow-hidden rounded-[16px] bg-[#0F0F10] px-4 py-3.5 text-white shadow-[0_10px_24px_rgba(15,15,16,0.14)]">
        <div
          aria-hidden="true"
          className="pointer-events-none absolute -top-12 -right-12 h-32 w-32 rounded-full bg-[radial-gradient(circle,rgba(255,134,4,0.28)_0%,rgba(255,134,4,0)_70%)]"
        />
        <div className="relative flex flex-wrap items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-3">
            <RestaurantAvatar name={ctx.name} logoUrl={ctx.logoUrl} size="sm" />
            <div className="min-w-0">
              <h1 className="truncate text-base font-bold text-white sm:text-lg">
                Réserver — {ctx.name}
              </h1>
              <p className="text-xs text-white/65">
                Disponibilités réelles · {ctx.timezone}
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <span className="inline-flex items-center rounded-full border border-white/15 bg-white/8 px-2.5 py-1 text-xs font-semibold text-[#FFA33A]">
              Propulsé par DJI&apos;DÈDI
            </span>
            <PreferenceControls tone="dark" />
          </div>
        </div>
      </header>

      <PublicBookingFlow
        source="widget"
        compact
        restaurant={{
          slug: ctx.slug,
          name: ctx.name,
          logoUrl: ctx.logoUrl,
          timezone: ctx.timezone,
          publicDescription: ctx.publicDescription,
          confirmationMode: ctx.confirmationMode,
          pendingTtlMinutes: ctx.pendingTtlMinutes,
          selfCancelCutoffHours: ctx.selfCancelCutoffHours,
          widgetEnabled: true,
          bookingHorizonDays: AVAILABILITY_POLICY_V42.bookingHorizonDays,
          minNoticeMinutes: AVAILABILITY_POLICY_V42.minNoticeMinutes,
          depositPolicy: ctx.depositPolicy,
        }}
      />
    </main>
  );
}
