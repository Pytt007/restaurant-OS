"use client";

import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import type { CrmCustomerDetailPayload } from "@/lib/api-client-l12";
import { getIntlLocale, useI18n } from "@/lib/i18n";
import { PHONE_FIELD_HINT_FR, validatePhoneInputFr } from "@/lib/phone-validation";
import {
  CRM_CUSTOMER_TAG_CODES,
  type CrmCustomerTagDto,
  type CrmCustomersListData,
} from "@ros/contracts";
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
  tag?: "all" | CrmCustomerTagDto;
  loading: boolean;
  detailLoading: boolean;
  submitting: boolean;
  error: string | null;
  feedback: string | null;
  onSearchChange: (value: string) => void;
  onPeriodChange: (value: "all" | "30d" | "90d" | "365d") => void;
  onTagChange?: (value: "all" | CrmCustomerTagDto) => void;
  onRefresh: () => void;
  onSelectCustomer: (customerId: string) => void;
  onCloseDetail: () => void;
  onCreateCustomer: (input: {
    name: string;
    phoneE164?: string | null;
    email?: string | null;
    notesRedacted?: string | null;
    tags?: CrmCustomerTagDto[];
    dietaryNotes?: string | null;
  }) => Promise<boolean>;
  onUpdateCustomer: (
    customerId: string,
    input: {
      name?: string;
      phoneE164?: string | null;
      email?: string | null;
      notesRedacted?: string | null;
      tags?: CrmCustomerTagDto[];
      dietaryNotes?: string | null;
    },
  ) => Promise<boolean>;
}

const TAG_META: Record<
  CrmCustomerTagDto,
  { fr: string; en: string; tone: "amber" | "danger" | "info" | "neutral" }
> = {
  vip: { fr: "★ VIP", en: "★ VIP", tone: "amber" },
  regular: { fr: "Habitué", en: "Regular", tone: "info" },
  allergies: { fr: "⚠ Allergies", en: "⚠ Allergies", tone: "danger" },
  anniversary: { fr: "Anniversaire", en: "Anniversary", tone: "amber" },
  corporate: { fr: "Entreprise", en: "Corporate", tone: "neutral" },
  watch_no_show: { fr: "No-show à suivre", en: "No-show watch", tone: "danger" },
};

function TagPill({
  code,
  isEn,
}: {
  code: CrmCustomerTagDto;
  isEn: boolean;
}) {
  const meta = TAG_META[code];
  const label = isEn ? meta.en : meta.fr;
  if (meta.tone === "danger") {
    return <StatusBadge variant="danger">{label}</StatusBadge>;
  }
  if (meta.tone === "amber") {
    return <StatusBadge variant="pending">{label}</StatusBadge>;
  }
  return <NeutralBadge>{label}</NeutralBadge>;
}

