"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { useMeSession } from "@/hooks/useMeSession";
import { getIntlLocale, useI18n } from "@/lib/i18n";
import type {
  CampaignAudiencePreviewDto,
  CampaignChannelDto,
  CampaignSegmentFilterDto,
  CrmCampaignItemDto,
  SmsProviderModeDto,
  SmsSettingsData,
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
} from "@ros/ui";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

interface CampaignsOverviewPayload {
  migrationReady: boolean;
  restaurantSlug: string;
  restaurantName: string;
  permissions: { canManage: boolean };
  smsSettings: SmsSettingsData;
  audiences: CampaignAudiencePreviewDto[];
  campaigns: CrmCampaignItemDto[];
}

const SEGMENT_LABELS: Record<CampaignSegmentFilterDto, { fr: string; en: string }> = {
  all: { fr: "Toute la base clients", en: "All CRM guests" },
  vip: { fr: "Clients VIP ★", en: "VIP guests ★" },
  regular: { fr: "Habitués fidèles", en: "Regular guests" },
  anniversary: { fr: "Anniversaires & Célébrations", en: "Birthdays & Anniversaries" },
  corporate: { fr: "Entreprises & Affaires", en: "Corporate & Business" },
  inactive_60d: { fr: "À réactiver (+60 jours sans visite)", en: "Win-back (60+ days inactive)" },
};

