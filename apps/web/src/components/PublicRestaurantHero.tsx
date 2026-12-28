"use client";

import { BrandLogo } from "@/components/BrandLogo";
import { PreferenceControls } from "@/components/PreferencesProvider";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import { useI18n } from "@/lib/i18n";
import { Card, NeutralBadge } from "@ros/ui";
import Link from "next/link";

export interface PublicRestaurantHeroProps {
  name: string;
  logoUrl?: string | null;
  timezone: string;
  publicDescription: string | null;
  confirmationMode: "auto" | "manual";
  pendingTtlMinutes: number;
  selfCancelCutoffHours: number;
  slotStepMinutes: number;
  minNoticeMinutes: number;
  bookingHorizonDays: number;
}

export function PublicRestaurantHero({
  name,
  logoUrl,
  timezone,
  publicDescription,
  confirmationMode,
  pendingTtlMinutes,
  selfCancelCutoffHours,
  slotStepMinutes,
  minNoticeMinutes,
  bookingHorizonDays,
}: PublicRestaurantHeroProps) {
  const { tr } = useI18n();

  return (
    <section
      aria-label={tr("Présentation de l'établissement", "Restaurant overview")}
      className="ros-anim-header relative overflow-hidden rounded-[20px] bg-[#0F0F10] text-white shadow-[0_18px_44px_rgba(15,15,16,0.16)]"
    >
      <div
        aria-hidden="true"
        className="pointer-events-none absolute -top-24 -right-24 h-72 w-72 rounded-full bg-[radial-gradient(circle,rgba(255,134,4,0.26)_0%,rgba(255,134,4,0)_70%)]"
      />

      <header className="relative flex flex-wrap items-center justify-between gap-3 border-b border-white/10 px-5 py-4 sm:px-7">
        <Link
          href="/"
          aria-label={tr("DJI'DÈDI, accueil", "DJI'DÈDI, home")}
          className="inline-flex items-center"
        >
          <BrandLogo variant="full" tone="light" height={22} />
        </Link>
        <div className="flex flex-wrap items-center gap-2">
          <span className="inline-flex items-center rounded-full border border-white/15 bg-white/8 px-3 py-1 text-xs font-medium text-white/85">
            {timezone}
          </span>
          <span className="inline-flex items-center rounded-full border border-[#FF8604]/35 bg-[#FF8604]/15 px-3 py-1 text-xs font-semibold text-[#FFA33A]">
            {tr("Sans compte client", "No account required")}
          </span>
          <PreferenceControls tone="dark" />
        </div>
      </header>

      <div className="relative grid grid-cols-1 gap-6 px-5 py-6 sm:px-7 sm:py-8 lg:grid-cols-[1.18fr_0.82fr] lg:items-center">
        <div className="min-w-0">
          <div className="flex items-center gap-3.5">
            <RestaurantAvatar name={name} logoUrl={logoUrl} size="lg" />
            <div className="min-w-0">
              <p className="truncate text-xs font-bold tracking-[0.12em] text-[var(--ros-brand-gold)] uppercase">
                {name}
              </p>
              <p className="text-xs text-white/60">
                {tr("Réservation directe en ligne", "Direct online booking")}
              </p>
            </div>
          </div>

          <h1 className="mt-4 text-3xl font-extrabold tracking-tight text-white sm:text-4xl">
            {tr("Réservez votre table.", "Book your table.")}
          </h1>
          <p className="mt-3 max-w-xl text-sm leading-relaxed text-white/75">
            {publicDescription ??
              tr(
                "Choisissez votre date, le nombre de couverts et un créneau disponible calculé en temps réel selon la capacité de la salle.",
                "Select your date, party size, and an available time slot calculated in real time against live room capacity.",
              )}
          </p>

          <div className="mt-5 flex flex-wrap gap-2 text-xs text-white/80">
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/6 px-3 py-1.5">
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full bg-[var(--ros-brand-accent)]"
              />
              {tr("Disponibilités réelles serveur", "Live server availability")}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/6 px-3 py-1.5">
              <span
                aria-hidden="true"
                className="h-2 w-2 rounded-full bg-[var(--ros-brand-gold)]"
              />
              {tr(
                `Préavis ${minNoticeMinutes} min · horizon ${bookingHorizonDays} jours`,
                `${minNoticeMinutes}-min notice · up to ${bookingHorizonDays} days ahead`,
              )}
            </span>
            <span className="inline-flex items-center gap-1.5 rounded-full border border-white/12 bg-white/6 px-3 py-1.5">
              <span aria-hidden="true" className="h-2 w-2 rounded-full bg-[#34D399]" />
              {tr(
                `Annulation autonome jusqu'à ${selfCancelCutoffHours}h avant`,
                `Free self-cancellation up to ${selfCancelCutoffHours}h prior`,
              )}
            </span>
          </div>
        </div>

        <Card className="p-5 sm:p-5">
          <div className="flex items-center justify-between gap-2 border-b border-[var(--ros-border)] pb-3">
            <p className="text-xs font-bold tracking-wider text-[var(--ros-ink)] uppercase">
              {tr(`Politique de ${name}`, `${name} policy`)}
            </p>
            <NeutralBadge>
              {confirmationMode === "auto"
                ? tr("Instantanée", "Instant")
                : tr("Validation", "Review")}
            </NeutralBadge>
          </div>
          <ul className="mt-3 space-y-2.5 text-xs text-[var(--ros-ink)]">
            <li className="flex items-center justify-between gap-3">
              <span className="text-[var(--ros-text-muted)]">
                {tr("Mode de confirmation", "Confirmation")}
              </span>
              <span className="text-right font-semibold">
                {confirmationMode === "auto"
                  ? tr("Automatique", "Automatic")
                  : tr(
                      `Validation manuelle (${pendingTtlMinutes} min max)`,
                      `Manual approval (${pendingTtlMinutes} min max)`,
                    )}
              </span>
            </li>
            <li className="flex items-center justify-between gap-3">
              <span className="text-[var(--ros-text-muted)]">
                {tr("Pas des créneaux", "Time slot step")}
              </span>
              <span className="font-semibold">
                {slotStepMinutes} {tr("minutes", "minutes")}
              </span>
            </li>
            <li className="flex items-center justify-between gap-3">
              <span className="text-[var(--ros-text-muted)]">
                {tr("Annulation autonome", "Self-cancellation")}
              </span>
              <span className="text-right font-semibold">
                {tr(
                  `Jusqu'à ${selfCancelCutoffHours}h avant le début`,
                  `Up to ${selfCancelCutoffHours}h before service`,
                )}
              </span>
            </li>
            <li className="flex items-center justify-between gap-3">
              <span className="text-[var(--ros-text-muted)]">
                {tr("Acompte en ligne", "Online deposit")}
              </span>
              <span className="font-semibold text-[var(--ros-success)]">
                {tr("Aucun", "None")}
              </span>
            </li>
          </ul>
        </Card>
      </div>
    </section>
  );
}

export function PublicBookingFooter() {
  const { tr } = useI18n();
  return (
    <footer className="mt-auto flex flex-wrap items-center justify-between gap-3 border-t border-[var(--ros-border)] pt-4 text-xs text-[var(--ros-text-muted)] print:hidden">
      <span>{tr("Réservation propulsée par DJI'DÈDI", "Reservations powered by DJI'DÈDI")}</span>
      <div className="flex flex-wrap items-center gap-4">
        <Link href="/confidentialite" className="hover:text-[var(--ros-ink)] hover:underline">
          {tr("Confidentialité", "Privacy")}
        </Link>
        <Link href="/mentions-legales" className="hover:text-[var(--ros-ink)] hover:underline">
          {tr("Mentions légales", "Legal notice")}
        </Link>
      </div>
    </footer>
  );
}
