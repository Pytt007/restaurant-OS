"use client";

import type { ExportDownloadLinkDto, ExportJobsListDto } from "@ros/contracts";
import {
  ActionButton,
  ActionLink,
  AlertBanner,
  Card,
  EmptyState,
  FieldInput,
  NeutralBadge,
  PageHeader,
  StatusBadge,
  getActionButtonClassName,
} from "@ros/ui";
import Link from "next/link";
import { useState } from "react";

export interface ExportPortabilityPanelProps {
  listData: ExportJobsListDto | null;
  latestLink: ExportDownloadLinkDto | null;
  loading: boolean;
  submitting: boolean;
  error: string | null;
  feedback: string | null;
  onCreateExport: (params?: { label?: string; currentPassword?: string }) => void;
  onIssueDownloadLink: (jobId: string, currentPassword?: string) => void;
}

/**
 * Écran Export de portabilité V4.2 (maquette `19_export_portabilite.html`, DEC-081, DEC-088, DEC-089).
 * Composant pur sans `fetch()` direct, 100 % tokenisé ClickUp V0.4.
 */
export function ExportPortabilityPanel({
  listData,
  latestLink,
  loading,
  submitting,
  error,
  feedback,
  onCreateExport,
  onIssueDownloadLink,
}: ExportPortabilityPanelProps) {
  const [label, setLabel] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Paramètres / Données"
        title="Exporter vos données"
        description="Récupérez votre historique de manière sécurisée et sans enfermement logiciel."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <NeutralBadge>Disponible sur toutes les formules</NeutralBadge>
            <Link href="/app/import" className={getActionButtonClassName("secondary")}>
              Importer des données
            </Link>
          </div>
        }
      />

      <nav
        aria-label="Navigation portabilité"
        className="flex flex-wrap items-center gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-2"
      >
        <Link
          href="/app/import"
          className="rounded-[var(--ros-radius-icon)] px-3 py-1.5 text-xs font-medium text-[var(--ros-text-muted)] hover:text-[var(--ros-ink)]"
        >
          Importer
        </Link>
        <Link
          href="/app/export"
          aria-current="page"
          className="rounded-[var(--ros-radius-icon)] bg-[var(--ros-neutral-badge-bg)] px-3 py-1.5 text-xs font-semibold text-[var(--ros-neutral-badge-text)]"
        >
          Exporter les données
        </Link>
      </nav>

      <AlertBanner variant="success">
        Vos données restent portables même avec Starter ou un compte restreint. Cet export est
        strictement distinct des rapports analytiques avancés Pro et Premium.
      </AlertBanner>

      {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}
      {feedback ? <AlertBanner variant="success">{feedback}</AlertBanner> : null}

      <div className="grid gap-6 lg:grid-cols-[1.65fr_1fr]">
        {/* Carte principale : préparer l'archive */}
        <Card className="min-w-0">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-lg font-semibold text-[var(--ros-ink)]">
              Préparer votre archive
            </h2>
            <StatusBadge variant="success">Accès propriétaire</StatusBadge>
          </div>
          <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
            Restaurant sélectionné :{" "}
            <strong>{listData?.restaurant.name ?? "Établissement actif"}</strong>. Les autres
            établissements de votre organisation ne sont jamais inclus automatiquement.
          </p>

          <div className="mt-5 grid gap-4 sm:grid-cols-2">
            <div className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
              <h3 className="text-sm font-semibold text-[var(--ros-ink)]">Contenu exportable</h3>
              <ul className="mt-2.5 flex flex-col gap-1.5 text-xs text-[var(--ros-ink)]">
                <li>✓ Fichier clients (identifiants stables)</li>
                <li>✓ Réservations et statuts (historique + futur)</li>
                <li>✓ Tables, zones, dispositions 2D et éléments décoratifs</li>
                <li>✓ Horaires et services</li>
                <li>✓ Documents de facturation SaaS disponibles</li>
              </ul>
            </div>
            <div className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
              <h3 className="text-sm font-semibold text-[var(--ros-ink)]">
                Exclusions de sécurité
              </h3>
              <ul className="mt-2.5 flex flex-col gap-1.5 text-xs text-[var(--ros-text-muted)]">
                <li>✕ Mots de passe et sessions</li>
                <li>✕ Secrets API et TOTP</li>
                <li>✕ Liens privés de réservation</li>
                <li>✕ Données d&apos;autres restaurants</li>
                <li>✕ Cartes et moyens de paiement</li>
              </ul>
            </div>
          </div>

          <div className="mt-5 rounded-[var(--ros-radius-control)] border border-dashed border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
            <div className="flex flex-wrap items-center gap-3">
              <span className="inline-flex h-11 w-11 items-center justify-center rounded-[var(--ros-radius-icon)] bg-[var(--ros-neutral-badge-bg)] text-xs font-bold text-[var(--ros-neutral-badge-text)]">
                ZIP
              </span>
              <div className="min-w-0">
                <p className="text-sm font-semibold text-[var(--ros-ink)]">
                  Archive de portabilité
                </p>
                <p className="text-xs text-[var(--ros-text-muted)]">
                  Fichiers CSV UTF-8 neutralisés anti-formules + manifest.json · Relations et
                  identifiants conservés
                </p>
              </div>
            </div>
          </div>

          <div className="mt-4 grid gap-3 sm:grid-cols-2">
            <FieldInput
              id="l11-export-label"
              label="Libellé de l'archive (optionnel)"
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Ex. Sauvegarde mensuelle"
            />
            <FieldInput
              id="l11-export-password"
              type="password"
              label="Mot de passe propriétaire (optionnel)"
              value={currentPassword}
              onChange={(e) => setCurrentPassword(e.target.value)}
              placeholder="Réauthentification renforcée"
            />
          </div>

          <div className="mt-4 flex flex-wrap gap-2">
            <ActionButton
              disabled={submitting}
              onClick={() => onCreateExport({ label, currentPassword })}
            >
              {submitting ? "Préparation de l'archive..." : "Préparer un export sécurisé"}
            </ActionButton>
          </div>

          {latestLink ? (
            <div className="mt-5 rounded-[var(--ros-radius-control)] border border-[var(--ros-success-border)] bg-[var(--ros-success-bg)] p-4">
              <p className="text-xs font-semibold text-[var(--ros-success)]">
                Lien éphémère prêt (valable {latestLink.ttlMinutes} minutes)
              </p>
              <p className="mt-1 break-all text-xs text-[var(--ros-ink)]">
                SHA-256 : <code>{latestLink.fileSha256}</code> ({latestLink.byteSize} octets)
              </p>
              <div className="mt-3">
                <ActionLink href={latestLink.downloadUrl} download>
                  Télécharger l&apos;archive ZIP
                </ActionLink>
              </div>
            </div>
          ) : null}
        </Card>

        {/* Colonne latérale : durée de disponibilité & historique (maquette 19) */}
        <aside className="flex min-w-0 flex-col gap-4">
          <Card>
            <p className="text-xs font-semibold tracking-wider text-[var(--ros-text-muted)] uppercase">
              Durée de disponibilité
            </p>
            <h2 className="mt-1 text-base font-semibold text-[var(--ros-ink)]">
              Téléchargement sécurisé
            </h2>
            <dl className="mt-4 divide-y divide-[var(--ros-border)] text-xs">
              <div className="flex justify-between py-2">
                <dt className="text-[var(--ros-text-muted)]">Validité du lien</dt>
                <dd className="font-semibold text-[var(--ros-ink)]">15 minutes</dd>
              </div>
              <div className="flex justify-between py-2">
                <dt className="text-[var(--ros-text-muted)]">Purge de l&apos;archive</dt>
                <dd className="font-semibold text-[var(--ros-ink)]">24 heures</dd>
              </div>
              <div className="flex justify-between py-2">
                <dt className="text-[var(--ros-text-muted)]">Format</dt>
                <dd className="font-semibold text-[var(--ros-ink)]">ZIP · CSV + JSON</dd>
              </div>
            </dl>
          </Card>

          <Card>
            <p className="text-xs font-semibold tracking-wider text-[var(--ros-text-muted)] uppercase">
              Historique des archives
            </p>
            {loading && !listData ? (
              <p className="mt-3 text-xs text-[var(--ros-text-muted)]">Chargement...</p>
            ) : !listData || listData.jobs.length === 0 ? (
              <div className="mt-3">
                <EmptyState
                  title="Aucune archive générée"
                  description="Lancez un export sécurisé pour obtenir votre archive ZIP."
                />
              </div>
            ) : (
              <ul className="mt-3 flex flex-col gap-3">
                {listData.jobs.map((job) => (
                  <li
                    key={job.id}
                    className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3 text-xs"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <span className="font-semibold text-[var(--ros-ink)]">
                        {job.sourceLabel}
                      </span>
                      <StatusBadge variant={job.isExpiredOrPurged ? "danger" : "success"}>
                        {job.isExpiredOrPurged ? "Expiré / Purgé" : "Prêt"}
                      </StatusBadge>
                    </div>
                    <p className="mt-1 text-[var(--ros-text-muted)]">
                      {job.byteSize ?? 0} octets · {job.downloadCount} téléchargement(s)
                    </p>
                    {!job.isExpiredOrPurged ? (
                      <div className="mt-2">
                        <ActionButton
                          variant="secondary"
                          disabled={submitting}
                          onClick={() => onIssueDownloadLink(job.id, currentPassword)}
                          className="min-h-[32px] px-3 py-1 text-xs"
                        >
                          Générer lien (15 min)
                        </ActionButton>
                      </div>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </aside>
      </div>
    </div>
  );
}
