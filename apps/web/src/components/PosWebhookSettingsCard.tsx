"use client";

import { useI18n } from "@/lib/i18n";
import { ActionButton, AlertBanner, Card, FieldInput, NeutralBadge, StatusBadge } from "@ros/ui";
import { useCallback, useEffect, useState, type FormEvent } from "react";

interface PosOverviewData {
  migrationReady: boolean;
  webhookUrl: string;
  posProviderLabel: string | null;
  hasWebhookSecret: boolean;
  recentBills: Array<{
    id: string;
    amountXof: number;
    paymentChannel: string;
    source: string;
    tableLabel: string | null;
    externalTicketRef: string | null;
    guestName: string | null;
    closedAt: string;
  }>;
}

export function PosWebhookSettingsCard({
  restaurantId,
}: {
  restaurantId: string;
}) {
  const { tr } = useI18n();
  const [data, setData] = useState<PosOverviewData | null>(null);
  const [providerLabel, setProviderLabel] = useState("");
  const [generatedSecret, setGeneratedSecret] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/pos-bills`, {
        cache: "no-store",
      });
      const json = (await res.json().catch(() => ({}))) as { data?: PosOverviewData };
      if (res.ok && json.data) {
        setData(json.data);
        setProviderLabel(json.data.posProviderLabel ?? "");
      }
    } catch {
      // Non bloquant
    }
  }, [restaurantId]);

  useEffect(() => {
    void load();
  }, [load]);

  if (!data) return null;

  async function handleSaveOrGenerate(e: FormEvent, generateNew: boolean) {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/pos-bills`, {
        method: "PUT",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          posProviderLabel: providerLabel.trim() || null,
          ...(generateNew ? { posWebhookSecret: "__GENERATE__" } : {}),
        }),
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: { generatedPlainSecret: string | null };
        error?: { message?: string };
      };
      if (!res.ok) {
        throw new Error(json.error?.message ?? "Mise à jour POS impossible.");
      }
      if (json.data?.generatedPlainSecret) {
        setGeneratedSecret(json.data.generatedPlainSecret);
      }
      await load();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Erreur.");
    } finally {
      setBusy(false);
    }
  }

  async function copyWebhookUrl() {
    if (!data?.webhookUrl) return;
    try {
      await navigator.clipboard.writeText(data.webhookUrl);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      // Ignore
    }
  }

  return (
    <Card className="mt-6 p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <p className="text-xs font-semibold tracking-wider text-[var(--ros-brand-primary)] uppercase">
            {tr("Vague 5 · Connecteur Caisse (POS) & Ticket Moyen", "Wave 5 · POS Connector & Average Ticket")}
          </p>
          <h3 className="mt-0.5 text-base font-bold text-[var(--ros-ink)]">
            {tr(
              "Synchronisation des additions (Lightspeed, Oracle Simphony, Caisse locale)",
              "POS Bill Sync (Lightspeed, Oracle Simphony, Local POS)",
            )}
          </h3>
        </div>
        {data.hasWebhookSecret ? (
          <StatusBadge variant="success">
            {tr("Webhook POS actif (HMAC)", "POS Webhook active (HMAC)")}
          </StatusBadge>
        ) : (
          <NeutralBadge>
            {tr("Saisie salle active", "Floor bill entry active")}
          </NeutralBadge>
        )}
      </div>

      {error ? (
        <div className="mt-3">
          <AlertBanner variant="danger">{error}</AlertBanner>
        </div>
      ) : null}

      <div className="mt-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="text-xs font-semibold text-[var(--ros-text-muted)]">
            Endpoint Webhook POS (`X-Pos-Signature` HMAC-SHA256) :
          </span>
          <ActionButton
            variant="secondary"
            className="min-h-[28px] px-2.5 py-1 text-xs"
            onClick={() => void copyWebhookUrl()}
          >
            {copied ? tr("Copié ✓", "Copied ✓") : tr("Copier l'URL", "Copy URL")}
          </ActionButton>
        </div>
        <code className="mt-1 block break-all font-mono text-xs text-[var(--ros-ink)]">
          {data.webhookUrl}
        </code>
      </div>

      {generatedSecret ? (
        <div className="mt-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-brand-primary)] bg-[var(--ros-surface)] p-3">
          <p className="text-xs font-bold text-[var(--ros-brand-primary)]">
            {tr(
              "Clé secrète HMAC générée (copiez-la maintenant — chiffrée AES-256-GCM en base) :",
              "Generated HMAC secret (copy it now — encrypted with AES-256-GCM in DB):",
            )}
          </p>
          <code className="mt-1 block break-all font-mono text-xs font-bold text-[var(--ros-ink)]">
            {generatedSecret}
          </code>
        </div>
      ) : null}

      <form
        onSubmit={(e) => void handleSaveOrGenerate(e, false)}
        className="mt-4 flex flex-wrap items-end gap-3"
      >
        <div className="min-w-[220px] flex-1">
          <FieldInput
            id="pos-provider-label"
            label={tr("Logiciel de caisse connecté", "Connected POS software")}
            placeholder="Ex. Lightspeed, Simphony, Addition…"
            value={providerLabel}
            onChange={(e) => setProviderLabel(e.target.value)}
          />
        </div>
        <ActionButton type="submit" variant="secondary" disabled={busy || !data.migrationReady}>
          {tr("Enregistrer", "Save")}
        </ActionButton>
        <ActionButton
          type="button"
          variant="primary"
          disabled={busy || !data.migrationReady}
          onClick={(e) => void handleSaveOrGenerate(e, true)}
        >
          {tr("Générer clé HMAC Webhook POS", "Generate POS Webhook HMAC key")}
        </ActionButton>
      </form>
    </Card>
  );
}
