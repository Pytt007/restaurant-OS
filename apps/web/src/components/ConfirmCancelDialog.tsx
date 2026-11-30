"use client";

import { ActionButton, FieldInput } from "@ros/ui";
import { useEffect, useRef, useState, type FormEvent } from "react";

export interface ConfirmCancelDialogProps {
  open: boolean;
  title?: string | undefined;
  reservationReference: string;
  customerName: string;
  slotLabel?: string | undefined;
  initialReason?: string | undefined;
  busy?: boolean | undefined;
  onCancel: () => void;
  onConfirm: (reason: string | undefined) => Promise<void> | void;
}

/**
 * Boîte de dialogue modale accessible imposant une confirmation explicite avant toute annulation manuelle (P2-1).
 * - `role="alertdialog"`, `aria-modal="true"`, fermeture par Escape, focus initial sur l'action sûre.
 * - Zéro couleur codée en dur : 100 % tokens Obsidian & Ambre `--ros-*`.
 */
export function ConfirmCancelDialog({
  open,
  title = "Confirmer l'annulation de la réservation",
  reservationReference,
  customerName,
  slotLabel,
  initialReason = "",
  busy = false,
  onCancel,
  onConfirm,
}: ConfirmCancelDialogProps) {
  const [reason, setReason] = useState(initialReason);
  const keepButtonRef = useRef<HTMLButtonElement | null>(null);

  useEffect(() => {
    if (open) {
      setReason(initialReason);
      // Focus sur le bouton non destructif par défaut
      window.setTimeout(() => keepButtonRef.current?.focus(), 0);
    }
  }, [open, initialReason, reservationReference]);

  useEffect(() => {
    if (!open) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape" && !busy) {
        e.preventDefault();
        onCancel();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open, busy, onCancel]);

  if (!open) return null;

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    await onConfirm(reason.trim() || undefined);
  }

  return (
    <div
      className="ros-anim-backdrop fixed inset-0 z-50 flex items-center justify-center bg-[var(--ros-shell-bg)]/70 p-4 backdrop-blur-[2px]"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget && !busy) {
          onCancel();
        }
      }}
    >
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="ros-confirm-cancel-title"
        aria-describedby="ros-confirm-cancel-desc"
        data-ros-confirm-cancel-dialog="true"
        className="ros-anim-modal w-full max-w-md rounded-[var(--ros-radius-card)] border border-[var(--ros-border)] bg-[var(--ros-surface)] p-5 shadow-2xl"
      >
        <div className="flex items-start justify-between gap-3">
          <div>
            <p className="text-xs font-semibold tracking-wider text-[var(--ros-danger)] uppercase">
              Action irréversible
            </p>
            <h2
              id="ros-confirm-cancel-title"
              className="mt-1 text-lg font-semibold text-[var(--ros-ink)]"
            >
              {title}
            </h2>
          </div>
        </div>

        <p
          id="ros-confirm-cancel-desc"
          className="mt-2 text-sm leading-relaxed text-[var(--ros-text-muted)]"
        >
          Vous êtes sur le point d&apos;annuler la réservation{" "}
          <strong className="font-mono text-[var(--ros-ink)]">{reservationReference}</strong> de{" "}
          <strong className="text-[var(--ros-ink)]">{customerName}</strong>
          {slotLabel ? ` (${slotLabel})` : ""}. Les tables attribuées seront immédiatement libérées
          et les rappels futurs seront annulés.
        </p>

        <form onSubmit={handleSubmit} className="mt-4 flex flex-col gap-4">
          <FieldInput
            id="ros-confirm-cancel-reason"
            label="Motif d'annulation (facultatif)"
            maxLength={250}
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder="Ex. demande client, empêchement..."
          />

          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:justify-end">
            <button
              ref={keepButtonRef}
              type="button"
              disabled={busy}
              onClick={onCancel}
              className="inline-flex min-h-[40px] cursor-pointer items-center justify-center rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-4 py-2 text-sm font-medium text-[var(--ros-ink)] transition-colors hover:bg-[var(--ros-bg)] disabled:opacity-50"
            >
              Conserver la réservation
            </button>
            <ActionButton type="submit" variant="danger" disabled={busy}>
              {busy ? "Annulation..." : "Confirmer l'annulation"}
            </ActionButton>
          </div>
        </form>
      </div>
    </div>
  );
}
