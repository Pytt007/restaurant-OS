"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { useMeSession } from "@/hooks/useMeSession";
import { getIntlLocale, useI18n } from "@/lib/i18n";
import { PHONE_FIELD_HINT_FR, validatePhoneInputFr } from "@/lib/phone-validation";
import type {
  WaitlistEntryDto,
  WaitlistOverviewData,
  WaitlistStateDto,
} from "@ros/contracts";
import { utcToLocalDateString } from "@ros/domain";
import {
  ActionButton,
  AlertBanner,
  Card,
  DataTable,
  EmptyState,
  FieldInput,
  FieldSelect,
  LoadingSkeleton,
  NeutralBadge,
  PageHeader,
  StatCard,
  StatusBadge,
} from "@ros/ui";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

interface AvailabilitySlotOption {
  startsAt: string;
  serviceName: string;
  available: boolean;
}

export default function WaitlistPage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const { tr, locale } = useI18n();
  const intlLocale = getIntlLocale(locale);
  const restaurantId = me?.activeRestaurantId ?? null;

  const [data, setData] = useState<WaitlistOverviewData | null>(null);
  const [dateFilter, setDateFilter] = useState<string>("");
  const [stateFilter, setStateFilter] = useState<"all" | WaitlistStateDto>("all");
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  // Formulaire d'ajout manuel par l'équipe (téléphone / passage à l'accueil)
  const [showAdd, setShowAdd] = useState(false);
  const [newDate, setNewDate] = useState(() =>
    utcToLocalDateString(new Date(), "Africa/Abidjan"),
  );
  const [newPartySize, setNewPartySize] = useState("2");
  const [newPrefTime, setNewPrefTime] = useState("");
  const [newName, setNewName] = useState("");
  const [newPhone, setNewPhone] = useState("");
  const [newPhoneError, setNewPhoneError] = useState<string | null>(null);
  const [newPhoneSuggestion, setNewPhoneSuggestion] = useState<string | null>(null);
  const [newEmail, setNewEmail] = useState("");
  const [newNotes, setNewNotes] = useState("");

  // Modale de conversion atomique en réservation
  const [convertTarget, setConvertTarget] = useState<WaitlistEntryDto | null>(null);
  const [convertSlots, setConvertSlots] = useState<AvailabilitySlotOption[]>([]);
  const [loadingSlots, setLoadingSlots] = useState(false);
  const [selectedSlotIso, setSelectedSlotIso] = useState<string>("");

  const loadWaitlist = useCallback(async () => {
    if (!restaurantId) return;
    setLoading(true);
    setError(null);
    try {
      const qs = new URLSearchParams();
      if (dateFilter) qs.set("date", dateFilter);
      if (stateFilter !== "all") qs.set("state", stateFilter);
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/waitlist?${qs.toString()}`,
        { credentials: "include" },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: WaitlistOverviewData;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        setError(
          json.error?.message ??
            tr(
              "Impossible de charger la liste d'attente.",
              "Unable to load waitlist.",
            ),
        );
        return;
      }
      setData(json.data);
    } catch {
      setError(
        tr(
          "Erreur réseau lors du chargement de la liste d'attente.",
          "Network error while loading waitlist.",
        ),
      );
    } finally {
      setLoading(false);
    }
  }, [restaurantId, dateFilter, stateFilter, tr]);

  useEffect(() => {
    void loadWaitlist();
  }, [loadWaitlist]);

  async function handleAddSubmit(e: FormEvent) {
    e.preventDefault();
    if (!restaurantId) return;
    setError(null);
    setFeedback(null);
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

    setBusyId("create");
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/waitlist`, {
        method: "POST",
        credentials: "include",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          date: newDate,
          partySize: Number(newPartySize),
          preferredTimeLabel: newPrefTime.trim() || null,
          name: newName.trim(),
          phone: normalizedPhone,
          email: newEmail.trim() || null,
          notes: newNotes.trim() || null,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!res.ok) {
        setError(
          json.error?.message ??
            tr("Impossible d'ajouter le client.", "Unable to add guest to waitlist."),
        );
        return;
      }
      setNewName("");
      setNewPhone("");
      setNewEmail("");
      setNewPrefTime("");
      setNewNotes("");
      setShowAdd(false);
      setFeedback(
        tr(
          "Client inscrit sur la liste d'attente.",
          "Guest added to the waitlist.",
        ),
      );
      await loadWaitlist();
    } finally {
      setBusyId(null);
    }
  }

  async function handleNotify(entry: WaitlistEntryDto) {
    if (!restaurantId) return;
    setBusyId(entry.id);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/waitlist/${entry.id}/notify`,
        { method: "POST", credentials: "include" },
      );
      const json = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!res.ok) {
        setError(
          json.error?.message ??
            tr("Échec de la notification.", "Failed to notify guest."),
        );
        return;
      }
      setFeedback(
        entry.guestEmail
          ? tr(
              `Alerte « Table libérée » envoyée à ${entry.guestName}.`,
              `'Table available' alert sent to ${entry.guestName}.`,
            )
          : tr(
              `${entry.guestName} marqué comme notifié (contactez-le au ${entry.guestPhoneE164 ?? "téléphone"}).`,
              `${entry.guestName} marked as notified (call ${entry.guestPhoneE164 ?? "phone"}).`,
            ),
      );
      await loadWaitlist();
    } finally {
      setBusyId(null);
    }
  }

  async function handleCancel(entry: WaitlistEntryDto) {
    if (!restaurantId) return;
    setBusyId(entry.id);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/waitlist/${entry.id}/cancel`,
        { method: "POST", credentials: "include" },
      );
      if (res.ok) {
        setFeedback(
          tr("Demande annulée.", "Waitlist entry canceled."),
        );
        await loadWaitlist();
      }
    } finally {
      setBusyId(null);
    }
  }

  async function openConvertModal(entry: WaitlistEntryDto) {
    if (!restaurantId) return;
    setConvertTarget(entry);
    setConvertSlots([]);
    setSelectedSlotIso("");
    setLoadingSlots(true);
    try {
      const qs = new URLSearchParams({
        date: entry.requestedDate,
        partySize: String(entry.partySize),
      });
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/availability?${qs.toString()}`,
        { credentials: "include" },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: { slots?: AvailabilitySlotOption[] };
      };
      const avail = (json.data?.slots ?? []).filter((s) => s.available);
      setConvertSlots(avail);
      if (avail[0]) {
        setSelectedSlotIso(avail[0].startsAt);
      }
    } finally {
      setLoadingSlots(false);
    }
  }

  async function handleConfirmConvert() {
    if (!restaurantId || !convertTarget || !selectedSlotIso) return;
    setBusyId(convertTarget.id);
    setError(null);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/waitlist/${convertTarget.id}/convert`,
        {
          method: "POST",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ startsAt: selectedSlotIso }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: { reservation?: { publicReference?: string } };
        error?: { message?: string };
      };
      if (!res.ok) {
        setError(
          json.error?.message ??
            tr(
              "Impossible de convertir en réservation.",
              "Unable to convert to reservation.",
            ),
        );
        return;
      }
      const ref = json.data?.reservation?.publicReference ?? "";
      setFeedback(
        tr(
          `Demande convertie en réservation confirmée ${ref} !`,
          `Converted into reservation ${ref}!`,
        ),
      );
      setConvertTarget(null);
      await loadWaitlist();
    } finally {
      setBusyId(null);
    }
  }

  function formatSlotTime(iso: string, tz: string): string {
    try {
      return new Intl.DateTimeFormat(intlLocale, {
        timeZone: tz,
        hour: "2-digit",
        minute: "2-digit",
        hour12: false,
      }).format(new Date(iso));
    } catch {
      return iso.slice(11, 16);
    }
  }

  function renderStateBadge(state: WaitlistStateDto) {
    switch (state) {
      case "waiting":
        return <StatusBadge variant="pending">{tr("En attente", "Waiting")}</StatusBadge>;
      case "notified":
        return <StatusBadge variant="success">{tr("Notifié", "Notified")}</StatusBadge>;
      case "converted":
        return <StatusBadge variant="success">{tr("Converti", "Converted")}</StatusBadge>;
      case "canceled":
        return <NeutralBadge>{tr("Annulé", "Canceled")}</NeutralBadge>;
      case "expired":
      default:
        return <NeutralBadge>{tr("Expiré", "Expired")}</NeutralBadge>;
    }
  }

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4">
        <Card className="flex flex-col gap-3">
          <LoadingSkeleton className="h-6 w-52" />
          <LoadingSkeleton className="h-4 w-72 max-w-full" />
        </Card>
      </div>
    );
  }

  const tz = data?.restaurant.timezone ?? "Africa/Abidjan";

  return (
    <AppShellL02 me={me}>
      <div className="space-y-6">
        <PageHeader
          eyebrow={tr("Au quotidien", "Daily operations")}
          title={tr("Liste d'attente", "Waitlist")}
          description={tr(
            "Captez les clients lorsque le service est complet, alertez-les dès qu'une table se libère ou convertissez-les en réservation en un clic.",
            "Capture guests when a service is full, alert them as soon as a table opens, or convert them into a live booking in one click.",
          )}
          actions={
            data?.permissions.canWrite ? (
              <ActionButton
                variant="primary"
                onClick={() => setShowAdd((prev) => !prev)}
              >
                {showAdd
                  ? tr("Fermer", "Close")
                  : tr("+ Ajouter un client", "+ Add to waitlist")}
              </ActionButton>
            ) : undefined
          }
        />

        {meError ? <AlertBanner variant="danger">{meError}</AlertBanner> : null}
        {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}
        {feedback ? <AlertBanner variant="success">{feedback}</AlertBanner> : null}

        {!restaurantId ? (
          <AlertBanner variant="pending">
            {tr(
              "Sélectionnez un restaurant actif pour gérer la liste d'attente.",
              "Select an active restaurant to manage the waitlist.",
            )}
          </AlertBanner>
        ) : (
          <>
            <section className="grid gap-4 sm:grid-cols-3">
              <StatCard
                label={tr("En attente", "Waiting")}
                value={data?.kpis.waitingCount ?? 0}
                detail={tr("Prêts à être alertés", "Ready to be notified")}
              />
              <StatCard
                label={tr("Notifiés", "Notified")}
                value={data?.kpis.notifiedCount ?? 0}
                detail={tr("Alerte table envoyée", "Table alert sent")}
              />
              <StatCard
                label={tr("Convertis en réservation", "Converted to bookings")}
                value={data?.kpis.convertedCount ?? 0}
                detail={tr("Tables sauvées", "Recovered tables")}
              />
            </section>

            {showAdd && data?.permissions.canWrite ? (
              <Card>
                <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                  {tr(
                    "Inscrire un client sur la liste d'attente",
                    "Add guest to waitlist",
                  )}
                </h2>
                <form
                  onSubmit={(e) => void handleAddSubmit(e)}
                  className="mt-4 grid gap-4 sm:grid-cols-3"
                >
                  <FieldInput
                    id="staff-wl-date"
                    label={tr("Date souhaitée", "Requested date")}
                    type="date"
                    value={newDate}
                    onChange={(e) => setNewDate(e.target.value)}
                    required
                  />
                  <FieldSelect
                    id="staff-wl-party"
                    label={tr("Couverts", "Guests")}
                    value={newPartySize}
                    onChange={(e) => setNewPartySize(e.target.value)}
                  >
                    {Array.from({ length: 16 }, (_, i) => i + 1).map((n) => (
                      <option key={n} value={n}>
                        {n}
                      </option>
                    ))}
                  </FieldSelect>
                  <FieldInput
                    id="staff-wl-time"
                    label={tr("Horaire souhaité", "Preferred time")}
                    value={newPrefTime}
                    onChange={(e) => setNewPrefTime(e.target.value)}
                    placeholder="Ex. 20h00"
                  />
                  <FieldInput
                    id="staff-wl-name"
                    label={tr("Nom du client *", "Guest name *")}
                    value={newName}
                    onChange={(e) => setNewName(e.target.value)}
                    required
                  />
                  <div className="flex flex-col gap-1">
                    <FieldInput
                      id="staff-wl-phone"
                      label={tr("Téléphone (E.164)", "Phone (E.164)")}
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
                        className="self-start text-xs font-semibold text-[var(--ros-brand-primary)] hover:underline"
                      >
                        {tr("Appliquer", "Apply")} {newPhoneSuggestion}
                      </button>
                    ) : null}
                  </div>
                  <FieldInput
                    id="staff-wl-email"
                    label={tr("E-mail", "Email")}
                    type="email"
                    value={newEmail}
                    onChange={(e) => setNewEmail(e.target.value)}
                    placeholder="client@exemple.ci"
                  />
                  <div className="sm:col-span-3">
                    <FieldInput
                      id="staff-wl-notes"
                      label={tr("Notes / préférences", "Notes / preferences")}
                      value={newNotes}
                      onChange={(e) => setNewNotes(e.target.value)}
                      placeholder={tr(
                        "Ex. Patiente au bar, préfère terrasse...",
                        "e.g. Waiting at the bar, prefers terrace...",
                      )}
                    />
                  </div>
                  <div className="flex gap-2 sm:col-span-3">
                    <ActionButton type="submit" disabled={busyId === "create"}>
                      {busyId === "create"
                        ? tr("Enregistrement...", "Saving...")
                        : tr("Inscrire en liste d'attente", "Add to waitlist")}
                    </ActionButton>
                    <ActionButton
                      variant="secondary"
                      type="button"
                      onClick={() => setShowAdd(false)}
                    >
                      {tr("Annuler", "Cancel")}
                    </ActionButton>
                  </div>
                </form>
              </Card>
            ) : null}

            <Card>
              <div className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
                <div>
                  <h2 className="text-lg font-semibold text-[var(--ros-ink)]">
                    {tr("File d'attente", "Waitlist queue")}
                  </h2>
                  <p className="text-xs text-[var(--ros-text-muted)]">
                    {tr(
                      "Classée par ordre d'arrivée (premier inscrit, premier servi).",
                      "Ordered by arrival time (first-in, first-served).",
                    )}
                  </p>
                </div>
                <div className="grid gap-3 sm:grid-cols-3 lg:flex lg:items-end">
                  <FieldInput
                    id="wl-filter-date"
                    label={tr("Date", "Date")}
                    type="date"
                    value={dateFilter}
                    onChange={(e) => setDateFilter(e.target.value)}
                  />
                  <FieldSelect
                    id="wl-filter-state"
                    label={tr("Statut", "Status")}
                    value={stateFilter}
                    onChange={(e) =>
                      setStateFilter(e.target.value as "all" | WaitlistStateDto)
                    }
                  >
                    <option value="all">{tr("Tous les statuts", "All statuses")}</option>
                    <option value="waiting">{tr("En attente", "Waiting")}</option>
                    <option value="notified">{tr("Notifiés", "Notified")}</option>
                    <option value="converted">{tr("Convertis", "Converted")}</option>
                    <option value="canceled">{tr("Annulés", "Canceled")}</option>
                  </FieldSelect>
                  <ActionButton
                    variant="secondary"
                    onClick={() => void loadWaitlist()}
                    disabled={loading}
                  >
                    {loading
                      ? tr("Actualisation...", "Refreshing...")
                      : tr("Actualiser", "Refresh")}
                  </ActionButton>
                </div>
              </div>

              {!data || data.entries.length === 0 ? (
                <EmptyState
                  className="mt-4"
                  title={tr("Aucune demande en liste d'attente", "No waitlist entries")}
                  description={tr(
                    "Lorsqu'un créneau en ligne est complet sur votre page /r/ ou que vous ajoutez un client à l'accueil, il apparaît ici.",
                    "When an online slot fills up on your /r/ booking page or you add a walk-in guest, they appear here.",
                  )}
                />
              ) : (
                <div className="mt-4">
                  <DataTable ariaLabel={tr("File d'attente", "Waitlist queue")}>
                    <thead>
                      <tr className="border-b border-[var(--ros-border)] text-xs uppercase text-[var(--ros-text-muted)]">
                        <th className="py-3 pr-3 font-medium">{tr("Client", "Guest")}</th>
                        <th className="py-3 px-3 font-medium">{tr("Date & souhait", "Date & preference")}</th>
                        <th className="py-3 px-3 font-medium">{tr("Couverts", "Guests")}</th>
                        <th className="py-3 px-3 font-medium">{tr("Statut", "Status")}</th>
                        <th className="py-3 pl-3 text-right font-medium">{tr("Actions", "Actions")}</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--ros-border)]">
                      {data.entries.map((entry) => {
                        const isActive =
                          entry.state === "waiting" || entry.state === "notified";
                        const isBusy = busyId === entry.id;
                        return (
                          <tr key={entry.id}>
                            <td className="py-3 pr-3">
                              <p className="font-semibold text-[var(--ros-ink)]">
                                {entry.guestName}{" "}
                                <span className="font-mono text-xs text-[var(--ros-text-muted)]">
                                  ({entry.publicReference})
                                </span>
                              </p>
                              <p className="text-xs text-[var(--ros-text-muted)]">
                                {[entry.guestPhoneE164, entry.guestEmail]
                                  .filter(Boolean)
                                  .join(" · ")}
                              </p>
                              {entry.notesRedacted ? (
                                <p className="mt-0.5 text-xs italic text-[var(--ros-text-muted)]">
                                  “{entry.notesRedacted}”
                                </p>
                              ) : null}
                            </td>
                            <td className="py-3 px-3 text-sm text-[var(--ros-ink)]">
                              <span className="font-semibold">{entry.requestedDate}</span>
                              {entry.preferredServiceName || entry.preferredTimeLabel ? (
                                <p className="text-xs text-[var(--ros-text-muted)]">
                                  {[entry.preferredServiceName, entry.preferredTimeLabel]
                                    .filter(Boolean)
                                    .join(" · ")}
                                </p>
                              ) : null}
                            </td>
                            <td className="py-3 px-3 font-semibold text-[var(--ros-ink)]">
                              {entry.partySize}
                            </td>
                            <td className="py-3 px-3">{renderStateBadge(entry.state)}</td>
                            <td className="py-3 pl-3 text-right">
                              {isActive && data.permissions.canWrite ? (
                                <div className="flex flex-wrap justify-end gap-1.5">
                                  <ActionButton
                                    variant="secondary"
                                    disabled={isBusy}
                                    onClick={() => void handleNotify(entry)}
                                  >
                                    {tr("Notifier", "Notify")}
                                  </ActionButton>
                                  <ActionButton
                                    variant="primary"
                                    disabled={isBusy}
                                    onClick={() => void openConvertModal(entry)}
                                  >
                                    {tr("Convertir en résa", "Convert to booking")}
                                  </ActionButton>
                                  <ActionButton
                                    variant="secondary"
                                    disabled={isBusy}
                                    onClick={() => void handleCancel(entry)}
                                  >
                                    {tr("Annuler", "Cancel")}
                                  </ActionButton>
                                </div>
                              ) : entry.convertedReservationId ? (
                                <Link
                                  href={`/app/reservations?reservationId=${entry.convertedReservationId}`}
                                  className="text-xs font-semibold text-[var(--ros-brand-primary)] hover:underline"
                                >
                                  {tr("Voir réservation →", "View booking →")}
                                </Link>
                              ) : (
                                <span className="text-xs text-[var(--ros-text-muted)]">—</span>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </DataTable>
                </div>
              )}
            </Card>
          </>
        )}

        {convertTarget ? (
          <div
            role="dialog"
            aria-modal="true"
            aria-label={tr("Convertir en réservation", "Convert to reservation")}
            className="ros-anim-backdrop fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4 backdrop-blur-[2px]"
            onClick={() => setConvertTarget(null)}
          >
            <div
              className="ros-anim-modal w-full max-w-md rounded-[18px] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-6 text-[var(--ros-ink)] shadow-2xl"
              onClick={(e) => e.stopPropagation()}
            >
              <h3 className="text-base font-bold text-[var(--ros-ink)]">
                {tr("Convertir en réservation", "Convert to confirmed booking")}
              </h3>
              <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                {convertTarget.guestName} · {convertTarget.partySize}{" "}
                {tr("couverts", "guests")} · {convertTarget.requestedDate}
              </p>

              <div className="mt-4">
                {loadingSlots ? (
                  <LoadingSkeleton className="h-10 w-full" />
                ) : convertSlots.length === 0 ? (
                  <AlertBanner variant="pending">
                    {tr(
                      "Aucun créneau libre actuellement pour ce nombre de couverts à cette date. Libérez d'abord une table ou ajustez les disponibilités.",
                      "No open slot is currently available for this party size on this date. Free up a table first.",
                    )}
                  </AlertBanner>
                ) : (
                  <FieldSelect
                    id="wl-convert-slot"
                    label={tr("Choisissez un créneau libre", "Select an open time slot")}
                    value={selectedSlotIso}
                    onChange={(e) => setSelectedSlotIso(e.target.value)}
                  >
                    {convertSlots.map((sl) => (
                      <option key={sl.startsAt} value={sl.startsAt}>
                        {formatSlotTime(sl.startsAt, tz)} — {sl.serviceName}
                      </option>
                    ))}
                  </FieldSelect>
                )}
              </div>

              <div className="mt-5 flex justify-end gap-2">
                <ActionButton
                  variant="secondary"
                  onClick={() => setConvertTarget(null)}
                >
                  {tr("Fermer", "Close")}
                </ActionButton>
                <ActionButton
                  variant="primary"
                  disabled={!selectedSlotIso || busyId === convertTarget.id}
                  onClick={() => void handleConfirmConvert()}
                >
                  {busyId === convertTarget.id
                    ? tr("Conversion...", "Converting...")
                    : tr("Créer la réservation", "Create booking")}
                </ActionButton>
              </div>
            </div>
          </div>
        ) : null}

        <FloatingFeedbackToast
          variant={error ? "danger" : "success"}
          message={error ?? feedback}
        />
      </div>
    </AppShellL02>
  );
}
