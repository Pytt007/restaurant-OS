"use client";

import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import type { CrmCustomerDetailPayload } from "@/lib/api-client-l12";
import { PHONE_FIELD_HINT_FR, validatePhoneInputFr } from "@/lib/phone-validation";
import type { CrmCustomersListData } from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  DataTable,
  EmptyState,
  FieldInput,
  FieldSelect,
  NeutralBadge,
  PageHeader,
  StatCard,
  StatusBadge,
  getActionButtonClassName,
} from "@ros/ui";
import Link from "next/link";
import { useState, type FormEvent } from "react";

export interface CrmCustomersViewProps {
  data: CrmCustomersListData;
  selectedDetail: CrmCustomerDetailPayload | null;
  search: string;
  period: "all" | "30d" | "90d" | "365d";
  loading: boolean;
  detailLoading: boolean;
  submitting: boolean;
  error: string | null;
  feedback: string | null;
  onSearchChange: (value: string) => void;
  onPeriodChange: (value: "all" | "30d" | "90d" | "365d") => void;
  onRefresh: () => void;
  onSelectCustomer: (customerId: string) => void;
  onCloseDetail: () => void;
  onCreateCustomer: (input: {
    name: string;
    phoneE164?: string | null;
    email?: string | null;
    notesRedacted?: string | null;
  }) => Promise<boolean>;
  onUpdateCustomer: (
    customerId: string,
    input: {
      name?: string;
      phoneE164?: string | null;
      email?: string | null;
      notesRedacted?: string | null;
    },
  ) => Promise<boolean>;
}

