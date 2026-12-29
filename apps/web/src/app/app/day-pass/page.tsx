"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { formatXofPrice } from "@/components/PublicDigitalMenuView";
import { useMeSession } from "@/hooks/useMeSession";
import { useI18n } from "@/lib/i18n";
import type {
  CardGuaranteeSettingsData,
  CardProviderModeDto,
  DayPassOfferDto,
  DayPassOfferKindDto,
  DayPassStateDto,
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
  SegmentedTabs,
  StatusBadge,
  getActionButtonClassName,
} from "@ros/ui";
import Link from "next/link";
import { useCallback, useEffect, useState, type FormEvent } from "react";

interface DayPassOverviewPayload {
  migrationReady: boolean;
  restaurantSlug: string;
  timezone: string;
  localDate: string;
  permissions: { canWrite: boolean; canCheckIn: boolean };
  kpis: {
    activeOffersCount: number;
    bookedUnitsToday: number;
    guaranteedMinimumSpendXof: number;
    checkedInPassesCount: number;
  };
  offers: DayPassOfferDto[];
  bookings: Array<{
    id: string;
    passCode: string;
    reservationReference: string;
    offerTitle: string;
    bookingDate: string;
    unitsCount: number;
    guestsCount: number;
    totalGuaranteeXof: number;
    passState: DayPassStateDto;
    guestName: string;
    guestPhone: string | null;
  }>;
}

const KIND_LABELS: Record<DayPassOfferKindDto, { fr: string; en: string }> = {
  sunbed: { fr: "Transat Plage / Piscine", en: "Beach / Pool Sunbed" },
  daybed: { fr: "Lit Balinais (Daybed)", en: "Balinese Daybed" },
  cabana: { fr: "Cabana VIP Privée", en: "Private VIP Cabana" },
  vip_lounge: { fr: "Salon VIP Rooftop / Lounge", en: "VIP Lounge Booth" },
  pool_pass: { fr: "Forfait Journée Piscine", en: "Full-Day Pool Pass" },
};

