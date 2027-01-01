import { BrandLogo } from "@/components/BrandLogo";
import { OwnerUnpublishedPreviewBanner } from "@/components/OwnerUnpublishedPreviewBanner";
import { PublicRestaurantExperienceTabs } from "@/components/PublicRestaurantExperienceTabs";
import {
  PublicBookingFooter,
  PublicRestaurantHero,
} from "@/components/PublicRestaurantHero";
import { withAppPool } from "@/lib/db-request";
import { loadPublicDigitalMenuInTx } from "@/lib/digital-menu-engine";
import { resolveOwnerPreviewForSlug } from "@/lib/public-owner-preview";
import { loadPublicRestaurantBySlug } from "@/lib/widget-cors";
import { withTenantTransaction } from "@ros/db";
import { AVAILABILITY_POLICY_V42, isWidgetEnabledForPlan } from "@ros/domain";
import { Card, getActionButtonClassName } from "@ros/ui";
import type { Metadata } from "next";
import { headers } from "next/headers";
import Link from "next/link";

export const dynamic = "force-dynamic";

export async function generateMetadata({
  params,
}: {
  params: Promise<{ slug: string }>;
}): Promise<Metadata> {
  const { slug } = await params;
  const ctx = await loadPublicRestaurantBySlug(slug);
  if (ctx) {
    return { title: `Réserver — ${ctx.name}` };
  }
  const preview = await resolveOwnerPreviewForSlug(slug, await headers());
  if (preview) {
    return { title: `Aperçu non publié — ${preview.name}` };
  }
  return {
    title: "Page de réservation indisponible",
  };
}

/**
 * Page publique de réservation client `/r/{slug}` (Lot 5 — Maquettes 02 & 16, Design System DJI').
 * - Aucun compte client requis pour un établissement actif.
 * - Zéro UUID interne, zéro table/zone interne, zéro PII équipe/CRM transmis aux visiteurs anonymes.
 * - Si l'établissement est en brouillon (`draft`) et que le propriétaire / membre actif visite l'URL,
 *   affiche un aperçu propriétaire explicite avec guidage vers Horaires et Abonnement.
 */
export default async function PublicRestaurantBookingPage({
  params,
}: {
  params: Promise<{ slug: string }>;
}) {
  const { slug } = await params;
  const ctx = await loadPublicRestaurantBySlug(slug);
  const ownerPreview = ctx
    ? null
    : await resolveOwnerPreviewForSlug(slug, await headers());

  const target = ctx ?? ownerPreview;

  if (!target) {
    return (
      <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-6 px-4 py-10">
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--ros-radius-card)] bg-[#0F0F10] px-5 py-4 text-white">
          <Link href="/" aria-label="DJI', accueil" className="inline-flex items-center">
            <BrandLogo variant="full" tone="light" height={22} />
          </Link>
          <span className="inline-flex items-center rounded-full border border-white/15 bg-white/8 px-3 py-1 text-xs font-medium text-white/80">
            Réservation en ligne
          </span>
        </header>
        <Card className="p-6 sm:p-8">
          <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
            DJI&apos;
          </p>
          <h1 className="mt-2 text-2xl font-bold tracking-tight text-[var(--ros-ink)]">
            Page de réservation non disponible
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[var(--ros-text-muted)]">
            Cette adresse ne correspond à aucun établissement actuellement publié et ouvert à la
            réservation en ligne. Si vous êtes le propriétaire d&apos;un établissement en
            brouillon, connectez-vous pour prévisualiser votre page, configurer au moins un
            horaire puis activer l&apos;établissement.
          </p>
          <div className="mt-6 flex flex-wrap gap-2.5">
            <Link href="/" className={getActionButtonClassName("primary")}>
              Retour à DJI&apos;
            </Link>
            <Link href="/connexion" className={getActionButtonClassName("secondary")}>
              Espace restaurateur
            </Link>
          </div>
        </Card>
      </main>
    );
  }

  const hasDigitalMenu = await withAppPool(async (pool) =>
    withTenantTransaction(
      pool,
      target.id,
      async (client) => {
        const menu = await loadPublicDigitalMenuInTx(client, target.id);
        if (ownerPreview) {
          return Boolean(menu && (menu.restaurant.digitalMenuEnabled || menu.categories.length > 0));
        }
        return Boolean(menu?.restaurant.digitalMenuEnabled && menu.categories.length > 0);
      },
      { readOnly: true },
    ),
  ).catch(() => false);

  return (
    <main className="mx-auto flex min-h-screen max-w-6xl flex-col gap-6 px-4 py-5 sm:px-6 sm:py-8">
      {ownerPreview ? (
        <OwnerUnpublishedPreviewBanner
          slug={ownerPreview.slug}
          status={ownerPreview.status}
          activeSchedulesCount={ownerPreview.activeSchedulesCount}
          currentPage="booking"
        />
      ) : null}

      <PublicRestaurantHero
        name={target.name}
        logoUrl={target.logoUrl}
        timezone={target.timezone}
        publicDescription={target.publicDescription}
        confirmationMode={target.confirmationMode}
        pendingTtlMinutes={target.pendingTtlMinutes}
        selfCancelCutoffHours={target.selfCancelCutoffHours}
        slotStepMinutes={AVAILABILITY_POLICY_V42.slotStepMinutes}
        minNoticeMinutes={AVAILABILITY_POLICY_V42.minNoticeMinutes}
        bookingHorizonDays={AVAILABILITY_POLICY_V42.bookingHorizonDays}
      />

      <PublicRestaurantExperienceTabs
        hasDigitalMenu={hasDigitalMenu}
        ownerPreview={
          ownerPreview
            ? {
                restaurantId: ownerPreview.id,
                status: ownerPreview.status,
                activeSchedulesCount: ownerPreview.activeSchedulesCount,
              }
            : undefined
        }
        restaurant={{
          slug: target.slug,
          name: target.name,
          logoUrl: target.logoUrl,
          timezone: target.timezone,
          publicDescription: target.publicDescription,
          confirmationMode: target.confirmationMode,
          pendingTtlMinutes: target.pendingTtlMinutes,
          selfCancelCutoffHours: target.selfCancelCutoffHours,
          widgetEnabled: isWidgetEnabledForPlan(target.planCode),
          bookingHorizonDays: AVAILABILITY_POLICY_V42.bookingHorizonDays,
          minNoticeMinutes: AVAILABILITY_POLICY_V42.minNoticeMinutes,
          depositPolicy: target.depositPolicy,
        }}
      />

      <PublicBookingFooter />
    </main>
  );
}
