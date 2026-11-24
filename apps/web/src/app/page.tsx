import { Card, NeutralBadge, ROS_TOKENS_V04, StatusBadge } from "@ros/ui";
import Link from "next/link";

/**
 * Page d'accueil technique L01 (Design System ClickUp V0.4 figé).
 * Tarifs strictement masqués (DEC-076). Aucune fonctionnalité hors périmètre L01.
 */
export default function HomePage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8">
      <header className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <NeutralBadge>Lot 1 (L01)</NeutralBadge>
            <NeutralBadge>Design System V0.4</NeutralBadge>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--ros-ink)]">
            Restaurant OS
          </h1>
          <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
            Fondations d&apos;authentification Better Auth (TOTP &amp; codes de secours),
            organisations, restaurants et isolation multi-tenant PostgreSQL RLS.
          </p>
        </div>

        <nav className="flex flex-wrap gap-2" aria-label="Accès rapide">
          <Link
            href="/connexion"
            className="inline-flex min-h-[40px] items-center justify-center rounded-[11px] bg-[var(--ros-brand-primary)] px-4 py-2 text-sm font-medium text-white transition-colors duration-150 hover:bg-[var(--ros-brand-primary-hover)]"
          >
            Connexion
          </Link>
          <Link
            href="/inscription"
            className="inline-flex min-h-[40px] items-center justify-center rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-4 py-2 text-sm font-medium text-[var(--ros-ink)] transition-colors duration-150 hover:bg-[var(--ros-bg)]"
          >
            Créer un compte
          </Link>
          <Link
            href="/app"
            className="inline-flex min-h-[40px] items-center justify-center rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-4 py-2 text-sm font-medium text-[var(--ros-ink)] transition-colors duration-150 hover:bg-[var(--ros-bg)]"
          >
            Espace restaurant
          </Link>
        </nav>
      </header>

      <section className="grid grid-cols-1 gap-4 md:grid-cols-3" aria-label="État du périmètre L01">
        <Card>
          <p className="text-xs font-medium text-[var(--ros-text-muted)]">Identité &amp; 2FA</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <StatusBadge variant="success">Better Auth + TOTP</StatusBadge>
            <NeutralBadge>10 codes de secours</NeutralBadge>
          </div>
          <p className="mt-3 text-xs text-[var(--ros-text-muted)]">
            Sessions sécurisées, vérification RFC 6238 et protection anti-rejeu des codes de secours.
          </p>
        </Card>

        <Card>
          <p className="text-xs font-medium text-[var(--ros-text-muted)]">Multi-tenant &amp; RLS</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <StatusBadge variant="success">FORCE RLS actif</StatusBadge>
            <NeutralBadge>ros_app</NeutralBadge>
          </div>
          <p className="mt-3 text-xs text-[var(--ros-text-muted)]">
            Isolation stricte par restaurant (`SET LOCAL app.tenant_id`) sous rôle non-superuser.
          </p>
        </Card>

        <Card>
          <p className="text-xs font-medium text-[var(--ros-text-muted)]">Garde-fous V4.2</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <StatusBadge variant="pending">Tarifs masqués ({ROS_TOKENS_V04.status.pending})</StatusBadge>
            <NeutralBadge>Africa/Abidjan</NeutralBadge>
          </div>
          <p className="mt-3 text-xs text-[var(--ros-text-muted)]">
            Aucun tarif non validé publié (DEC-076). Aucun essai Pro lancé avant activation
            (DEC-013).
          </p>
        </Card>
      </section>
    </main>
  );
}
