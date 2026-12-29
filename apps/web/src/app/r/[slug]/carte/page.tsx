import { BrandLogo } from "@/components/BrandLogo";
import { PublicDigitalMenuView } from "@/components/PublicDigitalMenuView";
import { PublicBookingFooter } from "@/components/PublicRestaurantHero";
import { withAppPool } from "@/lib/db-request";
import { loadPublicDigitalMenuInTx } from "@/lib/digital-menu-engine";
import { loadPublicRestaurantBySlug } from "@/lib/widget-cors";
import { withTenantTransaction } from "@ros/db";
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
    title: ctx ? `Carte & Menu — ${ctx.name}` : "Carte introuvable",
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
  if (!ctx) {
    return (
      <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-6 px-4 py-10">
        <header className="flex flex-wrap items-center justify-between gap-3 rounded-[var(--ros-radius-card)] bg-[#0F0F10] px-5 py-4 text-white">
          <Link href="/" aria-label="DJI'DÈDI, accueil" className="inline-flex items-center">
            <BrandLogo variant="full" tone="light" height={22} />
          </Link>
        </header>
        <Card className="p-6 sm:p-8">
          <h1 className="text-2xl font-bold tracking-tight text-[var(--ros-ink)]">
            Établissement introuvable
          </h1>
          <p className="mt-2 text-sm text-[var(--ros-text-muted)]">
            Cette carte digitale ne correspond à aucun établissement actif.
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

  const menuData = await withAppPool(async (pool) =>
    withTenantTransaction(
      pool,
      ctx.id,
      async (client) => loadPublicDigitalMenuInTx(client, ctx.id),
      { readOnly: true },
    ),
  );

  return (
    <>
      <PublicDigitalMenuView
        data={
          menuData ?? {
            restaurant: {
              name: ctx.name,
              slug: ctx.slug,
              logoUrl: ctx.logoUrl,
              publicDescription: ctx.publicDescription,
              digitalMenuEnabled: false,
              preorderEnabled: false,
              menuHighlightNote: null,
            },
            categories: [],
          }
        }
        tableLabel={safeTable}
      />
      <div className="mx-auto max-w-5xl px-4 pb-8 sm:px-6">
        <PublicBookingFooter />
      </div>
    </>
  );
}
