"use client";

import { useI18n } from "@/lib/i18n";
import type {
  EngagementSettingsData,
  GoogleReviewDelayHoursDto,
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

export interface GoogleReviewSettingsCardProps {
  restaurantId: string;
  canEdit: boolean;
}

export function GoogleReviewSettingsCard({
  restaurantId,
  canEdit,
}: GoogleReviewSettingsCardProps) {
  const { tr } = useI18n();
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [enabled, setEnabled] = useState(false);
  const [reviewUrl, setReviewUrl] = useState("");
  const [delayHours, setDelayHours] = useState<GoogleReviewDelayHoursDto>(2);
  const [migrationReady, setMigrationReady] = useState(true);
  const [feedback, setFeedback] = useState<{
    type: "success" | "danger";
    message: string;
  } | null>(null);

  useEffect(() => {
    let active = true;
    async function load() {
      setLoading(true);
      setFeedback(null);
      try {
        const res = await fetch(
          `/api/v1/restaurants/${restaurantId}/engagement-settings`,
          { credentials: "include" },
        );
        const json = (await res.json().catch(() => ({}))) as {
          data?: EngagementSettingsData;
        };
        if (!active || !res.ok || !json.data) return;
        setEnabled(json.data.googleReviewEnabled);
        setReviewUrl(json.data.googleReviewUrl ?? "");
        setDelayHours(json.data.googleReviewDelayHours);
        setMigrationReady(json.data.migrationReady);
      } catch {
        // Ignore transient network errors on settings card
      } finally {
        if (active) setLoading(false);
      }
    }
    void load();
    return () => {
      active = false;
    };
  }, [restaurantId]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setFeedback(null);
    setSaving(true);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${restaurantId}/engagement-settings`,
        {
          method: "PUT",
          credentials: "include",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            googleReviewEnabled: enabled,
            googleReviewUrl: reviewUrl.trim() || null,
            googleReviewDelayHours: delayHours,
          }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: EngagementSettingsData;
        error?: { message?: string };
      };
      if (!res.ok) {
        setFeedback({
          type: "danger",
          message:
            json.error?.message ??
            tr(
              "Impossible d'enregistrer les réglages d'avis Google.",
              "Unable to save Google review settings.",
            ),
        });
        return;
      }
      setFeedback({
        type: "success",
        message: tr(
          "Réglages d'avis Google enregistrés. Les clients recevront automatiquement la demande d'avis après une réservation terminée.",
          "Google review settings saved. Guests will automatically receive a review request after a completed visit.",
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
                "Relance automatique d'avis Google ★",
                "Automated Google Review Request ★",
              )}
            </h3>
            {enabled ? (
              <StatusBadge variant="success">{tr("Actif", "Active")}</StatusBadge>
            ) : (
              <NeutralBadge>{tr("Désactivé", "Disabled")}</NeutralBadge>
            )}
          </div>
          <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
            {tr(
              "Envoie un e-mail chaleureux avec votre bouton d'avis Google dès qu'une réservation est marquée comme « Terminée ».",
              "Sends a warm thank-you email with your Google review button once a reservation is marked 'Completed'.",
            )}
          </p>
        </div>
      </div>

      {!migrationReady ? (
        <div className="mt-3">
          <AlertBanner variant="pending">
            {tr(
              "Appliquez la migration SQL 0019 sur PostgreSQL pour activer l'enregistrement de votre lien Google.",
              "Apply SQL migration 0019 on PostgreSQL to enable saving your Google review link.",
            )}
          </AlertBanner>
        </div>
      ) : null}

      {feedback ? (
        <div className="mt-3">
          <AlertBanner variant={feedback.type}>{feedback.message}</AlertBanner>
        </div>
      ) : null}

      <form onSubmit={(e) => void handleSubmit(e)} className="mt-4 space-y-3">
        <label className="flex cursor-pointer items-center gap-2.5 text-xs font-semibold text-[var(--ros-ink)]">
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => setEnabled(e.target.checked)}
            disabled={!canEdit || loading || saving}
          />
          <span>
            {tr(
              "Activer la demande automatique d'avis Google après chaque repas honoré",
              "Enable automatic Google review request after each completed visit",
            )}
          </span>
        </label>

        <div className="grid gap-3 sm:grid-cols-2">
          <FieldInput
            id="google-review-url"
            label={tr("Lien d'avis Google (HTTPS)", "Google Review Link (HTTPS)")}
            type="url"
            value={reviewUrl}
            onChange={(e) => setReviewUrl(e.target.value)}
            disabled={!canEdit || loading || saving}
            placeholder="https://g.page/r/votre-restaurant/review"
          />
          <FieldSelect
            id="google-review-delay"
            label={tr("Délai d'envoi après la visite", "Delay after visit")}
            value={String(delayHours)}
            onChange={(e) =>
              setDelayHours(Number(e.target.value) as GoogleReviewDelayHoursDto)
            }
            disabled={!canEdit || loading || saving}
          >
            <option value="0">
              {tr("Immédiatement à la clôture", "Immediately upon completion")}
            </option>
            <option value="1">{tr("1 heure après", "1 hour later")}</option>
            <option value="2">
              {tr("2 heures après (recommandé)", "2 hours later (recommended)")}
            </option>
            <option value="4">{tr("4 heures après", "4 hours later")}</option>
            <option value="24">{tr("Le lendemain (24h)", "Next day (24h)")}</option>
          </FieldSelect>
        </div>

        {canEdit ? (
          <div>
            <ActionButton
              type="submit"
              variant="secondary"
              disabled={loading || saving || !migrationReady}
            >
              {saving
                ? tr("Enregistrement...", "Saving...")
                : tr("Enregistrer la relance d'avis", "Save review settings")}
            </ActionButton>
          </div>
        ) : null}
      </form>
    </div>
  );
}
