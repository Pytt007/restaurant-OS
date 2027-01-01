"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { useMeSession } from "@/hooks/useMeSession";
import { apiRequest } from "@/lib/api-client";
import { getIntlLocale, useI18n } from "@/lib/i18n";
import type {
  WhatsAppAiSettingsData,
  WhatsAppConversationSummaryDto,
  WhatsAppMessageItemDto,
} from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  EmptyState,
  FieldInput,
  LoadingSkeleton,
  NeutralBadge,
  PageHeader,
  StatCard,
  StatusBadge,
} from "@ros/ui";
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

type ActiveTab = "sandbox" | "inbox" | "settings";

export default function WhatsAppAiPage() {
  const { me, loading: meLoading, error: meError } = useMeSession();
  const { tr, locale } = useI18n();
  const intlLocale = getIntlLocale(locale);
  const restaurantId = me?.activeRestaurantId ?? null;

  const [tab, setTab] = useState<ActiveTab>("sandbox");
  const [settings, setSettings] = useState<WhatsAppAiSettingsData | null>(null);
  const [conversations, setConversations] = useState<WhatsAppConversationSummaryDto[]>([]);
  const [selectedConvId, setSelectedConvId] = useState<string | null>(null);
  const [threadConv, setThreadConv] = useState<WhatsAppConversationSummaryDto | null>(null);
  const [threadMessages, setThreadMessages] = useState<WhatsAppMessageItemDto[]>([]);

  const [loadingSettings, setLoadingSettings] = useState(false);
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [loadingInbox, setLoadingInbox] = useState(false);
  const [loadingThread, setLoadingThread] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const settingsSeqRef = useRef(0);
  const inboxSeqRef = useRef(0);
  const threadSeqRef = useRef(0);

  // Onglet 1 — Simulateur Agent IA en direct
  const [sandboxMessages, setSandboxMessages] = useState<WhatsAppMessageItemDto[]>([]);
  const [sandboxInput, setSandboxInput] = useState("");
  const [sandboxGuestName, setSandboxGuestName] = useState("Awa Koné");
  const [sandboxSending, setSandboxSending] = useState(false);

  // Onglet 2 — Réponse manuelle équipe / Reprise en main
  const [staffReplyInput, setStaffReplyInput] = useState("");
  const [staffBusy, setStaffBusy] = useState(false);

  // Onglet 3 — Formulaire de configuration Meta Cloud API & Quotas
  const [notificationsEnabled, setNotificationsEnabled] = useState(false);
  const [aiAgentEnabled, setAiAgentEnabled] = useState(false);
  const [displayPhone, setDisplayPhone] = useState("");
  const [phoneNumberId, setPhoneNumberId] = useState("");
  const [accessToken, setAccessToken] = useState("");
  const [appSecret, setAppSecret] = useState("");
  const [verifyToken, setVerifyToken] = useState("");
  const [customInstructions, setCustomInstructions] = useState("");
  const [monthlyCap, setMonthlyCap] = useState("500");
  const [savingSettings, setSavingSettings] = useState(false);

  useEffect(() => {
    setSettings(null);
    setSettingsError(null);
    setConversations([]);
    setSelectedConvId(null);
    setThreadConv(null);
    setThreadMessages([]);
    setError(null);
    setFeedback(null);
  }, [restaurantId]);

  const loadSettings = useCallback(async () => {
    if (!restaurantId) return;
    const seq = ++settingsSeqRef.current;
    setLoadingSettings(true);
    setSettingsError(null);
    try {
      const s = await apiRequest<WhatsAppAiSettingsData>(
        `/api/v1/restaurants/${restaurantId}/whatsapp-settings`,
      );
      if (seq !== settingsSeqRef.current) return;
      setSettings(s);
      setNotificationsEnabled(s.whatsappNotificationsEnabled);
      setAiAgentEnabled(s.whatsappAiAgentEnabled);
      setDisplayPhone(s.whatsappDisplayPhone ?? "");
      setCustomInstructions(s.whatsappAiCustomInstructions ?? "");
      setMonthlyCap(String(s.whatsappMonthlyMsgCap));
    } catch (err) {
      if (seq !== settingsSeqRef.current) return;
      setSettingsError(
        err instanceof Error && err.message
          ? err.message
          : "Impossible de charger la configuration WhatsApp & Agent IA.",
      );
    } finally {
      if (seq === settingsSeqRef.current) {
        setLoadingSettings(false);
      }
    }
  }, [restaurantId]);

  const loadConversations = useCallback(async () => {
    if (!restaurantId) return;
    const seq = ++inboxSeqRef.current;
    setLoadingInbox(true);
    try {
      const out = await apiRequest<{
        migrationReady: boolean;
        conversations: WhatsAppConversationSummaryDto[];
      }>(`/api/v1/restaurants/${restaurantId}/whatsapp-conversations`);
      if (seq !== inboxSeqRef.current) return;
      setConversations(out.conversations);
      const firstId = out.conversations[0]?.id ?? null;
      if (firstId) {
        setSelectedConvId((prev) => prev ?? firstId);
      }
    } catch {
      // L'état principal est piloté par `loadSettings` ; la boîte de réception garde sa dernière liste connue
    } finally {
      if (seq === inboxSeqRef.current) {
        setLoadingInbox(false);
      }
    }
  }, [restaurantId]);

  const loadThread = useCallback(
    async (convId: string) => {
      if (!restaurantId) return;
      const seq = ++threadSeqRef.current;
      setLoadingThread(true);
      try {
        const out = await apiRequest<{
          conversation: WhatsAppConversationSummaryDto;
          messages: WhatsAppMessageItemDto[];
        }>(`/api/v1/restaurants/${restaurantId}/whatsapp-conversations/${convId}`);
        if (seq !== threadSeqRef.current) return;
        setThreadConv(out.conversation);
        setThreadMessages(out.messages);
      } catch (err) {
        if (seq !== threadSeqRef.current) return;
        setError(
          err instanceof Error && err.message
            ? err.message
            : "Impossible de charger ce fil de conversation.",
        );
      } finally {
        if (seq === threadSeqRef.current) {
          setLoadingThread(false);
        }
      }
    },
    [restaurantId],
  );

  useEffect(() => {
    if (!restaurantId) return;
    void loadSettings();
    void loadConversations();
  }, [restaurantId, loadSettings, loadConversations]);

  useEffect(() => {
    if (tab === "inbox" && selectedConvId) {
      void loadThread(selectedConvId);
    }
  }, [tab, selectedConvId, loadThread]);

  async function sendSandboxPrompt(promptText: string, reset = false) {
    if (!restaurantId || !promptText.trim()) return;
    setSandboxSending(true);
    setError(null);
    try {
      const out = await apiRequest<{
        messages: WhatsAppMessageItemDto[];
        linkedReservationId: string | null;
      }>(`/api/v1/restaurants/${restaurantId}/whatsapp-sandbox`, {
        method: "POST",
        body: {
          message: promptText.trim(),
          guestName: sandboxGuestName.trim() || null,
          resetConversation: reset,
        },
      });
      setSandboxMessages(out.messages);
      setSandboxInput("");
      if (out.linkedReservationId) {
        setFeedback(
          tr(
            "Réservation réelle créée par l'Agent IA dans votre planning !",
            "Live reservation created by the AI Agent in your schedule!",
          ),
        );
      }
      void loadConversations();
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : tr("Le simulateur n'a pas pu répondre.", "The simulator could not respond."),
      );
    } finally {
      setSandboxSending(false);
    }
  }

  function handleSandboxSubmit(e: FormEvent) {
    e.preventDefault();
    if (!sandboxInput.trim()) return;
    void sendSandboxPrompt(sandboxInput, false);
  }

  async function handleTogglePause(paused: boolean) {
    if (!restaurantId || !selectedConvId) return;
    setStaffBusy(true);
    setError(null);
    try {
      const out = await apiRequest<{
        conversation: WhatsAppConversationSummaryDto;
        messages: WhatsAppMessageItemDto[];
      }>(`/api/v1/restaurants/${restaurantId}/whatsapp-conversations/${selectedConvId}`, {
        method: "POST",
        body: { action: "toggle_ai_pause", paused },
      });
      setThreadConv(out.conversation);
      setThreadMessages(out.messages);
      void loadConversations();
      setFeedback(
        paused
          ? tr(
              "IA mise en pause sur cette conversation : vous avez la main.",
              "AI paused on this thread: manual handover active.",
            )
          : tr(
              "Agent IA réactivé sur cette conversation.",
              "AI Agent resumed on this thread.",
            ),
      );
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : tr("Action impossible.", "Action failed."),
      );
    } finally {
      setStaffBusy(false);
    }
  }

  async function handleSendStaffReply(e: FormEvent) {
    e.preventDefault();
    if (!restaurantId || !selectedConvId || !staffReplyInput.trim()) return;
    setStaffBusy(true);
    setError(null);
    try {
      const out = await apiRequest<{
        conversation: WhatsAppConversationSummaryDto;
        messages: WhatsAppMessageItemDto[];
      }>(`/api/v1/restaurants/${restaurantId}/whatsapp-conversations/${selectedConvId}`, {
        method: "POST",
        body: {
          action: "send_staff_reply",
          message: staffReplyInput.trim(),
        },
      });
      setStaffReplyInput("");
      setThreadConv(out.conversation);
      setThreadMessages(out.messages);
      void loadConversations();
      void loadSettings();
      setFeedback(tr("Réponse envoyée au client.", "Reply sent to guest."));
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : tr("Envoi impossible.", "Unable to send reply."),
      );
    } finally {
      setStaffBusy(false);
    }
  }

  async function handleSaveSettings(e: FormEvent) {
    e.preventDefault();
    if (!restaurantId) return;
    setSavingSettings(true);
    setError(null);
    setFeedback(null);
    try {
      const capNum = Number.parseInt(monthlyCap, 10);
      const payload: Record<string, unknown> = {
        whatsappNotificationsEnabled: notificationsEnabled,
        whatsappAiAgentEnabled: aiAgentEnabled,
        whatsappDisplayPhone: displayPhone.trim() || null,
        whatsappAiCustomInstructions: customInstructions.trim() || null,
        whatsappMonthlyMsgCap: Number.isFinite(capNum) ? capNum : 500,
      };
      if (phoneNumberId.trim()) payload.whatsappPhoneNumberId = phoneNumberId.trim();
      if (accessToken.trim()) payload.whatsappAccessToken = accessToken.trim();
      if (appSecret.trim()) payload.whatsappAppSecret = appSecret.trim();
      if (verifyToken.trim()) payload.whatsappVerifyToken = verifyToken.trim();

      const saved = await apiRequest<WhatsAppAiSettingsData>(
        `/api/v1/restaurants/${restaurantId}/whatsapp-settings`,
        {
          method: "PUT",
          body: payload,
        },
      );
      setSettings(saved);
      setPhoneNumberId("");
      setAccessToken("");
      setAppSecret("");
      setVerifyToken("");
      setFeedback(
        tr(
          "Configuration WhatsApp & Agent IA enregistrée (clés chiffrées en AES-256-GCM).",
          "WhatsApp & AI Agent settings saved (keys encrypted with AES-256-GCM).",
        ),
      );
    } catch (err) {
      setError(
        err instanceof Error && err.message
          ? err.message
          : tr(
              "Impossible d'enregistrer la configuration.",
              "Unable to save configuration.",
            ),
      );
    } finally {
      setSavingSettings(false);
    }
  }

  async function copyWebhookUrl() {
    if (!settings?.webhookUrl) return;
    try {
      await navigator.clipboard.writeText(settings.webhookUrl);
      setFeedback(tr("URL du webhook copiée !", "Webhook URL copied!"));
    } catch {
      setError(tr("Copie automatique indisponible.", "Clipboard copy unavailable."));
    }
  }

  function formatMsgTime(iso: string): string {
    try {
      return new Intl.DateTimeFormat(intlLocale, {
        hour: "2-digit",
        minute: "2-digit",
        day: "2-digit",
        month: "short",
      }).format(new Date(iso));
    } catch {
      return iso.slice(11, 16);
    }
  }

  if (meLoading || !me) {
    return (
      <div className="flex flex-col gap-4 p-6">
        <Card className="flex flex-col gap-3">
          <LoadingSkeleton className="h-6 w-52" />
          <LoadingSkeleton className="h-4 w-72 max-w-full" />
        </Card>
      </div>
    );
  }

  const demoChips =
    locale === "en"
      ? [
          "What are your hours and restaurant info?",
          "Do you have availability tomorrow for 4 guests?",
          `Book a table for 4 tomorrow at 20:00 under the name ${sandboxGuestName || "Awa Koné"}`,
          `Join waitlist tomorrow for 4 guests under the name ${sandboxGuestName || "Awa Koné"}`,
        ]
      : [
          "Quels sont vos horaires et informations pratiques ?",
          "Avez-vous de la disponibilité demain pour 4 personnes ?",
          `Réserver une table pour 4 demain à 20h00 au nom de ${sandboxGuestName || "Awa Koné"}`,
          `M'inscrire sur la liste d'attente demain pour 4 personnes au nom de ${sandboxGuestName || "Awa Koné"}`,
        ];

  const usedCount = settings?.usageThisMonth.totalUsed ?? 0;
  const capCount = settings?.whatsappMonthlyMsgCap ?? 500;
  const quotaPct = Math.min(100, Math.round((usedCount / Math.max(1, capCount)) * 100));
  const hasLiveWhatsAppConnector = Boolean(
    settings && (settings.hasAccessToken || settings.platformWhatsAppAvailable),
  );

  return (
    <AppShellL02 me={me}>
      <div className="space-y-6">
        <PageHeader
          eyebrow={tr("Au quotidien", "Daily operations")}
          title={tr(
            "WhatsApp officiel & Concierge IA 24h/24",
            "Official WhatsApp & 24/7 AI Concierge",
          )}
          description={tr(
            "Répondez instantanément aux clients jour et nuit, vérifiez vos vrais créneaux libres et enregistrez des réservations sur WhatsApp avec garde-fou mensuel anti-dépassement.",
            "Reply to guests 24/7, check live table availability, and take confirmed bookings directly on WhatsApp with monthly budget protection.",
          )}
          actions={
            <div className="flex flex-wrap items-center gap-2">
              {settings ? (
                <>
                  <NeutralBadge>
                    {settings.geminiActive
                      ? tr("Moteur : Gemini Flash + NLU local", "Engine: Gemini Flash + Built-in NLU")
                      : tr("Moteur : NLU bilingue FR/EN (0 FCFA)", "Engine: Bilingual FR/EN NLU (0 FCFA)")}
                  </NeutralBadge>
                  {settings.whatsappAiAgentEnabled && hasLiveWhatsAppConnector ? (
                    <StatusBadge variant="success">
                      {tr("Agent IA WhatsApp actif", "WhatsApp AI Agent active")}
                    </StatusBadge>
                  ) : (
                    <NeutralBadge>
                      {tr("Mode Bac à sable / Non connecté", "Sandbox / Not connected")}
                    </NeutralBadge>
                  )}
                </>
              ) : null}
              {restaurantId ? (
                <ActionButton
                  variant="secondary"
                  disabled={loadingSettings}
                  onClick={() => {
                    void loadSettings();
                    void loadConversations();
                  }}
                >
                  {loadingSettings
                    ? tr("Actualisation...", "Refreshing...")
                    : tr("Actualiser", "Refresh")}
                </ActionButton>
              ) : null}
            </div>
          }
        />

        {meError ? <AlertBanner variant="danger">{meError}</AlertBanner> : null}
        {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}
        {feedback ? <AlertBanner variant="success">{feedback}</AlertBanner> : null}

        {!restaurantId ? (
          <EmptyState
            title={tr("Aucun établissement sélectionné", "No restaurant selected")}
            description={tr(
              "Sélectionnez ou créez d'abord votre établissement depuis l'accueil.",
              "Select or create your restaurant first from the home screen.",
            )}
          />
        ) : loadingSettings && !settings ? (
          <Card className="space-y-3">
            <LoadingSkeleton className="h-5 w-48" />
            <LoadingSkeleton className="h-20 w-full" />
          </Card>
        ) : !settings ? (
          <Card>
            <EmptyState
              title={tr(
                "Impossible de charger le module WhatsApp & Agent IA",
                "Unable to load WhatsApp & AI Agent module",
              )}
              description={
                settingsError ??
                tr(
                  "Le service n'a pas répondu à temps. Cliquez sur Réessayer pour recharger votre configuration.",
                  "The service did not respond in time. Click Retry to reload your configuration.",
                )
              }
              action={
                <ActionButton
                  variant="primary"
                  disabled={loadingSettings}
                  onClick={() => {
                    void loadSettings();
                    void loadConversations();
                  }}
                >
                  {tr("Réessayer", "Retry")}
                </ActionButton>
              }
            />
          </Card>
        ) : (
          <>
            {!settings.migrationReady ? (
              <AlertBanner variant="pending">
                {tr(
                  "Migration SQL 0021 en attente sur la base PostgreSQL : exécutez 0021_whatsapp_cloud_and_ai_concierge.sql pour activer la persistance des conversations et du simulateur.",
                  "SQL migration 0021 is pending on PostgreSQL: apply 0021_whatsapp_cloud_and_ai_concierge.sql to enable conversation persistence and the live simulator.",
                )}
              </AlertBanner>
            ) : !hasLiveWhatsAppConnector ? (
              <AlertBanner
                variant="pending"
                title={tr(
                  "Connecteur WhatsApp Business non configuré (mode Bac à sable prêt)",
                  "WhatsApp Business connector not configured (Sandbox ready)",
                )}
              >
                <div className="flex flex-wrap items-center justify-between gap-3">
                  <span>
                    {tr(
                      "Aucun numéro Meta WhatsApp Cloud n'est encore relié à cet établissement. Vous pouvez tester l'Agent IA gratuitement dans le simulateur ci-dessous ou renseigner vos identifiants Meta dans l'onglet 3.",
                      "No Meta WhatsApp Cloud number is connected to this restaurant yet. You can test the AI Agent free in the simulator below or enter your Meta credentials in Tab 3.",
                    )}
                  </span>
                  {tab !== "settings" ? (
                    <ActionButton variant="secondary" onClick={() => setTab("settings")}>
                      {tr("Configurer WhatsApp →", "Configure WhatsApp →")}
                    </ActionButton>
                  ) : null}
                </div>
              </AlertBanner>
            ) : null}

            <div className="grid grid-cols-1 gap-4 sm:grid-cols-3">
              <StatCard
                label={tr("Messages utilisés ce mois", "Messages used this month")}
                value={`${usedCount} / ${capCount}`}
                detail={tr(
                  `${quotaPct}% du plafond mensuel anti-abus (${settings.usageThisMonth.monthKey})`,
                  `${quotaPct}% of monthly safety cap (${settings.usageThisMonth.monthKey})`,
                )}
              />
              <StatCard
                label={tr("Réponses Concierge IA", "AI Concierge replies")}
                value={settings.usageThisMonth.aiRepliesCount}
                detail={tr(
                  "Réponses automatiques WhatsApp ce mois-ci",
                  "Automated WhatsApp replies this month",
                )}
              />
              <StatCard
                label={tr("Conversations actives", "Active conversations")}
                value={conversations.length}
                detail={tr(
                  "Fils clients WhatsApp & tests bac à sable",
                  "Guest WhatsApp & sandbox threads",
                )}
              />
            </div>

            {/* Barre d'onglets */}
            <div
              className="flex flex-wrap gap-2 rounded-xl border border-[var(--ros-border)] bg-[var(--ros-bg)] p-1.5"
              role="tablist"
            >
              {(
                [
                  {
                    id: "sandbox" as const,
                    label: tr("1. Simulateur Agent IA en direct", "1. Live AI Agent Simulator"),
                  },
                  {
                    id: "inbox" as const,
                    label: tr(
                      `2. Conversations & Reprise en main (${conversations.length})`,
                      `2. Guest Inbox & Handover (${conversations.length})`,
                    ),
                  },
                  {
                    id: "settings" as const,
                    label: tr("3. Configuration Meta Cloud & Quotas", "3. Meta Cloud & Quota Setup"),
                  },
                ] as const
              ).map((item) => {
                const active = tab === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setTab(item.id)}
                    className={`rounded-lg px-4 py-2 text-sm font-semibold transition ${
                      active
                        ? "bg-[var(--ros-surface)] text-[var(--ros-ink)] shadow-sm"
                        : "text-[var(--ros-text-muted)] hover:text-[var(--ros-ink)]"
                    }`}
                  >
                    {item.label}
                  </button>
                );
              })}
            </div>

            {/* ONGLET 1 : SIMULATEUR INTERACTIF EN DIRECT */}
            {tab === "sandbox" ? (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
                <Card className="space-y-4">
                  <div>
                    <h2 className="text-base font-bold text-[var(--ros-ink)]">
                      {tr("Tester votre Concierge IA (0 FCFA)", "Test your AI Concierge (0 FCFA)")}
                    </h2>
                    <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                      {tr(
                        "Connecté en temps réel à vos vrais horaires, vos tables, vos acomptes Mobile Money et votre liste d'attente, sans consommer votre quota Meta.",
                        "Connected live to your real service hours, tables, Mobile Money deposits, and waitlist without consuming your Meta quota.",
                      )}
                    </p>
                  </div>

                  <FieldInput
                    id="wa-sandbox-guest-name"
                    label={tr("Nom du client simulé", "Simulated guest name")}
                    value={sandboxGuestName}
                    onChange={(e) => setSandboxGuestName(e.target.value)}
                  />

                  <div className="space-y-2">
                    <p className="text-xs font-semibold tracking-wide text-[var(--ros-text-muted)] uppercase">
                      {tr("Scénarios prêts en 1 clic", "1-click demo prompts")}
                    </p>
                    <div className="flex flex-col gap-2">
                      {demoChips.map((chip) => (
                        <button
                          key={chip}
                          type="button"
                          disabled={sandboxSending}
                          onClick={() => void sendSandboxPrompt(chip, false)}
                          className="rounded-lg border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 py-2 text-left text-xs font-medium text-[var(--ros-ink)] transition hover:opacity-90 disabled:opacity-50"
                        >
                          « {chip} »
                        </button>
                      ))}
                    </div>
                  </div>

                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2">
                    <ActionButton
                      variant="secondary"
                      disabled={sandboxSending}
                      onClick={() => {
                        setSandboxMessages([]);
                        void sendSandboxPrompt(
                          locale === "en" ? "Hello!" : "Bonjour !",
                          true,
                        );
                      }}
                    >
                      {tr("Réinitialiser la conversation", "Reset conversation")}
                    </ActionButton>
                    <Link
                      href="/app/reservations"
                      className="text-xs font-semibold text-[var(--ros-brand-primary)] underline"
                    >
                      {tr("Voir les réservations créées →", "View created bookings →")}
                    </Link>
                  </div>
                </Card>

                <div className="lg:col-span-2">
                  <Card className="space-y-4">
                    <div>
                      <h2 className="text-base font-bold text-[var(--ros-ink)]">
                        {tr("Aperçu WhatsApp Client", "Guest WhatsApp Preview")}
                      </h2>
                      <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                        {tr(
                          "Parlez en français ou en anglais : l'agent détecte automatiquement la langue du client.",
                          "Chat in French or English: the agent automatically matches the guest's language.",
                        )}
                      </p>
                    </div>

                    <div className="flex h-[420px] flex-col justify-between rounded-xl border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
                      <div className="space-y-3 overflow-y-auto pr-1">
                        {sandboxMessages.length === 0 ? (
                          <div className="py-14 text-center">
                            <p className="text-sm font-medium text-[var(--ros-text-muted)]">
                              {tr(
                                "Cliquez sur un scénario à gauche ou écrivez un message ci-dessous pour démarrer la discussion avec votre Concierge IA.",
                                "Click a demo prompt on the left or type a message below to start chatting with your AI Concierge.",
                              )}
                            </p>
                          </div>
                        ) : (
                          sandboxMessages.map((m) => {
                            const isGuest = m.direction === "inbound";
                            return (
                              <div
                                key={m.id}
                                className={`flex ${isGuest ? "justify-end" : "justify-start"}`}
                              >
                                <div
                                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm whitespace-pre-wrap shadow-sm ${
                                    isGuest
                                      ? "bg-[var(--ros-action-primary-bg)] text-[var(--ros-action-primary-text)]"
                                      : "border border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-ink)]"
                                  }`}
                                >
                                  <div className="mb-1 flex items-center justify-between gap-3 text-[11px] opacity-80">
                                    <span className="font-semibold">
                                      {isGuest
                                        ? sandboxGuestName || tr("Client", "Guest")
                                        : m.senderKind === "staff"
                                          ? tr("Équipe restaurant", "Restaurant team")
                                          : tr("Concierge IA", "AI Concierge")}
                                    </span>
                                    <span>{formatMsgTime(m.createdAt)}</span>
                                  </div>
                                  <div>{m.bodyText}</div>
                                </div>
                              </div>
                            );
                          })
                        )}
                      </div>

                      <form onSubmit={handleSandboxSubmit} className="mt-3 flex gap-2 pt-2">
                        <input
                          type="text"
                          value={sandboxInput}
                          onChange={(e) => setSandboxInput(e.target.value)}
                          placeholder={tr(
                            "Écrivez comme un client (ex. Table pour 4 demain à 20h au nom de Awa)...",
                            "Type like a guest (e.g. Table for 4 tomorrow at 20:00 under Awa)...",
                          )}
                          className="flex-1 rounded-xl border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3.5 py-2.5 text-sm text-[var(--ros-ink)] outline-none"
                        />
                        <ActionButton
                          type="submit"
                          variant="primary"
                          disabled={sandboxSending || !sandboxInput.trim()}
                        >
                          {sandboxSending
                            ? tr("Réflexion...", "Thinking...")
                            : tr("Envoyer", "Send")}
                        </ActionButton>
                      </form>
                    </div>
                  </Card>
                </div>
              </div>
            ) : null}

            {/* ONGLET 2 : BOÎTE DE RÉCEPTION & REPRISE EN MAIN HUMAINE */}
            {tab === "inbox" ? (
              <div className="grid grid-cols-1 gap-6 lg:grid-cols-3">
                <Card className="space-y-4">
                  <div>
                    <h2 className="text-base font-bold text-[var(--ros-ink)]">
                      {tr("Conversations clients", "Guest conversations")}
                    </h2>
                    <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                      {tr(
                        "Cliquez sur un fil pour lire l'historique ou reprendre la main sur l'IA.",
                        "Select a thread to view messages or take over from the AI.",
                      )}
                    </p>
                  </div>

                  {loadingInbox ? (
                    <div className="space-y-2">
                      <LoadingSkeleton className="h-14 w-full" />
                      <LoadingSkeleton className="h-14 w-full" />
                    </div>
                  ) : conversations.length === 0 ? (
                    <p className="text-sm text-[var(--ros-text-muted)]">
                      {tr(
                        "Aucune conversation pour le moment. Testez d'abord le simulateur dans l'onglet 1 !",
                        "No conversations yet. Try the live simulator in Tab 1 first!",
                      )}
                    </p>
                  ) : (
                    <div className="space-y-2">
                      {conversations.map((c) => {
                        const selected = c.id === selectedConvId;
                        return (
                          <button
                            key={c.id}
                            type="button"
                            onClick={() => setSelectedConvId(c.id)}
                            className={`w-full rounded-xl border p-3 text-left transition ${
                              selected
                                ? "border-[var(--ros-brand-primary)] bg-[var(--ros-bg)]"
                                : "border-[var(--ros-border)] bg-[var(--ros-surface)]"
                            }`}
                          >
                            <div className="flex items-center justify-between gap-2">
                              <span className="text-sm font-semibold text-[var(--ros-ink)]">
                                {c.guestName || c.guestPhoneE164}
                              </span>
                              <span className="text-[11px] text-[var(--ros-text-muted)]">
                                {formatMsgTime(c.lastMessageAt)}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-1.5">
                              <NeutralBadge>
                                {c.channelSource === "sandbox"
                                  ? tr("Simulateur", "Sandbox")
                                  : "WhatsApp"}
                              </NeutralBadge>
                              {c.aiPausedByStaff ? (
                                <StatusBadge variant="pending">
                                  {tr("Main humaine", "Human handover")}
                                </StatusBadge>
                              ) : (
                                <StatusBadge variant="success">
                                  {tr("IA active", "AI active")}
                                </StatusBadge>
                              )}
                            </div>
                            {c.lastMessagePreview ? (
                              <p className="mt-1.5 line-clamp-2 text-xs text-[var(--ros-text-muted)]">
                                {c.lastMessagePreview}
                              </p>
                            ) : null}
                          </button>
                        );
                      })}
                    </div>
                  )}
                </Card>

                <div className="lg:col-span-2">
                  <Card className="space-y-4">
                    <div className="flex flex-wrap items-start justify-between gap-3">
                      <div>
                        <h2 className="text-base font-bold text-[var(--ros-ink)]">
                          {threadConv
                            ? `${threadConv.guestName || threadConv.guestPhoneE164} (${threadConv.guestPhoneE164})`
                            : tr("Fil de discussion", "Conversation thread")}
                        </h2>
                        {threadConv ? (
                          <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                            {threadConv.aiPausedByStaff
                              ? tr(
                                  "L'Agent IA est en pause sur ce client : seules vos réponses manuelles sont envoyées.",
                                  "AI Agent is paused for this guest: only your manual replies are sent.",
                                )
                              : tr(
                                  "L'Agent IA répond automatiquement aux demandes de ce client.",
                                  "AI Agent automatically answers this guest's inquiries.",
                                )}
                          </p>
                        ) : null}
                      </div>

                      {threadConv ? (
                        <ActionButton
                          variant="secondary"
                          disabled={staffBusy}
                          onClick={() => void handleTogglePause(!threadConv.aiPausedByStaff)}
                        >
                          {threadConv.aiPausedByStaff
                            ? tr("Réactiver l'Agent IA", "Resume AI Agent")
                            : tr("Mettre l'IA en pause (reprendre la main)", "Pause AI (take over)")}
                        </ActionButton>
                      ) : null}
                    </div>

                    {loadingThread ? (
                      <div className="space-y-2">
                        <LoadingSkeleton className="h-16 w-full" />
                        <LoadingSkeleton className="h-16 w-full" />
                      </div>
                    ) : !threadConv ? (
                      <p className="text-sm text-[var(--ros-text-muted)]">
                        {tr(
                          "Sélectionnez une conversation à gauche.",
                          "Select a conversation on the left.",
                        )}
                      </p>
                    ) : (
                      <div className="space-y-4">
                        <div className="max-h-[380px] space-y-3 overflow-y-auto rounded-xl border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
                          {threadMessages.map((m) => {
                            const isGuest = m.direction === "inbound";
                            return (
                              <div
                                key={m.id}
                                className={`flex ${isGuest ? "justify-start" : "justify-end"}`}
                              >
                                <div
                                  className={`max-w-[85%] rounded-2xl px-3.5 py-2.5 text-sm whitespace-pre-wrap ${
                                    isGuest
                                      ? "border border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-ink)]"
                                      : "bg-[var(--ros-action-primary-bg)] text-[var(--ros-action-primary-text)]"
                                  }`}
                                >
                                  <div className="mb-1 flex items-center justify-between gap-3 text-[11px] opacity-80">
                                    <span className="font-semibold">
                                      {m.senderKind === "guest"
                                        ? tr("Client", "Guest")
                                        : m.senderKind === "staff"
                                          ? tr("Équipe (Manuel)", "Staff (Manual)")
                                          : m.senderKind === "system_notification"
                                            ? tr("Notification système", "System notification")
                                            : tr("Concierge IA", "AI Concierge")}
                                    </span>
                                    <span>{formatMsgTime(m.createdAt)}</span>
                                  </div>
                                  <div>{m.bodyText}</div>
                                </div>
                              </div>
                            );
                          })}
                        </div>

                        <form onSubmit={handleSendStaffReply} className="flex gap-2">
                          <input
                            type="text"
                            value={staffReplyInput}
                            onChange={(e) => setStaffReplyInput(e.target.value)}
                            placeholder={tr(
                              "Répondre manuellement au client (met automatiquement l'IA en pause)...",
                              "Reply manually to guest (automatically pauses AI)...",
                            )}
                            className="flex-1 rounded-xl border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3.5 py-2.5 text-sm text-[var(--ros-ink)] outline-none"
                          />
                          <ActionButton
                            type="submit"
                            variant="primary"
                            disabled={staffBusy || !staffReplyInput.trim()}
                          >
                            {staffBusy
                              ? tr("Envoi...", "Sending...")
                              : tr("Envoyer (Équipe)", "Send (Staff)")}
                          </ActionButton>
                        </form>
                      </div>
                    )}
                  </Card>
                </div>
              </div>
            ) : null}

            {/* ONGLET 3 : CONFIGURATION META CLOUD API & QUOTAS */}
            {tab === "settings" ? (
              <form onSubmit={handleSaveSettings} className="space-y-6">
                <Card className="space-y-4">
                  <div>
                    <h2 className="text-base font-bold text-[var(--ros-ink)]">
                      {tr(
                        "Activation & Garde-fou budgétaire mensuel",
                        "Activation & Monthly Budget Guardrail",
                      )}
                    </h2>
                    <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                      {tr(
                        "Conformément à la politique DEC-071, l'e-mail reste votre canal gratuit par défaut ; WhatsApp Cloud API s'active uniquement sur choix explicite de votre établissement.",
                        "Per DEC-071 policy, email remains your free primary channel; WhatsApp Cloud API activates strictly on explicit opt-in.",
                      )}
                    </p>
                  </div>

                  <div className="space-y-4">
                    <label className="flex items-start gap-3 text-sm">
                      <input
                        type="checkbox"
                        checked={aiAgentEnabled}
                        onChange={(e) => setAiAgentEnabled(e.target.checked)}
                        className="mt-1 h-4 w-4"
                      />
                      <span>
                        <strong className="text-[var(--ros-ink)]">
                          {tr(
                            "Activer le Concierge IA 24h/24 sur les messages WhatsApp entrants",
                            "Enable 24/7 AI Concierge on incoming WhatsApp messages",
                          )}
                        </strong>
                        <span className="block text-xs text-[var(--ros-text-muted)]">
                          {tr(
                            "Note : les conversations ouvertes par le client sur WhatsApp bénéficient de la fenêtre de service gratuite Meta de 24h.",
                            "Note: guest-initiated service conversations on WhatsApp benefit from Meta's free 24-hour customer service window.",
                          )}
                        </span>
                      </span>
                    </label>

                    <label className="flex items-start gap-3 text-sm">
                      <input
                        type="checkbox"
                        checked={notificationsEnabled}
                        onChange={(e) => setNotificationsEnabled(e.target.checked)}
                        className="mt-1 h-4 w-4"
                      />
                      <span>
                        <strong className="text-[var(--ros-ink)]">
                          {tr(
                            "Envoyer aussi une confirmation WhatsApp lors d'une réservation web/widget (opt-in DEC-071)",
                            "Also send a WhatsApp confirmation on new web/widget bookings (DEC-071 opt-in)",
                          )}
                        </strong>
                        <span className="block text-xs text-[var(--ros-text-muted)]">
                          {tr(
                            "S'ajoute à l'e-mail de confirmation lorsque le client renseigne son numéro mobile.",
                            "Sent in addition to the confirmation email when the guest provides a mobile number.",
                          )}
                        </span>
                      </span>
                    </label>

                    <div className="grid grid-cols-1 gap-4 pt-2 sm:grid-cols-2">
                      <FieldInput
                        id="wa-monthly-cap"
                        type="number"
                        min={50}
                        max={50000}
                        label={tr(
                          "Plafond mensuel maximal de messages (50 à 50 000)",
                          "Monthly message safety cap (50 to 50,000)",
                        )}
                        value={monthlyCap}
                        onChange={(e) => setMonthlyCap(e.target.value)}
                      />
                      <FieldInput
                        id="wa-display-phone"
                        label={tr(
                          "Numéro WhatsApp affiché (optionnel)",
                          "Displayed WhatsApp number (optional)",
                        )}
                        placeholder="+225 07 00 00 00 00"
                        value={displayPhone}
                        onChange={(e) => setDisplayPhone(e.target.value)}
                      />
                    </div>

                    <div>
                      <label
                        htmlFor="wa-custom-instructions"
                        className="mb-1.5 block text-xs font-semibold text-[var(--ros-ink)]"
                      >
                        {tr(
                          "Instructions personnalisées & FAQ du restaurant pour l'Agent IA (max 1 200 caractères)",
                          "Custom instructions & restaurant FAQ for the AI Agent (max 1,200 chars)",
                        )}
                      </label>
                      <textarea
                        id="wa-custom-instructions"
                        rows={4}
                        maxLength={1200}
                        value={customInstructions}
                        onChange={(e) => setCustomInstructions(e.target.value)}
                        placeholder={tr(
                          "Ex. : Terrasse vue lagune disponible sur demande, parking voiturier gratuit, options halal et végétariennes, tenue correcte exigée le soir...",
                          "E.g.: Lagoon-view terrace on request, complimentary valet parking, halal & vegetarian options, smart-casual dress code at dinner...",
                        )}
                        className="w-full rounded-xl border border-[var(--ros-border)] bg-[var(--ros-surface)] p-3 text-sm text-[var(--ros-ink)] outline-none"
                      />
                    </div>
                  </div>
                </Card>

                <Card className="space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-base font-bold text-[var(--ros-ink)]">
                      {tr(
                        "Identifiants Meta Cloud API (Optionnel si numéro plateforme actif)",
                        "Meta Cloud API Credentials (Optional when platform number is active)",
                      )}
                    </h2>
                    {settings.platformWhatsAppAvailable ? (
                      <StatusBadge variant="success">
                        {tr(
                          `Numéro plateforme DJI' actif${settings.platformWhatsAppDisplayPhone ? ` (${settings.platformWhatsAppDisplayPhone})` : ""}`,
                          `DJI' platform number active${settings.platformWhatsAppDisplayPhone ? ` (${settings.platformWhatsAppDisplayPhone})` : ""}`,
                        )}
                      </StatusBadge>
                    ) : null}
                  </div>
                  <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                    {settings.platformWhatsAppAvailable
                      ? tr(
                          `Aucune clé Meta n'est obligatoire : votre formule ${settings.currentPlanCode?.toUpperCase() ?? ""} inclut jusqu'à ${settings.platformWhatsAppPlanCap ?? 0} messages/mois via le numéro officiel DJI'. Renseignez les champs ci-dessous uniquement pour connecter votre propre numéro WhatsApp Business (illimité).`,
                          `No Meta credentials required: your ${settings.currentPlanCode?.toUpperCase() ?? ""} plan includes up to ${settings.platformWhatsAppPlanCap ?? 0} messages/month via DJI''s official number. Fill the fields below only to connect your own WhatsApp Business number (unlimited).`,
                        )
                      : settings.currentPlanCode === "starter"
                        ? tr(
                            "Formule Starter : le Bac à sable IA est inclus gratuitement ; connectez vos propres clés Meta BYOK ci-dessous ou passez en Pro (300 msg/mois) / Premium (1 500 msg/mois) pour utiliser le numéro officiel DJI' sans clé.",
                            "Starter plan: AI Sandbox is included free; connect your own Meta BYOK keys below or upgrade to Pro (300 msg/mo) / Premium (1,500 msg/mo) to use DJI''s official number with zero keys.",
                          )
                        : tr(
                            "Chaque restaurant connecte son propre numéro WhatsApp Business dans le portail Meta for Developers. Vos jetons sont chiffrés au repos et ne sont jamais ré-exposés en clair.",
                            "Each restaurant connects its own WhatsApp Business number in the Meta for Developers portal. Tokens are encrypted at rest and never exposed in plaintext.",
                          )}
                  </p>

                  <div className="flex flex-col gap-2 rounded-xl border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="min-w-0">
                      <p className="text-xs font-semibold text-[var(--ros-text-muted)] uppercase">
                        {tr(
                          "URL de Webhook Meta dédiée à votre établissement",
                          "Dedicated Meta Webhook URL for your restaurant",
                        )}
                      </p>
                      <p className="truncate font-mono text-xs text-[var(--ros-ink)]">
                        {settings.webhookUrl}
                      </p>
                    </div>
                    <ActionButton
                      type="button"
                      variant="secondary"
                      onClick={() => void copyWebhookUrl()}
                    >
                      {tr("Copier l'URL", "Copy URL")}
                    </ActionButton>
                  </div>

                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    <FieldInput
                      id="wa-phone-number-id"
                      label={
                        settings.whatsappPhoneNumberIdMasked
                          ? tr(
                              `Phone Number ID Meta (actuel : ${settings.whatsappPhoneNumberIdMasked})`,
                              `Meta Phone Number ID (current: ${settings.whatsappPhoneNumberIdMasked})`,
                            )
                          : tr("Phone Number ID Meta", "Meta Phone Number ID")
                      }
                      placeholder={tr(
                        "Laisser vide pour conserver l'actuel",
                        "Leave blank to keep current",
                      )}
                      value={phoneNumberId}
                      onChange={(e) => setPhoneNumberId(e.target.value)}
                    />

                    <FieldInput
                      id="wa-verify-token"
                      type="password"
                      label={
                        settings.hasVerifyToken
                          ? tr(
                              "Verify Token Webhook (déjà chiffré AES-256-GCM)",
                              "Webhook Verify Token (encrypted AES-256-GCM)",
                            )
                          : tr("Verify Token Webhook", "Webhook Verify Token")
                      }
                      placeholder={tr(
                        "Jeton secret de validation du webhook",
                        "Webhook challenge verify token",
                      )}
                      value={verifyToken}
                      onChange={(e) => setVerifyToken(e.target.value)}
                    />

                    <FieldInput
                      id="wa-access-token"
                      type="password"
                      label={
                        settings.hasAccessToken
                          ? tr(
                              "Access Token Permanent Meta (déjà chiffré AES-256-GCM)",
                              "Meta Permanent Access Token (encrypted AES-256-GCM)",
                            )
                          : tr("Access Token Permanent Meta", "Meta Permanent Access Token")
                      }
                      placeholder={tr(
                        "Laisser vide pour conserver le jeton chiffré",
                        "Leave blank to keep encrypted token",
                      )}
                      value={accessToken}
                      onChange={(e) => setAccessToken(e.target.value)}
                    />

                    <FieldInput
                      id="wa-app-secret"
                      type="password"
                      label={
                        settings.hasAppSecret
                          ? tr(
                              "App Secret Meta HMAC-SHA256 (déjà chiffré AES-256-GCM)",
                              "Meta App Secret HMAC-SHA256 (encrypted AES-256-GCM)",
                            )
                          : tr(
                              "App Secret Meta (signature X-Hub-Signature-256)",
                              "Meta App Secret (X-Hub-Signature-256)",
                            )
                      }
                      placeholder={tr(
                        "Laisser vide pour conserver le secret chiffré",
                        "Leave blank to keep encrypted secret",
                      )}
                      value={appSecret}
                      onChange={(e) => setAppSecret(e.target.value)}
                    />
                  </div>

                  <div className="flex justify-end pt-2">
                    <ActionButton type="submit" variant="primary" disabled={savingSettings}>
                      {savingSettings
                        ? tr("Chiffrement & sauvegarde...", "Encrypting & saving...")
                        : tr("Enregistrer la configuration", "Save configuration")}
                    </ActionButton>
                  </div>
                </Card>
              </form>
            ) : null}
          </>
        )}

        <FloatingFeedbackToast
          variant={error ? "danger" : "success"}
          message={error ?? feedback}
        />
      </div>
    </AppShellL02>
  );
}
