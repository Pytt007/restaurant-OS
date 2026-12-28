"use client";

import { useI18n } from "@/lib/i18n";
import type {
  DepositModeDto,
  DepositRefundCutoffHoursDto,
  DepositSettingsData,
} from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  FieldInput,
  FieldSelect,
  NeutralBadge,
  StatusBadge,
} from "@ros/ui";
import { useEffect, useState, type FormEvent } from "react";

export interface DepositSettingsCardProps {
  restaurantId: string;
  canEditPolicy: boolean;
  isPrimaryOwner: boolean;
}

export function DepositSettingsCard({
  restaurantId,
  canEditPolicy,
  isPrimaryOwner,
}: DepositSettingsCardProps) {
  const { tr } = useI18n();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [minPartySize, setMinPartySize] = useState("6");
  const [mode, setMode] = useState<DepositModeDto>("per_guest");
  const [amountXof, setAmountXof] = useState("5000");
  const [cutoffHours, setCutoffHours] = useState<DepositRefundCutoffHoursDto>(24);

  const [storeId, setStoreId] = useState("");
  const [apiKeyId, setApiKeyId] = useState("");
  const [apiKey, setApiKey] = useState("");
  const [webhookSecret, setWebhookSecret] = useState("");

  const [storeIdMasked, setStoreIdMasked] = useState<string | null>(null);
  const [apiKeyIdMasked, setApiKeyIdMasked] = useState<string | null>(null);
  const [hasApiKey, setHasApiKey] = useState(false);
  const [hasWebhookSecret, setHasWebhookSecret] = useState(false);
  const [webhookUrl, setWebhookUrl] = useState("");
  const [simulatorMode, setSimulatorMode] = useState(false);
  const [migrationReady, setMigrationReady] = useState(true);
  const [copiedWebhook, setCopiedWebhook] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: "success" | "danger";
    message: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      try {
        const res = await fetch(
          `/api/v1/restaurants/${restaurantId}/deposit-settings`,
          { credentials: "include" },
        );
        const json = (await res.json().catch(() => ({}))) as {
          data?: DepositSettingsData;
        };
        if (!active || !res.ok || !json.data) return;
        const d = json.data;
        setEnabled(d.depositEnabled);
        setMinPartySize(String(d.depositMinPartySize));
        setMode(d.depositMode);
        setAmountXof(String(d.depositAmountXof));
        setCutoffHours(d.depositRefundCutoffHours);
        setStoreIdMasked(d.jekoStoreIdMasked);
        setApiKeyIdMasked(d.jekoApiKeyIdMasked);
        setHasApiKey(d.hasJekoApiKey);
        setHasWebhookSecret(d.hasJekoWebhookSecret);
        setWebhookUrl(d.webhookUrl);
        setSimulatorMode(d.simulatorMode);
        setMigrationReady(d.migrationReady);
      } catch {
        // Ignore transient network errors
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [restaurantId]);

  async function handleCopyWebhook() {
    if (!webhookUrl || typeof navigator === "undefined") return;
    try {
      await navigator.clipboard.writeText(webhookUrl);
      setCopiedWebhook(true);
      setTimeout(() => setCopiedWebhook(false), 2500);
    } catch {
      // Ignore clipboard failure
    }
  }

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setSaving(true);
    try {
      const payload: Record<string, unknown> = {
        depositEnabled: enabled,
        depositMinPartySize: Number(minPartySize) || 6,
        depositMode: mode,
        depositAmountXof: Number(amountXof) || 5000,
        depositRefundCutoffHours: cutoffHours,
      };
      if (isPrimaryOwner) {
        if (storeId.trim()) payload.jekoStoreId = storeId.trim();
        if (apiKeyId.trim()) payload.jekoApiKeyId = apiKeyId.trim();
        if (apiKey.trim()) payload.jekoApiKey = apiKey.trim();
        if (webhookSecret.trim()) payload.jekoWebhookSecret = webhookSecret.trim();
      }

      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/deposit-settings`,
        {
          method: "PUT",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(payload),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: DepositSettingsData;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        setFeedback({
          type: "danger",
          message:
            json.error?.message ??
            tr(
              "Impossible d'enregistrer les réglages d'acompte.",
              "Unable to save deposit settings.",
            ),
        });
        return;
      }

      const d = json.data;
      setStoreId("");
      setApiKeyId("");
      setApiKey("");
      setWebhookSecret("");
      setStoreIdMasked(d.jekoStoreIdMasked);
      setApiKeyIdMasked(d.jekoApiKeyIdMasked);
      setHasApiKey(d.hasJekoApiKey);
      setHasWebhookSecret(d.hasJekoWebhookSecret);
      setFeedback({
        type: "success",
        message: tr(
          "Politique d'acompte anti no-show enregistrée (encaissement direct sur votre compte Jèko).",
          "Anti no-show deposit policy saved (direct settlement to your Jèko account).",
        ),
      });
    } catch {
      setFeedback({
        type: "danger",
        message: tr("Erreur réseau lors de la sauvegarde.", "Network error while saving."),
      });
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="mt-4 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[var(--ros-ink)]">
              {tr(
                "Acompte anti no-show Mobile Money (Jèko)",
                "Anti No-Show Mobile Money Deposit (Jèko)",
              )}
            </h3>
            {enabled ? (
              <StatusBadge variant="success">{tr("Actif", "Active")}</StatusBadge>
            ) : (
              <NeutralBadge>{tr("Désactivé", "Disabled")}</NeutralBadge>
            )}
            {simulatorMode ? (
              <NeutralBadge>{tr("Simulateur local actif", "Local simulator")}</NeutralBadge>
            ) : null}
          </div>
          <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
            {tr(
              "Protégez vos grandes tables et soirées spéciales par un acompte Wave, Orange Money, MTN, Moov ou Djamo encaissé directement sur votre compte marchand Jèko (0 % de commission DJI'DÈDI).",
              "Protect large tables and special evenings with a Wave, Orange Money, MTN, Moov, or Djamo deposit paid directly into your own Jèko merchant account (0% DJI'DÈDI fee).",
            )}
          </p>
        </div>
      </div>

      {!migrationReady ? (
        <div className="mt-3">
          <AlertBanner variant="pending">
            {tr(
              "Appliquez la migration SQL 0020 sur PostgreSQL pour activer l'enregistrement de la politique d'acompte.",
              "Apply SQL migration 0020 on PostgreSQL to enable saving your deposit policy.",
            )}
          </AlertBanner>
        </div>
      ) : null}

      {feedback ? (
        <div className="mt-3">
          <AlertBanner variant={feedback.type}>{feedback.message}</AlertBanner>
        </div>
      ) : null}

      <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-4">
        <label className="flex cursor-pointer items-center gap-2.5 text-xs font-semibold text-[var(--ros-ink)]">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            disabled={!canEditPolicy || loading || saving}
          />
          <span>
            {tr(
              "Exiger un acompte Mobile Money pour confirmer la réservation au-delà du seuil ci-dessous",
              "Require a Mobile Money deposit to confirm reservations at or above the party size threshold",
            )}
          </span>
        </label>

        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <FieldSelect
            id="dep-min-party"
            label={tr("À partir de", "Starting from")}
            value={minPartySize}
            onChange={(e) => setMinPartySize(e.target.value)}
            disabled={!canEditPolicy || loading || saving}
          >
            {[1, 2, 4, 5, 6, 8, 10, 12].map((n) => (
              <option key={n} value={n}>
                {n} {tr(n > 1 ? "couverts" : "couvert", n > 1 ? "guests" : "guest")}
              </option>
            ))}
          </FieldSelect>

          <FieldSelect
            id="dep-mode"
            label={tr("Mode de calcul", "Calculation mode")}
            value={mode}
            onChange={(e) => setMode(e.target.value as DepositModeDto)}
            disabled={!canEditPolicy || loading || saving}
          >
            <option value="per_guest">
              {tr("Par personne (FCFA / couvert)", "Per guest (FCFA / guest)")}
            </option>
            <option value="flat">
              {tr("Forfait fixe par table", "Flat fee per table")}
            </option>
          </FieldSelect>

          <FieldInput
            id="dep-amount-xof"
            label={tr("Montant (FCFA)", "Amount (FCFA)")}
            type="number"
            min={500}
            max={500000}
            step={500}
            value={amountXof}
            onChange={(e) => setAmountXof(e.target.value)}
            disabled={!canEditPolicy || loading || saving}
          />

          <FieldSelect
            id="dep-cutoff"
            label={tr("Annulation remboursable", "Refundable cutoff")}
            value={String(cutoffHours)}
            onChange={(e) =>
              setCutoffHours(Number(e.target.value) as DepositRefundCutoffHoursDto)
            }
            disabled={!canEditPolicy || loading || saving}
          >
            <option value="0">{tr("Jusqu'au début du service", "Until service start")}</option>
            <option value="2">{tr("Jusqu'à 2h avant", "Up to 2h before")}</option>
            <option value="6">{tr("Jusqu'à 6h avant", "Up to 6h before")}</option>
            <option value="24">{tr("Jusqu'à 24h avant", "Up to 24h before")}</option>
            <option value="48">{tr("Jusqu'à 48h avant", "Up to 48h before")}</option>
          </FieldSelect>
        </div>

        {/* Configuration du compte marchand Jèko du restaurant (chiffrée AES-256-GCM) */}
        <div className="rounded-[10px] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs font-bold text-[var(--ros-ink)]">
              {tr(
                "Compte marchand Jèko du restaurant (chiffré AES-256-GCM)",
                "Restaurant Jèko Merchant Credentials (AES-256-GCM encrypted)",
              )}
            </p>
            <div className="flex flex-wrap gap-1.5">
              {hasApiKey && hasWebhookSecret ? (
                <StatusBadge variant="success">
                  {tr("Clés Jèko configurées", "Jèko keys configured")}
                </StatusBadge>
              ) : (
                <NeutralBadge>
                  {tr("Clés non renseignées", "Keys not set")}
                </NeutralBadge>
              )}
            </div>
          </div>

          {webhookUrl ? (
            <div className="mt-2.5 flex flex-wrap items-center justify-between gap-2 rounded-[8px] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-3 py-2 text-xs">
              <span className="truncate font-mono text-[11px] text-[var(--ros-text-muted)]">
                Webhook Jèko : {webhookUrl}
              </span>
              <button
                type="button"
                onClick={() => void handleCopyWebhook()}
                className="cursor-pointer font-semibold text-[var(--ros-brand-primary)] hover:underline"
              >
                {copiedWebhook ? tr("Copié ✓", "Copied ✓") : tr("Copier l'URL", "Copy URL")}
              </button>
            </div>
          ) : null}

          {isPrimaryOwner ? (
            <div className="mt-3 grid gap-3 sm:grid-cols-2">
              <FieldInput
                id="dep-jeko-store"
                label={
                  storeIdMasked
                    ? `Jèko Store ID (${tr("actuel", "current")}: ${storeIdMasked})`
                    : "Jèko Store ID"
                }
                value={storeId}
                onChange={(e) => setStoreId(e.target.value)}
                placeholder={tr("Laisser vide pour conserver", "Leave blank to keep current")}
                disabled={loading || saving}
              />
              <FieldInput
                id="dep-jeko-key-id"
                label={
                  apiKeyIdMasked
                    ? `Jèko API Key ID (${tr("actuel", "current")}: ${apiKeyIdMasked})`
                    : "Jèko API Key ID"
                }
                value={apiKeyId}
                onChange={(e) => setApiKeyId(e.target.value)}
                placeholder={tr("Laisser vide pour conserver", "Leave blank to keep current")}
                disabled={loading || saving}
              />
              <FieldInput
                id="dep-jeko-api-key"
                label={
                  hasApiKey
                    ? `Jèko API Key (${tr("chiffrée ✓", "encrypted ✓")})`
                    : "Jèko API Key"
                }
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={tr("Saisir pour définir / remplacer", "Enter to set / replace")}
                disabled={loading || saving}
              />
              <FieldInput
                id="dep-jeko-wh-secret"
                label={
                  hasWebhookSecret
                    ? `Jèko Webhook Secret (${tr("chiffré ✓", "encrypted ✓")})`
                    : "Jèko Webhook Secret"
                }
                type="password"
                value={webhookSecret}
                onChange={(e) => setWebhookSecret(e.target.value)}
                placeholder={tr("Saisir pour définir / remplacer", "Enter to set / replace")}
                disabled={loading || saving}
              />
            </div>
          ) : (
            <p className="mt-2 text-xs text-[var(--ros-text-muted)]">
              {tr(
                "Seul le propriétaire principal peut saisir ou modifier les clés secrètes Jèko.",
                "Only the primary owner can set or update secret Jèko merchant keys.",
              )}
            </p>
          )}
        </div>

        {canEditPolicy ? (
          <div>
            <ActionButton
              type="submit"
              variant="secondary"
              disabled={loading || saving || !migrationReady}
            >
              {saving
                ? tr("Enregistrement...", "Saving...")
                : tr("Enregistrer la politique d'acompte", "Save deposit policy")}
            </ActionButton>
          </div>
        ) : null}
      </form>
    </div>
  );
}