export function CrmCustomersView({
  data,
  selectedDetail,
  search,
  period,
  tag = "all",
  loading,
  detailLoading,
  submitting,
  error,
  feedback,
  onSearchChange,
  onPeriodChange,
  onTagChange,
  onRefresh,
  onSelectCustomer,
  onCloseDetail,
  onCreateCustomer,
  onUpdateCustomer,
}: CrmCustomersViewProps) {
  const { tr, isEn, locale } = useI18n();
  const intlLocale = getIntlLocale(locale);

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newPhoneError, setNewPhoneError] = useState<string | null>(null);
  const [newPhoneSuggestion, setNewPhoneSuggestion] = useState<string | null>(null);
  const [newEmail, setNewEmail] = useState("");
  const [newNotes, setNewNotes] = useState("");
  const [newDietary, setNewDietary] = useState("");
  const [newTags, setNewTags] = useState<CrmCustomerTagDto[]>([]);

  const [editingId, setEditingId] = useState<string | null>(null);
  const [editName, setEditName] = useState("");
  const [editPhone, setEditPhone] = useState("");
  const [editPhoneError, setEditPhoneError] = useState<string | null>(null);
  const [editPhoneSuggestion, setEditPhoneSuggestion] = useState<string | null>(null);
  const [editEmail, setEditEmail] = useState("");
  const [editNotes, setEditNotes] = useState("");
  const [editDietary, setEditDietary] = useState("");
  const [editTags, setEditTags] = useState<CrmCustomerTagDto[]>([]);

  function formatDate(iso: string | null): string {
    if (!iso) return tr("Aucune visite", "No visits");
    try {
      return new Intl.DateTimeFormat(intlLocale, {
        day: "2-digit",
        month: "short",
        year: "numeric",
      }).format(new Date(iso));
    } catch {
      return iso.slice(0, 10);
    }
  }

  function toggleTagList(list: CrmCustomerTagDto[], item: CrmCustomerTagDto): CrmCustomerTagDto[] {
    return list.includes(item) ? list.filter((t) => t !== item) : [...list, item];
  }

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
      tags: newTags,
      dietaryNotes: newDietary.trim() || null,
    });
    if (ok) {
      setNewName("");
      setNewPhone("");
      setNewPhoneError(null);
      setNewPhoneSuggestion(null);
      setNewEmail("");
      setNewNotes("");
      setNewDietary("");
      setNewTags([]);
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
    setEditDietary(selectedDetail.customer.dietaryNotes ?? "");
    setEditTags(selectedDetail.customer.tags ?? []);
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
      tags: editTags,
      dietaryNotes: editDietary.trim() || null,
    });
    if (ok) {
      setEditingId(null);
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={tr("CRM & hospitalité", "CRM & hospitality")}
        title={tr("Clients", "Guests")}
        description={tr(
          "Retrouvez l’historique, les tags VIP et les allergies alimentaires pour personnaliser chaque accueil.",
          "Track visit history, VIP tags, and dietary allergies to personalize every guest welcome.",
        )}
        actions={
          <>
            {data.permissions.canExportReports ? (
              <Link
                href="/app/rapports"
                className={getActionButtonClassName("secondary")}
              >
                {tr("Exporter selon permissions", "Export reports")}
              </Link>
            ) : null}
            {data.permissions.canWrite ? (
              <ActionButton
                variant="primary"
                onClick={() => setShowCreateForm((v) => !v)}
                disabled={submitting}
              >
                {showCreateForm
                  ? tr("Fermer", "Close")
                  : tr("+ Nouveau client", "+ New guest")}
              </ActionButton>
            ) : null}
          </>
        }
      />

      {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}
      {feedback ? <AlertBanner variant="success">{feedback}</AlertBanner> : null}

      <section
        aria-label={tr("Indicateurs CRM clients", "Guest CRM metrics")}
        className="grid gap-4 sm:grid-cols-3"
      >
        <StatCard
          label={tr("Clients uniques", "Unique guests")}
          value={data.kpis.uniqueCustomers}
          badge={<NeutralBadge>{data.restaurant.planCode.toUpperCase()}</NeutralBadge>}
        />
        <StatCard
          label={tr("Réservations ce mois", "Bookings this month")}
          value={data.kpis.visitsThisMonth}
          detail={tr("Actives et honorées sur le mois", "Active & completed this month")}
        />
        <StatCard
          label={tr("Clients récurrents", "Returning guests")}
          value={data.kpis.recurringCustomers}
          detail={tr("2 réservations ou plus", "2 or more bookings")}
        />
      </section>

      {showCreateForm && data.permissions.canWrite ? (
        <Card>
          <h2 className="text-base font-semibold text-[var(--ros-ink)]">
            {tr("Créer une fiche client", "Create guest profile")}
          </h2>
          <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
            {tr(
              "Zéro fusion automatique sur le nom seul : fournissez au moins un téléphone E.164 ou une adresse e-mail.",
              "Zero automatic merge on name alone: provide at least an E.164 phone number or email address.",
            )}
          </p>
          <form onSubmit={(e) => void handleCreateSubmit(e)} className="mt-4 grid gap-4 sm:grid-cols-2">
            <FieldInput
              id="crm-create-name"
              label={tr("Nom complet", "Full name")}
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              placeholder="Ex. Awa Koné"
              required
            />
            <div className="flex flex-col gap-1">
              <FieldInput
                id="crm-create-phone"
                label={tr("Téléphone (format international)", "Phone (international format)")}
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
                  {tr("Appliquer", "Apply")} {newPhoneSuggestion}
                </button>
              ) : null}
            </div>
            <FieldInput
              id="crm-create-email"
              label={tr("Adresse e-mail", "Email address")}
              type="email"
              value={newEmail}
              onChange={(e) => setNewEmail(e.target.value)}
              placeholder="client@exemple.ci"
            />
            <FieldInput
              id="crm-create-dietary"
              label={tr("Allergies & restrictions alimentaires", "Allergies & dietary restrictions")}
              value={newDietary}
              onChange={(e) => setNewDietary(e.target.value)}
              placeholder={tr(
                "Ex. Allergie arachides, sans gluten, halal...",
                "E.g. Peanut allergy, gluten-free, halal...",
              )}
            />
            <div className="sm:col-span-2">
              <FieldInput
                id="crm-create-notes"
                label={tr("Préférences d’accueil", "Hospitality preferences")}
                value={newNotes}
                onChange={(e) => setNewNotes(e.target.value)}
                placeholder={tr(
                  "Ex. Préfère la terrasse calme, table d'angle...",
                  "E.g. Prefers quiet terrace, corner table...",
                )}
              />
            </div>

            <div className="sm:col-span-2">
              <p className="mb-2 text-xs font-semibold text-[var(--ros-ink)]">
                {tr("Tags profil client", "Guest profile tags")}
              </p>
              <div className="flex flex-wrap gap-2">
                {CRM_CUSTOMER_TAG_CODES.map((code) => {
                  const active = newTags.includes(code);
                  const label = isEn ? TAG_META[code].en : TAG_META[code].fr;
                  return (
                    <button
                      key={code}
                      type="button"
                      aria-pressed={active}
                      onClick={() => setNewTags((prev) => toggleTagList(prev, code))}
                      className={
                        active
                          ? "cursor-pointer rounded-full border border-[var(--ros-brand-primary)] bg-[var(--ros-brand-primary)] px-3 py-1 text-xs font-bold text-[#111111]"
                          : "cursor-pointer rounded-full border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-1 text-xs font-medium text-[var(--ros-text-muted)] hover:border-[var(--ros-brand-primary)] hover:text-[var(--ros-ink)]"
                      }
                    >
                      {label}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="flex flex-wrap gap-2 sm:col-span-2">
              <ActionButton type="submit" disabled={submitting}>
                {submitting
                  ? tr("Enregistrement...", "Saving...")
                  : tr("Créer la fiche client", "Create guest profile")}
              </ActionButton>
              <ActionButton
                variant="secondary"
                onClick={() => setShowCreateForm(false)}
                disabled={submitting}
              >
                {tr("Annuler", "Cancel")}
              </ActionButton>
            </div>
          </form>
        </Card>
      ) : null}

      <Card>
        <div className="flex flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-[var(--ros-ink)]">
              {tr("Répertoire clients", "Guest directory")}
            </h2>
            <p className="text-xs text-[var(--ros-text-muted)]">
              {tr(
                `Données isolées à l’établissement ${data.restaurant.name}.`,
                `Data strictly isolated to ${data.restaurant.name}.`,
              )}
            </p>
          </div>
          <div className="grid gap-3 sm:grid-cols-3 lg:flex lg:items-end">
            <FieldInput
              id="crm-search"
              label={tr("Rechercher", "Search")}
              value={search}
              onChange={(e) => onSearchChange(e.target.value)}
              placeholder={tr("Nom, tél., e-mail, allergie", "Name, phone, email, allergy")}
            />
            <FieldSelect
              id="crm-period"
              label={tr("Période", "Period")}
              value={period}
              onChange={(e) =>
                onPeriodChange(e.target.value as "all" | "30d" | "90d" | "365d")
              }
            >
              <option value="all">{tr("Toutes périodes", "All time")}</option>
              <option value="30d">{tr("30 derniers jours", "Last 30 days")}</option>
              <option value="90d">{tr("90 derniers jours", "Last 90 days")}</option>
              <option value="365d">{tr("12 derniers mois", "Last 12 months")}</option>
            </FieldSelect>
            {onTagChange ? (
              <FieldSelect
                id="crm-tag-filter"
                label={tr("Tag / Segment", "Tag / Segment")}
                value={tag}
                onChange={(e) =>
                  onTagChange(e.target.value as "all" | CrmCustomerTagDto)
                }
              >
                <option value="all">{tr("Tous les tags", "All tags")}</option>
                {CRM_CUSTOMER_TAG_CODES.map((code) => (
                  <option key={code} value={code}>
                    {isEn ? TAG_META[code].en : TAG_META[code].fr}
                  </option>
                ))}
              </FieldSelect>
            ) : null}
            <ActionButton variant="secondary" onClick={onRefresh} disabled={loading}>
              {loading ? tr("Actualisation...", "Refreshing...") : tr("Actualiser", "Refresh")}
            </ActionButton>
          </div>
        </div>

        {data.customers.length === 0 ? (
          <EmptyState
            className="mt-4"
            title={tr("Aucun client trouvé", "No guests found")}
            description={tr(
              "Ajustez vos filtres ou enregistrez une première fiche client pour alimenter le répertoire.",
              "Adjust your filters or add your first guest profile to build your directory.",
            )}
          />
        ) : (
          <>
            {/* Vue cartes mobile (< 640px) */}
            <div className="mt-4 flex flex-col gap-3 sm:hidden" aria-label={tr("Liste des clients", "Guest list")}>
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
                        {customer.phoneMasked ?? customer.emailMasked ?? tr("Contact masqué", "Masked contact")}
                      </p>
                    </div>
                    <NeutralBadge>
                      {customer.totalReservationsCount} {tr("rés.", "bkgs")}
                    </NeutralBadge>
                  </div>
                  {customer.tags.length > 0 || customer.noShowCount > 0 ? (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {customer.tags.map((t) => (
                        <TagPill key={t} code={t} isEn={isEn} />
                      ))}
                      {customer.noShowCount > 0 ? (
                        <StatusBadge variant="danger">
                          {customer.noShowCount} no-show
                        </StatusBadge>
                      ) : null}
                    </div>
                  ) : null}
                  {customer.dietaryNotes ? (
                    <p className="mt-2 rounded-[8px] border border-[var(--ros-danger-border)] bg-[var(--ros-danger-bg)] px-2.5 py-1.5 text-[11px] font-semibold text-[var(--ros-danger)]">
                      ⚠ {customer.dietaryNotes}
                    </p>
                  ) : null}
                  <div className="mt-2 flex flex-wrap gap-x-3 gap-y-1 text-[var(--ros-text-muted)]">
                    <span>
                      {tr("Visites honorées", "Completed visits")} : {customer.completedVisitsCount}
                    </span>
                    <span>
                      {tr("Dernière visite", "Last visit")} : {formatDate(customer.lastVisitAt)}
                    </span>
                    {(customer.totalSpendXof ?? 0) > 0 ? (
                      <span className="font-semibold text-[var(--ros-brand-primary)]">
                        {tr("Dépensé", "Spent")} : {(customer.totalSpendXof ?? 0).toLocaleString("fr-FR")} FCFA
                      </span>
                    ) : null}
                  </div>
                  <div className="mt-3">
                    <ActionButton
                      variant="secondary"
                      onClick={() => onSelectCustomer(customer.id)}
                      disabled={detailLoading}
                      className="w-full"
                    >
                      {tr("Consulter la fiche", "View profile")}
                    </ActionButton>
                  </div>
                </article>
              ))}
            </div>

            {/* Vue tableau desktop/tablette (>= 640px) */}
            <div className="hidden sm:block">
              <DataTable ariaLabel={tr("Répertoire clients du restaurant", "Restaurant guest directory")}>
                <thead>
                  <tr className="border-b border-[var(--ros-border)] text-xs uppercase text-[var(--ros-text-muted)]">
                    <th className="py-3 pr-3 font-medium">{tr("Client", "Guest")}</th>
                    <th className="py-3 px-3 font-medium">{tr("Tags & allergies", "Tags & allergies")}</th>
                    <th className="py-3 px-3 font-medium">{tr("Dernière visite", "Last visit")}</th>
                    <th className="py-3 px-3 font-medium">{tr("Visites / No-show", "Visits / No-show")}</th>
                    <th className="py-3 px-3 font-medium">{tr("Dépenses & Ticket moyen", "Spend & Avg Ticket")}</th>
                    <th className="py-3 pl-3 text-right font-medium">{tr("Action", "Action")}</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-[var(--ros-border)]">
                  {data.customers.map((customer) => (
                    <tr key={customer.id}>
                      <td className="py-3 pr-3">
                        <p className="font-semibold text-[var(--ros-ink)]">{customer.name}</p>
                        <p className="text-xs text-[var(--ros-text-muted)]">
                          {customer.phoneMasked ?? customer.emailMasked ?? tr("Contact masqué", "Masked contact")}
                        </p>
                      </td>
                      <td className="py-3 px-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                          {customer.tags.map((t) => (
                            <TagPill key={t} code={t} isEn={isEn} />
                          ))}
                          {customer.tags.length === 0 && !customer.dietaryNotes ? (
                            <span className="text-xs text-[var(--ros-text-muted)]">—</span>
                          ) : null}
                        </div>
                        {customer.dietaryNotes ? (
                          <p className="mt-1 text-xs font-medium text-[var(--ros-danger)]">
                            ⚠ {customer.dietaryNotes}
                          </p>
                        ) : null}
                      </td>
                      <td className="py-3 px-3 text-[var(--ros-ink)]">
                        {formatDate(customer.lastVisitAt)}
                      </td>
                      <td className="py-3 px-3 text-[var(--ros-ink)]">
                        <span className="font-semibold">{customer.completedVisitsCount}</span>{" "}
                        <span className="text-xs text-[var(--ros-text-muted)]">
                          / {customer.totalReservationsCount} {tr("rés.", "bkgs")}
                        </span>
                        {customer.noShowCount > 0 ? (
                          <span className="ml-2">
                            <StatusBadge variant="danger">
                              {customer.noShowCount} no-show
                            </StatusBadge>
                          </span>
                        ) : null}
                      </td>
                      <td className="py-3 px-3 text-[var(--ros-ink)]">
                        {(customer.totalSpendXof ?? 0) > 0 ? (
                          <div>
                            <p className="font-bold text-[var(--ros-brand-primary)]">
                              {(customer.totalSpendXof ?? 0).toLocaleString("fr-FR")} FCFA
                            </p>
                            <p className="text-[11px] text-[var(--ros-text-muted)]">
                              {tr("Moy.", "Avg.")}{" "}
                              {(customer.averageTicketXof ?? 0).toLocaleString("fr-FR")} FCFA
                            </p>
                          </div>
                        ) : (
                          <span className="text-xs text-[var(--ros-text-muted)]">—</span>
                        )}
                      </td>
                      <td className="py-3 pl-3 text-right">
                        <ActionButton
                          variant="secondary"
                          onClick={() => onSelectCustomer(customer.id)}
                          disabled={detailLoading}
                        >
                          {tr("Consulter", "View")}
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
            {tr(
              "Les informations personnelles et préférences alimentaires sont strictement isolées à votre établissement et accessibles selon les permissions de l'équipe.",
              "Personal details and dietary preferences are strictly isolated to your restaurant and governed by team permissions.",
            )}
          </AlertBanner>
        </div>
      </Card>

      {selectedDetail ? (
        <Card key={selectedDetail.customer.id} className="ros-anim-slide-right">
          <div className="flex flex-wrap items-start justify-between gap-3">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wider text-[var(--ros-brand-primary)]">
                {tr("Fiche client", "Guest profile")}
              </p>
              <div className="mt-1 flex flex-wrap items-center gap-2">
                <h2 className="text-lg font-semibold text-[var(--ros-ink)]">
                  {selectedDetail.customer.name}
                </h2>
                {selectedDetail.customer.tags.map((t) => (
                  <TagPill key={t} code={t} isEn={isEn} />
                ))}
                {selectedDetail.customer.noShowCount > 0 ? (
                  <StatusBadge variant="danger">
                    {selectedDetail.customer.noShowCount} no-show
                  </StatusBadge>
                ) : null}
              </div>
              <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                {tr("Téléphone", "Phone")} : {selectedDetail.customer.phoneMasked ?? tr("Non renseigné", "Not set")} ·{" "}
                {tr("E-mail", "Email")} : {selectedDetail.customer.emailMasked ?? tr("Non renseigné", "Not set")}
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              {data.permissions.canWrite && editingId !== selectedDetail.customer.id ? (
                <ActionButton variant="secondary" onClick={startEdit}>
                  {tr("Modifier la fiche", "Edit profile")}
                </ActionButton>
              ) : null}
              <ActionButton
                variant="secondary"
                onClick={() => {
                  setEditingId(null);
                  onCloseDetail();
                }}
              >
                {tr("Fermer", "Close")}
              </ActionButton>
            </div>
          </div>

          {editingId === selectedDetail.customer.id ? (
            <form onSubmit={(e) => void handleEditSubmit(e)} className="mt-4 grid gap-4 sm:grid-cols-2">
              <FieldInput
                id="crm-edit-name"
                label={tr("Nom", "Name")}
                value={editName}
                onChange={(e) => setEditName(e.target.value)}
                required
              />
              <div className="flex flex-col gap-1">
                <FieldInput
                  id="crm-edit-phone"
                  label={tr("Téléphone (format international)", "Phone (international format)")}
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
                    {tr("Appliquer", "Apply")} {editPhoneSuggestion}
                  </button>
                ) : null}
              </div>
              <FieldInput
                id="crm-edit-email"
                label={tr("E-mail", "Email")}
                type="email"
                value={editEmail}
                onChange={(e) => setEditEmail(e.target.value)}
              />
              <FieldInput
                id="crm-edit-dietary"
                label={tr("Allergies & restrictions alimentaires", "Allergies & dietary restrictions")}
                value={editDietary}
                onChange={(e) => setEditDietary(e.target.value)}
                placeholder={tr("Ex. Sans arachide, sans lactose...", "E.g. Nut-free, dairy-free...")}
              />
              <div className="sm:col-span-2">
                <FieldInput
                  id="crm-edit-notes"
                  label={tr("Notes d’accueil", "Hospitality notes")}
                  value={editNotes}
                  onChange={(e) => setEditNotes(e.target.value)}
                />
              </div>

              <div className="sm:col-span-2">
                <p className="mb-2 text-xs font-semibold text-[var(--ros-ink)]">
                  {tr("Tags profil client", "Guest profile tags")}
                </p>
                <div className="flex flex-wrap gap-2">
                  {CRM_CUSTOMER_TAG_CODES.map((code) => {
                    const active = editTags.includes(code);
                    const label = isEn ? TAG_META[code].en : TAG_META[code].fr;
                    return (
                      <button
                        key={code}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setEditTags((prev) => toggleTagList(prev, code))}
                        className={
                          active
                            ? "cursor-pointer rounded-full border border-[var(--ros-brand-primary)] bg-[var(--ros-brand-primary)] px-3 py-1 text-xs font-bold text-[#111111]"
                            : "cursor-pointer rounded-full border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-1 text-xs font-medium text-[var(--ros-text-muted)] hover:border-[var(--ros-brand-primary)] hover:text-[var(--ros-ink)]"
                        }
                      >
                        {label}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="flex flex-wrap gap-2 sm:col-span-2">
                <ActionButton type="submit" disabled={submitting}>
                  {submitting ? tr("Enregistrement...", "Saving...") : tr("Enregistrer", "Save")}
                </ActionButton>
                <ActionButton variant="secondary" onClick={() => setEditingId(null)}>
                  {tr("Annuler", "Cancel")}
                </ActionButton>
              </div>
            </form>
          ) : (
            <div className="mt-4 space-y-4">
              {selectedDetail.customer.dietaryNotes ? (
                <div className="rounded-[var(--ros-radius-control)] border border-[var(--ros-danger-border)] bg-[var(--ros-danger-bg)] p-3 text-sm font-semibold text-[var(--ros-danger)]">
                  ⚠ {tr("Allergies / Régime", "Allergies / Diet")} :{" "}
                  {selectedDetail.customer.dietaryNotes}
                </div>
              ) : null}
              {selectedDetail.customer.notesRedacted ? (
                <p className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3 text-sm text-[var(--ros-ink)]">
                  {tr("Notes d'accueil", "Hospitality notes")} :{" "}
                  {selectedDetail.customer.notesRedacted}
                </p>
              ) : null}
              <div>
                <h3 className="text-sm font-semibold text-[var(--ros-ink)]">
                  {tr("Historique récent", "Recent bookings")} (
                  {selectedDetail.recentReservations.length})
                </h3>
                {selectedDetail.recentReservations.length === 0 ? (
                  <p className="mt-2 text-xs text-[var(--ros-text-muted)]">
                    {tr(
                      "Aucune réservation enregistrée pour cette fiche.",
                      "No bookings recorded for this guest yet.",
                    )}
                  </p>
                ) : (
                  <DataTable ariaLabel={tr("Historique des réservations du client", "Guest booking history")}>
                    <thead>
                      <tr className="border-b border-[var(--ros-border)] text-xs uppercase text-[var(--ros-text-muted)]">
                        <th className="py-2 pr-3 font-medium">{tr("Référence", "Reference")}</th>
                        <th className="py-2 px-3 font-medium">{tr("Date", "Date")}</th>
                        <th className="py-2 px-3 font-medium">{tr("Service", "Service")}</th>
                        <th className="py-2 px-3 font-medium">{tr("Couverts", "Guests")}</th>
                        <th className="py-2 pl-3 font-medium">{tr("Statut", "Status")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--ros-border)]">
                      {selectedDetail.recentReservations.map((r) => (
                        <tr key={r.id}>
                          <td className="py-2 pr-3 font-medium text-[var(--ros-ink)]">
                            {r.publicReference}
                          </td>
                          <td className="py-2 px-3 text-[var(--ros-ink)]">
                            {formatDate(r.serviceStart)}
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
