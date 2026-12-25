"use client";

import { formatAuthErrorFr, type AuthErrorPayload } from "@/lib/auth-errors";
import { ActionButton, AlertBanner, Card, FieldInput } from "@ros/ui";
import Link from "next/link";
import { useState, type FormEvent } from "react";

export default function MotDePasseOubliePage() {
  const [email, setEmail] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitted, setSubmitted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    const normalized = email.trim().toLowerCase();
    if (!normalized || !normalized.includes("@")) {
      setError("Veuillez saisir une adresse e-mail valide.");
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/request-password-reset", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: normalized,
          redirectTo: "/reinitialiser-mot-de-passe",
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as AuthErrorPayload;
      if (!response.ok) {
        setError(formatAuthErrorFr(response.status, payload, "forgot"));
        return;
      }

      setSubmitted(true);
    } catch {
      setError("Erreur réseau lors de l'envoi de la demande.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-10">
      <div className="ros-anim-header mb-5 flex items-center justify-between gap-3">
        <Link
          href="/"
          className="inline-flex items-center gap-2.5 text-lg font-extrabold tracking-tight text-[var(--ros-ink)]"
        >
          <span
            aria-hidden="true"
            className="grid h-8 w-8 place-items-center rounded-[10px] bg-[var(--ros-brand-accent)] text-[#111111]"
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.8"
              strokeLinecap="round"
              strokeLinejoin="round"
            >
              <path d="M3 18h18M4 15a8 8 0 0 1 16 0H4ZM12 5V3M10 3h4" />
            </svg>
          </span>
          Restaurant<span className="text-[var(--ros-brand-primary)]">OS</span>
        </Link>
        <Link
          href="/connexion"
          className="text-sm font-semibold text-[var(--ros-brand-primary)] hover:underline"
        >
          Connexion
        </Link>
      </div>

      <Card>
        <h1 className="text-xl font-semibold text-[var(--ros-ink)]">Mot de passe oublié</h1>
        <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
          Saisissez l&apos;adresse e-mail de votre compte pour recevoir un lien sécurisé de
          réinitialisation valable 1 heure.
        </p>

        {submitted ? (
          <div className="mt-5 flex flex-col gap-4">
            <AlertBanner variant="success" title="Demande enregistrée">
              Si un compte est associé à cette adresse e-mail, un lien de réinitialisation vient
              d&apos;être envoyé. Pensez à vérifier vos courriers indésirables.
            </AlertBanner>
            <Link
              href="/connexion"
              className="inline-flex h-10 w-full items-center justify-center rounded-[10px] bg-[var(--ros-action-primary-bg)] px-4 text-sm font-semibold text-white hover:opacity-95"
            >
              Retour à la connexion
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate>
            {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}

            <FieldInput
              id="forgot-email"
              label="Adresse e-mail"
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="contact@exemple.test"
            />

            <ActionButton type="submit" disabled={submitting} className="mt-1 w-full">
              {submitting ? "Envoi en cours..." : "Recevoir le lien de réinitialisation"}
            </ActionButton>
          </form>
        )}
      </Card>
    </main>
  );
}
