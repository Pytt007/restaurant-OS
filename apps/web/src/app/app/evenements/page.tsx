"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { CameraQrScannerModal } from "@/components/CameraQrScannerModal";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { formatXofPrice } from "@/components/PublicDigitalMenuView";
import { useMeSession } from "@/hooks/useMeSession";
import { getIntlLocale, useI18n } from "@/lib/i18n";
import type {
  RestaurantEventCategoryDto,
  RestaurantEventDto,
  StaffEventAttendeeDto,
} from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  FieldInput,
  FieldSelect,
  LoadingSkeleton,
  NeutralBadge,
  PageHeader,
  StatusBadge,
  getActionButtonClassName,
} from "@ros/ui";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

interface StaffEventsOverviewResponse {
  migrationReady: boolean;
  restaurantSlug: string;
  timezone: string;
  permissions: { canWrite: boolean; canCheckIn: boolean };
  kpis: {
    upcomingEventsCount: number;
    ticketsBookedSeats: number;
    confirmedRevenueXof: number;
    checkedInTicketsCount: number;
  };
  events: RestaurantEventDto[];
  attendees: StaffEventAttendeeDto[];
}

const EVENT_CATEGORIES: Array<{
  code: RestaurantEventCategoryDto;
  fr: string;
  en: string;
}> = [
  { code: "brunch", fr: "Brunch", en: "Brunch" },
  { code: "live_music", fr: "Live Music & Acoustique", en: "Live Music & Acoustic" },
  { code: "tasting_menu", fr: "Menu Dégustation", en: "Tasting Menu" },
  { code: "gala", fr: "Soirée de Gala / Réveillon", en: "Gala / New Year's Eve" },
  { code: "afterwork", fr: "Afterwork & Lounge", en: "Afterwork & Lounge" },
  { code: "special", fr: "Événement spécial", en: "Special Event" },
];

function defaultEventDateInput(offsetDays = 4): string {
  const d = new Date(Date.now() + offsetDays * 86_400_000);
  return d.toISOString().slice(0, 10);
}

