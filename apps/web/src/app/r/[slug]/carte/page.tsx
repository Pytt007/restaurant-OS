import { BrandLogo } from "@/components/BrandLogo";
import { OwnerUnpublishedPreviewBanner } from "@/components/OwnerUnpublishedPreviewBanner";
import { PublicDigitalMenuView } from "@/components/PublicDigitalMenuView";
import { PublicBookingFooter } from "@/components/PublicRestaurantHero";
import { withAppPool } from "@/lib/db-request";
import { loadPublicDigitalMenuInTx } from "@/lib/digital-menu-engine";
import { resolveOwnerPreviewForSlug } from "@/lib/public-owner-preview";
import { loadPublicRestaurantBySlug } from "@/lib/widget-cors";
import { withTenantTransaction } from "@ros/db";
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
    return { title: `Carte & Menu — ${ctx.name}` };
  }
  const preview = await resolveOwnerPreviewForSlug(slug, await headers());
  if (preview) {
    return { title: `Aperçu Carte (Brouillon) — ${preview.name}` };
  }
  return {
    title: "Carte digitale indisponible",
  };
}

export default async function PublicRestaurantDigitalMenuPage({
  params,
  searchParams,
}: {
  params: Promise<{ slug: string }>;
  searchParams: Promise<{ table?: string }>;
}) {
  const { slug } = await params;
  const sp = await searchParams;
  const rawTable = typeof sp.table === "string" ? sp.table.trim().slice(0, 24) : null;
  const safeTable = rawTable && /^[A-Za-z0-9 _-]+$/.test(rawTable) ? rawTable : null;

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
        </header>
        <Card className="p-6 sm:p-8">
          <h1 className="text-2xl font-bold tracking-tight text-[var(--ros-ink)]">
            Carte digitale non disponible
          </h1>
          <p className="mt-2 text-sm leading-relaxed text-[var(--ros-text-muted)]">
            Cette adresse ne correspond à aucune carte actuellement publiée. Si vous êtes le
            propriétaire d&apos;un établissement en brouillon, connectez-vous pour prévisualiser
            votre carte, configurer au moins un horaire puis activer l&apos;établissement.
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

  const menuData = await withAppPool(async (pool) =>
    withTenantTransaction(
      pool,
      target.id,
      async (client) => loadPublicDigitalMenuInTx(client, target.id),
      { readOnly: true },
    ),
  );

  const effectiveMenuData = menuData
    ? ownerPreview
      ? {
          ...menuData,
          restaurant: {
            ...menuData.restaurant,
            logoUrl: ownerPreview.logoUrl ?? menuData.restaurant.logoUrl,
          },
        }
      : menuData
    : {
        restaurant: {
          name: target.name,
          slug: target.slug,
          logoUrl: target.logoUrl,
          publicDescription: target.publicDescription,
          digitalMenuEnabled: false,
          preorderEnabled: false,
          menuHighlightNote: null,
        },
        categories: [],
      };

  return (
    <>
      {ownerPreview ? (
        <div className="mx-auto max-w-5xl px-4 pt-5 sm:px-6 sm:pt-8">
          <OwnerUnpublishedPreviewBanner
            slug={ownerPreview.slug}
            status={ownerPreview.status}
            activeSchedulesCount={ownerPreview.activeSchedulesCount}
            currentPage="menu"
          />
        </div>
      ) : null}
      <PublicDigitalMenuView data={effectiveMenuData} tableLabel={safeTable} />
      <div className="mx-auto max-w-5xl px-4 pb-8 sm:px-6">
        <PublicBookingFooter />
      </div>
    </>
  );
}
