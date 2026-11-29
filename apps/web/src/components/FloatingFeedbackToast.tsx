"use client";

import { useEffect, useState } from "react";

export interface FloatingFeedbackToastProps {
  variant: "success" | "danger" | "pending";
  message: string | null | undefined;
  onDismiss?: (() => void) | undefined;
  autoDismissMs?: number | undefined;
}

/**
 * Notification flottante accessible toujours visible dans le viewport, y compris après défilement (P1-6).
 * - Utilise exclusivement les tokens verrouillés Obsidian & Ambre (`--ros-*`).
 * - Les erreurs (`danger`) restent affichées jusqu'à fermeture explicite ou nouvelle action ;
 *   les confirmations (`success`) peuvent être fermées immédiatement ou s'effacer après 7s.
 */
export function FloatingFeedbackToast({
  variant,
  message,
  onDismiss,
  autoDismissMs = 7000,
}: FloatingFeedbackToastProps) {
  const [dismissedText, setDismissedText] = useState<string | null>(null);

  useEffect(() => {
    setDismissedText(null);
  }, [message, variant]);

  useEffect(() => {
    if (!message || variant === "danger" || autoDismissMs <= 0) return;
    const timer = window.setTimeout(() => {
      if (onDismiss) onDismiss();
      else setDismissedText(message);
    }, autoDismissMs);
    return () => window.clearTimeout(timer);
  }, [message, variant, autoDismissMs, onDismiss]);

  useEffect(() => {
    if (!message || dismissedText === message) return;
    function onKeyDown(e: KeyboardEvent) {
      if (e.key === "Escape") {
        if (onDismiss) onDismiss();
        else setDismissedText(message ?? null);
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [message, dismissedText, onDismiss]);

  if (!message || dismissedText === message) return null;

  const toneClass =
    variant === "success"
      ? "border-[var(--ros-success-border)] bg-[var(--ros-success-bg)] text-[var(--ros-success)]"
      : variant === "pending"
        ? "border-[var(--ros-pending-border)] bg-[var(--ros-pending-bg)] text-[var(--ros-pending)]"
        : "border-[var(--ros-danger-border)] bg-[var(--ros-danger-bg)] text-[var(--ros-danger)]";

  const badgeSymbol = variant === "success" ? "✓" : variant === "pending" ? "!" : "✕";

  return (
    <div
      data-ros-floating-toast={variant}
      role={variant === "danger" ? "alert" : "status"}
      aria-live={variant === "danger" ? "assertive" : "polite"}
      aria-atomic="true"
      className={`ros-anim-banner fixed right-4 bottom-4 left-4 z-50 flex items-start justify-between gap-3 rounded-[var(--ros-radius-card)] border px-4 py-3 text-sm font-medium shadow-xl sm:left-auto sm:max-w-md ${toneClass}`}
    >
      <div className="flex min-w-0 items-start gap-2.5">
        <span
          aria-hidden="true"
          className="mt-0.5 inline-flex h-5 w-5 shrink-0 items-center justify-center rounded-full border border-current text-xs font-bold"
        >
          {badgeSymbol}
        </span>
        <p className="min-w-0 leading-snug break-words">{message}</p>
      </div>
      <button
        type="button"
        aria-label="Fermer la notification"
        onClick={() => {
          if (onDismiss) onDismiss();
          else setDismissedText(message);
        }}
        className="inline-flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-[var(--ros-radius-control)] border border-current/25 text-xs font-bold opacity-80 transition-opacity hover:opacity-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-current"
      >
        ×
      </button>
    </div>
  );
}
