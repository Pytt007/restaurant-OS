import { ActionButton, Card, NeutralBadge, ROS_TOKENS_V04, StatusBadge } from "@ros/ui";

/**
 * Page technique de contrôle du socle Lot 0 (Design System ClickUp V0.4 figé).
 * Aucune fonctionnalité métier, aucun tarif public, aucune donnée client réelle.
 */
export default function Lot0FoundationPage() {
  return (
    <main className="mx-auto flex min-h-screen max-w-5xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <div className="mb-2 flex flex-wrap items-center gap-2">
            <NeutralBadge>Socle Lot 0</NeutralBadge>
            <NeutralBadge>Design System V0.4 figé</NeutralBadge>
          </div>
          <h1 className="text-2xl font-semibold tracking-tight text-[var(--ros-ink)]">
            Restaurant OS — Socle Technique
          </h1>
          <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
            Environnement technique local préparé selon Restaurant OS V4.2 (DEC-001 à DEC-090) et UI
            V0.4. Aucune fonctionnalité métier ni tarif commercial activés dans cette phase.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <ActionButton variant="primary" disabled>
            Action primaire (#6647F0)
          </ActionButton>
          <ActionButton variant="secondary" disabled>
            Action secondaire
          </ActionButton>
        </div>
      </header>

      <section className="grid grid-cols-1 gap-4 md:grid-cols-3" aria-label="Contrôles de socle">
        <Card>
          <p className="text-xs font-medium text-[var(--ros-text-muted)]">Statuts métier V0.4</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <StatusBadge variant="success">Confirmé ({ROS_TOKENS_V04.status.success})</StatusBadge>
            <StatusBadge variant="pending">En attente ({ROS_TOKENS_V04.status.pending})</StatusBadge>
            <StatusBadge variant="danger">Erreur ({ROS_TOKENS_V04.status.danger})</StatusBadge>
          </div>
        </Card>

        <Card>
          <p className="text-xs font-medium text-[var(--ros-text-muted)]">Offres (hors tarifs)</p>
          <div className="mt-3 flex flex-wrap gap-2">
            <NeutralBadge>Starter</NeutralBadge>
            <NeutralBadge>Pro</NeutralBadge>
            <NeutralBadge>Premium</NeutralBadge>
          </div>
          <p className="mt-3 text-xs text-[var(--ros-text-muted)]">
            Tarifs publics masqués (DEC-076). Lancement simultané des 3 formules (DEC-010).
          </p>
        </Card>

        <Card>
          <p className="text-xs font-medium text-[var(--ros-text-muted)]">Frontière & PWA</p>
          <p className="mt-2 text-sm text-[var(--ros-ink)]">
            Responsive 360–1440 px, PWA installable sans cache API/liens privés.
          </p>
          <p className="mt-2 text-xs text-[var(--ros-text-muted)]">
            Endpoint technique : <code>/api/v1/health</code>
          </p>
        </Card>
      </section>
    </main>
  );
}
