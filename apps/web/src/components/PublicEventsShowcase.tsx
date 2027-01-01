"use client";

import { getIntlLocale, useI18n } from "@/lib/i18n";
import {
  PHONE_FIELD_HINT_FR,
  validatePhoneInputFr,
} from "@/lib/phone-validation";
import type {
  DayPassOfferDto,
  DepositPaymentMethodDto,
  RestaurantEventDto,
} from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  FieldInput,
  FieldSelect,
  NeutralBadge,
  StatusBadge,
  getActionButtonClassName,
} from "@ros/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

const CATEGORY_LABELS: Record<string, { fr: string; en: string }> = {
  brunch: { fr: "Brunch", en: "Brunch" },
  live_music: { fr: "Live Music", en: "Live Music" },
  tasting_menu: { fr: "Menu Dégustation", en: "Tasting Menu" },
  gala: { fr: "Soirée de Gala", en: "Gala Night" },
  afterwork: { fr: "Afterwork", en: "Afterwork" },
  special: { fr: "Événement spécial", en: "Special Event" },
};

function formatEventStart(iso: string, timeZone: string, locale: "fr" | "en"): string {
  try {
    return new Intl.DateTimeFormat(getIntlLocale(locale), {
      timeZone,
      weekday: "short",
      day: "2-digit",
      month: "long",
      hour: "2-digit",
      minute: "2-digit",
      hour12: false,
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}

export function PublicEventsShowcase({
  slug,
  timezone,
  hasDigitalMenu,
  displaySection = "all",
  disabled = false,
  onCountsChange,
}: {
  slug: string;
  timezone: string;
  hasDigitalMenu?: boolean;
  displaySection?: "all" | "none" | "events" | "daypass";
  disabled?: boolean;
  onCountsChange?: (counts: { eventsCount: number; dayPassCount: number }) => void;
}) {
  const { locale, tr, isEn } = useI18n();
  const router = useRouter();
  const [events, setEvents] = useState<RestaurantEventDto[]>([]);
  const [selectedEventId, setSelectedEventId] = useState<string | null>(null);

  // Day-Pass / Beach Club / Piscine (A3)
  const [dayPassDate, setDayPassDate] = useState<string>(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [dayPassOffers, setDayPassOffers] = useState<DayPassOfferDto[]>([]);
  const [selectedOfferId, setSelectedOfferId] = useState<string | null>(null);
  const [dpUnitsCount, setDpUnitsCount] = useState("1");
  const [dpGuestsCount, setDpGuestsCount] = useState("2");

  // Formulaire billet événement
  const [seatsCount, setSeatsCount] = useState("2");
  const [guestName, setGuestName] = useState("");
  const [guestPhone, setGuestPhone] = useState("");
  const [guestEmail, setGuestEmail] = useState("");
  const [paymentMethod, setPaymentMethod] = useState<DepositPaymentMethodDto>("wave");
  const [submitting, setSubmitting] = useState(false);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);

  useEffect(() => {
    if (disabled) return;
    let active = true;
    fetch(`/api/v1/public/restaurants/${encodeURIComponent(slug)}/events`, {
      cache: "no-store",
    })
      .then((r) => r.json())
      .then((json: { data?: { events?: RestaurantEventDto[] } }) => {
        if (active && Array.isArray(json.data?.events)) {
          setEvents(json.data!.events);
        }
      })
      .catch(() => {
        // Non bloquant
      });
    return () => {
      active = false;
    };
  }, [slug, disabled]);

  useEffect(() => {
    if (disabled) return;
    let active = true;
    fetch(
      `/api/v1/public/restaurants/${encodeURIComponent(slug)}/day-pass?date=${encodeURIComponent(dayPassDate)}`,
      { cache: "no-store" },
    )
      .then((r) => r.json())
      .then((json: { data?: { offers?: DayPassOfferDto[] } }) => {
        if (active && Array.isArray(json.data?.offers)) {
          setDayPassOffers(json.data!.offers);
        }
      })
      .catch(() => {
        // Non bloquant
      });
    return () => {
      active = false;
    };
  }, [slug, dayPassDate, disabled]);

  const activeEvent = events.find((e) => e.id === selectedEventId) ?? null;
  const activeDayPassOffer =
    dayPassOffers.find((o) => o.id === selectedOfferId) ?? null;

  useEffect(() => {
    onCountsChange?.({
      eventsCount: events.length,
      dayPassCount: dayPassOffers.length,
    });
  }, [events.length, dayPassOffers.length, onCountsChange]);

  async function handleBookDayPass(e: FormEvent) {
    e.preventDefault();
    if (!activeDayPassOffer) return;
    setErrorMsg(null);
    const phoneCheck = validatePhoneInputFr(guestPhone);
    if (!phoneCheck.valid) {
      setErrorMsg(phoneCheck.message);
      return;
    }
    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/v1/public/restaurants/${encodeURIComponent(slug)}/day-pass/${activeDayPassOffer.id}/book`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            bookingDate: dayPassDate,
            unitsCount: Number(dpUnitsCount) || 1,
            guestsCount: Number(dpGuestsCount) || 2,
            name: guestName.trim(),
            phone: phoneCheck.normalized || guestPhone.trim(),
            email: guestEmail.trim() || null,
            paymentMethod,
          }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: { reservationReference: string; privateToken?: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Réservation Day-Pass impossible.");
      }
      if (json.data.privateToken) {
        router.push(
          `/reservations/${encodeURIComponent(json.data.reservationReference)}#token=${json.data.privateToken}`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Erreur.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleBookEvent(e: FormEvent) {
    e.preventDefault();
    if (!activeEvent) return;
    setErrorMsg(null);

    const phoneCheck = validatePhoneInputFr(guestPhone);
    if (!phoneCheck.valid) {
      setErrorMsg(phoneCheck.message);
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/v1/public/restaurants/${encodeURIComponent(slug)}/events/${activeEvent.id}/book`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            seatsCount: Number(seatsCount) || 2,
            name: guestName.trim(),
            phone: phoneCheck.normalized || guestPhone.trim(),
            email: guestEmail.trim() || null,
            paymentMethod,
          }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: {
          reservationReference: string;
          privateToken?: string;
        };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Réservation du billet impossible.");
      }

      if (json.data.privateToken) {
        router.push(
          `/reservations/${encodeURIComponent(json.data.reservationReference)}#token=${json.data.privateToken}`,
        );
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : "Erreur.");
    } finally {
      setSubmitting(false);
    }
  }

  if (displaySection === "none") {
    return null;
  }

  const showMenuBanner = displaySection === "all" && Boolean(hasDigitalMenu);
  const showEventsSection =
    (displaySection === "all" || displaySection === "events") && events.length > 0;
  const showDayPassSection =
    (displaySection === "all" || displaySection === "daypass") && dayPassOffers.length > 0;

  if (!showMenuBanner && !showEventsSection && !showDayPassSection) {
    return null;
  }

  return (
    <section className="flex flex-col gap-4">
      {/* Bandeau d'accès rapide à la Carte Digitale QR */}
      {showMenuBanner ? (
        <Card className="flex flex-col items-start justify-between gap-3 border-[var(--ros-brand-primary)]/30 p-4 sm:flex-row sm:items-center sm:px-6">
          <div>
            <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
              {tr("Carte & Spécialités", "Menu & Signatures")}
            </p>
            <p className="mt-0.5 text-sm font-semibold text-[var(--ros-ink)]">
              {tr(
                "Découvrez nos plats, boissons et prix en FCFA mis à jour en direct.",
                "Browse our dishes, drinks, and live FCFA prices.",
              )}
            </p>
          </div>
          <Link
            href={`/r/${encodeURIComponent(slug)}/carte`}
            className={getActionButtonClassName("secondary")}
          >
            {tr("Consulter la carte digitale →", "View digital menu →")}
          </Link>
        </Card>
      ) : null}

      {/* Événements & Brunchs à venir */}
      {showEventsSection ? (
        <Card className="p-5 sm:p-6">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                {tr("Événements & Billetterie", "Special Events & Tickets")}
              </p>
              <h2 className="mt-0.5 text-xl font-bold text-[var(--ros-ink)]">
                {tr(
                  "Prochains Brunchs & Soirées Spéciales",
                  "Upcoming Brunches & Special Nights",
                )}
              </h2>
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-2">
            {events.map((ev) => {
              const cat =
                CATEGORY_LABELS[ev.category]?.[isEn ? "en" : "fr"] ?? ev.category;
              const soldOut = ev.remainingSeats <= 0;
              const isSelected = selectedEventId === ev.id;
              return (
                <div
                  key={ev.id}
                  className={`flex flex-col justify-between gap-3 rounded-[var(--ros-radius-control)] border p-4 transition ${
                    isSelected
                      ? "border-[var(--ros-brand-accent)] bg-[var(--ros-surface)] shadow-xs"
                      : "border-[var(--ros-border)] bg-[var(--ros-bg)]"
                  }`}
                >
                  <div>
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <NeutralBadge>{cat}</NeutralBadge>
                      {soldOut ? (
                        <StatusBadge variant="danger">
                          {tr("Complet", "Sold out")}
                        </StatusBadge>
                      ) : (
                        <StatusBadge variant="success">
                          {ev.remainingSeats} {tr("places restantes", "seats left")}
                        </StatusBadge>
                      )}
                    </div>
                    <h3 className="mt-2 text-base font-bold text-[var(--ros-ink)]">
                      {isEn && ev.titleEn ? ev.titleEn : ev.titleFr}
                    </h3>
                    <p className="mt-0.5 text-xs font-medium text-[var(--ros-text-muted)]">
                      {formatEventStart(ev.startsAt, timezone, locale)}
                      {ev.dressCode ? ` · ${ev.dressCode}` : ""}
                    </p>
                    {(isEn ? ev.descriptionEn || ev.descriptionFr : ev.descriptionFr) ? (
                      <p className="mt-1.5 text-xs leading-relaxed text-[var(--ros-text-muted)]">
                        {isEn ? ev.descriptionEn || ev.descriptionFr : ev.descriptionFr}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--ros-border)] pt-3">
                    <span className="text-sm font-bold text-[var(--ros-brand-primary)]">
                      {ev.pricePerGuestXof > 0
                        ? `${ev.pricePerGuestXof.toLocaleString("fr-FR")} FCFA / ${tr("pers.", "guest")}`
                        : tr("Entrée libre sur réservation", "Free entry with booking")}
                    </span>
                    <ActionButton
                      variant={isSelected ? "secondary" : "primary"}
                      className="min-h-[34px] px-3.5 py-1.5 text-xs"
                      disabled={soldOut}
                      onClick={() =>
                        setSelectedEventId(isSelected ? null : ev.id)
                      }
                    >
                      {isSelected
                        ? tr("Fermer", "Close")
                        : tr("Réserver mes billets", "Book tickets")}
                    </ActionButton>
                  </div>
                </div>
              );
            })}
          </div>

          {activeEvent ? (
            <form
              onSubmit={(e) => void handleBookEvent(e)}
              className="mt-5 flex flex-col gap-3.5 rounded-[var(--ros-radius-control)] border border-[var(--ros-brand-primary)]/40 bg-[var(--ros-bg)] p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-bold text-[var(--ros-ink)]">
                  {tr("Réserver pour :", "Book tickets for:")}{" "}
                  {isEn && activeEvent.titleEn
                    ? activeEvent.titleEn
                    : activeEvent.titleFr}
                </h3>
                <span className="text-sm font-bold text-[var(--ros-brand-primary)]">
                  {activeEvent.pricePerGuestXof > 0
                    ? `${(activeEvent.pricePerGuestXof * (Number(seatsCount) || 1)).toLocaleString("fr-FR")} FCFA`
                    : tr("Gratuit", "Free")}
                </span>
              </div>

              {errorMsg ? <AlertBanner variant="danger">{errorMsg}</AlertBanner> : null}

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                <FieldInput
                  id="pub-ev-seats"
                  type="number"
                  min={1}
                  max={Math.min(20, activeEvent.remainingSeats)}
                  label={tr("Nombre de places *", "Number of seats *")}
                  value={seatsCount}
                  required
                  onChange={(e) => setSeatsCount(e.target.value)}
                />
                <FieldInput
                  id="pub-ev-name"
                  label={tr("Votre nom complet *", "Your full name *")}
                  placeholder="Awa Koné"
                  value={guestName}
                  required
                  onChange={(e) => setGuestName(e.target.value)}
                />
                <FieldInput
                  id="pub-ev-phone"
                  type="tel"
                  label={tr("Téléphone Mobile Money / WhatsApp *", "Phone *")}
                  placeholder="+225 07 01 02 03 04"
                  hint={PHONE_FIELD_HINT_FR}
                  value={guestPhone}
                  required
                  onChange={(e) => setGuestPhone(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FieldInput
                  id="pub-ev-email"
                  type="email"
                  label={tr("E-mail (pour recevoir votre billet)", "Email (for ticket delivery)")}
                  placeholder="awa@exemple.ci"
                  value={guestEmail}
                  onChange={(e) => setGuestEmail(e.target.value)}
                />
                {activeEvent.pricePerGuestXof > 0 && activeEvent.prepaymentRequired ? (
                  <FieldSelect
                    id="pub-ev-method"
                    label={tr("Moyen Mobile Money préféré", "Preferred Mobile Money")}
                    value={paymentMethod}
                    onChange={(e) =>
                      setPaymentMethod(e.target.value as DepositPaymentMethodDto)
                    }
                  >
                    <option value="wave">Wave Côte d&apos;Ivoire</option>
                    <option value="orange">Orange Money</option>
                    <option value="mtn">MTN MoMo</option>
                    <option value="moov">Moov Money</option>
                    <option value="djamo">Djamo</option>
                    <option value="card">
                      {tr("Carte Visa / Mastercard (Empreinte CB)", "Visa / Mastercard (Card Hold)")}
                    </option>
                  </FieldSelect>
                ) : null}
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <ActionButton
                  type="button"
                  variant="secondary"
                  onClick={() => setSelectedEventId(null)}
                >
                  {tr("Annuler", "Cancel")}
                </ActionButton>
                <ActionButton type="submit" variant="primary" disabled={submitting}>
                  {submitting
                    ? tr("Émission du billet…", "Issuing ticket…")
                    : activeEvent.pricePerGuestXof > 0 && activeEvent.prepaymentRequired
                      ? tr(
                          "Obtenir mon billet QR & payer par Mobile Money →",
                          "Get my QR ticket & pay via Mobile Money →",
                        )
                      : tr("Obtenir mon billet QR gratuit →", "Get my free QR ticket →")}
                </ActionButton>
              </div>
            </form>
          ) : null}
        </Card>
      ) : null}
      {/* Day-Pass, Piscine, Beach Club & Cabanas VIP (A3) */}
      {showDayPassSection ? (
        <Card className="p-5 sm:p-6">
          <div className="flex flex-wrap items-end justify-between gap-3">
            <div>
              <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
                {tr("Day-Pass · Piscine · Beach Club & Salons VIP", "Day-Pass · Pool · Beach Club & VIP")}
              </p>
              <h2 className="mt-0.5 text-xl font-bold text-[var(--ros-ink)]">
                {tr(
                  "Réservez votre Transat, Lit Balinais ou Cabana",
                  "Book your Sunbed, Daybed or Private Cabana",
                )}
              </h2>
            </div>
            <div className="w-44">
              <FieldInput
                id="pub-dp-date"
                type="date"
                label={tr("Date souhaitée", "Date")}
                value={dayPassDate}
                onChange={(e) => setDayPassDate(e.target.value)}
              />
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
            {dayPassOffers.map((o) => {
              const soldOut = o.remainingUnitsOnDate <= 0;
              const isSelected = selectedOfferId === o.id;
              return (
                <div
                  key={o.id}
                  className={`flex flex-col justify-between gap-3 rounded-[var(--ros-radius-control)] border p-4 transition ${
                    isSelected
                      ? "border-[var(--ros-brand-accent)] bg-[var(--ros-surface)]"
                      : "border-[var(--ros-border)] bg-[var(--ros-bg)]"
                  }`}
                >
                  <div>
                    <div className="flex items-center justify-between gap-2">
                      <NeutralBadge>
                        {o.checkInTime} – {o.checkOutTime}
                      </NeutralBadge>
                      {soldOut ? (
                        <StatusBadge variant="danger">{tr("Complet", "Sold out")}</StatusBadge>
                      ) : (
                        <StatusBadge variant="success">
                          {o.remainingUnitsOnDate} {tr("dispo", "left")}
                        </StatusBadge>
                      )}
                    </div>
                    <h3 className="mt-2 text-base font-bold text-[var(--ros-ink)]">
                      {isEn && o.titleEn ? o.titleEn : o.titleFr}
                    </h3>
                    {(isEn ? o.descriptionEn || o.descriptionFr : o.descriptionFr) ? (
                      <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                        {isEn ? o.descriptionEn || o.descriptionFr : o.descriptionFr}
                      </p>
                    ) : null}
                  </div>

                  <div className="flex flex-col gap-2 border-t border-[var(--ros-border)] pt-3">
                    <div className="flex items-center justify-between text-xs font-bold">
                      <span className="text-[var(--ros-text-muted)]">
                        {o.minimumSpendXof > 0 ? "Minimum Spend" : tr("Accès", "Access")}
                      </span>
                      <span className="text-[var(--ros-brand-primary)]">
                        {o.unitGuaranteeXof.toLocaleString("fr-FR")} FCFA
                      </span>
                    </div>
                    <ActionButton
                      variant={isSelected ? "secondary" : "primary"}
                      className="min-h-[34px] w-full text-xs"
                      disabled={soldOut}
                      onClick={() => setSelectedOfferId(isSelected ? null : o.id)}
                    >
                      {isSelected ? tr("Fermer", "Close") : tr("Réserver cet espace", "Book space")}
                    </ActionButton>
                  </div>
                </div>
              );
            })}
          </div>

          {activeDayPassOffer ? (
            <form
              onSubmit={(e) => void handleBookDayPass(e)}
              className="mt-5 flex flex-col gap-3.5 rounded-[var(--ros-radius-control)] border border-[var(--ros-brand-primary)]/40 bg-[var(--ros-bg)] p-4 sm:p-5"
            >
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-base font-bold text-[var(--ros-ink)]">
                  {isEn && activeDayPassOffer.titleEn
                    ? activeDayPassOffer.titleEn
                    : activeDayPassOffer.titleFr}{" "}
                  · {dayPassDate}
                </h3>
                <span className="text-sm font-bold text-[var(--ros-brand-primary)]">
                  {(
                    activeDayPassOffer.unitGuaranteeXof * (Number(dpUnitsCount) || 1)
                  ).toLocaleString("fr-FR")}{" "}
                  FCFA
                </span>
              </div>

              {errorMsg ? <AlertBanner variant="danger">{errorMsg}</AlertBanner> : null}

              <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                <FieldInput
                  id="pub-dp-units"
                  type="number"
                  min={1}
                  max={activeDayPassOffer.remainingUnitsOnDate}
                  label={tr("Unités *", "Units *")}
                  value={dpUnitsCount}
                  required
                  onChange={(e) => setDpUnitsCount(e.target.value)}
                />
                <FieldInput
                  id="pub-dp-guests"
                  type="number"
                  min={1}
                  max={
                    activeDayPassOffer.maxGuestsPerUnit * (Number(dpUnitsCount) || 1)
                  }
                  label={tr("Personnes *", "Guests *")}
                  value={dpGuestsCount}
                  required
                  onChange={(e) => setDpGuestsCount(e.target.value)}
                />
                <FieldInput
                  id="pub-dp-name"
                  label={tr("Votre nom *", "Your name *")}
                  value={guestName}
                  required
                  onChange={(e) => setGuestName(e.target.value)}
                />
                <FieldInput
                  id="pub-dp-phone"
                  type="tel"
                  label={tr("Téléphone *", "Phone *")}
                  placeholder="+225…"
                  value={guestPhone}
                  required
                  onChange={(e) => setGuestPhone(e.target.value)}
                />
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FieldInput
                  id="pub-dp-email"
                  type="email"
                  label={tr("E-mail (optionnel)", "Email (optional)")}
                  value={guestEmail}
                  onChange={(e) => setGuestEmail(e.target.value)}
                />
                <FieldSelect
                  id="pub-dp-method"
                  label={tr("Mode de garantie", "Guarantee method")}
                  value={paymentMethod}
                  onChange={(e) =>
                    setPaymentMethod(e.target.value as DepositPaymentMethodDto)
                  }
                >
                  <option value="wave">Wave Côte d&apos;Ivoire</option>
                  <option value="orange">Orange Money</option>
                  <option value="mtn">MTN MoMo</option>
                  <option value="moov">Moov Money</option>
                  <option value="djamo">Djamo</option>
                  <option value="card">
                    {tr("Carte Visa / Mastercard (Empreinte CB)", "Visa / Mastercard (Card Hold)")}
                  </option>
                </FieldSelect>
              </div>

              <div className="flex justify-end gap-2 pt-1">
                <ActionButton
                  type="button"
                  variant="secondary"
                  onClick={() => setSelectedOfferId(null)}
                >
                  {tr("Annuler", "Cancel")}
                </ActionButton>
                <ActionButton type="submit" variant="primary" disabled={submitting}>
                  {submitting
                    ? tr("Émission du Pass…", "Issuing Pass…")
                    : tr("Obtenir mon Day-Pass QR →", "Get my QR Day-Pass →")}
                </ActionButton>
              </div>
            </form>
          ) : null}
        </Card>
      ) : null}
    </section>
  );
}
