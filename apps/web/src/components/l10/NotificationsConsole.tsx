"use client";

import type {
  NotificationOutboxStateDto,
  NotificationsOverviewData,
  ProcessNotificationsBody,
  ReminderIntentStateDto,
} from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  DataTable,
  EmptyState,
  FieldSelect,
  NeutralBadge,
  PageHeader,
  SegmentedTabs,
  StatCard,
  StatusBadge,
} from "@ros/ui";
import { useState } from "react";

export interface NotificationsConsoleProps {
  data: NotificationsOverviewData;
  stateFilter: "all" | NotificationOutboxStateDto;
  loading: boolean;
  processing: boolean;
  error: string | null;
  feedback: string | null;
  onStateFilterChange: (next: "all" | NotificationOutboxStateDto) => void;
  onRefresh: () => void;
  onProcessOutbox: (options?: Partial<ProcessNotificationsBody>) => void;
}

type ConsoleTab = "reminders" | "outbox" | "incidents";

const EVENT_TYPE_LABELS: Record<string, string> = {
  reservation_pending: "Demande en attente",
  reservation_confirmed: "Confirmation réservation",
  reservation_rejected: "Refus réservation",
  reservation_expired: "Expiration demande",
  reservation_canceled: "Annulation réservation",
  reservation_modified: "Modification réservation",
  reservation_reminder: "Rappel unique",
  member_invitation: "Invitation collaborateur",
  ownership_transfer_requested: "Transfert demandé",
  ownership_transfer_accepted: "Transfert finalisé",
  ownership_transfer_revoked: "Transfert révoqué",
  ownership_transfer_expired: "Transfert expiré",
  subscription_trial_ending: "Fin d'essai proche",
  subscription_grace_started: "Grâce 72h activée",
  subscription_restricted: "Abonnement restreint",
  subscription_renewed: "Renouvellement confirmé",
  waitlist_joined: "Inscription liste d'attente",
  waitlist_notified: "Table libérée (liste d'attente)",
  google_review_request: "Demande d'avis Google",
  deposit_paid: "Reçu d'acompte Mobile Money",
};