function formatEventDateTime(iso: string, timeZone: string, locale: "fr" | "en"): string {
  try {
    return new Intl.DateTimeFormat(getIntlLocale(locale), {
      timeZone,
      weekday: "short",
      day: "2-digit",
      month: "short",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}

export default function StaffEventsPage() {
  const { me, loading: meLoading } = useMeSession();
  const { locale, tr, isEn } = useI18n();
  const restaurantId = me?.activeRestaurantId ?? null;

  const [data, setData] = useState<StaffEventsOverviewResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "danger";
    message: string;
  } | null>(null);

  // Contrôle rapide de billet QR (EVT-...)
  const [scanCode, setScanCode] = useState("");
  const [qrModalOpen, setQrModalOpen] = useState(false);

  // Formulaire de création d'événement
  const [titleFr, setTitleFr] = useState("");
  const [titleEn, setTitleEn] = useState("");
  const [descriptionFr, setDescriptionFr] = useState("");
  const [category, setCategory] = useState<RestaurantEventCategoryDto>("brunch");
  const [eventDate, setEventDate] = useState(() => defaultEventDateInput(4));
  const [startTime, setStartTime] = useState("11:30");
  const [endTime, setEndTime] = useState("16:00");
  const [capacitySeats, setCapacitySeats] = useState("60");
  const [pricePerGuestXof, setPricePerGuestXof] = useState("20000");
  const [prepaymentRequired, setPrepaymentRequired] = useState(true);
  const [dressCode, setDressCode] = useState("");

  const loadData = useCallback(async () => {
    if (!restaurantId) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/events`, {
        cache: "no-store",
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: StaffEventsOverviewResponse;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Impossible de charger les événements.");
      }
      setData(json.data);
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur de chargement.",
      });
    } finally {
      setLoading(false);
    }
  }, [restaurantId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  async function handleCreateEvent(e: FormEvent) {
    e.preventDefault();
    if (!restaurantId || !titleFr.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const startsAtIso = `${eventDate}T${startTime}:00Z`;
      let endDateStr = eventDate;
      if (endTime <= startTime) {
        const nextD = new Date(`${eventDate}T00:00:00Z`);
        nextD.setUTCDate(nextD.getUTCDate() + 1);
        endDateStr = nextD.toISOString().slice(0, 10);
      }
      const endsAtIso = `${endDateStr}T${endTime}:00Z`;

      const res = await fetch(`/api/v1/restaurants/${restaurantId}/events`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          titleFr: titleFr.trim(),
          titleEn: titleEn.trim() || null,
          descriptionFr: descriptionFr.trim() || null,
          category,
          startsAt: startsAtIso,
          endsAt: endsAtIso,
          capacitySeats: Number(capacitySeats) || 40,
          pricePerGuestXof: Number(pricePerGuestXof) || 0,
          prepaymentRequired,
          dressCode: dressCode.trim() || null,
          isPublished: true,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        throw new Error(json.error?.message ?? "Impossible de publier l'événement.");
      }
      setTitleFr("");
      setTitleEn("");
      setDescriptionFr("");
      setDressCode("");
      await loadData();
      setFeedback({
        type: "success",
        message: tr(
          "Événement publié sur votre page publique et connu de l'Agent IA WhatsApp !",
          "Event published on your public page and synced with the WhatsApp AI Agent!",
        ),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleTogglePublish(eventId: string, nextPublished: boolean) {
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/events/${eventId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ isPublished: nextPublished }),
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(json.error?.message ?? "Mise à jour impossible.");
      }
      await loadData();
      setFeedback({
        type: "success",
        message: nextPublished
          ? tr("Événement republié.", "Event republished.")
          : tr("Événement mis en pause.", "Event unpublished."),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleDeleteEvent(eventId: string) {
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/events/${eventId}`, {
        method: "DELETE",
      });
      if (!res.ok) {
        const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
        throw new Error(json.error?.message ?? "Suppression impossible.");
      }
      await loadData();
      setFeedback({
        type: "success",
        message: tr("Événement supprimé.", "Event deleted."),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleCheckInTicket(codeToValidate: string) {
    if (!restaurantId || !codeToValidate.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/events/check-in-ticket`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: codeToValidate.trim().toUpperCase() }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: {
          ticketCode: string;
          eventTitle: string;
          guestName: string;
          seatsCount: number;
          alreadyCheckedIn: boolean;
        };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Billet invalide.");
      }
      setScanCode("");
      await loadData();
      setFeedback({
        type: json.data.alreadyCheckedIn ? "danger" : "success",
        message: json.data.alreadyCheckedIn
          ? tr(
              `Attention : le billet ${json.data.ticketCode} (${json.data.guestName}) avait déjà été validé à l'entrée.`,
              `Warning: ticket ${json.data.ticketCode} (${json.data.guestName}) was already scanned at entry.`,
            )
          : tr(
              `Entrée validée ✓ — ${json.data.guestName} (${json.data.seatsCount} place(s)) pour « ${json.data.eventTitle} ».`,
              `Entry checked in ✓ — ${json.data.guestName} (${json.data.seatsCount} seats) for "${json.data.eventTitle}".`,
            ),
      });
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur de contrôle billet.",
      });
    } finally {
      setBusy(false);
    }
  }

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4 p-6">
        <Card className="flex flex-col gap-3 p-5">
          <LoadingSkeleton className="h-6 w-52" />
          <LoadingSkeleton className="h-4 w-72 max-w-full" />
        </Card>
      </div>
    );
  }

  return (
    <AppShellL02 me={me}>
      <div className="flex flex-col gap-6">
        <PageHeader
          eyebrow={tr("Vague 4 · Revenus & Soirées", "Wave 4 · Revenue & Special Nights")}
          title={tr(
            "Événements, Brunchs & Billetterie Mobile Money",
            "Events, Brunches & Mobile Money Ticketing",
          )}
          description={tr(
            "Vendez vos brunchs, concerts acoustiques, menus dégustation et soirées spéciales avec paiement Mobile Money Jèko (Wave, Orange, MTN, Moov, Djamo) et billet QR code de contrôle d'entrée.",
            "Sell your brunches, live acoustic nights, tasting menus, and special events with Jèko Mobile Money prepayment and QR ticket entry check-in.",
          )}
          {...(data?.restaurantSlug
            ? {
                actions: (
                  <Link
                    href={`/r/${encodeURIComponent(data.restaurantSlug)}`}
                    target="_blank"
                    rel="noopener noreferrer"
                    className={getActionButtonClassName("secondary")}
                  >
                    {tr("Voir sur la page publique ↗", "View on public page ↗")}
                  </Link>
                ),
              }
            : {})}
        />

        <FloatingFeedbackToast
          variant={feedback?.type ?? "success"}
          message={feedback?.message ?? null}
          onDismiss={() => setFeedback(null)}
        />

        {loading && !data ? (
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-4">
            <LoadingSkeleton className="h-28" />
            <LoadingSkeleton className="h-28" />
            <LoadingSkeleton className="h-28" />
            <LoadingSkeleton className="h-28" />
          </div>
        ) : !data ? (
          <AlertBanner variant="danger">
            {tr("Impossible de charger les événements.", "Unable to load events.")}
          </AlertBanner>
        ) : (
          <>
            {!data.migrationReady ? (
              <AlertBanner variant="pending">
                {tr(
                  "La migration SQL 0022 (Vague 4) doit être appliquée pour activer la billetterie événementielle.",
                  "SQL migration 0022 (Wave 4) must be applied to activate event ticketing.",
                )}
              </AlertBanner>
            ) : null}

            {/* KPIs Billetterie */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Card className="p-4">
                <p className="text-xs font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("Événements à venir", "Upcoming events")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-ink)]">
                  {data.kpis.upcomingEventsCount}
                </p>
              </Card>
              <Card className="p-4">
                <p className="text-xs font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("Places réservées", "Seats booked")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-ink)]">
                  {data.kpis.ticketsBookedSeats}
                </p>
              </Card>
              <Card className="p-4">
                <p className="text-xs font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("CA Billetterie confirmé", "Confirmed ticket revenue")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-brand-primary)]">
                  {formatXofPrice(data.kpis.confirmedRevenueXof)}
                </p>
              </Card>
              <Card className="p-4">
                <p className="text-xs font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("Billets scannés à l'entrée", "Checked-in tickets")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-ink)]">
                  {data.kpis.checkedInTicketsCount}
                </p>
              </Card>
            </div>

            {/* Contrôle d'entrée rapide par code billet QR + Création d'événement */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              <Card className="flex flex-col justify-between gap-4 p-5">
                <div>
                  <div className="flex items-center justify-between gap-2">
                    <h2 className="text-base font-bold text-[var(--ros-ink)]">
                      {tr("Contrôle d'entrée Billet QR", "QR Ticket Entry Check-in")}
                    </h2>
                    <ActionButton
                      variant="accent"
                      className="min-h-[34px] px-3 py-1 text-xs"
                      disabled={!data.permissions.canCheckIn || busy || !data.migrationReady}
                      onClick={() => setQrModalOpen(true)}
                    >
                      {tr("📷 Scanner QR", "📷 Scan QR")}
                    </ActionButton>
                  </div>
                  <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                    {tr(
                      "Saisissez ou scannez le code billet du client (ex. EVT-9K3P7W2Q) pour vérifier son règlement Mobile Money et valider son entrée.",
                      "Enter or scan the guest's ticket code (e.g. EVT-9K3P7W2Q) to verify Mobile Money payment and check them in.",
                    )}
                  </p>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleCheckInTicket(scanCode);
                    }}
                    className="mt-4 flex flex-col gap-3"
                  >
                    <FieldInput
                      id="event-ticket-scan-input"
                      label={tr("Code Billet (EVT-…)", "Ticket Code (EVT-…)")}
                      placeholder="EVT-XXXXXXXX"
                      value={scanCode}
                      disabled={!data.permissions.canCheckIn || busy || !data.migrationReady}
                      onChange={(e) => setScanCode(e.target.value.toUpperCase())}
                    />
                    <ActionButton
                      type="submit"
                      variant="primary"
                      disabled={
                        !data.permissions.canCheckIn ||
                        busy ||
                        !scanCode.trim() ||
                        !data.migrationReady
                      }
                    >
                      {tr("Valider l'entrée du billet", "Validate ticket entry")}
                    </ActionButton>
                  </form>
                </div>

                <div className="rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3 text-xs text-[var(--ros-text-muted)]">
                  {tr(
                    "Astuce : vos hôtesses peuvent aussi scanner les codes EVT-… et ROS-… directement depuis le cockpit « Service en direct ».",
                    "Tip: your hosts can also check in EVT-… and ROS-… codes directly from the 'Live Floor' tablet screen.",
                  )}
                </div>

                <CameraQrScannerModal
                  open={qrModalOpen}
                  onClose={() => setQrModalOpen(false)}
                  onCodeDetected={(code) => {
                    setQrModalOpen(false);
                    setScanCode(code);
                    void handleCheckInTicket(code);
                  }}
                />
              </Card>

              {data.permissions.canWrite && data.migrationReady ? (
                <Card className="p-5 lg:col-span-2">
                  <h2 className="text-base font-bold text-[var(--ros-ink)]">
                    {tr("Créer un événement ou un brunch prépayé", "Create an event or prepaid brunch")}
                  </h2>
                  <form
                    onSubmit={(e) => void handleCreateEvent(e)}
                    className="mt-3 flex flex-col gap-3"
                  >
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <FieldInput
                        id="ev-title-fr"
                        label={tr("Titre de l'événement (FR) *", "Event title (FR) *")}
                        placeholder={tr(
                          "Ex. Grand Brunch Lagune & Live Acoustique",
                          "E.g. Lagoon Sunday Brunch & Live Acoustic",
                        )}
                        value={titleFr}
                        required
                        onChange={(e) => setTitleFr(e.target.value)}
                      />
                      <FieldInput
                        id="ev-title-en"
                        label={tr("Titre (EN, optionnel)", "Title (EN, optional)")}
                        placeholder="E.g. Lagoon Sunday Brunch"
                        value={titleEn}
                        onChange={(e) => setTitleEn(e.target.value)}
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-4">
                      <FieldSelect
                        id="ev-category"
                        label={tr("Format", "Category")}
                        value={category}
                        onChange={(e) =>
                          setCategory(e.target.value as RestaurantEventCategoryDto)
                        }
                      >
                        {EVENT_CATEGORIES.map((c) => (
                          <option key={c.code} value={c.code}>
                            {isEn ? c.en : c.fr}
                          </option>
                        ))}
                      </FieldSelect>

                      <FieldInput
                        id="ev-date"
                        type="date"
                        label={tr("Date *", "Date *")}
                        value={eventDate}
                        required
                        onChange={(e) => setEventDate(e.target.value)}
                      />
                      <FieldInput
                        id="ev-start-time"
                        type="time"
                        label={tr("Début *", "Start *")}
                        value={startTime}
                        required
                        onChange={(e) => setStartTime(e.target.value)}
                      />
                      <FieldInput
                        id="ev-end-time"
                        type="time"
                        label={tr("Fin *", "End *")}
                        value={endTime}
                        required
                        onChange={(e) => setEndTime(e.target.value)}
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <FieldInput
                        id="ev-capacity"
                        type="number"
                        min={1}
                        max={2000}
                        label={tr("Jauge totale (places) *", "Total capacity (seats) *")}
                        value={capacitySeats}
                        required
                        onChange={(e) => setCapacitySeats(e.target.value)}
                      />
                      <FieldInput
                        id="ev-price-xof"
                        type="number"
                        min={0}
                        step={500}
                        label={tr(
                          "Tarif / personne (FCFA, 0 = gratuit)",
                          "Price / guest (XOF, 0 = free)",
                        )}
                        value={pricePerGuestXof}
                        required
                        onChange={(e) => setPricePerGuestXof(e.target.value)}
                      />
                      <FieldInput
                        id="ev-dress-code"
                        label={tr("Dress code (optionnel)", "Dress code (optional)")}
                        placeholder={tr("Ex. Tenue blanche & chic", "E.g. All-white chic")}
                        value={dressCode}
                        onChange={(e) => setDressCode(e.target.value)}
                      />
                    </div>

                    <FieldInput
                      id="ev-desc-fr"
                      label={tr("Programme & inclusions", "Program & inclusions")}
                      placeholder={tr(
                        "Ex. Buffet à volonté, grillades au feu de bois, coupe d'accueil et concert live.",
                        "E.g. All-you-can-eat buffet, charcoal grills, welcome drink & live music.",
                      )}
                      value={descriptionFr}
                      onChange={(e) => setDescriptionFr(e.target.value)}
                    />

                    <div className="flex flex-wrap items-center justify-between gap-3 pt-1">
                      <button
                        type="button"
                        onClick={() => setPrepaymentRequired((v) => !v)}
                        className="flex items-center gap-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3.5 py-2 text-left text-xs font-semibold text-[var(--ros-ink)] transition hover:border-[var(--ros-brand-primary)]"
                      >
                        <span
                          className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition ${
                            prepaymentRequired
                              ? "bg-[var(--ros-brand-primary)]"
                              : "bg-[var(--ros-border)]"
                          }`}
                        >
                          <span
                            className={`h-4 w-4 rounded-full bg-white transition ${
                              prepaymentRequired ? "translate-x-4" : "translate-x-0"
                            }`}
                          />
                        </span>
                        <span>
                          {tr(
                            "Exiger le prépaiement Mobile Money Jèko pour valider le billet QR",
                            "Require Jèko Mobile Money prepayment to activate QR ticket",
                          )}
                        </span>
                      </button>
                      <ActionButton type="submit" variant="primary" disabled={busy}>
                        {tr("Publier l'événement", "Publish event")}
                      </ActionButton>
                    </div>
                  </form>
                </Card>
              ) : null}
            </div>

            {/* Liste des événements */}
            <Card className="p-5">
              <h2 className="text-base font-bold text-[var(--ros-ink)]">
                {tr("Programmation & jauges en temps réel", "Events lineup & live capacity")}
              </h2>
              {data.events.length === 0 ? (
                <p className="mt-2 text-sm text-[var(--ros-text-muted)]">
                  {tr(
                    "Aucun événement créé pour le moment. Lancez votre premier brunch ou soirée live ci-dessus.",
                    "No events created yet. Launch your first brunch or live night above.",
                  )}
                </p>
              ) : (
                <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
                  {data.events.map((ev) => {
                    const catLabel =
                      EVENT_CATEGORIES.find((c) => c.code === ev.category)?.[
                        isEn ? "en" : "fr"
                      ] ?? ev.category;
                    const fillPct = Math.min(
                      100,
                      Math.round((ev.bookedSeats / Math.max(1, ev.capacitySeats)) * 100),
                    );
                    return (
                      <div
                        key={ev.id}
                        className="flex flex-col justify-between gap-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4"
                      >
                        <div>
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <NeutralBadge>{catLabel}</NeutralBadge>
                            {ev.isPublished ? (
                              <StatusBadge variant="success">
                                {tr("Publié", "Published")}
                              </StatusBadge>
                            ) : (
                              <StatusBadge variant="pending">
                                {tr("Brouillon", "Paused")}
                              </StatusBadge>
                            )}
                          </div>
                          <h3 className="mt-2 text-lg font-bold text-[var(--ros-ink)]">
                            {isEn && ev.titleEn ? ev.titleEn : ev.titleFr}
                          </h3>
                          <p className="mt-0.5 text-xs font-medium text-[var(--ros-text-muted)]">
                            {formatEventDateTime(ev.startsAt, data.timezone, locale)}
                          </p>
                          {ev.descriptionFr ? (
                            <p className="mt-1.5 text-xs text-[var(--ros-text-muted)]">
                              {ev.descriptionFr}
                            </p>
                          ) : null}
                        </div>

                        <div className="flex flex-col gap-2 border-t border-[var(--ros-border)] pt-3">
                          <div className="flex items-center justify-between text-xs font-semibold">
                            <span className="text-[var(--ros-ink)]">
                              {ev.bookedSeats} / {ev.capacitySeats}{" "}
                              {tr("places", "seats")} ({fillPct}%)
                            </span>
                            <span className="text-[var(--ros-brand-primary)]">
                              {ev.pricePerGuestXof > 0
                                ? `${ev.pricePerGuestXof.toLocaleString("fr-FR")} FCFA / pers.`
                                : tr("Entrée libre", "Free entry")}
                            </span>
                          </div>
                          <div className="h-2 w-full overflow-hidden rounded-full bg-[var(--ros-border)]">
                            <div
                              className="h-full rounded-full bg-[var(--ros-brand-accent)] transition-all"
                              style={{ width: `${fillPct}%` }}
                            />
                          </div>

                          {data.permissions.canWrite ? (
                            <div className="mt-1 flex flex-wrap justify-end gap-2">
                              <ActionButton
                                variant="secondary"
                                className="min-h-[30px] px-2.5 py-1 text-xs"
                                disabled={busy}
                                onClick={() =>
                                  void handleTogglePublish(ev.id, !ev.isPublished)
                                }
                              >
                                {ev.isPublished
                                  ? tr("Mettre en pause", "Pause")
                                  : tr("Publier", "Publish")}
                              </ActionButton>
                              <ActionButton
                                variant="danger"
                                className="min-h-[30px] px-2.5 py-1 text-xs"
                                disabled={busy}
                                onClick={() => void handleDeleteEvent(ev.id)}
                              >
                                {tr("Supprimer", "Delete")}
                              </ActionButton>
                            </div>
                          ) : null}
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </Card>

            {/* Liste des participants & billets */}
            {data.attendees.length > 0 ? (
              <Card className="p-5">
                <h2 className="text-base font-bold text-[var(--ros-ink)]">
                  {tr("Participants & Billets émis", "Attendees & Issued Tickets")}
                </h2>
                <div className="mt-3 divide-y divide-[var(--ros-border)]">
                  {data.attendees.map((att) => (
                    <div
                      key={att.bookingId}
                      className="flex flex-col justify-between gap-2 py-3 sm:flex-row sm:items-center"
                    >
                      <div>
                        <div className="flex flex-wrap items-center gap-2">
                          <code className="rounded bg-[var(--ros-bg)] px-2 py-0.5 font-mono text-xs font-bold text-[var(--ros-ink)]">
                            {att.ticketCode}
                          </code>
                          <span className="font-semibold text-[var(--ros-ink)]">
                            {att.guestName}
                          </span>
                          <span className="text-xs text-[var(--ros-text-muted)]">
                            · {att.seatsCount} {tr("place(s)", "seat(s)")} ·{" "}
                            {formatXofPrice(att.totalAmountXof)}
                          </span>
                        </div>
                        <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                          {tr("Réf.", "Ref.")} {att.reservationReference}
                          {att.guestPhone ? ` · ${att.guestPhone}` : ""}
                        </p>
                      </div>

                      <div className="flex items-center gap-2">
                        {att.ticketState === "checked_in" ? (
                          <StatusBadge variant="success">
                            {tr("Entrée validée ✓", "Checked in ✓")}
                          </StatusBadge>
                        ) : att.ticketState === "valid" ? (
                          <>
                            <StatusBadge variant="success">
                              {tr("Billet valide", "Valid ticket")}
                            </StatusBadge>
                            {data.permissions.canCheckIn ? (
                              <ActionButton
                                variant="secondary"
                                className="min-h-[30px] px-2.5 py-1 text-xs"
                                disabled={busy}
                                onClick={() => void handleCheckInTicket(att.ticketCode)}
                              >
                                {tr("Check-in entrée", "Check in")}
                              </ActionButton>
                            ) : null}
                          </>
                        ) : att.ticketState === "pending_payment" ? (
                          <StatusBadge variant="pending">
                            {tr("Attente Mobile Money", "Awaiting Mobile Money")}
                          </StatusBadge>
                        ) : (
                          <StatusBadge variant="danger">
                            {tr("Annulé", "Canceled")}
                          </StatusBadge>
                        )}
                      </div>
                    </div>
                  ))}
                </div>
              </Card>
            ) : null}
          </>
        )}
      </div>
    </AppShellL02>
  );
}
