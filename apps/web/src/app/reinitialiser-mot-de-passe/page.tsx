"use client";

import { AuthShell } from "@/components/AuthShell";
import { clearCachedMeSession } from "@/hooks/useMeSession";
import { formatAuthErrorFr, type AuthErrorPayload } from "@/lib/auth-errors";
import { useI18n } from "@/lib/i18n";
import { ActionButton, AlertBanner, Card, FieldInput, getActionButtonClassName } from "@ros/ui";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";

export default function ReinitialiserMotDePassePage() {
  const { tr } = useI18n();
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
    <AuthShell
      asideBadge={tr("Sécurité du compte", "Account security")}
      asideTitle={tr(
        "Définissez un nouveau mot de passe robuste.",
        "Choose a strong new password.",
      )}
      asideDescription={tr(
        "Votre jeton temporaire est immédiatement purgé de la barre d'adresse et invalidé dès la mise à jour.",
        "Your temporary token is immediately cleared from the address bar and invalidated upon update.",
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
          {tr("Nouveau mot de passe", "New password")}
        </h1>
        <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
          {tr(
            "Choisissez un mot de passe robuste d'au moins 10 caractères pour sécuriser votre accès.",
            "Choose a strong password of at least 10 characters to secure your account.",
          )}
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
              className={getActionButtonClassName("primary", "w-full")}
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
              className={getActionButtonClassName("primary", "w-full")}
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
    </AuthShell>
  );
}