function formatDateTime(iso: string, timeZone: string): string {
  try {
    return new Intl.DateTimeFormat("fr-FR", {
      timeZone,
      day: "2-digit",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso;
  }
}

function renderReminderBadge(state: ReminderIntentStateDto) {
  switch (state) {
    case "sent":
      return <StatusBadge variant="success">Accepté</StatusBadge>;
    case "uncertain_reconcile":
      return <StatusBadge variant="pending">Incertain</StatusBadge>;
    case "failed_exhausted":
      return <StatusBadge variant="danger">Échec (3/3)</StatusBadge>;
    case "canceled":
      return <NeutralBadge>Annulé</NeutralBadge>;
    case "skipped_past_service":
      return <NeutralBadge>Stoppé (service)</NeutralBadge>;
    case "scheduled":
    default:
      return <NeutralBadge>Programmé</NeutralBadge>;
  }
}

function renderOutboxBadge(state: NotificationOutboxStateDto) {
  switch (state) {
    case "delivered":
      return <StatusBadge variant="success">Accepté</StatusBadge>;
    case "retry_scheduled":
      return <StatusBadge variant="pending">Retry planifié</StatusBadge>;
    case "uncertain_reconcile":
      return <StatusBadge variant="pending">À rapprocher</StatusBadge>;
    case "failed_exhausted":
      return <StatusBadge variant="danger">Échec épuisé</StatusBadge>;
    case "dead_letter":
      return <StatusBadge variant="danger">Dead-letter</StatusBadge>;
    case "canceled":
      return <NeutralBadge>Annulé</NeutralBadge>;
    case "leased":
      return <NeutralBadge>Verrouillé</NeutralBadge>;
    case "pending":
    default:
      return <NeutralBadge>Programmé</NeutralBadge>;
  }
}

/**
 * Composant pur de présentation Lot 10 — conforme à `15_notifications_rappels.html`
 * et aux tokens ClickUp V0.4 (`@ros/ui`, zéro hex/px en dur, zéro `fetch()`).
 */
export function NotificationsConsole({
  data,
  stateFilter,
  loading,
  processing,
  error,
  feedback,
  onStateFilterChange,
  onRefresh,
  onProcessOutbox,
}: NotificationsConsoleProps) {
  const [activeTab, setActiveTab] = useState<ConsoleTab>("reminders");
  const [showChannelsPanel, setShowChannelsPanel] = useState(false);

  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="Communications & fiabilité"
        title="Notifications & rappels"
        description="Visualisez les communications programmées et les incidents d’envoi."
        actions={
          <>
            <ActionButton
              variant="secondary"
              onClick={() => setShowChannelsPanel((prev) => !prev)}
            >
              Paramètres des canaux
            </ActionButton>
            <ActionButton variant="secondary" onClick={onRefresh} disabled={loading || processing}>
              {loading ? "Actualisation..." : "Actualiser"}
            </ActionButton>
            {data.permissions.canProcessOutbox && data.simulatorAllowed ? (
              <ActionButton
                variant="primary"
                onClick={() => onProcessOutbox({ mode: "all" })}
                disabled={processing}
              >
                {processing ? "Traitement..." : "Traiter l’outbox locale"}
              </ActionButton>
            ) : null}
          </>
        }
      />

      {error ? (
        <AlertBanner variant="danger" title="Erreur de traitement">
          {error}
        </AlertBanner>
      ) : null}

      {feedback ? (
        <AlertBanner variant="success" title="Mise à jour">
          {feedback}
        </AlertBanner>
      ) : null}

      {/* KPIs alignés sur 15_notifications_rappels.html */}
      <section aria-label="Indicateurs notifications et rappels" className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="Rappels programmés"
          value={data.stats.scheduledReminders}
          detail="Intention logique unique par réservation (T-24h sinon T-2h)"
        />
        <StatCard
          label="Confirmés par fournisseur"
          value={data.stats.deliveredCount}
          badge={<StatusBadge variant="success">Acceptés</StatusBadge>}
          detail={`${data.stats.retryScheduledCount} retry(s) en attente`}
        />
        <StatCard
          label="Résultats incertains"
          value={data.stats.uncertainCount}
          badge={
            data.stats.uncertainCount > 0 ? (
              <StatusBadge variant="pending">À rapprocher</StatusBadge>
            ) : (
              <NeutralBadge>Aucun blocage</NeutralBadge>
            )
          }
          detail={`${data.stats.incidentsCount} incident(s) technique(s) au total`}
        />
      </section>

      {showChannelsPanel ? (
        <Card>
          <div className="flex flex-col gap-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                Paramètres des canaux
              </h2>
              {data.channels.email.providerMode === "brevo" ? (
                <StatusBadge variant="success">Brevo actif</StatusBadge>
              ) : data.channels.email.providerMode === "local_email_simulator" ? (
                <NeutralBadge>Mode local déterministe</NeutralBadge>
              ) : (
                <NeutralBadge>E-mail inactif</NeutralBadge>
              )}
            </div>
            <div className="grid gap-3 sm:grid-cols-2">
              <div className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-[var(--ros-ink)]">E-mail (canal primaire)</p>
                  <StatusBadge variant="success">Actif</StatusBadge>
                </div>
                <p className="mt-2 text-xs text-[var(--ros-text-muted)]">
                  {data.channels.email.label}
                </p>
              </div>
              <div className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-sm font-semibold text-[var(--ros-ink)]">WhatsApp</p>
                  <NeutralBadge>Désactivé par défaut</NeutralBadge>
                </div>
                <p className="mt-2 text-xs text-[var(--ros-text-muted)]">
                  {data.channels.whatsapp.reason}
                </p>
              </div>
            </div>
          </div>
        </Card>
      ) : null}

      <div className="flex flex-wrap items-center justify-between gap-3">
        <SegmentedTabs<ConsoleTab>
          ariaLabel="Vues de suivi des notifications"
          value={activeTab}
          onChange={setActiveTab}
          options={[
            { value: "reminders", label: `Suivi des rappels (${data.reminders.length})` },
            { value: "outbox", label: `Outbox (${data.outbox.length})` },
            { value: "incidents", label: `Incidents (${data.incidents.length})` },
          ]}
        />

        {activeTab === "outbox" ? (
          <div className="w-full sm:w-56">
            <FieldSelect
              id="l10-outbox-state-filter"
              label="Filtrer par état"
              labelSize="xs"
              value={stateFilter}
              onChange={(e) =>
                onStateFilterChange(e.target.value as "all" | NotificationOutboxStateDto)
              }
            >
              <option value="all">Tous les états</option>
              <option value="pending">Programmé</option>
              <option value="retry_scheduled">Retry planifié</option>
              <option value="delivered">Accepté</option>
              <option value="uncertain_reconcile">Incertain à rapprocher</option>
              <option value="failed_exhausted">Échec épuisé (3/3)</option>
              <option value="dead_letter">Dead-letter</option>
              <option value="canceled">Annulé</option>
            </FieldSelect>
          </div>
        ) : null}
      </div>

      {/* Onglet 1 : Suivi des rappels (maquette 15_notifications_rappels.html) */}
      {activeTab === "reminders" ? (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">Suivi des rappels</h2>
            <NeutralBadge>Fuseau : {data.timezone}</NeutralBadge>
          </div>

          {data.reminders.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                title="Aucun rappel programmé"
                description="Un rappel logique unique est créé automatiquement à T-24h (ou T-2h si la réservation est entre 2h et 24h) dès confirmation avec adresse e-mail."
              />
            </div>
          ) : (
            <DataTable ariaLabel="Tableau de suivi des rappels uniques">
              <thead>
                <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                  <th className="px-3 py-2.5">Réservation</th>
                  <th className="px-3 py-2.5">Programmation</th>
                  <th className="px-3 py-2.5">Canal</th>
                  <th className="px-3 py-2.5">Tentatives</th>
                  <th className="px-3 py-2.5">État</th>
                </tr>
              </thead>
              <tbody>
                {data.reminders.map((rem) => (
                  <tr
                    key={rem.id}
                    className="border-b border-[var(--ros-border)] last:border-b-0"
                  >
                    <td className="px-3 py-3">
                      <p className="font-semibold text-[var(--ros-ink)]">
                        {rem.reservationReference}
                      </p>
                      <p className="text-xs text-[var(--ros-text-muted)]">
                        {rem.customerName} · {rem.reminderKind === "t_minus_24h" ? "T-24h" : "T-2h"}
                      </p>
                    </td>
                    <td className="px-3 py-3 text-[var(--ros-ink)]">
                      {formatDateTime(rem.dueAt, data.timezone)}
                    </td>
                    <td className="px-3 py-3 text-[var(--ros-ink)]">
                      {rem.providerChannel === "email" ? "E-mail" : "WhatsApp"}
                    </td>
                    <td className="px-3 py-3 font-medium text-[var(--ros-ink)]">
                      {rem.attempts}/{rem.maxAttempts}
                    </td>
                    <td className="px-3 py-3">{renderReminderBadge(rem.state)}</td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}

          <div className="mt-5">
            <AlertBanner variant="pending">
              Un statut incertain est rapproché avant nouvel envoi ; au plus 3 tentatives du même
              rappel, jusqu’au début de la réservation.
            </AlertBanner>
          </div>
        </Card>
      ) : null}

      {/* Onglet 2 : Outbox transactionnelle */}
      {activeTab === "outbox" ? (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Outbox transactionnelle
            </h2>
            <NeutralBadge>Zéro secret brut en journal</NeutralBadge>
          </div>

          {data.outbox.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                title="Aucune tâche outbox sur ce filtre"
                description="Les événements métier (confirmation, annulation, rappel) sont enregistrés de manière idempotente dans la même transaction que l'opération."
              />
            </div>
          ) : (
            <DataTable ariaLabel="Tableau de l'outbox transactionnelle" minWidthClass="min-w-[680px]">
              <thead>
                <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                  <th className="px-3 py-2.5">Événement</th>
                  <th className="px-3 py-2.5">Destinataire</th>
                  <th className="px-3 py-2.5">Échéance</th>
                  <th className="px-3 py-2.5">Tentatives</th>
                  <th className="px-3 py-2.5">État</th>
                  <th className="px-3 py-2.5">Réf. / Incident</th>
                </tr>
              </thead>
              <tbody>
                {data.outbox.map((item) => (
                  <tr
                    key={item.id}
                    className="border-b border-[var(--ros-border)] last:border-b-0"
                  >
                    <td className="px-3 py-3">
                      <p className="font-medium text-[var(--ros-ink)]">
                        {EVENT_TYPE_LABELS[item.eventType] ?? item.eventType}
                      </p>
                      <p className="text-xs text-[var(--ros-text-muted)]">
                        {typeof item.payloadRedacted.reference === "string"
                          ? item.payloadRedacted.reference
                          : item.entityType}
                      </p>
                    </td>
                    <td className="px-3 py-3 text-xs text-[var(--ros-text-muted)]">
                      {item.recipientMasked ?? "—"}
                    </td>
                    <td className="px-3 py-3 text-[var(--ros-ink)]">
                      {formatDateTime(item.dueAt, data.timezone)}
                    </td>
                    <td className="px-3 py-3 font-medium text-[var(--ros-ink)]">
                      {item.attempts}/{item.maxAttempts}
                    </td>
                    <td className="px-3 py-3">{renderOutboxBadge(item.state)}</td>
                    <td className="px-3 py-3 text-xs text-[var(--ros-text-muted)]">
                      {item.lastErrorCode ?? item.providerRef ?? "—"}
                    </td>
                  </tr>
                ))}
              </tbody>
            </DataTable>
          )}
        </Card>
      ) : null}

      {/* Onglet 3 : Incidents techniques & rapprochement */}
      {activeTab === "incidents" ? (
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                Incidents techniques & rapprochements
              </h2>
              <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                Une indisponibilité fournisseur ne supprime ni ne bloque jamais une réservation
                métier.
              </p>
            </div>
            {data.permissions.canProcessOutbox &&
            data.simulatorAllowed &&
            data.stats.uncertainCount > 0 ? (
              <ActionButton
                variant="secondary"
                onClick={() => onProcessOutbox({ mode: "reconcile_uncertain" })}
                disabled={processing}
              >
                Rapprocher les statuts incertains
              </ActionButton>
            ) : null}
          </div>

          {data.incidents.length === 0 ? (
            <div className="mt-4">
              <EmptyState
                title="Aucun incident technique actif"
                description="Aucun envoi n'est en attente de rapprochement, épuisé ou en dead-letter."
              />
            </div>
          ) : (
            <div className="mt-4 flex flex-col gap-3">
              {data.incidents.map((inc) => (
                <div
                  key={inc.outboxId}
                  className="flex flex-col gap-2 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4 sm:flex-row sm:items-center sm:justify-between"
                >
                  <div className="flex flex-col gap-1">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="text-sm font-semibold text-[var(--ros-ink)]">
                        {EVENT_TYPE_LABELS[inc.eventType] ?? inc.eventType}
                      </span>
                      {renderOutboxBadge(inc.state)}
                      <NeutralBadge>
                        Tentatives {inc.attempts}/{inc.maxAttempts}
                      </NeutralBadge>
                    </div>
                    <p className="text-xs text-[var(--ros-text-muted)]">
                      {inc.lastErrorMessage ?? inc.lastErrorCode ?? "Vérification fournisseur requise."}
                    </p>
                    <p className="text-xs font-medium text-[var(--ros-ink)]">
                      {inc.reservationPreservedNotice}
                    </p>
                  </div>
                  {inc.state === "uncertain_reconcile" &&
                  data.permissions.canProcessOutbox &&
                  data.simulatorAllowed ? (
                    <ActionButton
                      variant="secondary"
                      onClick={() =>
                        onProcessOutbox({
                          mode: "reconcile_uncertain",
                          outboxId: inc.outboxId,
                        })
                      }
                      disabled={processing}
                    >
                      Rapprocher
                    </ActionButton>
                  ) : null}
                </div>
              ))}
            </div>
          )}
        </Card>
      ) : null}
    </div>
  );
}
