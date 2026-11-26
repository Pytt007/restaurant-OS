import { PublicBookingFlow } from "@/components/PublicBookingFlow";
import { loadPublicRestaurantBySlug } from "@/lib/widget-cors";
import { AVAILABILITY_POLICY_V42, isWidgetEnabledForPlan } from "@ros/domain";
import { Card, getActionButtonClassName, NeutralBadge } from "@ros/ui";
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
 * Page publique de réservation client `/r/{slug}` (Lot 5 — Maquettes 02 & 16, ClickUp V0.4).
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
      <main className="mx-auto flex min-h-screen max-w-3xl flex-col justify-center gap-6 px-4 py-12">
        <Card>
          <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
            Restaurant OS
          </p>
          <h1 className="mt-2 text-2xl font-semibold text-[var(--ros-ink)]">
            Établissement introuvable
          </h1>
          <p className="mt-2 text-sm text-[var(--ros-text-muted)]">
            Cette adresse de réservation publique ne correspond à aucun établissement actif.
          </p>
          <div className="mt-5">
            <Link href="/" className={getActionButtonClassName("primary")}>
              Retour à Restaurant OS
            </Link>
          </div>
        </Card>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-6xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--ros-border)] pb-4">
        <Link
          href="/"
          className="inline-flex items-center gap-2 text-base font-semibold text-[var(--ros-ink)]"
        >
          <span
            aria-hidden="true"
            className="inline-block h-2.5 w-2.5 rounded-full bg-[var(--ros-brand-primary)]"
          />
          Restaurant OS
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <NeutralBadge>{ctx.timezone}</NeutralBadge>
          <NeutralBadge>Sans compte client</NeutralBadge>
        </div>
      </header>

      <section
        aria-label="Présentation de l'établissement"
        className="grid grid-cols-1 gap-5 lg:grid-cols-[1.15fr_0.85fr] lg:items-center"
      >
        <div>
          <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
            {ctx.name}
          </p>
          <h1 className="mt-2 text-3xl font-semibold tracking-tight text-[var(--ros-ink)] sm:text-4xl">
            Réservez votre table.
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-[var(--ros-text-muted)]">
            {ctx.publicDescription ??
              "Choisissez votre date, le nombre de couverts et un créneau disponible calculé en temps réel selon la capacité de la salle."}
          </p>
          <div className="mt-4 flex flex-wrap gap-3 text-xs text-[var(--ros-text-muted)]">
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full bg-[var(--ros-brand-blue)]"
              />
              Disponibilités réelles serveur
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full bg-[var(--ros-brand-orange)]"
              />
              Préavis {AVAILABILITY_POLICY_V42.minNoticeMinutes} min · horizon{" "}
              {AVAILABILITY_POLICY_V42.bookingHorizonDays} jours
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full bg-[var(--ros-brand-magenta)]"
              />
              Annulation autonome jusqu&apos;à {ctx.selfCancelCutoffHours}h avant
            </span>
          </div>
        </div>

        <Card className="p-5 sm:p-5">
          <p className="text-xs font-medium text-[var(--ros-text-muted)]">
            Politique de réservation de {ctx.name}
          </p>
          <ul className="mt-3 space-y-2 text-xs text-[var(--ros-ink)]">
            <li className="flex items-center justify-between gap-2">
              <span className="text-[var(--ros-text-muted)]">Mode de confirmation</span>
              <span className="font-medium">
                {ctx.confirmationMode === "auto"
                  ? "Automatique"
                  : `Validation manuelle (${ctx.pendingTtlMinutes} min max)`}
              </span>
            </li>
            <li className="flex items-center justify-between gap-2">
              <span className="text-[var(--ros-text-muted)]">Pas des créneaux</span>
              <span className="font-medium">{AVAILABILITY_POLICY_V42.slotStepMinutes} minutes</span>
            </li>
            <li className="flex items-center justify-between gap-2">
              <span className="text-[var(--ros-text-muted)]">Annulation autonome</span>
              <span className="font-medium">
                Jusqu&apos;à {ctx.selfCancelCutoffHours}h avant le début
              </span>
            </li>
            <li className="flex items-center justify-between gap-2">
              <span className="text-[var(--ros-text-muted)]">Acompte en ligne</span>
              <span className="font-medium">Aucun</span>
            </li>
          </ul>
        </Card>
      </section>

      <PublicBookingFlow
        source="public"
        restaurant={{
          slug: ctx.slug,
          name: ctx.name,
          timezone: ctx.timezone,
          publicDescription: ctx.publicDescription,
          confirmationMode: ctx.confirmationMode,
          pendingTtlMinutes: ctx.pendingTtlMinutes,
          selfCancelCutoffHours: ctx.selfCancelCutoffHours,
          widgetEnabled: isWidgetEnabledForPlan(ctx.planCode),
          bookingHorizonDays: AVAILABILITY_POLICY_V42.bookingHorizonDays,
          minNoticeMinutes: AVAILABILITY_POLICY_V42.minNoticeMinutes,
        }}
      />
    </main>
  );
}