export default function StaffDayPassAndCardPage() {
  const { me, loading: meLoading } = useMeSession();
  const { tr, isEn } = useI18n();
  const restaurantId = me?.activeRestaurantId ?? null;

  const [tab, setTab] = useState<"daypass" | "card">("daypass");
  const [data, setData] = useState<DayPassOverviewPayload | null>(null);
  const [cardSettings, setCardSettings] = useState<CardGuaranteeSettingsData | null>(null);
  const [selectedDate, setSelectedDate] = useState<string>(() =>
    new Date().toISOString().slice(0, 10),
  );
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "danger";
    message: string;
  } | null>(null);

  // Check-in PASS-...
  const [passCodeInput, setPassCodeInput] = useState("");

  // Création d'offre Day-Pass
  const [titleFr, setTitleFr] = useState("");
  const [titleEn, setTitleEn] = useState("");
  const [descriptionFr, setDescriptionFr] = useState("");
  const [kind, setKind] = useState<DayPassOfferKindDto>("daybed");
  const [dailyUnits, setDailyUnits] = useState("6");
  const [maxGuestsPerUnit, setMaxGuestsPerUnit] = useState("2");
  const [passPriceXof, setPassPriceXof] = useState("15000");
  const [minimumSpendXof, setMinimumSpendXof] = useState("60000");
  const [checkInTime, setCheckInTime] = useState("10:00");
  const [checkOutTime, setCheckOutTime] = useState("18:30");

  // Réglages Carte Bancaire & Empreinte CB (A4)
  const [cardEnabled, setCardEnabled] = useState(false);
  const [cardHoldOnly, setCardHoldOnly] = useState(true);
  const [cardProvider, setCardProvider] = useState<CardProviderModeDto>("simulator");
  const [cardApiBaseUrl, setCardApiBaseUrl] = useState("");
  const [cardPublicKey, setCardPublicKey] = useState("");
  const [cardSecretKey, setCardSecretKey] = useState("");

  const loadAll = useCallback(async () => {
    if (!restaurantId) return;
    setLoading(true);
    try {
      const [dpRes, cardRes] = await Promise.all([
        fetch(
          `/api/v1/restaurants/${restaurantId}/day-pass?date=${encodeURIComponent(selectedDate)}`,
          { cache: "no-store" },
        ),
        fetch(`/api/v1/restaurants/${restaurantId}/card-settings`, {
          cache: "no-store",
        }),
      ]);
      const dpJson = (await dpRes.json().catch(() => ({}))) as {
        data?: DayPassOverviewPayload;
        error?: { message?: string };
      };
      if (!dpRes.ok || !dpJson.data) {
        throw new Error(dpJson.error?.message ?? "Chargement Day-Pass impossible.");
      }
      setData(dpJson.data);

      const cardJson = (await cardRes.json().catch(() => ({}))) as {
        data?: CardGuaranteeSettingsData;
      };
      if (cardRes.ok && cardJson.data) {
        setCardSettings(cardJson.data);
        setCardEnabled(cardJson.data.cardPaymentsEnabled);
        setCardHoldOnly(cardJson.data.cardHoldOnlyEnabled);
        setCardProvider(cardJson.data.cardProvider);
        setCardApiBaseUrl(cardJson.data.cardApiBaseUrl ?? "");
      }
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setLoading(false);
    }
  }, [restaurantId, selectedDate]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleSeedTemplate() {
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/day-pass/seed`, {
        method: "POST",
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: DayPassOverviewPayload;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Initialisation impossible.");
      }
      setData(json.data);
      setFeedback({
        type: "success",
        message: tr(
          "Catalogue Beach Club (Transats, Lits Balinais & Cabanas VIP) créé en 1 clic !",
          "Beach Club catalog (Sunbeds, Daybeds & VIP Cabanas) created in 1 click!",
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

  async function handleCreateOffer(e: FormEvent) {
    e.preventDefault();
    if (!restaurantId || !titleFr.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/day-pass`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          titleFr: titleFr.trim(),
          titleEn: titleEn.trim() || null,
          descriptionFr: descriptionFr.trim() || null,
          kind,
          dailyUnits: Number(dailyUnits) || 4,
          maxGuestsPerUnit: Number(maxGuestsPerUnit) || 2,
          passPriceXof: Number(passPriceXof) || 0,
          minimumSpendXof: Number(minimumSpendXof) || 0,
          checkInTime,
          checkOutTime,
          prepaymentRequired: true,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        throw new Error(json.error?.message ?? "Création impossible.");
      }
      setTitleFr("");
      setTitleEn("");
      setDescriptionFr("");
      await loadAll();
      setFeedback({
        type: "success",
        message: tr("Espace Day-Pass ajouté et publié !", "Day-Pass space published!"),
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

  async function handleDeleteOffer(offerId: string) {
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/day-pass/${offerId}`,
        { method: "DELETE" },
      );
      if (!res.ok) {
        throw new Error("Suppression impossible.");
      }
      await loadAll();
      setFeedback({
        type: "success",
        message: tr("Offre Day-Pass supprimée.", "Day-Pass offer deleted."),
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

  async function handleCheckInPass(codeToScan: string) {
    if (!restaurantId || !codeToScan.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/day-pass/check-in`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ code: codeToScan.trim().toUpperCase() }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: {
          passCode: string;
          offerTitle: string;
          guestName: string;
          guestsCount: number;
          alreadyCheckedIn: boolean;
        };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Pass introuvable.");
      }
      setPassCodeInput("");
      await loadAll();
      setFeedback({
        type: json.data.alreadyCheckedIn ? "danger" : "success",
        message: json.data.alreadyCheckedIn
          ? tr(
              `Attention : le Day-Pass ${json.data.passCode} (${json.data.guestName}) avait déjà été validé.`,
              `Warning: Day-Pass ${json.data.passCode} (${json.data.guestName}) was already checked in.`,
            )
          : tr(
              `Accès Day-Pass validé ✓ — ${json.data.guestName} (${json.data.guestsCount} pers.) · ${json.data.offerTitle}`,
              `Day-Pass checked in ✓ — ${json.data.guestName} (${json.data.guestsCount} guests) · ${json.data.offerTitle}`,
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

  async function handleSaveCardSettings(e: FormEvent) {
    e.preventDefault();
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/card-settings`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          cardPaymentsEnabled: cardEnabled,
          cardHoldOnlyEnabled: cardHoldOnly,
          cardProvider,
          cardApiBaseUrl: cardApiBaseUrl.trim() || null,
          ...(cardPublicKey.trim() ? { cardPublicKey: cardPublicKey.trim() } : {}),
          ...(cardSecretKey.trim() ? { cardSecretKey: cardSecretKey.trim() } : {}),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: CardGuaranteeSettingsData;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Enregistrement impossible.");
      }
      setCardSettings(json.data);
      setCardPublicKey("");
      setCardSecretKey("");
      setFeedback({
        type: "success",
        message: tr(
          "Empreinte & Carte Bancaire Visa/Mastercard enregistrées (clés chiffrées AES-256-GCM).",
          "Visa/Mastercard Card Hold settings saved (keys encrypted with AES-256-GCM).",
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
          eyebrow={tr("Vague 5 · Beach Clubs, Hôtels & Garantie CB", "Wave 5 · Beach Clubs, Hotels & Card Hold")}
          title={tr(
            "Day-Pass, Cabanas VIP & Empreinte Carte Bancaire",
            "Day-Pass, VIP Cabanas & Bank Card Hold",
          )}
          description={tr(
            "Commercialisez vos transats, lits balinais, cabanas piscine et salons VIP avec Minimum Spend garanti par Mobile Money Jèko ou Empreinte Carte Bancaire Visa/Mastercard (0 débité sauf no-show).",
            "Sell your sunbeds, daybeds, pool cabanas, and VIP booths with F&B Minimum Spend guaranteed via Mobile Money or Visa/Mastercard Hold (0 charged unless no-show).",
          )}
          actions={
            <SegmentedTabs
              ariaLabel={tr("Onglets Day-Pass & Carte CB", "Day-Pass & Card Hold tabs")}
              value={tab}
              onChange={(next) => setTab(next)}
              options={[
                { value: "daypass", label: tr("Day-Pass & Cabanas", "Day-Pass & Cabanas") },
                { value: "card", label: tr("Empreinte Carte CB", "Visa/Mastercard Hold") },
              ]}
            />
          }
        />

        <FloatingFeedbackToast
          variant={feedback?.type ?? "success"}
          message={feedback?.message ?? null}
          onDismiss={() => setFeedback(null)}
        />

        {loading && !data ? (
          <LoadingSkeleton className="h-48" />
        ) : !data ? (
          <AlertBanner variant="danger">
            {tr("Impossible de charger le module Day-Pass.", "Unable to load Day-Pass module.")}
          </AlertBanner>
        ) : tab === "daypass" ? (
          <>
            {!data.migrationReady ? (
              <AlertBanner variant="pending">
                {tr(
                  "Appliquez la migration SQL 0023 (Vague 5) pour activer les réservations Day-Pass.",
                  "Apply SQL migration 0023 (Wave 5) to enable Day-Pass bookings.",
                )}
              </AlertBanner>
            ) : null}

            {/* KPIs Day-Pass */}
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
              <Card className="p-4">
                <p className="text-xs font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("Espaces actifs", "Active spaces")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-ink)]">
                  {data.kpis.activeOffersCount}
                </p>
              </Card>
              <Card className="p-4">
                <p className="text-xs font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("Unités réservées (date)", "Booked units (date)")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-ink)]">
                  {data.kpis.bookedUnitsToday}
                </p>
              </Card>
              <Card className="p-4">
                <p className="text-xs font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("Minimum Spend garanti", "Guaranteed Minimum Spend")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-brand-primary)]">
                  {formatXofPrice(data.kpis.guaranteedMinimumSpendXof)}
                </p>
              </Card>
              <Card className="p-4">
                <p className="text-xs font-semibold text-[var(--ros-text-muted)] uppercase">
                  {tr("Pass scannés à l'entrée", "Checked-in passes")}
                </p>
                <p className="mt-1 text-2xl font-bold text-[var(--ros-ink)]">
                  {data.kpis.checkedInPassesCount}
                </p>
              </Card>
            </div>

            {/* Check-in PASS-... + Création / Modèle 1-clic */}
            <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
              <Card className="flex flex-col justify-between gap-4 p-5">
                <div>
                  <h2 className="text-base font-bold text-[var(--ros-ink)]">
                    {tr("Contrôle d'accès Pass QR", "QR Pass Entry Check-in")}
                  </h2>
                  <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                    {tr(
                      "Vérifiez un code PASS-… à l'entrée de la plage, piscine ou rooftop.",
                      "Verify a PASS-… code at the beach, pool, or rooftop entrance.",
                    )}
                  </p>
                  <form
                    onSubmit={(e) => {
                      e.preventDefault();
                      void handleCheckInPass(passCodeInput);
                    }}
                    className="mt-3 flex flex-col gap-2.5"
                  >
                    <FieldInput
                      id="pass-scan-code"
                      label={tr("Code Day-Pass (PASS-…)", "Day-Pass Code (PASS-…)")}
                      placeholder="PASS-XXXXXXXX"
                      value={passCodeInput}
                      onChange={(e) => setPassCodeInput(e.target.value.toUpperCase())}
                    />
                    <ActionButton
                      type="submit"
                      variant="primary"
                      disabled={busy || !passCodeInput.trim() || !data.migrationReady}
                    >
                      {tr("Valider l'entrée Day-Pass", "Check in Day-Pass")}
                    </ActionButton>
                  </form>
                </div>

                <div className="border-t border-[var(--ros-border)] pt-3">
                  <FieldInput
                    id="daypass-date-filter"
                    type="date"
                    label={tr("Inspecter les stocks à la date :", "Inspect inventory on date:")}
                    value={selectedDate}
                    onChange={(e) => setSelectedDate(e.target.value)}
                  />
                  {data.restaurantSlug ? (
                    <Link
                      href={`/r/${encodeURIComponent(data.restaurantSlug)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={`mt-3 w-full justify-center ${getActionButtonClassName("secondary")}`}
                    >
                      {tr("Voir côté client ↗", "View public page ↗")}
                    </Link>
                  ) : null}
                </div>
              </Card>

              {data.permissions.canWrite && data.migrationReady ? (
                <Card className="p-5 lg:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-base font-bold text-[var(--ros-ink)]">
                      {tr(
                        "Ajouter un espace (Transat, Daybed, Cabana, Salon VIP)",
                        "Add a space (Sunbed, Daybed, Cabana, VIP Booth)",
                      )}
                    </h2>
                    {data.offers.length === 0 ? (
                      <ActionButton
                        type="button"
                        variant="secondary"
                        disabled={busy}
                        onClick={() => void handleSeedTemplate()}
                      >
                        {tr(
                          "✨ Modèle Beach Club / Piscine en 1 clic",
                          "✨ 1-click Beach Club template",
                        )}
                      </ActionButton>
                    ) : null}
                  </div>

                  <form
                    onSubmit={(e) => void handleCreateOffer(e)}
                    className="mt-3 flex flex-col gap-3"
                  >
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <FieldInput
                        id="dp-title-fr"
                        label={tr("Nom de l'espace (FR) *", "Space title (FR) *")}
                        placeholder={tr("Ex. Cabana Plage VIP", "E.g. VIP Beach Cabana")}
                        value={titleFr}
                        required
                        onChange={(e) => setTitleFr(e.target.value)}
                      />
                      <FieldInput
                        id="dp-title-en"
                        label={tr("Nom (EN, optionnel)", "Title (EN, optional)")}
                        placeholder="E.g. VIP Beach Cabana"
                        value={titleEn}
                        onChange={(e) => setTitleEn(e.target.value)}
                      />
                      <FieldSelect
                        id="dp-kind"
                        label={tr("Type d'espace", "Space type")}
                        value={kind}
                        onChange={(e) => setKind(e.target.value as DayPassOfferKindDto)}
                      >
                        {(Object.keys(KIND_LABELS) as DayPassOfferKindDto[]).map((k) => (
                          <option key={k} value={k}>
                            {isEn ? KIND_LABELS[k].en : KIND_LABELS[k].fr}
                          </option>
                        ))}
                      </FieldSelect>
                    </div>

                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                      <FieldInput
                        id="dp-units"
                        type="number"
                        min={1}
                        max={500}
                        label={tr("Stock / jour *", "Daily stock *")}
                        value={dailyUnits}
                        required
                        onChange={(e) => setDailyUnits(e.target.value)}
                      />
                      <FieldInput
                        id="dp-max-guests"
                        type="number"
                        min={1}
                        max={50}
                        label={tr("Pers. max / unité", "Max guests / unit")}
                        value={maxGuestsPerUnit}
                        required
                        onChange={(e) => setMaxGuestsPerUnit(e.target.value)}
                      />
                      <FieldInput
                        id="dp-checkin"
                        type="time"
                        label={tr("Arrivée dès", "Check-in")}
                        value={checkInTime}
                        onChange={(e) => setCheckInTime(e.target.value)}
                      />
                      <FieldInput
                        id="dp-checkout"
                        type="time"
                        label={tr("Fin", "Check-out")}
                        value={checkOutTime}
                        onChange={(e) => setCheckOutTime(e.target.value)}
                      />
                    </div>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <FieldInput
                        id="dp-pass-price"
                        type="number"
                        min={0}
                        step={1000}
                        label={tr("Droit d'accès / location (FCFA)", "Access fee (XOF)")}
                        value={passPriceXof}
                        onChange={(e) => setPassPriceXof(e.target.value)}
                      />
                      <FieldInput
                        id="dp-min-spend"
                        type="number"
                        min={0}
                        step={5000}
                        label={tr(
                          "Minimum Spend consommable (FCFA)",
                          "Redeemable F&B Minimum Spend (XOF)",
                        )}
                        value={minimumSpendXof}
                        onChange={(e) => setMinimumSpendXof(e.target.value)}
                      />
                    </div>

                    <FieldInput
                      id="dp-desc"
                      label={tr("Inclusions (serviette, bouteille d'eau, crédit carte…)", "Inclusions")}
                      placeholder={tr(
                        "Ex. Serviettes fournies + Minimum Spend 100 % déductible sur vos consommations.",
                        "E.g. Towels provided + Minimum Spend 100% redeemable on food & drinks.",
                      )}
                      value={descriptionFr}
                      onChange={(e) => setDescriptionFr(e.target.value)}
                    />

                    <div className="flex justify-end">
                      <ActionButton type="submit" variant="primary" disabled={busy}>
                        {tr("Publier cet espace Day-Pass", "Publish Day-Pass space")}
                      </ActionButton>
                    </div>
                  </form>
                </Card>
              ) : null}
            </div>

            {/* Catalogue des offres Day-Pass */}
            <Card className="p-5">
              <h2 className="text-base font-bold text-[var(--ros-ink)]">
                {tr(
                  `Disponibilités Day-Pass le ${selectedDate}`,
                  `Day-Pass availability on ${selectedDate}`,
                )}
              </h2>
              {data.offers.length === 0 ? (
                <p className="mt-2 text-sm text-[var(--ros-text-muted)]">
                  {tr(
                    "Aucun espace Day-Pass configuré pour le moment.",
                    "No Day-Pass space configured yet.",
                  )}
                </p>
              ) : (
                <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
                  {data.offers.map((o) => (
                    <div
                      key={o.id}
                      className="flex flex-col justify-between gap-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4"
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <NeutralBadge>
                            {isEn ? KIND_LABELS[o.kind].en : KIND_LABELS[o.kind].fr}
                          </NeutralBadge>
                          <StatusBadge
                            variant={o.remainingUnitsOnDate > 0 ? "success" : "danger"}
                          >
                            {o.remainingUnitsOnDate}/{o.dailyUnits}{" "}
                            {tr("dispo", "left")}
                          </StatusBadge>
                        </div>
                        <h3 className="mt-2 text-base font-bold text-[var(--ros-ink)]">
                          {isEn && o.titleEn ? o.titleEn : o.titleFr}
                        </h3>
                        <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
                          {o.checkInTime} – {o.checkOutTime} · max {o.maxGuestsPerUnit}{" "}
                          {tr("pers./unité", "guests/unit")}
                        </p>
                        {o.descriptionFr ? (
                          <p className="mt-1.5 text-xs text-[var(--ros-text-muted)]">
                            {o.descriptionFr}
                          </p>
                        ) : null}
                      </div>

                      <div className="flex flex-col gap-1.5 border-t border-[var(--ros-border)] pt-3 text-xs">
                        {o.passPriceXof > 0 ? (
                          <div className="flex justify-between">
                            <span className="text-[var(--ros-text-muted)]">
                              {tr("Accès :", "Access:")}
                            </span>
                            <span className="font-bold text-[var(--ros-ink)]">
                              {formatXofPrice(o.passPriceXof)}
                            </span>
                          </div>
                        ) : null}
                        {o.minimumSpendXof > 0 ? (
                          <div className="flex justify-between">
                            <span className="text-[var(--ros-text-muted)]">
                              Minimum Spend :
                            </span>
                            <span className="font-bold text-[var(--ros-brand-primary)]">
                              {formatXofPrice(o.minimumSpendXof)}
                            </span>
                          </div>
                        ) : null}
                        {data.permissions.canWrite ? (
                          <div className="mt-2 flex justify-end">
                            <ActionButton
                              variant="danger"
                              className="min-h-[28px] px-2.5 py-1 text-xs"
                              disabled={busy}
                              onClick={() => void handleDeleteOffer(o.id)}
                            >
                              {tr("Supprimer", "Delete")}
                            </ActionButton>
                          </div>
                        ) : null}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </Card>
          </>
        ) : (
          /* ONGLET 2 — CARTE BANCAIRE VISA / MASTERCARD & EMPREINTE CB (A4) */
          <Card className="p-5 sm:p-6">
            <h2 className="text-lg font-bold text-[var(--ros-ink)]">
              {tr(
                "Garantie par Carte Bancaire Visa / Mastercard & Empreinte CB (0 débité sauf No-Show)",
                "Visa / Mastercard Guarantee & Card Hold (0 charged unless No-Show)",
              )}
            </h2>
            <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
              {tr(
                "En complément du Mobile Money Jèko, offrez à votre clientèle internationale, corporate et hôtelière l'empreinte bancaire : la carte n'est prélevée par votre équipe qu'en cas d'absence non annulée.",
                "Alongside Jèko Mobile Money, offer international, hotel, and corporate guests a 0-charge bank card hold: funds are only captured if the guest fails to show up.",
              )}
            </p>

            <form
              onSubmit={(e) => void handleSaveCardSettings(e)}
              className="mt-5 flex flex-col gap-4"
            >
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <button
                  type="button"
                  onClick={() => setCardEnabled((v) => !v)}
                  className="flex items-center justify-between gap-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-4 py-3 text-left text-xs font-semibold text-[var(--ros-ink)]"
                >
                  <span>
                    {tr(
                      "Proposer Visa / Mastercard sur les réservations, événements & Day-Pass",
                      "Offer Visa / Mastercard on bookings, events & Day-Passes",
                    )}
                  </span>
                  <span
                    className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition ${
                      cardEnabled ? "bg-[var(--ros-brand-primary)]" : "bg-[var(--ros-border)]"
                    }`}
                  >
                    <span
                      className={`h-4 w-4 rounded-full bg-white transition ${
                        cardEnabled ? "translate-x-4" : "translate-x-0"
                      }`}
                    />
                  </span>
                </button>

                <button
                  type="button"
                  onClick={() => setCardHoldOnly((v) => !v)}
                  className="flex items-center justify-between gap-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-4 py-3 text-left text-xs font-semibold text-[var(--ros-ink)]"
                >
                  <span>
                    {tr(
                      "Mode Empreinte CB (0 FCFA débité à la réservation, capture si No-Show)",
                      "Card Hold mode (0 XOF charged at booking, capture only on No-Show)",
                    )}
                  </span>
                  <span
                    className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition ${
                      cardHoldOnly ? "bg-[var(--ros-brand-primary)]" : "bg-[var(--ros-border)]"
                    }`}
                  >
                    <span
                      className={`h-4 w-4 rounded-full bg-white transition ${
                        cardHoldOnly ? "translate-x-4" : "translate-x-0"
                      }`}
                    />
                  </span>
                </button>
              </div>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                <FieldSelect
                  id="card-provider"
                  label={tr("Passerelle Carte Bancaire", "Card Gateway")}
                  value={cardProvider}
                  onChange={(e) => setCardProvider(e.target.value as CardProviderModeDto)}
                >
                  <option value="simulator">
                    {tr("Simulateur d'empreinte CB (0 FCFA — pilote)", "Card Hold Simulator (0 XOF — pilot)")}
                  </option>
                  <option value="paystack_byok">Paystack BYOK (Visa / Mastercard XOF)</option>
                  <option value="stripe_byok">Stripe BYOK (Capture manuelle / International)</option>
                </FieldSelect>

                {cardProvider !== "simulator" ? (
                  <FieldInput
                    id="card-api-url"
                    label={tr("URL API Passerelle (HTTPS)", "Gateway API Base URL (HTTPS)")}
                    placeholder="https://api.votre-passerelle-cb.com/v1"
                    value={cardApiBaseUrl}
                    onChange={(e) => setCardApiBaseUrl(e.target.value)}
                  />
                ) : null}
              </div>

              {cardProvider !== "simulator" ? (
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <FieldInput
                    id="card-pub-key"
                    label={
                      cardSettings?.cardPublicKeyMasked
                        ? `Clé publique (${cardSettings.cardPublicKeyMasked})`
                        : tr("Clé publique marchande", "Merchant Public Key")
                    }
                    placeholder="pk_live_…"
                    value={cardPublicKey}
                    onChange={(e) => setCardPublicKey(e.target.value)}
                  />
                  <FieldInput
                    id="card-sec-key"
                    type="password"
                    label={
                      cardSettings?.hasCardSecretKey
                        ? tr("Clé secrète (chiffrée — vide = conserver)", "Secret Key (encrypted — blank = keep)")
                        : tr("Clé secrète marchande", "Merchant Secret Key")
                    }
                    placeholder="••••••••••••"
                    value={cardSecretKey}
                    onChange={(e) => setCardSecretKey(e.target.value)}
                  />
                </div>
              ) : null}

              <div className="flex justify-end">
                <ActionButton type="submit" variant="primary" disabled={busy}>
                  {tr("Enregistrer la garantie Carte Bancaire", "Save Card Guarantee settings")}
                </ActionButton>
              </div>
            </form>
          </Card>
        )}
      </div>
    </AppShellL02>
  );
}
