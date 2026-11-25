import { Card, NeutralBadge, StatusBadge } from "@ros/ui";
import Link from "next/link";

/**
 * Site commercial Restaurant OS (Lot 5 — Maquette 09_site_commercial.html, Design System ClickUp V0.4).
 *
 * Garde-fous impératifs V4.2 :
 * - DEC-076 : aucun tarif hypothétique publié (aucun montant FCFA affiché).
 * - DEC-075 : aucune promesse hors V1 (pas de caisse, pas d'inventaire, pas d'acompte client).
 * - DEC-013 : aucun démarrage d'essai Pro avant configuration et activation du restaurant.
 * - DEC-009 & DEC-081 : matrice exacte Starter / Pro / Premium + portabilité universelle.
 */
export default function CommercialHomePage() {
  return (
    <div className="min-h-screen bg-[var(--ros-bg)] text-[var(--ros-ink)]">
      {/* Barre de navigation commerciale */}
      <header className="border-b border-[var(--ros-border)] bg-[var(--ros-surface)]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-4 sm:px-6">
          <Link
            href="/"
            className="inline-flex items-center gap-2 text-lg font-semibold tracking-tight text-[var(--ros-ink)]"
          >
            <span
              aria-hidden="true"
              className="inline-block h-3 w-3 rounded-full bg-[var(--ros-brand-primary)]"
            />
            Restaurant OS
          </Link>

          <nav
            aria-label="Navigation principale"
            className="hidden items-center gap-6 text-sm text-[var(--ros-text-muted)] md:flex"
          >
            <a href="#fonctionnalites" className="hover:text-[var(--ros-ink)]">
              Fonctionnalités
            </a>
            <a href="#formules" className="hover:text-[var(--ros-ink)]">
              Formules
            </a>
            <a href="#fonctionnement" className="hover:text-[var(--ros-ink)]">
              Comment ça marche
            </a>
            <Link href="/connexion" className="hover:text-[var(--ros-ink)]">
              Connexion
            </Link>
          </nav>

          <div className="flex flex-wrap items-center gap-2">
            <Link
              href="/connexion"
              className="inline-flex min-h-[40px] items-center justify-center rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3.5 py-2 text-xs font-medium text-[var(--ros-ink)] transition-colors duration-150 hover:bg-[var(--ros-bg)] sm:text-sm"
            >
              Connexion
            </Link>
            <Link
              href="/inscription"
              className="inline-flex min-h-[40px] items-center justify-center rounded-[11px] bg-[var(--ros-brand-primary)] px-4 py-2 text-xs font-medium text-white transition-colors duration-150 hover:bg-[var(--ros-brand-primary-hover)] sm:text-sm"
            >
              Créer un compte
            </Link>
          </div>
        </div>
      </header>

      <main className="mx-auto flex max-w-6xl flex-col gap-12 px-4 py-8 sm:px-6 sm:py-12">
        {/* Hero commercial (Maquette 09) */}
        <section
          aria-label="Présentation de Restaurant OS"
          className="grid grid-cols-1 gap-8 lg:grid-cols-[1.08fr_0.92fr] lg:items-center"
        >
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <NeutralBadge>Gestion des réservations &amp; de la salle</NeutralBadge>
              <NeutralBadge>Sans compte client requis</NeutralBadge>
            </div>

            <h1 className="mt-4 text-3xl leading-tight font-semibold tracking-tight text-[var(--ros-ink)] sm:text-5xl">
              Chaque service.{" "}
              <span className="text-[var(--ros-brand-primary)]">Parfaitement orchestré.</span>
            </h1>

            <p className="mt-4 max-w-xl text-sm leading-relaxed text-[var(--ros-text-muted)] sm:text-base">
              Réservations sans double attribution, capacité réelle de salle, équipes organisées et
              portabilité de vos données réunis dans un seul espace SaaS conçu pour les restaurants.
            </p>

            <div className="mt-6 flex flex-wrap items-center gap-3">
              <Link
                href="/inscription"
                className="inline-flex min-h-[44px] items-center justify-center rounded-[11px] bg-[var(--ros-brand-primary)] px-5 py-2.5 text-sm font-medium text-white transition-colors duration-150 hover:bg-[var(--ros-brand-primary-hover)]"
              >
                Configurer mon restaurant →
              </Link>
              <a
                href="#fonctionnalites"
                className="inline-flex min-h-[44px] items-center justify-center rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-5 py-2.5 text-sm font-medium text-[var(--ros-ink)] transition-colors duration-150 hover:bg-[var(--ros-bg)]"
              >
                Voir les fonctionnalités
              </a>
            </div>

            <ul className="mt-6 flex flex-wrap gap-x-5 gap-y-2 text-xs text-[var(--ros-text-muted)]">
              <li className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full bg-[var(--ros-brand-blue)]"
                />
                Zéro double réservation transactionnelle
              </li>
              <li className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full bg-[var(--ros-brand-orange)]"
                />
                Essai Pro 14 jours après activation, sans carte
              </li>
              <li className="inline-flex items-center gap-1.5">
                <span
                  aria-hidden="true"
                  className="h-2 w-2 rounded-full bg-[var(--ros-brand-magenta)]"
                />
                Sécurité 2FA TOTP &amp; isolation stricte
              </li>
            </ul>
          </div>

          {/* Aperçu illustratif (clairement marqué, zéro fausse donnée temps réel) */}
          <div className="rounded-[17px] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-5 shadow-[var(--ros-shadow-card)] sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-[var(--ros-border)] pb-3">
              <div>
                <p className="text-sm font-semibold text-[var(--ros-ink)]">Service du soir</p>
                <p className="text-xs text-[var(--ros-text-muted)]">
                  Aperçu illustratif d&apos;interface
                </p>
              </div>
              <StatusBadge variant="success">Disponibilités contrôlées</StatusBadge>
            </div>

            <div className="mt-4 grid grid-cols-3 gap-3">
              <div className="rounded-[12px] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3">
                <p className="text-[11px] text-[var(--ros-text-muted)]">Pas créneau</p>
                <p className="mt-1 text-lg font-semibold text-[var(--ros-ink)]">15 min</p>
              </div>
              <div className="rounded-[12px] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3">
                <p className="text-[11px] text-[var(--ros-text-muted)]">Horizon</p>
                <p className="mt-1 text-lg font-semibold text-[var(--ros-ink)]">90 jours</p>
              </div>
              <div className="rounded-[12px] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3">
                <p className="text-[11px] text-[var(--ros-text-muted)]">Préavis</p>
                <p className="mt-1 text-lg font-semibold text-[var(--ros-ink)]">30 min</p>
              </div>
            </div>

            <div className="mt-4 rounded-[12px] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
              <p className="text-xs font-semibold text-[var(--ros-ink)]">
                États distincts des réservations
              </p>
              <div className="mt-3 divide-y divide-[var(--ros-border)] text-xs">
                <div className="flex items-center justify-between gap-2 py-2">
                  <span className="text-[var(--ros-ink)]">19:00 · Confirmation automatique</span>
                  <StatusBadge variant="success">Confirmée</StatusBadge>
                </div>
                <div className="flex items-center justify-between gap-2 py-2">
                  <span className="text-[var(--ros-ink)]">19:15 · Validation restaurant</span>
                  <StatusBadge variant="pending">En attente</StatusBadge>
                </div>
                <div className="flex items-center justify-between gap-2 py-2">
                  <span className="text-[var(--ros-ink)]">19:30 · Table complète</span>
                  <StatusBadge variant="danger">Complet</StatusBadge>
                </div>
              </div>
            </div>
          </div>
        </section>

        {/* 3 piliers fonctionnels (Maquette 09 — périmètre V4.2 strict) */}
        <section id="fonctionnalites" aria-labelledby="heading-features" className="scroll-mt-6">
          <div className="mb-5">
            <h2 id="heading-features" className="text-xl font-semibold text-[var(--ros-ink)]">
              Conçu pour la fiabilité opérationnelle en salle
            </h2>
            <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
              Chaque réservation vérifie en temps réel vos horaires, vos capacités de tables et vos
              combinaisons autorisées.
            </p>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <Card>
              <div className="inline-flex h-9 w-9 items-center justify-center rounded-[10px] bg-[var(--ros-neutral-badge-bg)] text-sm font-semibold text-[var(--ros-brand-primary)]">
                01
              </div>
              <h3 className="mt-3 text-base font-semibold text-[var(--ros-ink)]">
                Vos réservations, en ordre
              </h3>
              <p className="mt-1.5 text-sm leading-relaxed text-[var(--ros-text-muted)]">
                Attribution transactionnelle sans double réservation, modes automatique ou validation
                manuelle (TTL 15 à 120 min), et gestion client par lien privé sécurisé sans compte.
              </p>
            </Card>

            <Card>
              <div className="inline-flex h-9 w-9 items-center justify-center rounded-[10px] bg-[var(--ros-neutral-badge-bg)] text-sm font-semibold text-[var(--ros-brand-blue)]">
                02
              </div>
              <h3 className="mt-3 text-base font-semibold text-[var(--ros-ink)]">
                La salle, sous contrôle
              </h3>
              <p className="mt-1.5 text-sm leading-relaxed text-[var(--ros-text-muted)]">
                Horaires multi-services y compris passage minuit, exceptions, zones, combinaisons
                explicites de tables, blocs d&apos;occupation et plan 2D sur Pro et Premium.
              </p>
            </Card>

            <Card>
              <div className="inline-flex h-9 w-9 items-center justify-center rounded-[10px] bg-[var(--ros-neutral-badge-bg)] text-sm font-semibold text-[var(--ros-brand-orange)]">
                03
              </div>
              <h3 className="mt-3 text-base font-semibold text-[var(--ros-ink)]">
                L&apos;équipe, alignée et protégée
              </h3>
              <p className="mt-1.5 text-sm leading-relaxed text-[var(--ros-text-muted)]">
                Rôles standards et rôles personnalisés Premium avec droits protégés non délégables,
                authentification 2FA TOTP, transfert de propriété contrôlé et portabilité complète.
              </p>
            </Card>
          </div>
        </section>

        {/* Comparatif des 3 offres (PRD §3 — tarifs strictement masqués DEC-076) */}
        <section id="formules" aria-labelledby="heading-plans" className="scroll-mt-6">
          <div className="mb-5 flex flex-wrap items-end justify-between gap-3">
            <div>
              <h2 id="heading-plans" className="text-xl font-semibold text-[var(--ros-ink)]">
                Trois formules adaptées à votre établissement
              </h2>
              <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
                Les trois offres incluent la réservation publique sans compte client et la
                portabilité complète de vos données (import/export propriétaire).
              </p>
            </div>
            <StatusBadge variant="pending">Tarifs en cours de validation (non publiés)</StatusBadge>
          </div>

          <div className="grid grid-cols-1 gap-4 lg:grid-cols-3">
            {/* Starter */}
            <Card>
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-lg font-semibold text-[var(--ros-ink)]">Starter</h3>
                <NeutralBadge>Essentiel</NeutralBadge>
              </div>
              <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                Pour démarrer la réservation en ligne simplement.
              </p>
              <ul className="mt-4 space-y-2 text-sm text-[var(--ros-ink)]">
                <li>• 100 réservations par cycle mensuel individuel</li>
                <li>• 1 siège (propriétaire)</li>
                <li>• 1 zone et gestion des tables en liste</li>
                <li>
                  • Page publique de réservation{" "}
                  <code className="font-mono text-xs">/r/votre-slug</code>
                </li>
                <li>• Sans widget intégrable</li>
                <li>• CRM, statistiques et exports essentiels</li>
                <li>• Import guidé et export ZIP de portabilité propriétaire</li>
              </ul>
            </Card>

            {/* Pro */}
            <Card>
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-lg font-semibold text-[var(--ros-ink)]">Pro</h3>
                <StatusBadge variant="success">Essai 14 j après activation</StatusBadge>
              </div>
              <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                Pour les salles actives avec équipe et site web propre.
              </p>
              <ul className="mt-4 space-y-2 text-sm text-[var(--ros-ink)]">
                <li>• Réservations sans plafond commercial fixe</li>
                <li>• Jusqu&apos;à 5 sièges (propriétaire, actifs et invitations)</li>
                <li>• Multi-zones, liste et plan de salle 2D</li>
                <li>• Page publique + widget intégrable sécurisé (CSP/CORS)</li>
                <li>• Rôles standards (propriétaire, manager, réceptionniste)</li>
                <li>• CRM, statistiques et exports avancés</li>
                <li>• Import guidé et export ZIP de portabilité propriétaire</li>
              </ul>
            </Card>

            {/* Premium */}
            <Card>
              <div className="flex items-center justify-between gap-2">
                <h3 className="text-lg font-semibold text-[var(--ros-ink)]">Premium</h3>
                <NeutralBadge>Contrôle avancé</NeutralBadge>
              </div>
              <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                Pour les établissements exigeant gouvernance et supervision fine.
              </p>
              <ul className="mt-4 space-y-2 text-sm text-[var(--ros-ink)]">
                <li>• Réservations et sièges sans plafond commercial fixe</li>
                <li>• Multi-zones, plan de salle 2D et widget intégrable</li>
                <li>• Permissions personnalisables (droits protégés exclus)</li>
                <li>• Rapports sauvegardés privés par défaut et partagés</li>
                <li>• Tableau d&apos;activité et journal d&apos;audit consultable</li>
                <li>• Export CSV des rapports autorisés</li>
                <li>• Import guidé et export ZIP de portabilité propriétaire</li>
              </ul>
            </Card>
          </div>
        </section>

        {/* Comment ça marche + cadre transparent V4.2 */}
        <section id="fonctionnement" aria-labelledby="heading-how" className="scroll-mt-6">
          <Card>
            <h2 id="heading-how" className="text-lg font-semibold text-[var(--ros-ink)]">
              Un démarrage transparent, sans surprise
            </h2>
            <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
              <div>
                <p className="text-xs font-semibold text-[var(--ros-brand-primary)]">
                  1. Configurez votre salle
                </p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--ros-text-muted)]">
                  Définissez vos horaires, services, zones et tables. L&apos;essai Pro de 14 jours
                  ne démarre qu&apos;après l&apos;activation explicite de votre établissement, sans
                  carte bancaire.
                </p>
              </div>
              <div>
                <p className="text-xs font-semibold text-[var(--ros-brand-primary)]">
                  2. Publiez votre lien ou widget
                </p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--ros-text-muted)]">
                  Partagez votre page <code className="font-mono">/r/votre-restaurant</code> ou
                  intégrez le widget sécurisé (Pro et Premium). Vos clients réservent sans créer de
                  compte.
                </p>
              </div>
              <div>
                <p className="text-xs font-semibold text-[var(--ros-brand-primary)]">
                  3. Périmètre clair dès la V1
                </p>
                <p className="mt-1 text-xs leading-relaxed text-[var(--ros-text-muted)]">
                  Restaurant OS est dédié aux réservations et à l&apos;exploitation de salle : ni
                  logiciel de caisse, ni gestion de stocks, ni encaissement d&apos;acomptes clients.
                </p>
              </div>
            </div>
          </Card>
        </section>
      </main>

      <footer className="border-t border-[var(--ros-border)] bg-[var(--ros-surface)]">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-3 px-4 py-5 text-xs text-[var(--ros-text-muted)] sm:px-6">
          <span>Restaurant OS — Plateforme de réservation et gestion de salle</span>
          <div className="flex flex-wrap items-center gap-4">
            <Link href="/connexion" className="hover:text-[var(--ros-ink)]">
              Connexion
            </Link>
            <Link href="/inscription" className="hover:text-[var(--ros-ink)]">
              Créer un compte
            </Link>
            <Link href="/app" className="hover:text-[var(--ros-ink)]">
              Espace restaurant
            </Link>
          </div>
        </div>
      </footer>
    </div>
  );
}
