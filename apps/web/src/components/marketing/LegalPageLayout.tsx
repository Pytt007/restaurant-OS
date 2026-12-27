import { getLegalEntityConfig } from "@/lib/legal-config";
import Link from "next/link";
import type { ReactNode } from "react";
import { ArrowCircleIcon, ClocheIcon } from "./LandingIcons";

export type LegalPageSlug = "mentions-legales" | "cgu" | "confidentialite";

export interface LegalPageLayoutProps {
  activeSlug: LegalPageSlug;
  eyebrow: string;
  title: string;
  subtitle: string;
  lastUpdated: string;
  children: ReactNode;
}

const LEGAL_NAV_ITEMS: Array<{ slug: LegalPageSlug; href: string; label: string }> = [
  { slug: "mentions-legales", href: "/mentions-legales", label: "Mentions légales" },
  { slug: "cgu", href: "/cgu", label: "Conditions générales (CGU)" },
  { slug: "confidentialite", href: "/confidentialite", label: "Confidentialité & données" },
];

/**
 * Gabarit partagé des pages légales publiques Restaurant OS (Design System Obsidian & Ambre V0.4).
 * Conserve le statut pré-commercialisation (DEC-074, DEC-075, DEC-076, DEC-077).
 */
export function LegalPageLayout({
  activeSlug,
  eyebrow,
  title,
  subtitle,
  lastUpdated,
  children,
}: LegalPageLayoutProps) {
  const legalCfg = getLegalEntityConfig();

  return (
    <div className="min-h-screen bg-[var(--ros-bg)] text-[var(--ros-ink)]">
      <div className="mx-auto max-w-[1120px] px-4 py-6 sm:px-8 sm:py-8">
        <header className="flex flex-wrap items-center justify-between gap-4 rounded-[var(--ros-radius-card)] bg-[#0F0F10] px-5 py-4 text-white">
          <Link href="/" className="inline-flex items-center gap-2.5 text-lg font-extrabold tracking-tight text-white">
            <span className="inline-flex h-9 w-9 items-center justify-center rounded-[10px] bg-[var(--ros-brand-accent)] text-[#111111]">
              <ClocheIcon className="h-5 w-5" />
            </span>
            <span>
              Restaurant <em className="not-italic text-[var(--ros-brand-accent)]">OS</em>
            </span>
          </Link>

          <div className="flex flex-wrap items-center gap-2.5">
            <Link
              href="/"
              className="rounded-[var(--ros-radius-control)] px-3 py-1.5 text-xs font-medium text-white/80 hover:bg-white/10 hover:text-white"
            >
              Accueil
            </Link>
            <Link
              href="/connexion"
              className="rounded-[var(--ros-radius-control)] border border-white/15 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-white/10"
            >
              Connexion
            </Link>
            <Link
              href="/inscription"
              className="inline-flex items-center gap-1.5 rounded-[var(--ros-radius-control)] bg-[var(--ros-brand-accent)] px-3.5 py-1.5 text-xs font-bold text-[#111111] hover:opacity-95"
            >
              Créer un compte
              <ArrowCircleIcon className="h-3.5 w-3.5" />
            </Link>
          </div>
        </header>

        <nav
          aria-label="Documents légaux"
          className="mt-5 flex flex-wrap items-center gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-2"
        >
          {LEGAL_NAV_ITEMS.map((item) => {
            const isActive = item.slug === activeSlug;
            return (
              <Link
                key={item.slug}
                href={item.href}
                aria-current={isActive ? "page" : undefined}
                className={
                  isActive
                    ? "rounded-[var(--ros-radius-icon)] bg-[#111111] px-3.5 py-2 text-xs font-semibold text-white"
                    : "rounded-[var(--ros-radius-icon)] px-3.5 py-2 text-xs font-medium text-[var(--ros-text-muted)] hover:bg-[var(--ros-bg)] hover:text-[var(--ros-ink)]"
                }
              >
                {item.label}
              </Link>
            );
          })}
        </nav>

        {!legalCfg.isPublished ? (
          <div
            role="note"
            aria-label="Statut provisoire pré-commercialisation"
            className="mt-4 rounded-[var(--ros-radius-control)] border border-[var(--ros-brand-accent)]/40 bg-[#FFF8EB] px-4 py-3 text-xs leading-relaxed text-[#6E4500]"
          >
            <strong className="font-semibold">Document provisoire (pré-commercialisation) :</strong>{" "}
            Gabarit structuré en attente de validation juridique et fiscale définitive (EXT-02,
            EXT-03, EXT-04) avant ouverture commerciale. Aucun encaissement réel ni tarif public
            contractuel n&apos;est activé à ce stade.
          </div>
        ) : null}

        <main className="mt-6 rounded-[var(--ros-radius-card)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-6 shadow-xs sm:p-10">
          <p className="text-xs font-semibold tracking-wider text-[#9A5B00] uppercase">
            {eyebrow}
          </p>
          <h1 className="mt-2 text-2xl font-extrabold tracking-tight text-[var(--ros-ink)] sm:text-3xl">
            {title}
          </h1>
          <p className="mt-2 text-sm text-[var(--ros-text-muted)]">{subtitle}</p>
          <p className="mt-3 text-xs text-[var(--ros-text-muted)]">
            {legalCfg.isPublished ? `Dernière mise à jour : ${lastUpdated}` : `Dernière mise à jour du gabarit : ${lastUpdated}`}
          </p>

          <div className="mt-8 flex flex-col gap-7 text-sm leading-relaxed text-[var(--ros-ink)] [&_h2]:text-base [&_h2]:font-bold [&_h2]:text-[var(--ros-ink)] [&_p]:mt-2 [&_ul]:mt-2 [&_ul]:list-disc [&_ul]:space-y-1.5 [&_ul]:pl-5">
            {children}
          </div>
        </main>

        <footer className="mt-8 flex flex-wrap items-center justify-between gap-4 border-t border-[var(--ros-border)] pt-5 text-xs text-[var(--ros-text-muted)]">
          <span>
            © 2026 Restaurant OS{legalCfg.companyName ? ` — ${legalCfg.companyName}` : ""} ·
            Plateforme de réservation et gestion de salle.
          </span>
          <div className="flex flex-wrap items-center gap-4">
            <Link href="/" className="hover:text-[var(--ros-ink)]">
              Accueil
            </Link>
            <Link href="/mentions-legales" className="hover:text-[var(--ros-ink)]">
              Mentions légales
            </Link>
            <Link href="/cgu" className="hover:text-[var(--ros-ink)]">
              CGU
            </Link>
            <Link href="/confidentialite" className="hover:text-[var(--ros-ink)]">
              Confidentialité
            </Link>
            <Link href="/connexion" className="hover:text-[var(--ros-ink)]">
              Connexion
            </Link>
            <Link href="/inscription" className="hover:text-[var(--ros-ink)]">
              Créer un compte
            </Link>
          </div>
        </footer>
      </div>
    </div>
  );
}
