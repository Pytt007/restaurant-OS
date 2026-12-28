"use client";

import { AuthShell } from "@/components/AuthShell";
import { formatAuthErrorFr, type AuthErrorPayload } from "@/lib/auth-errors";
import { useI18n } from "@/lib/i18n";
import { ActionButton, AlertBanner, Card, FieldInput, getActionButtonClassName } from "@ros/ui";
import Link from "next/link";
import { useState, type FormEvent } from "react";

export default function MotDePasseOubliePage() {
  const { tr } = useI18n();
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
    <AuthShell
      asideBadge={tr("Récupération sécurisée", "Secure recovery")}
      asideTitle={tr(
        "Retrouvez l'accès à votre compte en toute sécurité.",
        "Regain access to your account securely.",
      )}
      asideDescription={tr(
        "Un lien temporaire à usage unique valable 1 heure est transmis à votre adresse e-mail enregistrée.",
        "A single-use temporary link valid for 1 hour is sent to your registered email address.",
      )}
      topAction={
        <Link
          href="/connexion"
          className="text-sm font-semibold text-[var(--ros-brand-primary)] hover:underline"
        >
          {tr("Connexion", "Sign in")}
        </Link>
      }
    >
      <Card className="p-6 sm:p-7">
        <h1 className="text-xl font-semibold text-[var(--ros-ink)]">
          {tr("Mot de passe oublié", "Forgot password")}
        </h1>
        <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
          {tr(
            "Saisissez l'adresse e-mail de votre compte pour recevoir un lien sécurisé de réinitialisation valable 1 heure.",
            "Enter your account email to receive a secure password reset link valid for 1 hour.",
          )}
        </p>

        {submitted ? (
          <div className="mt-5 flex flex-col gap-4">
            <AlertBanner
              variant="success"
              title={tr("Demande enregistrée", "Request received")}
            >
              {tr(
                "Si un compte est associé à cette adresse e-mail, un lien de réinitialisation vient d'être envoyé. Pensez à vérifier vos courriers indésirables.",
                "If an account matches this email address, a reset link has just been sent. Please check your spam folder.",
              )}
            </AlertBanner>
            <Link
              href="/connexion"
              className={getActionButtonClassName("primary", "w-full")}
            >
              {tr("Retour à la connexion", "Back to sign in")}
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate>
            {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}

            <FieldInput
              id="forgot-email"
              label={tr("Adresse e-mail", "Email address")}
              type="email"
              autoComplete="email"
              required
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="contact@example.com"
            />

            <ActionButton type="submit" disabled={submitting} className="mt-1 w-full">
              {submitting
                ? tr("Envoi en cours...", "Sending...")
                : tr("Recevoir le lien de réinitialisation", "Send reset link")}
            </ActionButton>
          </form>
        )}
      </Card>
    </AuthShell>
  );
}