export default function CampaignsAndSmsPage() {
  const { me, loading: meLoading } = useMeSession();
  const { locale, tr, isEn } = useI18n();
  const restaurantId = me?.activeRestaurantId ?? null;

  const [tab, setTab] = useState<"campaigns" | "sms">("campaigns");
  const [data, setData] = useState<CampaignsOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "danger";
    message: string;
  } | null>(null);

  // Formulaire Campagne
  const [campName, setCampName] = useState("");
  const [campChannel, setCampChannel] = useState<CampaignChannelDto>("email");
  const [campSegment, setCampSegment] = useState<CampaignSegmentFilterDto>("vip");
  const [campSubject, setCampSubject] = useState("");
  const [campBody, setCampBody] = useState("");
  const [campCtaUrl, setCampCtaUrl] = useState("");

  // Formulaire SMS BYOK
  const [smsEnabled, setSmsEnabled] = useState(false);
  const [smsProvider, setSmsProvider] = useState<SmsProviderModeDto>("simulator");
  const [smsSenderId, setSmsSenderId] = useState("DJIDEDI");
  const [smsApiUrl, setSmsApiUrl] = useState("");
  const [smsApiKey, setSmsApiKey] = useState("");
  const [smsMonthlyCap, setSmsMonthlyCap] = useState("300");
  const [testPhone, setTestPhone] = useState("+2250701020304");

  const loadData = useCallback(async () => {
    if (!restaurantId) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/campaigns`, {
        cache: "no-store",
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: CampaignsOverviewPayload;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Impossible de charger les campagnes.");
      }
      setData(json.data);
      const s = json.data.smsSettings;
      setSmsEnabled(s.smsEnabled);
      setSmsProvider(s.smsProvider);
      setSmsSenderId(s.smsSenderId ?? "DJIDEDI");
      setSmsApiUrl(s.smsApiUrl ?? "");
      setSmsMonthlyCap(String(s.smsMonthlyCap));
      if (!campCtaUrl && typeof window !== "undefined") {
        setCampCtaUrl(`${window.location.origin}/r/${json.data.restaurantSlug}`);
      }
    } catch (err) {
      setFeedback({
        type: "danger",
        message: err instanceof Error ? err.message : "Erreur de chargement.",
      });
    } finally {
      setLoading(false);
    }
  }, [restaurantId, campCtaUrl]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const activeAudience = useMemo(
    () => data?.audiences.find((a) => a.segment === campSegment) ?? null,
    [data, campSegment],
  );

  const reachableForSelectedChannel = useMemo(() => {
    if (!activeAudience) return 0;
    return campChannel === "email"
      ? activeAudience.reachableEmail
      : activeAudience.reachablePhone;
  }, [activeAudience, campChannel]);

  function applyQuickTemplate(kind: "brunch" | "live" | "winback") {
    const restName = data?.restaurantName ?? "notre établissement";
    if (kind === "brunch") {
      setCampName(tr("Invitation Brunch du Dimanche", "Sunday Brunch Invitation"));
      setCampSegment("vip");
      setCampSubject(tr(`Votre table privilégiée au Brunch de ${restName}`, `Your VIP table at ${restName} Sunday Brunch`));
      setCampBody(
        tr(
          `Bonjour {nom},\nNous serions ravis de vous accueillir ce dimanche dès 11h30 pour notre Grand Brunch gourmand & musique live.\nRéservez votre table en 2 clics :`,
          `Hello {name},\nWe'd love to host you this Sunday from 11:30 for our signature Brunch & live acoustic session.\nBook your table in 2 clicks:`,
        ),
      );
    } else if (kind === "live") {
      setCampName(tr("Soirée Live Acoustique", "Live Acoustic Night"));
      setCampSegment("regular");
      setCampSubject(tr(`Ce vendredi soir chez ${restName} : Live & Grillades`, `This Friday night at ${restName}: Live Music`));
      setCampBody(
        tr(
          `Bonjour {nom},\nAmbiance live acoustique et spécialités du Chef ce vendredi soir dès 20h00. Les places sont limitées !`,
          `Hello {name},\nJoin us this Friday at 20:00 for live acoustic music and Chef specials. Limited tables available!`,
        ),
      );
    } else {
      setCampName(tr("Vous nous manquez !", "We miss hosting you!"));
      setCampSegment("inactive_60d");
      setCampSubject(tr(`Un verre d'accueil offert pour votre retour chez ${restName}`, `A welcome drink awaits your return to ${restName}`));
      setCampBody(
        tr(
          `Bonjour {nom},\nCela fait quelque temps ! Pour votre prochaine réservation cette semaine, notre équipe a le plaisir de vous offrir le cocktail maison d'accueil.`,
          `Hello {name},\nIt's been a while! Book your table this week and enjoy a complimentary house welcome cocktail on us.`,
        ),
      );
    }
  }

  async function handleSendCampaign(e: FormEvent) {
    e.preventDefault();
    if (!restaurantId || !campName.trim() || !campBody.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/campaigns`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: campName.trim(),
          channel: campChannel,
          segmentFilter: campSegment,
          subject: campSubject.trim() || null,
          bodyText: campBody.trim(),
          ctaUrl: campCtaUrl.trim() || null,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: { campaign: CrmCampaignItemDto };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Diffusion impossible.");
      }
      setCampName("");
      setCampBody("");
      setCampSubject("");
      await loadData();
      setFeedback({
        type: "success",
        message: tr(
          `Campagne diffusée ✓ — ${json.data.campaign.sentCount}/${json.data.campaign.targetedCount} destinataire(s) joints.`,
          `Campaign dispatched ✓ — ${json.data.campaign.sentCount}/${json.data.campaign.targetedCount} recipient(s) reached.`,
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

  async function handleSaveSmsSettings(e: FormEvent) {
    e.preventDefault();
    if (!restaurantId) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/sms-settings`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          smsEnabled,
          smsProvider,
          smsSenderId: smsSenderId.trim() || null,
          smsApiUrl: smsApiUrl.trim() || null,
          ...(smsApiKey.trim() ? { smsApiKey: smsApiKey.trim() } : {}),
          smsMonthlyCap: Number(smsMonthlyCap) || 300,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        throw new Error(json.error?.message ?? "Enregistrement SMS impossible.");
      }
      setSmsApiKey("");
      await loadData();
      setFeedback({
        type: "success",
        message: tr(
          "Configuration SMS BYOK enregistrée (clé API chiffrée AES-256-GCM).",
          "SMS BYOK configuration saved (API key encrypted with AES-256-GCM).",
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

  async function handleSendTestSms() {
    if (!restaurantId || !testPhone.trim()) return;
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/sms-settings`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ toPhone: testPhone.trim() }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: { status: string; providerRef?: string };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Échec du test SMS.");
      }
      await loadData();
      setFeedback({
        type: "success",
        message:
          json.data.status === "simulated"
            ? tr(
                `SMS de test simulé avec succès (0 FCFA — réf. ${json.data.providerRef}).`,
                `Test SMS simulated successfully (0 XOF — ref. ${json.data.providerRef}).`,
              )
            : tr(
                `SMS réel expédié avec succès via votre passerelle (${json.data.providerRef}) !`,
                `Live SMS dispatched via your gateway (${json.data.providerRef})!`,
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
          eyebrow={tr("Vague 5 · Marketing & Fidélisation", "Wave 5 · Marketing & Retention")}
          title={tr(
            "Campagnes CRM & Canal SMS",
            "CRM Marketing Campaigns & SMS Channel",
          )}
          description={tr(
            "Ciblez vos clients VIP, habitués ou inactifs (+60 jours) par Email Brevo, SMS ou WhatsApp avec personnalisation {nom} et contrôle strict de vos quotas mensuels.",
            "Target your VIPs, regulars, or inactive guests (60+ days) via Brevo Email, SMS, or WhatsApp with {name} personalization and monthly quota protection.",
          )}
          actions={
            <SegmentedTabs
              ariaLabel={tr("Navigation Campagnes & SMS", "Campaigns & SMS tabs")}
              value={tab}
              onChange={(next) => setTab(next)}
              options={[
                { value: "campaigns", label: tr("Campagnes ciblées", "Campaigns") },
                { value: "sms", label: tr("Canal SMS & Quotas", "SMS Channel") },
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
            {tr("Impossible de charger le module Campagnes & SMS.", "Unable to load Campaigns & SMS.")}
          </AlertBanner>
        ) : (
          <>
            {!data.migrationReady ? (
              <AlertBanner variant="pending">
                {tr(
                  "La migration SQL 0023 (Vague 5) doit être appliquée pour activer l'envoi et l'historique des campagnes.",
                  "SQL migration 0023 (Wave 5) must be applied to enable campaign dispatch.",
                )}
              </AlertBanner>
            ) : null}

            {tab === "campaigns" ? (
              <>
                {/* Cartes d'audience par segment */}
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-6">
                  {data.audiences.map((aud) => {
                    const selected = campSegment === aud.segment;
                    return (
                      <button
                        key={aud.segment}
                        type="button"
                        onClick={() => setCampSegment(aud.segment)}
                        className={`flex flex-col justify-between rounded-[var(--ros-radius-card)] border p-3.5 text-left transition ${
                          selected
                            ? "border-[var(--ros-brand-accent)] bg-[#0F0F10] text-white"
                            : "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-ink)] hover:border-[var(--ros-brand-primary)]"
                        }`}
                      >
                        <p
                          className={`text-[11px] font-semibold uppercase ${
                            selected ? "text-[#FFA33A]" : "text-[var(--ros-text-muted)]"
                          }`}
                        >
                          {isEn
                            ? SEGMENT_LABELS[aud.segment].en
                            : SEGMENT_LABELS[aud.segment].fr}
                        </p>
                        <p className="mt-1.5 text-2xl font-bold">{aud.totalCustomers}</p>
                        <p
                          className={`mt-1 text-[11px] ${
                            selected ? "text-white/75" : "text-[var(--ros-text-muted)]"
                          }`}
                        >
                          ✉ {aud.reachableEmail} · 📱 {aud.reachablePhone}
                        </p>
                      </button>
                    );
                  })}
                </div>

                {/* Compositeur de campagne */}
                {data.permissions.canManage ? (
                  <Card className="p-5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <h2 className="text-base font-bold text-[var(--ros-ink)]">
                          {tr("Nouvelle campagne ciblée", "New targeted campaign")}
                        </h2>
                        <p className="text-xs text-[var(--ros-text-muted)]">
                          {tr(
                            "Utilisez {nom} dans le message pour insérer automatiquement le prénom/nom du client.",
                            "Use {name} in your message to automatically insert each guest's name.",
                          )}
                        </p>
                      </div>
                      <div className="flex flex-wrap gap-1.5">
                        <ActionButton
                          type="button"
                          variant="secondary"
                          className="min-h-[30px] px-2.5 py-1 text-xs"
                          onClick={() => applyQuickTemplate("brunch")}
                        >
                          {tr("Modèle Brunch VIP", "VIP Brunch template")}
                        </ActionButton>
                        <ActionButton
                          type="button"
                          variant="secondary"
                          className="min-h-[30px] px-2.5 py-1 text-xs"
                          onClick={() => applyQuickTemplate("live")}
                        >
                          {tr("Modèle Soirée Live", "Live Night template")}
                        </ActionButton>
                        <ActionButton
                          type="button"
                          variant="secondary"
                          className="min-h-[30px] px-2.5 py-1 text-xs"
                          onClick={() => applyQuickTemplate("winback")}
                        >
                          {tr("Modèle Réactivation +60j", "60d Win-back template")}
                        </ActionButton>
                      </div>
                    </div>

                    <form
                      onSubmit={(e) => void handleSendCampaign(e)}
                      className="mt-4 flex flex-col gap-3.5"
                    >
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                        <FieldInput
                          id="camp-name"
                          label={tr("Nom interne de la campagne *", "Campaign name *")}
                          placeholder={tr("Ex. Brunch Dimanche 12 Janvier", "E.g. Sunday Brunch Jan 12")}
                          value={campName}
                          required
                          onChange={(e) => setCampName(e.target.value)}
                        />
                        <FieldSelect
                          id="camp-channel"
                          label={tr("Canal d'envoi *", "Channel *")}
                          value={campChannel}
                          onChange={(e) =>
                            setCampChannel(e.target.value as CampaignChannelDto)
                          }
                        >
                          <option value="email">Email (Brevo)</option>
                          <option value="sms">SMS ({data.smsSettings.smsProvider === "http_byok" ? "Passerelle Live" : "Simulateur 0 FCFA"})</option>
                          <option value="whatsapp">WhatsApp (Meta Cloud / Opt-in)</option>
                        </FieldSelect>
                        <FieldSelect
                          id="camp-segment"
                          label={tr("Segment CRM ciblé *", "Target CRM segment *")}
                          value={campSegment}
                          onChange={(e) =>
                            setCampSegment(e.target.value as CampaignSegmentFilterDto)
                          }
                        >
                          {(Object.keys(SEGMENT_LABELS) as CampaignSegmentFilterDto[]).map(
                            (seg) => (
                              <option key={seg} value={seg}>
                                {isEn ? SEGMENT_LABELS[seg].en : SEGMENT_LABELS[seg].fr}
                              </option>
                            ),
                          )}
                        </FieldSelect>
                      </div>

                      {campChannel === "email" ? (
                        <FieldInput
                          id="camp-subject"
                          label={tr("Objet de l'e-mail", "Email subject")}
                          placeholder={tr(
                            "Ex. Votre table vous attend ce week-end",
                            "E.g. Your table awaits this weekend",
                          )}
                          value={campSubject}
                          onChange={(e) => setCampSubject(e.target.value)}
                        />
                      ) : null}

                      <div className="flex flex-col gap-1.5">
                        <label
                          htmlFor="camp-body"
                          className="text-xs font-semibold text-[var(--ros-ink)]"
                        >
                          {tr("Message personnalisé *", "Personalized message *")}
                        </label>
                        <textarea
                          id="camp-body"
                          rows={4}
                          required
                          value={campBody}
                          onChange={(e) => setCampBody(e.target.value)}
                          placeholder={tr(
                            "Bonjour {nom}, découvrez notre nouveau menu et réservez votre table en ligne…",
                            "Hello {name}, discover our new menu and book your table online…",
                          )}
                          className="w-full rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3.5 py-2.5 text-sm text-[var(--ros-ink)] focus:border-[var(--ros-brand-primary)] focus:outline-none"
                        />
                      </div>

                      <FieldInput
                        id="camp-cta"
                        label={tr("Lien de réservation inclus (optionnel)", "Booking CTA URL (optional)")}
                        value={campCtaUrl}
                        onChange={(e) => setCampCtaUrl(e.target.value)}
                      />

                      <div className="flex flex-wrap items-center justify-between gap-3 border-t border-[var(--ros-border)] pt-3">
                        <span className="text-xs font-semibold text-[var(--ros-text-muted)]">
                          {tr("Audience joignable sur ce canal :", "Reachable audience on this channel:")}{" "}
                          <strong className="text-[var(--ros-brand-primary)]">
                            {reachableForSelectedChannel} {tr("client(s)", "guest(s)")}
                          </strong>
                        </span>
                        <ActionButton
                          type="submit"
                          variant="primary"
                          disabled={busy || !data.migrationReady}
                        >
                          {busy
                            ? tr("Diffusion en cours…", "Dispatching…")
                            : tr("Diffuser la campagne maintenant →", "Send campaign now →")}
                        </ActionButton>
                      </div>
                    </form>
                  </Card>
                ) : null}

                {/* Historique des campagnes */}
                <Card className="p-5">
                  <h2 className="text-base font-bold text-[var(--ros-ink)]">
                    {tr("Historique des campagnes diffusées", "Sent campaigns history")}
                  </h2>
                  {data.campaigns.length === 0 ? (
                    <p className="mt-2 text-sm text-[var(--ros-text-muted)]">
                      {tr(
                        "Aucune campagne envoyée pour le moment.",
                        "No campaign sent yet.",
                      )}
                    </p>
                  ) : (
                    <div className="mt-3 divide-y divide-[var(--ros-border)]">
                      {data.campaigns.map((c) => (
                        <div
                          key={c.id}
                          className="flex flex-col justify-between gap-2 py-3 sm:flex-row sm:items-center"
                        >
                          <div>
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="font-bold text-[var(--ros-ink)]">{c.name}</span>
                              <NeutralBadge>{c.channel.toUpperCase()}</NeutralBadge>
                              <NeutralBadge>
                                {isEn
                                  ? SEGMENT_LABELS[c.segmentFilter].en
                                  : SEGMENT_LABELS[c.segmentFilter].fr}
                              </NeutralBadge>
                            </div>
                            <p className="mt-0.5 line-clamp-1 text-xs text-[var(--ros-text-muted)]">
                              {c.bodyText}
                            </p>
                          </div>
                          <div className="flex shrink-0 items-center gap-2">
                            <StatusBadge variant="success">
                              {c.sentCount}/{c.targetedCount} {tr("envoyés", "sent")}
                            </StatusBadge>
                            {c.sentAt ? (
                              <span className="text-xs text-[var(--ros-text-muted)]">
                                {new Intl.DateTimeFormat(getIntlLocale(locale), {
                                  day: "2-digit",
                                  month: "short",
                                  hour: "2-digit",
                                  minute: "2-digit",
                                }).format(new Date(c.sentAt))}
                              </span>
                            ) : null}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </Card>
              </>
            ) : (
              /* ONGLET 2 — CANAL SMS BYOK & QUOTAS */
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <Card className="flex flex-col justify-between gap-4 p-5">
                  <div>
                    <h2 className="text-base font-bold text-[var(--ros-ink)]">
                      {tr("Consommation SMS du mois", "Monthly SMS usage")}
                    </h2>
                    <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                      {data.smsSettings.usageThisMonth.monthKey}
                    </p>
                    <p className="mt-3 text-3xl font-extrabold text-[var(--ros-ink)]">
                      {data.smsSettings.usageThisMonth.outboundCount}{" "}
                      <span className="text-sm font-normal text-[var(--ros-text-muted)]">
                        / {data.smsSettings.effectiveMonthlyCap ?? data.smsSettings.smsMonthlyCap} SMS
                      </span>
                    </p>
                    {data.smsSettings.activeTransport === "platform_shared" &&
                    data.smsSettings.platformSmsPlanCap !== undefined ? (
                      <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                        {tr(
                          `Plafond plateforme inclus dans votre formule ${data.smsSettings.currentPlanCode?.toUpperCase() ?? ""} : ${data.smsSettings.platformSmsPlanCap} SMS/mois (illimité avec vos clés BYOK).`,
                          `Platform quota included in your ${data.smsSettings.currentPlanCode?.toUpperCase() ?? ""} plan: ${data.smsSettings.platformSmsPlanCap} SMS/month (unlimited with your own BYOK keys).`,
                        )}
                      </p>
                    ) : data.smsSettings.currentPlanCode === "starter" &&
                      data.smsSettings.activeTransport === "simulator" ? (
                      <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                        {tr(
                          "Formule Starter : 0 SMS plateforme inclus (Simulateur gratuit ou vos propres clés BYOK). Passez en Pro (200/mois) ou Premium (1 000/mois) pour le SMS clé en main.",
                          "Starter plan: 0 platform SMS included (free simulator or your own BYOK keys). Upgrade to Pro (200/mo) or Premium (1,000/mo) for turnkey SMS.",
                        )}
                      </p>
                    ) : null}
                  </div>

                  <div className="border-t border-[var(--ros-border)] pt-3">
                    <p className="mb-2 text-xs font-semibold text-[var(--ros-ink)]">
                      {tr("Tester l'envoi SMS en 1 clic", "1-click Test SMS")}
                    </p>
                    <div className="flex flex-col gap-2">
                      <FieldInput
                        id="sms-test-phone"
                        label={tr("Numéro destinataire E.164", "Recipient E.164 phone")}
                        value={testPhone}
                        onChange={(e) => setTestPhone(e.target.value)}
                      />
                      <ActionButton
                        variant="secondary"
                        disabled={busy || !data.migrationReady || !data.permissions.canManage}
                        onClick={() => void handleSendTestSms()}
                      >
                        {tr("Envoyer un SMS de test", "Send test SMS")}
                      </ActionButton>
                    </div>
                  </div>
                </Card>

                <Card className="p-5 lg:col-span-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-base font-bold text-[var(--ros-ink)]">
                      {tr(
                        "Configuration Passerelle SMS (Plateforme incluse ou BYOK)",
                        "SMS Gateway Settings (Platform included or BYOK)",
                      )}
                    </h2>
                    {data.smsSettings.activeTransport === "restaurant_byok" ||
                    data.smsSettings.activeTransport === "platform_shared" ? (
                      <StatusBadge variant="success">
                        {data.smsSettings.activeTransport === "restaurant_byok"
                          ? tr("Passerelle BYOK dédiée active", "Dedicated BYOK gateway active")
                          : tr("Passerelle plateforme DJI'DÈDI active (0 clé)", "DJI'DÈDI platform gateway active (0 key)")}
                      </StatusBadge>
                    ) : (
                      <NeutralBadge>
                        {tr("Simulateur local (0 FCFA)", "Local simulator (0 XOF)")}
                      </NeutralBadge>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                    {data.smsSettings.platformSmsAvailable
                      ? tr(
                          "Bonne nouvelle : la passerelle SMS centralisée DJI'DÈDI est active sur ce serveur. Vous n'avez aucune clé à saisir pour envoyer des SMS (dans la limite de votre plafond mensuel). Utilisez BYOK uniquement si vous souhaitez votre propre compte opérateur.",
                          "Good news: DJI'DÈDI's centralized SMS gateway is active on this server. No API key is needed to send SMS (within your monthly cap). Use BYOK only if you prefer your own carrier account.",
                        )
                      : tr(
                          "Utilisez gratuitement le simulateur en pilote, ou connectez votre compte SMS (LAfricaMobile, Orange SMS CI, Infobip, Brevo) chiffré en AES-256-GCM.",
                          "Use the built-in 0-cost simulator during pilots, or connect your own SMS gateway (LAfricaMobile, Orange SMS CI, Infobip, Brevo) encrypted with AES-256-GCM.",
                        )}
                  </p>

                  <form
                    onSubmit={(e) => void handleSaveSmsSettings(e)}
                    className="mt-4 flex flex-col gap-3.5"
                  >
                    <button
                      type="button"
                      disabled={!data.permissions.canManage || busy}
                      onClick={() => setSmsEnabled((v) => !v)}
                      className="flex items-center justify-between gap-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3.5 py-2.5 text-left text-xs font-semibold text-[var(--ros-ink)]"
                    >
                      <span>
                        {tr(
                          "Activer le canal SMS pour les campagnes et rappels sans connexion Internet",
                          "Enable SMS channel for campaigns and offline reminders",
                        )}
                      </span>
                      <span
                        className={`inline-flex h-5 w-9 shrink-0 items-center rounded-full p-0.5 transition ${
                          smsEnabled ? "bg-[var(--ros-brand-primary)]" : "bg-[var(--ros-border)]"
                        }`}
                      >
                        <span
                          className={`h-4 w-4 rounded-full bg-white transition ${
                            smsEnabled ? "translate-x-4" : "translate-x-0"
                          }`}
                        />
                      </span>
                    </button>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
                      <FieldSelect
                        id="sms-provider-mode"
                        label={tr("Mode passerelle", "Gateway mode")}
                        value={smsProvider}
                        onChange={(e) =>
                          setSmsProvider(e.target.value as SmsProviderModeDto)
                        }
                      >
                        <option value="simulator">
                          {tr("Simulateur local (0 FCFA)", "Local simulator (0 XOF)")}
                        </option>
                        <option value="http_byok">
                          {tr("Passerelle HTTP/JSON BYOK", "HTTP/JSON BYOK Gateway")}
                        </option>
                      </FieldSelect>

                      <FieldInput
                        id="sms-sender-id"
                        label={tr("Nom d'expéditeur (11 car. max)", "Sender ID (max 11 chars)")}
                        maxLength={11}
                        value={smsSenderId}
                        onChange={(e) => setSmsSenderId(e.target.value.toUpperCase())}
                      />

                      <FieldInput
                        id="sms-monthly-cap"
                        type="number"
                        min={20}
                        max={50000}
                        label={tr("Plafond mensuel SMS", "Monthly SMS cap")}
                        value={smsMonthlyCap}
                        onChange={(e) => setSmsMonthlyCap(e.target.value)}
                      />
                    </div>

                    {smsProvider === "http_byok" ? (
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <FieldInput
                          id="sms-api-url"
                          label={tr("URL Endpoint API SMS (HTTPS)", "SMS API Endpoint URL (HTTPS)")}
                          placeholder="https://api.votre-operateur-sms.ci/v1/messages"
                          value={smsApiUrl}
                          onChange={(e) => setSmsApiUrl(e.target.value)}
                        />
                        <FieldInput
                          id="sms-api-key"
                          type="password"
                          label={
                            data.smsSettings.hasSmsApiKey
                              ? tr("Clé API SMS (déjà chiffrée — laisser vide pour garder)", "SMS API Key (encrypted — leave blank to keep)")
                              : tr("Clé API SMS *", "SMS API Key *")
                          }
                          placeholder="••••••••••••"
                          value={smsApiKey}
                          onChange={(e) => setSmsApiKey(e.target.value)}
                        />
                      </div>
                    ) : null}

                    {data.permissions.canManage ? (
                      <div className="flex justify-end">
                        <ActionButton
                          type="submit"
                          variant="primary"
                          disabled={busy || !data.migrationReady}
                        >
                          {tr("Enregistrer la configuration SMS", "Save SMS settings")}
                        </ActionButton>
                      </div>
                    ) : null}
                  </form>
                </Card>
              </div>
            )}
          </>
        )}
      </div>
    </AppShellL02>
  );
}
