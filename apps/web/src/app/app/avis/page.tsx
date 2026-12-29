"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { LocalQrCodeBadge } from "@/components/LocalQrCodeBadge";
import { useMeSession } from "@/hooks/useMeSession";
import { getIntlLocale, useI18n } from "@/lib/i18n";
import type {
  GuestFeedbackReviewItemDto,
  ReviewFilterMinStarsDto,
  SmartReviewSettingsDto,
} from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  EmptyState,
  FieldInput,
  FieldSelect,
  LoadingSkeleton,
  NeutralBadge,
  PageHeader,
  SegmentedTabs,
  StatCard,
  StatusBadge,
} from "@ros/ui";
import { useCallback, useEffect, useMemo, useState, type FormEvent } from "react";

interface StaffReviewsOverviewPayload {
  migrationReady: boolean;
  permissions: { canManage: boolean };
  settings: SmartReviewSettingsDto;
  kpis: {
    totalReviews: number;
    averageRating: number | null;
    promotersCount: number;
    privateAlertsTotal: number;
    privateAlertsOpen: number;
    redirectedToGoogleCount: number;
    positiveRatePct: number;
  };
  reviews: GuestFeedbackReviewItemDto[];
}

export default function SmartReviewsAndAiPage() {
  const { me, loading: meLoading } = useMeSession();
  const { tr, locale } = useI18n();
  const intlLocale = getIntlLocale(locale);
  const restaurantId = me?.activeRestaurantId ?? null;

  const [tab, setTab] = useState<"inbox" | "settings">("inbox");
  const [filterMode, setFilterMode] = useState<"all" | "alerts" | "promoters">("all");
  const [data, setData] = useState<StaffReviewsOverviewPayload | null>(null);
  const [loading, setLoading] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [replyDrafts, setReplyDrafts] = useState<Record<string, string>>({});
  const [feedback, setFeedback] = useState<{
    variant: "success" | "danger";
    message: string;
  } | null>(null);

  // Formulaire Réglages Filtre Google
  const [googleEnabled, setGoogleEnabled] = useState(true);
  const [googleUrl, setGoogleUrl] = useState("");
  const [delayHours, setDelayHours] = useState("2");
  const [filterEnabled, setFilterEnabled] = useState(true);
  const [minStars, setMinStars] = useState<ReviewFilterMinStarsDto>(4);
  const [savingSettings, setSavingSettings] = useState(false);

  const loadData = useCallback(async () => {
    if (!restaurantId) return;
    setLoading(true);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/reviews`, {
        cache: "no-store",
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: StaffReviewsOverviewPayload;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Impossible de charger les avis clients.");
      }
      setData(json.data);
      const s = json.data.settings;
      setGoogleEnabled(s.googleReviewEnabled);
      setGoogleUrl(s.googleReviewUrl ?? "");
      setDelayHours(String(s.googleReviewDelayHours));
      setFilterEnabled(s.reviewFilterEnabled);
      setMinStars(s.reviewFilterMinStars);

      const initialDrafts: Record<string, string> = {};
      for (const r of json.data.reviews) {
        initialDrafts[r.id] = r.staffReply ?? r.aiDraftReply ?? "";
      }
      setReplyDrafts(initialDrafts);
    } catch (err) {
      setFeedback({
        variant: "danger",
        message: err instanceof Error ? err.message : "Erreur réseau.",
      });
    } finally {
      setLoading(false);
    }
  }, [restaurantId]);

  useEffect(() => {
    void loadData();
  }, [loadData]);

  const filteredReviews = useMemo(() => {
    const list = data?.reviews ?? [];
    if (filterMode === "alerts") return list.filter((r) => r.rating <= 3);
    if (filterMode === "promoters") return list.filter((r) => r.rating >= 4);
    return list;
  }, [data, filterMode]);

  async function handleGenerateAiReply(reviewId: string) {
    if (!restaurantId) return;
    setBusyId(reviewId);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/reviews/${reviewId}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "generate_ai_reply",
            locale: locale === "en" ? "en" : "fr",
          }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: { review: GuestFeedbackReviewItemDto };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Impossible de générer la réponse IA.");
      }
      const nextText = json.data.review.aiDraftReply ?? "";
      setReplyDrafts((prev) => ({ ...prev, [reviewId]: nextText }));
      setFeedback({
        variant: "success",
        message: tr("Brouillon de réponse IA généré ✓", "AI reply draft generated ✓"),
      });
    } catch (err) {
      setFeedback({
        variant: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleSendReply(review: GuestFeedbackReviewItemDto) {
    if (!restaurantId) return;
    const text = (replyDrafts[review.id] ?? "").trim();
    if (text.length < 3) return;
    setBusyId(review.id);
    setFeedback(null);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/reviews/${review.id}`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            action: "send_reply",
            replyText: text,
            sendEmailToGuest: review.hasGuestEmail,
            markResolved: true,
          }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: { review: GuestFeedbackReviewItemDto; emailSent: boolean };
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        throw new Error(json.error?.message ?? "Impossible d'enregistrer la réponse.");
      }
      await loadData();
      setFeedback({
        variant: "success",
        message: json.data.emailSent
          ? tr(
              "Réponse enregistrée et envoyée par e-mail au client ✓",
              "Reply saved and emailed to the guest ✓",
            )
          : tr(
              "Réponse enregistrée et avis marqué résolu ✓",
              "Reply saved and review marked resolved ✓",
            ),
      });
    } catch (err) {
      setFeedback({
        variant: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setBusyId(null);
    }
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    if (!restaurantId) return;
    setSavingSettings(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/reviews`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          googleReviewEnabled: googleEnabled,
          googleReviewUrl: googleUrl.trim() || null,
          googleReviewDelayHours: Number(delayHours) || 2,
          reviewFilterEnabled: filterEnabled,
          reviewFilterMinStars: minStars,
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new Error(json.error?.message ?? "Enregistrement impossible.");
      }
      await loadData();
      setFeedback({
        variant: "success",
        message: tr(
          "Filtre intelligent de satisfaction & lien Google Maps enregistrés ✓",
          "Smart satisfaction filter & Google Maps link saved ✓",
        ),
      });
    } catch (err) {
      setFeedback({
        variant: "danger",
        message: err instanceof Error ? err.message : "Erreur.",
      });
    } finally {
      setSavingSettings(false);
    }
  }

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4 p-6">
        <Card className="flex flex-col gap-3 p-5">
          <LoadingSkeleton className="h-6 w-56" />
          <LoadingSkeleton className="h-4 w-80 max-w-full" />
        </Card>
      </div>
    );
  }

  return (
    <AppShellL02 me={me}>
      <div className="flex flex-col gap-6">
        <FloatingFeedbackToast
          variant={feedback?.variant ?? "success"}
          message={feedback?.message}
          onDismiss={() => setFeedback(null)}
        />

        <PageHeader
          eyebrow={tr("Vague 6 · E-Réputation & IA", "Wave 6 · Reputation & AI")}
          title={tr(
            "Avis Clients, Filtre Google 1–5 ★ & Réponses IA",
            "Guest Reviews, 1–5 ★ Google Filter & AI Replies",
          )}
          description={tr(
            "Orientez automatiquement vos clients ravis (4–5 ★) vers Google Maps, interceptez en privé les insatisfactions (1–3 ★) avant un mauvais avis public, et répondez en 1 clic grâce à l'IA.",
            "Automatically route delighted guests (4–5 ★) to Google Maps, catch 1–3 ★ issues privately before they become public reviews, and reply in 1 click with AI.",
          )}
          actions={
            <SegmentedTabs
              ariaLabel={tr("Navigation Avis & Filtre Google", "Reviews & Filter tabs")}
              value={tab}
              onChange={(next) => setTab(next)}
              options={[
                {
                  value: "inbox",
                  label: tr("Boîte de réception & IA", "Reviews Inbox & AI"),
                },
                {
                  value: "settings",
                  label: tr("Filtre Google & QR Table", "Google Filter & Table QR"),
                },
              ]}
            />
          }
        />

        {loading && !data ? (
          <Card className="flex flex-col gap-3 p-5">
            <LoadingSkeleton className="h-6 w-48" />
            <LoadingSkeleton className="h-24 w-full" />
          </Card>
        ) : !data ? null : (
          <>
            {!data.migrationReady ? (
              <AlertBanner variant="pending">
                {tr(
                  "Migration SQL 0024 en attente d'application sur cet environnement.",
                  "SQL Migration 0024 pending on this environment.",
                )}
              </AlertBanner>
            ) : null}

            <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-4">
              <StatCard
                label={tr("Note moyenne", "Average rating")}
                value={
                  data.kpis.averageRating !== null
                    ? `${data.kpis.averageRating.toFixed(2)} ★`
                    : "—"
                }
                detail={tr(
                  `${data.kpis.totalReviews} avis collecté(s)`,
                  `${data.kpis.totalReviews} review(s) collected`,
                )}
              />
              <StatCard
                label={tr("Taux de satisfaction (4–5 ★)", "Positive rate (4–5 ★)")}
                value={`${data.kpis.positiveRatePct}%`}
                detail={tr(
                  `${data.kpis.promotersCount} promoteur(s)`,
                  `${data.kpis.promotersCount} promoter(s)`,
                )}
              />
              <StatCard
                label={tr("Redirigés vers Google Maps", "Routed to Google Maps")}
                value={String(data.kpis.redirectedToGoogleCount)}
                detail={tr(
                  `Seuil actif : ${data.settings.reviewFilterMinStars} ★ et +`,
                  `Active threshold: ${data.settings.reviewFilterMinStars} ★ & up`,
                )}
              />
              <StatCard
                label={tr("Alertes privées à traiter (1–3 ★)", "Open private alerts (1–3 ★)")}
                value={String(data.kpis.privateAlertsOpen)}
                detail={tr(
                  `${data.kpis.privateAlertsTotal} interceptée(s) avant Google`,
                  `${data.kpis.privateAlertsTotal} caught privately before Google`,
                )}
              />
            </div>

            {tab === "inbox" ? (
              <div className="flex flex-col gap-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <SegmentedTabs
                    ariaLabel={tr("Filtrer les avis", "Filter reviews")}
                    value={filterMode}
                    onChange={(next) => setFilterMode(next)}
                    options={[
                      {
                        value: "all",
                        label: tr(`Tous (${data.reviews.length})`, `All (${data.reviews.length})`),
                      },
                      {
                        value: "alerts",
                        label: tr(
                          `Alertes privées 1–3 ★ (${data.kpis.privateAlertsTotal})`,
                          `Private alerts 1–3 ★ (${data.kpis.privateAlertsTotal})`,
                        ),
                      },
                      {
                        value: "promoters",
                        label: tr(
                          `Promoteurs 4–5 ★ (${data.kpis.promotersCount})`,
                          `Promoters 4–5 ★ (${data.kpis.promotersCount})`,
                        ),
                      },
                    ]}
                  />
                </div>

                {filteredReviews.length === 0 ? (
                  <EmptyState
                    title={tr("Aucun avis dans cette vue", "No reviews in this view")}
                    description={tr(
                      "Les retours post-visite et scans de votre QR Code d'avis apparaîtront ici avec une réponse IA pré-rédigée.",
                      "Post-visit feedback and Table QR scans will appear here with a pre-drafted AI reply.",
                    )}
                  />
                ) : (
                  <div className="flex flex-col gap-4">
                    {filteredReviews.map((r) => {
                      const isLow = r.rating <= 3;
                      const draftValue = replyDrafts[r.id] ?? "";
                      return (
                        <Card key={r.id} className="flex flex-col gap-3.5 p-5">
                          <div className="flex flex-wrap items-start justify-between gap-3">
                            <div>
                              <div className="flex flex-wrap items-center gap-2">
                                <span className="text-base font-bold text-[var(--ros-ink)]">
                                  {r.guestName}
                                </span>
                                <StatusBadge variant={isLow ? "danger" : "success"}>
                                  {"★".repeat(r.rating)} ({r.rating}/5)
                                </StatusBadge>
                                {r.redirectedToGoogle ? (
                                  <StatusBadge variant="info">
                                    {tr("Orienté Google Maps", "Routed to Google Maps")}
                                  </StatusBadge>
                                ) : isLow ? (
                                  <StatusBadge variant="pending">
                                    {tr("Intercepté en privé", "Caught privately")}
                                  </StatusBadge>
                                ) : null}
                                {r.status === "resolved" || r.status === "replied" ? (
                                  <StatusBadge variant="success">
                                    {tr("Répondu ✓", "Replied ✓")}
                                  </StatusBadge>
                                ) : (
                                  <NeutralBadge>{tr("À traiter", "Needs reply")}</NeutralBadge>
                                )}
                                {r.reservationReference ? (
                                  <NeutralBadge>{r.reservationReference}</NeutralBadge>
                                ) : null}
                              </div>
                              <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                                {new Intl.DateTimeFormat(intlLocale, {
                                  day: "2-digit",
                                  month: "short",
                                  year: "numeric",
                                  hour: "2-digit",
                                  minute: "2-digit",
                                }).format(new Date(r.createdAt))}
                                {r.foodRating !== null
                                  ? ` · ${tr("Cuisine", "Food")} ${r.foodRating}/5`
                                  : ""}
                                {r.serviceRating !== null
                                  ? ` · ${tr("Service", "Service")} ${r.serviceRating}/5`
                                  : ""}
                                {r.ambianceRating !== null
                                  ? ` · ${tr("Ambiance", "Vibe")} ${r.ambianceRating}/5`
                                  : ""}
                              </p>
                            </div>
                          </div>

                          {r.comment ? (
                            <div className="rounded-xl border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3.5 py-2.5 text-sm text-[var(--ros-ink)]">
                              « {r.comment} »
                            </div>
                          ) : null}

                          {data.permissions.canManage ? (
                            <div className="flex flex-col gap-2 border-t border-[var(--ros-border)] pt-3">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <label
                                  htmlFor={`reply-${r.id}`}
                                  className="text-xs font-semibold text-[var(--ros-ink)]"
                                >
                                  {tr(
                                    "Réponse de la direction (pré-rédigée par IA — modifiable)",
                                    "Management reply (AI-drafted — editable)",
                                  )}
                                </label>
                                <ActionButton
                                  type="button"
                                  variant="secondary"
                                  className="min-h-[30px] px-2.5 py-1 text-xs"
                                  disabled={busyId === r.id}
                                  onClick={() => void handleGenerateAiReply(r.id)}
                                >
                                  {tr("✨ Régénérer avec l'IA", "✨ Regenerate with AI")}
                                </ActionButton>
                              </div>
                              <textarea
                                id={`reply-${r.id}`}
                                rows={3}
                                value={draftValue}
                                onChange={(e) =>
                                  setReplyDrafts((prev) => ({
                                    ...prev,
                                    [r.id]: e.target.value,
                                  }))
                                }
                                className="w-full rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-2.5 text-xs leading-relaxed text-[var(--ros-ink)] outline-none focus:border-[var(--ros-brand-primary)]"
                              />
                              <div className="flex flex-wrap justify-end gap-2">
                                <ActionButton
                                  type="button"
                                  variant="secondary"
                                  className="min-h-[34px] px-3 py-1 text-xs"
                                  onClick={() => {
                                    void navigator.clipboard
                                      .writeText(draftValue)
                                      .then(() =>
                                        setFeedback({
                                          variant: "success",
                                          message: tr("Réponse copiée ✓", "Reply copied ✓"),
                                        }),
                                      )
                                      .catch(() => undefined);
                                  }}
                                >
                                  {tr("Copier la réponse", "Copy reply")}
                                </ActionButton>
                                <ActionButton
                                  type="button"
                                  variant="primary"
                                  className="min-h-[34px] px-3.5 py-1 text-xs"
                                  disabled={busyId === r.id || draftValue.trim().length < 3}
                                  onClick={() => void handleSendReply(r)}
                                >
                                  {r.hasGuestEmail
                                    ? tr(
                                        "Envoyer par e-mail au client & Résoudre",
                                        "Email reply to guest & Resolve",
                                      )
                                    : tr(
                                        "Enregistrer la réponse & Résoudre",
                                        "Save reply & Mark resolved",
                                      )}
                                </ActionButton>
                              </div>
                            </div>
                          ) : null}
                        </Card>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              /* ONGLET 2 — CONFIGURATION DU FILTRE GOOGLE & QR CODE DE TABLE */
              <div className="grid grid-cols-1 gap-5 lg:grid-cols-3">
                <Card className="flex flex-col items-center justify-between gap-4 p-5">
                  <div className="text-center">
                    <h2 className="text-base font-bold text-[var(--ros-ink)]">
                      {tr("QR Code Avis & Satisfaction", "Table Feedback QR Code")}
                    </h2>
                    <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                      {tr(
                        "À imprimer sur vos additions ou chevalets de table : filtre les notes 1–3 ★ en privé et envoie les 4–5 ★ sur Google Maps.",
                        "Print on bills or table tents: catches 1–3 ★ privately and sends 4–5 ★ straight to Google Maps.",
                      )}
                    </p>
                  </div>
                  <LocalQrCodeBadge
                    value={data.settings.publicFeedbackUrl}
                    size={172}
                    downloadFilename={`avis-${data.settings.restaurantSlug}.png`}
                    caption={data.settings.publicFeedbackUrl}
                    showDownload
                    showCopyLink
                  />
                </Card>

                <Card className="p-5 lg:col-span-2">
                  <h2 className="text-base font-bold text-[var(--ros-ink)]">
                    {tr(
                      "Configuration du Filtre Intelligent avant Google Maps",
                      "Smart Pre-Google Satisfaction Filter Settings",
                    )}
                  </h2>
                  <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                    {tr(
                      "Lorsqu'une réservation passe au statut « Terminé », le client reçoit automatiquement une enquête 1–5 ★ après le délai choisi.",
                      "When a booking is marked Completed, the guest automatically receives a 1–5 ★ survey after the selected delay.",
                    )}
                  </p>

                  <form
                    onSubmit={(e) => void handleSaveSettings(e)}
                    className="mt-4 flex flex-col gap-4"
                  >
                    <label className="flex items-start gap-3 text-sm">
                      <input
                        type="checkbox"
                        checked={googleEnabled}
                        onChange={(e) => setGoogleEnabled(e.target.checked)}
                        className="mt-1 h-4 w-4"
                      />
                      <span>
                        <strong className="text-[var(--ros-ink)]">
                          {tr(
                            "Envoyer automatiquement la demande d'avis après chaque repas terminé",
                            "Automatically send post-visit feedback request after completed meals",
                          )}
                        </strong>
                      </span>
                    </label>

                    <label className="flex items-start gap-3 text-sm">
                      <input
                        type="checkbox"
                        checked={filterEnabled}
                        onChange={(e) => setFilterEnabled(e.target.checked)}
                        className="mt-1 h-4 w-4"
                      />
                      <span>
                        <strong className="text-[var(--ros-ink)]">
                          {tr(
                            "Activer le bouclier anti-mauvais avis (intercepter 1–3 ★ en privé avant Google)",
                            "Enable smart review shield (catch 1–3 ★ privately before Google Maps)",
                          )}
                        </strong>
                        <span className="block text-xs text-[var(--ros-text-muted)]">
                          {tr(
                            "Seuls les clients satisfaits atteignant le seuil d'étoiles ci-dessous verront le bouton de publication Google Maps.",
                            "Only satisfied guests meeting the star threshold below will be prompted to post publicly on Google Maps.",
                          )}
                        </span>
                      </span>
                    </label>

                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                      <FieldSelect
                        id="review-min-stars"
                        label={tr(
                          "Seuil de redirection vers Google Maps",
                          "Google Maps redirect threshold",
                        )}
                        value={String(minStars)}
                        onChange={(e) =>
                          setMinStars(Number(e.target.value) === 5 ? 5 : 4)
                        }
                      >
                        <option value="4">
                          {tr("4 ★ et 5 ★ → Google Maps (Recommandé)", "4 ★ and 5 ★ → Google Maps (Recommended)")}
                        </option>
                        <option value="5">
                          {tr("5 ★ uniquement → Google Maps", "5 ★ only → Google Maps")}
                        </option>
                      </FieldSelect>

                      <FieldSelect
                        id="review-delay-hours"
                        label={tr("Délai d'envoi après la visite", "Delay after visit")}
                        value={delayHours}
                        onChange={(e) => setDelayHours(e.target.value)}
                      >
                        <option value="0">{tr("Immédiatement", "Immediately")}</option>
                        <option value="1">{tr("1 heure après", "1 hour later")}</option>
                        <option value="2">{tr("2 heures après (Recommandé)", "2 hours later (Recommended)")}</option>
                        <option value="4">{tr("4 heures après", "4 hours later")}</option>
                        <option value="24">{tr("Le lendemain (24h)", "Next day (24h)")}</option>
                      </FieldSelect>
                    </div>

                    <FieldInput
                      id="google-review-url"
                      label={tr(
                        "Lien d'avis Google Maps / Google Business (https://...)",
                        "Google Maps / Google Business review URL (https://...)",
                      )}
                      placeholder="https://g.page/r/votre-etablissement/review"
                      value={googleUrl}
                      onChange={(e) => setGoogleUrl(e.target.value)}
                    />

                    {data.permissions.canManage ? (
                      <div className="flex justify-end">
                        <ActionButton
                          type="submit"
                          variant="primary"
                          disabled={savingSettings || !data.migrationReady}
                        >
                          {savingSettings
                            ? tr("Enregistrement...", "Saving...")
                            : tr("Enregistrer la configuration", "Save settings")}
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
