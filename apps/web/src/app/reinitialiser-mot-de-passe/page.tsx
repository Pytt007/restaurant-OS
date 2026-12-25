"use client";

import { clearCachedMeSession } from "@/hooks/useMeSession";
import { formatAuthErrorFr, type AuthErrorPayload } from "@/lib/auth-errors";
import { ActionButton, AlertBanner, Card, FieldInput } from "@ros/ui";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";

export default function ReinitialiserMotDePassePage() {
  const [token, setToken] = useState<string | null>(null);
  const [tokenReady, setTokenReady] = useState(false);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [completed, setCompleted] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const queryToken = sp.get("token")?.trim() || null;
    const queryError = sp.get("error")?.trim() || null;

    // Purge immédiate du jeton dans la barre d'adresse / historique navigateur
    if (window.location.search) {
      window.history.replaceState({}, "", "/reinitialiser-mot-de-passe");
    }

    if (queryError) {
      setTokenError(
        "Ce lien de réinitialisation est invalide ou a expiré. Demandez un nouveau lien.",
      );
    } else if (!queryToken) {
      setTokenError(
        "Lien de réinitialisation incomplet ou expiré. Veuillez effectuer une nouvelle demande.",
      );
    } else {
      setToken(queryToken);
    }
    setTokenReady(true);
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);

    if (!token) {
      setError("Jeton de réinitialisation manquant. Demandez un nouveau lien.");
      return;
    }
    if (newPassword.length < 10) {
      setError("Le nouveau mot de passe doit contenir au moins 10 caractères.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("Les deux mots de passe ne correspondent pas.");
      return;
    }

    setSubmitting(true);
    try {
      const response = await fetch("/api/auth/reset-password", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          token,
          newPassword,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as AuthErrorPayload;
      if (!response.ok) {
        setError(formatAuthErrorFr(response.status, payload, "reset"));
        return;
      }

      clearCachedMeSession();
      setToken(null);
      setNewPassword("");
      setConfirmPassword("");
      setCompleted(true);
    } catch {
      setError("Erreur réseau lors de la réinitialisation du mot de passe.");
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
        <h1 className="text-xl font-semibold text-[var(--ros-ink)]">
          Nouveau mot de passe
        </h1>
        <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
          Choisissez un mot de passe robuste d&apos;au moins 10 caractères pour sécuriser votre
          accès.
        </p>

        {!tokenReady ? (
          <p className="mt-5 text-sm text-[var(--ros-text-muted)]">
            Vérification du lien en cours...
          </p>
        ) : completed ? (
          <div className="mt-5 flex flex-col gap-4">
            <AlertBanner variant="success" title="Mot de passe mis à jour">
              Votre nouveau mot de passe a été enregistré. Vous pouvez maintenant vous connecter.
            </AlertBanner>
            <Link
              href="/connexion"
              className="inline-flex h-10 w-full items-center justify-center rounded-[10px] bg-[var(--ros-action-primary-bg)] px-4 text-sm font-semibold text-white hover:opacity-95"
            >
              Se connecter
            </Link>
          </div>
        ) : tokenError ? (
          <div className="mt-5 flex flex-col gap-4">
            <AlertBanner variant="danger" title="Lien invalide ou expiré">
              {tokenError}
            </AlertBanner>
            <Link
              href="/mot-de-passe-oublie"
              className="inline-flex h-10 w-full items-center justify-center rounded-[10px] bg-[var(--ros-action-primary-bg)] px-4 text-sm font-semibold text-white hover:opacity-95"
            >
              Demander un nouveau lien
            </Link>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate>
            {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}

            <FieldInput
              id="reset-new-password"
              label="Nouveau mot de passe"
              type="password"
              autoComplete="new-password"
              minLength={10}
              required
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
              placeholder="Minimum 10 caractères"
            />

            <FieldInput
              id="reset-confirm-password"
              label="Confirmer le nouveau mot de passe"
              type="password"
              autoComplete="new-password"
              minLength={10}
              required
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />

            <ActionButton type="submit" disabled={submitting} className="mt-1 w-full">
              {submitting ? "Enregistrement..." : "Enregistrer le mot de passe"}
            </ActionButton>
          </form>
        )}
      </Card>
    </main>
  );
}
