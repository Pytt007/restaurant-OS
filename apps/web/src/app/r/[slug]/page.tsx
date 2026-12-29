import { BrandLogo } from "@/components/BrandLogo";
import { PublicBookingFlow } from "@/components/PublicBookingFlow";
import { PublicEventsShowcase } from "@/components/PublicEventsShowcase";
import {
  PublicBookingFooter,
  PublicRestaurantHero,
} from "@/components/PublicRestaurantHero";
import { withAppPool } from "@/lib/db-request";
import { loadPublicDigitalMenuInTx } from "@/lib/digital-menu-engine";
import { loadPublicRestaurantBySlug } from "@/lib/widget-cors";
import { withTenantTransaction } from "@ros/db";
import { AVAILABILITY_POLICY_V42, isWidgetEnabledForPlan } from "@ros/domain";
import { Card, getActionButtonClassName } from "@ros/ui";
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
    title: ctx ? `Réserver — ${ctx.name}` : "Établissement introuvable",
  };
}

/**
 * Page publique de réservation client `/r/{slug}` (Lot 5 — Maquettes 02 & 16, Design System DJI'DÈDI).
 * - Aucun compte client requis.
 * - Zéro UUID interne, zéro table/zone interne, zéro PII équipe/CRM transmis au client.
 */
export default async function PublicRestaurantBookingPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const ctx = await loadPublicRestaurantBySlug(slug);

  if (!ctx) {
    return (
      <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-6 px-4 py-10">
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--ros-radius-card)] bg-[#0F0F10] px-5 py-4 text-white">
          <Link href="/" aria-label="DJI'DÈDI, accueil" className="inline-flex items-center">
            <BrandLogo variant="full" tone="light" height={22} />
          </Link>
          <span className="inline-flex items-center rounded-full border border-white/15 bg-white/8 px-3 py-1 text-xs font-medium text-white/80">
            Réservation en ligne
          </span>
        </header>
        <Card className="p-6 sm:p-8">
          <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
            DJI&apos;DÈDI
          </p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--ros-ink)]">
            Établissement introuvable
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[var(--ros-text-muted)]">
            Cette adresse de réservation publique ne correspond à aucun établissement actif.
          </p>
          <div className="mt-6">
            <Link href="/" className={getActionButtonClassName("primary")}>
              Retour à DJI&apos;DÈDI
            </Link>
          </div>
        </Card>
      </main>
    );
  }

  const hasDigitalMenu = await withAppPool(async (pool) =>
    withTenantTransaction(
      pool,
      ctx.id,
      async (client) => {
        const menu = await loadPublicDigitalMenuInTx(client, ctx.id);
        return Boolean(menu?.restaurant.digitalMenuEnabled && menu.categories.length > 0);
      },
      { readOnly: true },
    ),
  ).catch(() => false);

  return (
    <main className="mx-auto flex min-h-screen max-w-6xl flex-col gap-6 px-4 py-5 sm:px-6 sm:py-8">
      <PublicRestaurantHero
        name={ctx.name}
        logoUrl={ctx.logoUrl}
        timezone={ctx.timezone}
        publicDescription={ctx.publicDescription}
        confirmationMode={ctx.confirmationMode}
        pendingTtlMinutes={ctx.pendingTtlMinutes}
        selfCancelCutoffHours={ctx.selfCancelCutoffHours}
        slotStepMinutes={AVAILABILITY_POLICY_V42.slotStepMinutes}
        minNoticeMinutes={AVAILABILITY_POLICY_V42.minNoticeMinutes}
        bookingHorizonDays={AVAILABILITY_POLICY_V42.bookingHorizonDays}
      />

      <PublicEventsShowcase
        slug={ctx.slug}
        timezone={ctx.timezone}
        hasDigitalMenu={hasDigitalMenu}
      />

      <PublicBookingFlow
        source="public"
        restaurant={{
          slug: ctx.slug,
          name: ctx.name,
          logoUrl: ctx.logoUrl,
          timezone: ctx.timezone,
          publicDescription: ctx.publicDescription,
          confirmationMode: ctx.confirmationMode,
          pendingTtlMinutes: ctx.pendingTtlMinutes,
          selfCancelCutoffHours: ctx.selfCancelCutoffHours,
          widgetEnabled: isWidgetEnabledForPlan(ctx.planCode),
          bookingHorizonDays: AVAILABILITY_POLICY_V42.bookingHorizonDays,
          minNoticeMinutes: AVAILABILITY_POLICY_V42.minNoticeMinutes,
          depositPolicy: ctx.depositPolicy,
        }}
      />

      <PublicBookingFooter />
    </main>
  );
}
