"use client";

import { useI18n } from "@/lib/i18n";
import { PHONE_FIELD_HINT_FR, validatePhoneInputFr } from "@/lib/phone-validation";
import {
  ActionButton,
  AlertBanner,
  FieldInput,
  NeutralBadge,
  StatusBadge,
} from "@ros/ui";
import { useEffect, useState, type FormEvent } from "react";

export interface PublicWaitlistCardProps {
  restaurantSlug: string;
  restaurantName: string;
  date: string;
  partySize: number;
  preferredServiceName: string | null;
  source: "public" | "widget";
  autoOpen: boolean;
  openRequested?: boolean;
}

export function PublicWaitlistCard({
  restaurantSlug,
  restaurantName,
  date,
  partySize,
  preferredServiceName,
  source,
  autoOpen,
  openRequested = false,
}: PublicWaitlistCardProps) {
  const { tr, isEn } = useI18n();
  const [open, setOpen] = useState(autoOpen);
  const [name, setName] = useState("");
  const [phone, setPhone] = useState("");
  const [phoneError, setPhoneError] = useState<string | null>(null);
  const [phoneSuggestion, setPhoneSuggestion] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [preferredTime, setPreferredTime] = useState("");
  const [notes, setNotes] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [confirmedRef, setConfirmedRef] = useState<string | null>(null);

  useEffect(() => {
    if (autoOpen || openRequested) {
      setOpen(true);
    }
  }, [autoOpen, openRequested]);

  async function handleSubmit(e: FormEvent) {
    e.preventDefault();
    setError(null);
    setPhoneError(null);
    setPhoneSuggestion(null);

    let normalizedPhone: string | null = null;
    if (phone.trim()) {
      const check = validatePhoneInputFr(phone);
      if (!check.valid) {
        setPhoneError(check.message);
        setPhoneSuggestion(check.suggestion ?? null);
        return;
      }
      normalizedPhone = check.normalized;
    }

    if (!normalizedPhone && !email.trim()) {
      setError(
        tr(
          "Indiquez au moins un numéro de téléphone ou un e-mail afin d'être prévenu(e).",
          "Please provide at least a phone number or an email address so we can notify you.",
        ),
      );
      return;
    }

    setSubmitting(true);
    try {
      const res = await fetch(
        `/api/v1/public/restaurants/${encodeURIComponent(restaurantSlug)}/waitlist`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            date,
            partySize,
            preferredServiceName:
              preferredServiceName && preferredServiceName !== "all"
                ? preferredServiceName
                : null,
            preferredTimeLabel: preferredTime.trim() || null,
            name: name.trim(),
            phone: normalizedPhone,
            email: email.trim() || null,
            notes: notes.trim() || null,
            source,
          }),
        },
      );
      const json = (await res.json().catch(() => ({}))) as {
        data?: { waitlistReference?: string };
        error?: { message?: string };
      };
      if (!res.ok) {
        setError(
          json.error?.message ??
            tr(
              "Impossible d'enregistrer votre demande sur liste d'attente.",
              "Unable to register your waitlist request.",
            ),
        );
        return;
      }
      setConfirmedRef(json.data?.waitlistReference ?? "WL-OK");
    } catch {
      setError(
        tr(
          "Erreur réseau lors de l'inscription sur la liste d'attente.",
          "Network error while joining the waitlist.",
        ),
      );
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      id="ros-public-waitlist"
      className="mt-5 rounded-[var(--ros-radius-control)] border border-[var(--ros-brand-accent)]/40 bg-[var(--ros-brand-cream)] p-4"
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-bold text-[var(--ros-ink)]">
              {tr("Liste d'attente prioritaire", "Priority waitlist")}
            </h3>
            {autoOpen ? (
              <StatusBadge variant="pending">
                {tr("Service complet", "Service full")}
              </StatusBadge>
            ) : (
              <NeutralBadge>{tr("Alerte table libre", "Table alert")}</NeutralBadge>
            )}
          </div>
          <p className="mt-0.5 text-xs text-[var(--ros-text-muted)]">
            {tr(
              "Votre horaire idéal est complet ? Laissez vos coordonnées pour être alerté(e) en priorité dès qu'une table se libère.",
              "Is your preferred time full? Leave your contact details to be notified first if a table opens up.",
            )}
          </p>
        </div>

        {!confirmedRef ? (
          <ActionButton
            type="button"
            variant={autoOpen && !open ? "primary" : "secondary"}
            onClick={() => setOpen((prev) => !prev)}
          >
            {open
              ? tr("Masquer", "Hide")
              : tr("Rejoindre la liste d'attente", "Join waitlist")}
          </ActionButton>
        ) : null}
      </div>

      {confirmedRef ? (
        <div className="mt-3 space-y-2 rounded-[10px] border border-[var(--ros-success-border)] bg-[var(--ros-surface)] p-3.5">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm font-bold text-[var(--ros-ink)]">
              {tr(
                `Inscription confirmée chez ${restaurantName}`,
                `Waitlist confirmed at ${restaurantName}`,
              )}
            </p>
            <span className="rounded-[6px] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-2.5 py-1 font-mono text-xs font-bold text-[var(--ros-ink)]">
              {confirmedRef}
            </span>
          </div>
          <p className="text-xs text-[var(--ros-text-muted)]">
            {tr(
              "Nous vous préviendrons dès qu'une table correspondant à votre demande se libère.",
              "We will notify you immediately if a table matching your party size opens up.",
            )}
          </p>
        </div>
      ) : open ? (
        <form onSubmit={(e) => void handleSubmit(e)} className="mt-3.5 space-y-3">
          {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}

          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <FieldInput
              id="wl-name"
              label={tr("Votre nom *", "Full name *")}
              value={name}
              onChange={(e) => setName(e.target.value)}
              placeholder={tr("Ex. Awa Koné", "e.g. Awa Koné")}
              required
            />
            <FieldInput
              id="wl-pref-time"
              label={tr("Créneau souhaité", "Preferred time")}
              value={preferredTime}
              onChange={(e) => setPreferredTime(e.target.value)}
              placeholder={tr("Ex. Vers 20h00", "e.g. Around 20:00")}
            />
            <div className="flex flex-col gap-1">
              <FieldInput
                id="wl-phone"
                label={tr("Téléphone (international)", "Phone (international)")}
                type="tel"
                value={phone}
                onChange={(e) => {
                  setPhone(e.target.value);
                  if (phoneError) {
                    setPhoneError(null);
                    setPhoneSuggestion(null);
                  }
                }}
                hint={
                  isEn
                    ? "Format with country code, e.g. +2250701020304"
                    : PHONE_FIELD_HINT_FR
                }
                {...(phoneError ? { error: phoneError } : {})}
                placeholder="+225 07 01 02 03 04"
              />
              {phoneSuggestion ? (
                <button
                  type="button"
                  onClick={() => {
                    setPhone(phoneSuggestion);
                    setPhoneError(null);
                    setPhoneSuggestion(null);
                  }}
                  className="self-start text-xs font-semibold text-[var(--ros-brand-primary)] underline-offset-2 hover:underline"
                >
                  {tr(`Appliquer ${phoneSuggestion}`, `Use ${phoneSuggestion}`)}
                </button>
              ) : null}
            </div>
            <FieldInput
              id="wl-email"
              label={tr("E-mail (pour recevoir l'alerte)", "Email (for instant alert)")}
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="name@example.com"
            />
            <div className="sm:col-span-2">
              <FieldInput
                id="wl-notes"
                label={tr("Précision (facultatif)", "Notes (optional)")}
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                placeholder={tr(
                  "Ex. Flexible entre 19h30 et 21h00...",
                  "e.g. Flexible between 19:30 and 21:00...",
                )}
              />
            </div>
          </div>

          <ActionButton type="submit" variant="primary" disabled={submitting}>
            {submitting
              ? tr("Inscription...", "Joining...")
              : tr("M'alerter si une table se libère →", "Alert me when a table opens →")}
          </ActionButton>
        </form>
      ) : null}
    </div>
  );
}