function formatDateFr(iso: string | null): string {
  if (!iso) return "Aucune visite";
  try {
    return new Intl.DateTimeFormat("fr-FR", {
      day: "2-digit",
      month: "short",
      year: "numeric",
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 10);
  }
}

/**
 * Composant pur Lot 12 (L12) — CRM Clients (conforme maquette `13_crm_clients.html` & V0.4).
 * Zéro `fetch()` direct : toute orchestration passe par `useCrmCustomers`.
 */
export function CrmCustomersView({
  data,
  selectedDetail,
  search,
  period,
  loading,
  detailLoading,
  submitting,
  error,
  feedback,
  onSearchChange,
  onPeriodChange,
  onRefresh,
  onSelectCustomer,
  onCloseDetail,
  onCreateCustomer,
  onUpdateCustomer,
}: CrmCustomersViewProps) {
  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newPhoneError, setNewPhoneError] = useState<string | null>(null);
  const [newPhoneSuggestion, setNewPhoneSuggestion] = useState<string | null>(null);
  const [newEmail, setNewEmail] = useState("");
  const [newNotes, setNewNotes] = useState("");

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editPhoneError, setEditPhoneError] = useState<string | null>(null);
  const [editPhoneSuggestion, setEditPhoneSuggestion] = useState<string | null>(null);
  const [editEmail, setEditEmail] = useState("");
  const [editNotes, setEditNotes] = useState("");

  async function handleCreateSubmit(e: FormEvent) {
    e.preventDefault();
    setNewPhoneError(null);
    setNewPhoneSuggestion(null);
    let normalizedPhone: string | null = null;
    if (newPhone.trim()) {
      const check = validatePhoneInputFr(newPhone);
      if (!check.valid) {
        setNewPhoneError(check.message);
        setNewPhoneSuggestion(check.suggestion ?? null);
        return;
      }
      normalizedPhone = check.normalized;
    }
    const ok = await onCreateCustomer({
      name: newName,
      phoneE164: normalizedPhone,
      email: newEmail.trim() || null,
      notesRedacted: newNotes.trim() || null,
    });
    if (ok) {
      setNewName("");
      setNewPhone("");
      setNewPhoneError(null);
      setNewPhoneSuggestion(null);
      setNewEmail("");
      setNewNotes("");
      setShowCreateForm(false);
    }
  }

  function startEdit() {
    if (!selectedDetail) return;
    setEditingId(selectedDetail.customer.id);
    setEditName(selectedDetail.customer.name);
    setEditPhone(selectedDetail.customer.phoneE164 ?? "");
    setEditPhoneError(null);
    setEditPhoneSuggestion(null);
    setEditEmail(selectedDetail.customer.emailNormalized ?? "");
    setEditNotes(selectedDetail.customer.notesRedacted ?? "");
  }

  async function handleEditSubmit(e: FormEvent) {
    e.preventDefault();
    if (!editingId) return;
    setEditPhoneError(null);
    setEditPhoneSuggestion(null);
    let normalizedPhone: string | null = null;
    if (editPhone.trim()) {
      const check = validatePhoneInputFr(editPhone);
      if (!check.valid) {
        setEditPhoneError(check.message);
        setEditPhoneSuggestion(check.suggestion ?? null);
        return;
      }
      normalizedPhone = check.normalized;
    }
    const ok = await onUpdateCustomer(editingId, {
      name: editName,
      phoneE164: normalizedPhone,
      email: editEmail.trim() || null,
      notesRedacted: editNotes.trim() || null,
    });
    if (ok) {
      setEditingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="CRM Clients"
        title="Clients"
        description="Retrouvez l’historique et préparez un accueil plus attentionné."
        actions={
          <>
            {data.permissions.canExportReports ? (
              <Link
                href="/app/rapports"
                className={getActionButtonClassName("secondary")}
              >
                Exporter selon permissions
              </Link>
            ) : null}
            {data.permissions.canWrite ? (
              <ActionButton
                variant="primary"
                onClick={() => setShowCreateForm((v) => !v)}
                disabled={submitting}
              >
                {showCreateForm ? "Fermer" : "+ Nouveau client"}
              </ActionButton>
            ) : null}
          </>
        }
      />

      {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}
      {feedback ? <AlertBanner variant="success">{feedback}</AlertBanner> : null}

      <section aria-label="Indicateurs CRM clients" className="grid gap-4 sm:grid-cols-3">
        <StatCard
          label="Clients uniques"
          value={data.kpis.uniqueCustomers}
          badge={<NeutralBadge>{data.restaurant.planCode.toUpperCase()}</NeutralBadge>}
        />
        <StatCard
          label="Réservations ce mois"
          value={data.kpis.visitsThisMonth}
          detail="Actives et honorées sur le mois"
        />
        <StatCard
          label="Clients récurrents"
          value={data.kpis.recurringCustomers}
          detail="2 réservations ou plus"
        />
      </section>

      {showCreateForm && data.permissions.canWrite ? (
        <Card>
          <h2 className="text-base font-semibold text-[var(--ros-ink)]">
            Créer une fiche client
          </h2>
          <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
            Zéro fusion automatique sur le nom seul : fournissez au moins un téléphone E.164 ou une adresse e-mail.
          </p>
          <form onSubmit={(e) => void handleCreateSubmit(e)} className="mt-4 grid gap-4 sm:grid-cols-2">
            <FieldInput
              id="crm-create-name"
              label="Nom complet"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Ex. Awa Koné"
              required
            />
            <div className="flex flex-col gap-1">
              <FieldInput
                id="crm-create-phone"
                label="Téléphone (format international)"
                type="tel"
                value={newPhone}
                onChange={(e) => {
                  setNewPhone(e.target.value);
                  if (newPhoneError) {
                    setNewPhoneError(null);
                    setNewPhoneSuggestion(null);
                  }
                }}
                hint={PHONE_FIELD_HINT_FR}
                {...(newPhoneError ? { error: newPhoneError } : {})}
                placeholder="+225 07 00 00 00 01"
              />
              {newPhoneSuggestion ? (
                <button
                  type="button"
                  onClick={() => {
                    setNewPhone(newPhoneSuggestion);
                    setNewPhoneError(null);
                    setNewPhoneSuggestion(null);
                  }}
                  className="self-start text-xs font-semibold text-[var(--ros-brand-primary)] underline-offset-2 hover:underline"
                >
                  Appliquer {newPhoneSuggestion}
                </button>
              ) : null}
            </div>
            <FieldInput
              id="crm-create-email"
              label="Adresse e-mail"
              type="email"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="client@exemple.ci"
            />
            <FieldInput
              id="crm-create-notes"
              label="Préférences d’accueil (non sensibles)"
              value={newNotes}
              onChange={(e) => setNewNotes(e.target.value)}
              placeholder="Ex. Préfère la terrasse calme"
            />
            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <ActionButton type="submit" disabled={submitting}>
                {submitting ? "Enregistrement..." : "Créer la fiche client"}
              </ActionButton>
              <ActionButton
                variant="secondary"
                onClick={() => setShowCreateForm(false)}
                disabled={submitting}
              >
                Annuler
              </ActionButton>
            </div>
          </form>
        </Card>
      ) : null}

      <Card>
        <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-[var(--ros-ink)]">Répertoire clients</h2>
            <p className="text-xs text-[var(--ros-text-muted)]">
              Données isolées à l’établissement {data.restaurant.name}.
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-2 lg:flex lg:items-end">
            <FieldInput
              id="crm-search"
              label="Rechercher"
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder="Nom, téléphone ou e-mail"
            />
            <FieldSelect
              id="crm-period"
              label="Période"
              value={period}
              onChange={(e) =>
                onPeriodChange(e.target.value as "all" | "30d" | "90d" | "365d")
              }
            >
              <option value="all">Toutes périodes</option>
              <option value="30d">30 derniers jours</option>
              <option value="90d">90 derniers jours</option>
              <option value="365d">12 derniers mois</option>
            </FieldSelect>
            <ActionButton variant="secondary" onClick={onRefresh} disabled={loading}>
              {loading ? "Actualisation..." : "Actualiser"}
            </ActionButton>
          </div>
        </div>

        {data.customers.length === 0 ? (
          <EmptyState
            className="mt-4"
            title="Aucun client trouvé"
            description="Ajustez vos filtres ou enregistrez une première fiche client pour alimenter le répertoire."
          />
        ) : (
          <>
            {/* Vue cartes mobile (< 640px) — FIX-09 */}
            <div className="mt-4 flex flex-col gap-3 sm:hidden" aria-label="Liste des clients">
              {data.customers.map((customer) => (
                <article
                  key={customer.id}
                  className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3.5 text-xs"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="truncate text-sm font-semibold text-[var(--ros-ink)]">
                        {customer.name}
                      </p>
                      <p className="mt-0.5 text-[var(--ros-text-muted)]">
                        {customer.phoneMasked ?? customer.emailMasked ?? "Contact masqué"}
                      </p>
                    </div>
                    <NeutralBadge>{customer.totalReservationsCount} rés.</NeutralBadge>
                  </div>
                  <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[var(--ros-text-muted)]">
                    <span>Visites honorées : {customer.completedVisitsCount}</span>
                    <span>Dernière visite : {formatDateFr(customer.lastVisitAt)}</span>
                  </div>
                  <div className="mt-3">
                    <ActionButton
                      variant="secondary"
                      onClick={() => onSelectCustomer(customer.id)}
                      disabled={detailLoading}
                      className="w-full"
                    >
                      Consulter la fiche
                    </ActionButton>
                  </div>
                </article>
              ))}
            </div>

            {/* Vue tableau desktop/tablette (>= 640px) */}
            <div className="hidden sm:block">
              <DataTable ariaLabel="Répertoire clients du restaurant">
                <thead>
                  <tr className="border-b border-[var(--ros-border)] text-xs uppercase text-[var(--ros-text-muted)]">
                    <th className="py-3 pr-3 font-medium">Client</th>
                    <th className="py-3 px-3 font-medium">Dernière visite</th>
                    <th className="py-3 px-3 font-medium">Visites honorées</th>
                    <th className="py-3 px-3 font-medium">Réservations</th>
                    <th className="py-3 pl-3 text-right font-medium">Action</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--ros-border)]">
                  {data.customers.map((customer) => (
                    <tr key={customer.id}>
                      <td className="py-3 pr-3">
                        <p className="font-semibold text-[var(--ros-ink)]">{customer.name}</p>
                        <p className="text-xs text-[var(--ros-text-muted)]">
                          {customer.phoneMasked ?? customer.emailMasked ?? "Contact masqué"}
                        </p>
                      </td>
                      <td className="py-3 px-3 text-[var(--ros-ink)]">
                        {formatDateFr(customer.lastVisitAt)}
                      </td>
                      <td className="py-3 px-3 font-medium text-[var(--ros-ink)]">
                        {customer.completedVisitsCount}
                      </td>
                      <td className="py-3 px-3 font-medium text-[var(--ros-ink)]">
                        {customer.totalReservationsCount}
                      </td>
                      <td className="py-3 pl-3 text-right">
                        <ActionButton
                          variant="secondary"
                          onClick={() => onSelectCustomer(customer.id)}
                          disabled={detailLoading}
                        >
                          Consulter
                        </ActionButton>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </DataTable>
            </div>
          </>
        )}

        <div className="mt-5">
          <AlertBanner variant="success">
            Les informations personnelles sont limitées aux besoins de réservation et accessibles selon les permissions du personnel.
          </AlertBanner>
        </div>
      </Card>

      {selectedDetail ? (
        <Card key={selectedDetail.customer.id} className="ros-anim-slide-right">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-[var(--ros-brand-primary)]">
                Fiche client minimisée
              </p>
              <h2 className="mt-1 text-lg font-semibold text-[var(--ros-ink)]">
                {selectedDetail.customer.name}
              </h2>
              <p className="text-xs text-[var(--ros-text-muted)]">
                Téléphone : {selectedDetail.customer.phoneMasked ?? "Non renseigné"} · E-mail :{" "}
                {selectedDetail.customer.emailMasked ?? "Non renseigné"}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {data.permissions.canWrite && editingId !== selectedDetail.customer.id ? (
                <ActionButton variant="secondary" onClick={startEdit}>
                  Modifier la fiche
                </ActionButton>
              ) : null}
              <ActionButton
                variant="secondary"
                onClick={() => {
                  setEditingId(null);
                  onCloseDetail();
                }}
              >
                Fermer
              </ActionButton>
            </div>
          </div>

          {editingId === selectedDetail.customer.id ? (
            <form onSubmit={(e) => void handleEditSubmit(e)} className="mt-4 grid gap-4 sm:grid-cols-2">
              <FieldInput
                id="crm-edit-name"
                label="Nom"
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                required
              />
              <div className="flex flex-col gap-1">
                <FieldInput
                  id="crm-edit-phone"
                  label="Téléphone (format international)"
                  type="tel"
                  value={editPhone}
                  onChange={(e) => {
                    setEditPhone(e.target.value);
                    if (editPhoneError) {
                      setEditPhoneError(null);
                      setEditPhoneSuggestion(null);
                    }
                  }}
                  hint={PHONE_FIELD_HINT_FR}
                  {...(editPhoneError ? { error: editPhoneError } : {})}
                  placeholder="+225 07 00 00 00 01"
                />
                {editPhoneSuggestion ? (
                  <button
                    type="button"
                    onClick={() => {
                      setEditPhone(editPhoneSuggestion);
                      setEditPhoneError(null);
                      setEditPhoneSuggestion(null);
                    }}
                    className="self-start text-xs font-semibold text-[var(--ros-brand-primary)] underline-offset-2 hover:underline"
                  >
                    Appliquer {editPhoneSuggestion}
                  </button>
                ) : null}
              </div>
              <FieldInput
                id="crm-edit-email"
                label="E-mail"
                type="email"
                value={editEmail}
                onChange={(e) => setEditEmail(e.target.value)}
              />
              <FieldInput
                id="crm-edit-notes"
                label="Notes d’accueil"
                value={editNotes}
                onChange={(e) => setEditNotes(e.target.value)}
              />
              <div className="flex flex-wrap gap-2 sm:col-span-2">
                <ActionButton type="submit" disabled={submitting}>
                  {submitting ? "Enregistrement..." : "Enregistrer"}
                </ActionButton>
                <ActionButton variant="secondary" onClick={() => setEditingId(null)}>
                  Annuler
                </ActionButton>
              </div>
            </form>
          ) : (
            <div className="mt-4 space-y-4">
              {selectedDetail.customer.notesRedacted ? (
                <p className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3 text-sm text-[var(--ros-ink)]">
                  Notes : {selectedDetail.customer.notesRedacted}
                </p>
              ) : null}
              <div>
                <h3 className="text-sm font-semibold text-[var(--ros-ink)]">
                  Historique récent ({selectedDetail.recentReservations.length})
                </h3>
                {selectedDetail.recentReservations.length === 0 ? (
                  <p className="mt-2 text-xs text-[var(--ros-text-muted)]">
                    Aucune réservation enregistrée pour cette fiche.
                  </p>
                ) : (
                  <DataTable ariaLabel="Historique des réservations du client">
                    <thead>
                      <tr className="border-b border-[var(--ros-border)] text-xs uppercase text-[var(--ros-text-muted)]">
                        <th className="py-2 pr-3 font-medium">Référence</th>
                        <th className="py-2 px-3 font-medium">Date</th>
                        <th className="py-2 px-3 font-medium">Service</th>
                        <th className="py-2 px-3 font-medium">Couverts</th>
                        <th className="py-2 pl-3 font-medium">Statut</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--ros-border)]">
                      {selectedDetail.recentReservations.map((r) => (
                        <tr key={r.id}>
                          <td className="py-2 pr-3 font-medium text-[var(--ros-ink)]">
                            {r.publicReference}
                          </td>
                          <td className="py-2 px-3 text-[var(--ros-ink)]">
                            {formatDateFr(r.serviceStart)}
                          </td>
                          <td className="py-2 px-3 text-[var(--ros-text-muted)]">
                            {r.serviceName}
                          </td>
                          <td className="py-2 px-3 text-[var(--ros-ink)]">{r.partySize}</td>
                          <td className="py-2 pl-3">
                            <StatusBadge
                              variant={
                                r.state === "completed" || r.state === "confirmed" || r.state === "seated"
                                  ? "success"
                                  : r.state === "pending"
                                    ? "pending"
                                    : "danger"
                              }
                            >
                              {r.state}
                            </StatusBadge>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </DataTable>
                )}
              </div>
            </div>
          )}
        </Card>
      ) : null}

      <FloatingFeedbackToast
        variant={error || newPhoneError || editPhoneError ? "danger" : "success"}
        message={error ?? newPhoneError ?? editPhoneError ?? feedback}
      />
    </div>
  );
}
