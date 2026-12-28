"use client";

import { usePreferences } from "@/components/PreferencesProvider";
import { RestaurantAvatar } from "@/components/RestaurantAvatar";
import { ActionButton, AlertBanner } from "@ros/ui";
import { useRef, useState, type ChangeEvent } from "react";

const MAX_BYTES = 512 * 1024;
const ALLOWED_MIME = new Set(["image/png", "image/jpeg", "image/webp"]);

export interface RestaurantLogoUploaderProps {
  restaurantId: string;
  restaurantName: string;
  logoUrl?: string | null | undefined;
  canEdit: boolean;
  onChanged: () => Promise<void> | void;
}

/**
 * Bloc de gestion du logo personnalisé du restaurant (toutes formules : Starter, Pro, Premium).
 * Utilisé dans Profil & sécurité (`/app`) : aperçu immédiat, téléversement PNG/JPEG/WebP <= 512 Ko,
 * et suppression (retour au monogramme).
 */
export function RestaurantLogoUploader({
  restaurantId,
  restaurantName,
  logoUrl,
  canEdit,
  onChanged,
}: RestaurantLogoUploaderProps) {
  const { locale } = usePreferences();
  const isEn = locale === "en";
  const inputRef = useRef<HTMLInputElement | null>(null);

  const [previewUrl, setPreviewUrl] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "danger"; message: string } | null>(
    null,
  );

  const displayedLogo = previewUrl ?? logoUrl ?? null;

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>) {
    const file = event.target.files?.[0];
    event.target.value = "";
    if (!file) return;

    setFeedback(null);
    if (!ALLOWED_MIME.has(file.type)) {
      setFeedback({
        type: "danger",
        message: isEn
          ? "Unsupported file format. Please upload a PNG, JPEG or WebP image."
          : "Format non pris en charge. Veuillez choisir une image PNG, JPEG ou WebP.",
      });
      return;
    }
    if (file.size > MAX_BYTES) {
      setFeedback({
        type: "danger",
        message: isEn
          ? "Logo exceeds maximum size (512 KB)."
          : "Le logo dépasse la taille maximale autorisée (512 Ko).",
      });
      return;
    }

    setBusy(true);
    try {
      const formData = new FormData();
      formData.append("file", file);

      const res = await fetch(`/api/v1/restaurants/${restaurantId}/logo`, {
        method: "PUT",
        body: formData,
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: { logoUrl?: string | null; staffLogoUrl?: string | null };
        error?: { message?: string };
      };
      if (!res.ok) {
        setFeedback({
          type: "danger",
          message:
            json.error?.message ??
            (isEn ? "Unable to upload logo." : "Impossible de téléverser le logo."),
        });
        return;
      }

      setPreviewUrl(json.data?.staffLogoUrl ?? json.data?.logoUrl ?? null);
      setFeedback({
        type: "success",
        message: isEn
          ? "Logo saved. It now appears on your booking page, receipts, emails and app."
          : "Logo enregistré. Il s'affiche désormais sur votre page de réservation, vos reçus, vos e-mails et l'application.",
      });
      await onChanged();
    } catch {
      setFeedback({
        type: "danger",
        message: isEn ? "Network error while uploading logo." : "Erreur réseau lors du téléversement.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleRemove() {
    setBusy(true);
    setFeedback(null);
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/logo`, {
        method: "DELETE",
      });
      const json = (await res.json().catch(() => ({}))) as { error?: { message?: string } };
      if (!res.ok) {
        setFeedback({
          type: "danger",
          message:
            json.error?.message ??
            (isEn ? "Unable to delete logo." : "Impossible de supprimer le logo."),
        });
        return;
      }
      setPreviewUrl(null);
      setFeedback({
        type: "success",
        message: isEn ? "Logo removed." : "Logo supprimé (retour au monogramme).",
      });
      await onChanged();
    } catch {
      setFeedback({
        type: "danger",
        message: isEn ? "Network error while deleting logo." : "Erreur réseau lors de la suppression.",
      });
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="flex flex-col gap-3 border-t border-[var(--ros-border)] pt-4">
      <div className="flex items-start gap-3.5">
        <RestaurantAvatar name={restaurantName} logoUrl={displayedLogo} size="xl" />
        <div className="min-w-0 flex-1">
          <p className="text-sm font-semibold text-[var(--ros-ink)]">
            {isEn ? "Restaurant logo" : "Logo de l'établissement"}
          </p>
          <p className="mt-0.5 text-xs leading-relaxed text-[var(--ros-text-muted)]">
            {isEn
              ? "Shown on your public booking page, widget, printable receipts, client emails and staff app. PNG, JPEG or WebP (max 512 KB)."
              : "Affiché sur votre page de réservation, widget, reçus imprimables, e-mails clients et application équipe. PNG, JPEG ou WebP (max 512 Ko)."}
          </p>
          {canEdit ? (
            <div className="mt-2.5 flex flex-wrap items-center gap-2">
              <input
                ref={inputRef}
                id="restaurant-logo-file-input"
                type="file"
                accept="image/png,image/jpeg,image/webp"
                className="sr-only"
                onChange={handleFileChange}
                disabled={busy}
              />
              <ActionButton
                variant="secondary"
                disabled={busy}
                onClick={() => inputRef.current?.click()}
              >
                {busy
                  ? isEn
                    ? "Uploading..."
                    : "Téléversement..."
                  : displayedLogo
                    ? isEn
                      ? "Change logo"
                      : "Changer le logo"
                    : isEn
                      ? "Upload logo"
                      : "Téléverser un logo"}
              </ActionButton>
              {displayedLogo ? (
                <ActionButton variant="danger" disabled={busy} onClick={() => void handleRemove()}>
                  {isEn ? "Remove" : "Supprimer"}
                </ActionButton>
              ) : null}
            </div>
          ) : (
            <p className="mt-2 text-xs text-[var(--ros-text-muted)]">
              {isEn
                ? "Manager or owner permissions required to update the logo."
                : "Droits propriétaire ou manager requis pour modifier le logo."}
            </p>
          )}
        </div>
      </div>

      {feedback ? <AlertBanner variant={feedback.type}>{feedback.message}</AlertBanner> : null}
    </div>
  );
}
