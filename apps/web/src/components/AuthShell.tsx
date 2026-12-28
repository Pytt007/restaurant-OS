"use client";

import { BrandLogo } from "@/components/BrandLogo";
import { PreferenceControls } from "@/components/PreferencesProvider";
import { useI18n } from "@/lib/i18n";
import Link from "next/link";
import type { ReactNode } from "react";

export interface AuthShellProps {
  /** Lien ou badge affiché en haut à droite (ex. « Créer un compte », « Connexion »). */
  topAction?: ReactNode;
  /** Badge discret affiché en haut du panneau Obsidian sur desktop. */
  asideBadge?: string;
  /** Titre éditorial du panneau Obsidian sur desktop. */
  asideTitle?: string;
  /** Sous-titre du panneau Obsidian sur desktop. */
  asideDescription?: string;
  /** Points clés affichés sur le panneau Obsidian (3 éléments recommandés). */
  asidePoints?: readonly string[];
  children: ReactNode;
}

const DEFAULT_POINTS_FR = [
  "Réservations en temps réel sans surbooking grâce au moteur de salle.",
  "Plan de salle 2D, rappels automatiques et gestion d'équipe multi-rôles.",
  "Sécurité renforcée : sessions chiffrées, isolation stricte et 2FA TOTP.",
] as const;

const DEFAULT_POINTS_EN = [
  "Real-time bookings with zero overbooking powered by live floor capacity.",
  "2D floor plan, automated guest reminders, and role-based team access.",
  "Hardened security: encrypted sessions, tenant isolation, and 2FA TOTP.",
] as const;

/**
 * Gabarit partagé Obsidian & Orange DJI'DÈDI pour les parcours d'authentification
 * et d'invitation (`/connexion`, `/inscription`, `/mot-de-passe-oublie`, `/verifier-email`, `/invitations/*`).
 */
export function AuthShell({
  topAction,
  asideBadge,
  asideTitle,
  asideDescription,
  asidePoints,
  children,
}: AuthShellProps) {
  const { tr, isEn } = useI18n();
  const resolvedBadge = asideBadge ?? tr("Espace restaurateur", "Restaurant workspace");
  const resolvedTitle =
    asideTitle ??
    tr(
      "Votre salle, orchestrée avec calme et précision.",
      "Your dining room, orchestrated with calm precision.",
    );
  const resolvedDescription =
    asideDescription ??
    tr(
      "Centralisez vos réservations, vos horaires et votre équipe depuis une interface claire conçue pour le rythme du service.",
      "Centralize bookings, schedules, and staff in one crisp workspace built for live service.",
    );
  const resolvedPoints = asidePoints ?? (isEn ? DEFAULT_POINTS_EN : DEFAULT_POINTS_FR);

  return (
    <main className="mx-auto flex min-h-screen w-full max-w-5xl flex-col justify-center px-4 py-6 sm:px-6 sm:py-10">
      <div className="grid grid-cols-1 items-stretch gap-6 lg:grid-cols-[1.02fr_1fr] lg:gap-8">
        {/* Panneau éditorial Obsidian (desktop) */}
        <aside
          aria-label={tr("Présentation DJI'DÈDI", "About DJI'DÈDI")}
          className="ros-anim-slide-left relative hidden flex-col justify-between overflow-hidden rounded-[22px] bg-[#0F0F10] p-8 text-white shadow-[0_20px_48px_rgba(15,15,16,0.2)] lg:flex"
        >
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -top-24 -right-24 h-72 w-72 rounded-full bg-[radial-gradient(circle,rgba(255,134,4,0.28)_0%,rgba(255,134,4,0)_70%)]"
          />
          <div
            aria-hidden="true"
            className="pointer-events-none absolute -bottom-28 -left-24 h-64 w-64 rounded-full bg-[radial-gradient(circle,rgba(255,163,58,0.14)_0%,rgba(255,163,58,0)_70%)]"
          />

          <div className="relative flex items-center justify-between gap-3">
            <Link
              href="/"
              aria-label={tr("DJI'DÈDI, accueil", "DJI'DÈDI, home")}
              className="inline-flex items-center"
            >
              <BrandLogo variant="full" tone="light" height={24} />
            </Link>
            <span className="inline-flex items-center rounded-full border border-[#FF8604]/35 bg-[#FF8604]/15 px-3 py-1 text-xs font-semibold text-[#FFA33A]">
              {resolvedBadge}
            </span>
          </div>

          <div className="relative my-8 space-y-5">
            <h2 className="text-2xl font-extrabold leading-tight tracking-tight text-white xl:text-[28px]">
              {resolvedTitle}
            </h2>
            <p className="text-sm leading-relaxed text-white/70">{resolvedDescription}</p>

            <ul className="space-y-3 pt-2">
              {resolvedPoints.map((point) => (
                <li
                  key={point}
                  className="flex items-start gap-3 text-xs leading-relaxed text-white/85"
                >
                  <span
                    aria-hidden="true"
                    className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-[#FF8604]/20 text-[11px] font-bold text-[#FFA33A]"
                  >
                    ✓
                  </span>
                  <span>{point}</span>
                </li>
              ))}
            </ul>
          </div>

          <div className="relative flex items-center justify-between gap-3 border-t border-white/10 pt-4 text-xs text-white/55">
            <span>
              {tr("DJI'DÈDI · Plateforme SaaS restauration", "DJI'DÈDI · Hospitality SaaS platform")}
            </span>
            <Link href="/" className="font-medium text-white/80 hover:text-[#FFA33A]">
              {tr("Retour vitrine →", "Back to site →")}
            </Link>
          </div>
        </aside>

        {/* Colonne formulaire */}
        <div className="mx-auto flex w-full max-w-md flex-col justify-center lg:max-w-none">
          {/* En-tête mobile/tablette Obsidian compact */}
          <header className="ros-anim-header mb-5 flex flex-wrap items-center justify-between gap-3 rounded-[16px] bg-[#0F0F10] px-4 py-3.5 text-white shadow-[0_10px_24px_rgba(15,15,16,0.14)] lg:hidden">
            <Link
              href="/"
              aria-label={tr("DJI'DÈDI, accueil", "DJI'DÈDI, home")}
              className="inline-flex items-center"
            >
              <BrandLogo variant="full" tone="light" height={20} />
            </Link>
            <div className="flex items-center gap-2">
              <PreferenceControls tone="dark" />
              {topAction ? (
                <div className="text-xs font-semibold text-[#FFA33A] [&_a]:text-[#FFA33A] [&_a:hover]:underline">
                  {topAction}
                </div>
              ) : null}
            </div>
          </header>

          {/* Barre d'action haute sur desktop */}
          <div className="ros-anim-header mb-4 hidden items-center justify-between gap-3 lg:flex">
            <PreferenceControls tone="light" />
            {topAction ? <div>{topAction}</div> : <span />}
          </div>

          {children}

          <footer className="mt-5 flex flex-wrap items-center justify-between gap-3 px-1 text-xs text-[var(--ros-text-muted)]">
            <Link href="/" className="hover:text-[var(--ros-ink)] hover:underline lg:hidden">
              {tr("← Retour à l'accueil", "← Back to home")}
            </Link>
            <div className="ml-auto flex items-center gap-4">
              <Link href="/confidentialite" className="hover:text-[var(--ros-ink)] hover:underline">
                {tr("Confidentialité", "Privacy")}
              </Link>
              <Link href="/mentions-legales" className="hover:text-[var(--ros-ink)] hover:underline">
                {tr("Mentions légales", "Legal notice")}
              </Link>
            </div>
          </footer>
        </div>
      </div>
    </main>
  );
}
