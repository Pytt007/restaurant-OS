"use client";

import { AuthShell } from "@/components/AuthShell";
import { clearCachedMeSession } from "@/hooks/useMeSession";
import { formatAuthErrorFr, type AuthErrorPayload } from "@/lib/auth-errors";
import { useI18n } from "@/lib/i18n";
import { sanitizeRelativeNextPath } from "@/lib/invitation-client";
import { ActionButton, AlertBanner, Card, FieldInput } from "@ros/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

export default function ConnexionPage() {
  const router = useRouter();
  const { tr } = useI18n();
  const [nextPath, setNextPath] = useState<string>("/app");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [step, setStep] = useState<"credentials" | "totp" | "backup">("credentials");
  const [totpCode, setTotpCode] = useState("");
  const [backupCode, setBackupCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    setNextPath(sanitizeRelativeNextPath(sp.get("next"), "/app"));
  }, []);

  async function handleLogin(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const response = await fetch("/api/auth/sign-in/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: email.trim().toLowerCase(),
          password,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as AuthErrorPayload & {
        twoFactorRedirect?: boolean;
      };

      if (!response.ok) {
        setError(formatAuthErrorFr(response.status, payload, "login"));
        return;
      }

      if (payload.twoFactorRedirect) {
        setStep("totp");
        return;
      }

      clearCachedMeSession();
      router.push(nextPath);
    } catch {
      setError("Erreur réseau lors de la connexion.");
    } finally {
      setSubmitting(false);
    }
  }

  async function handleVerify2FA(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const endpoint =
        step === "totp"
          ? "/api/auth/two-factor/verify-totp"
          : "/api/auth/two-factor/verify-backup-code";

      const code = step === "totp" ? totpCode.trim() : backupCode.trim();
      const response = await fetch(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code }),
      });

      const payload = (await response.json().catch(() => ({}))) as AuthErrorPayload;
      if (!response.ok) {
        setError(
          formatAuthErrorFr(response.status, payload, step === "totp" ? "totp" : "backup"),
        );
        return;
      }

      clearCachedMeSession();
      router.push(nextPath);
    } catch {
      setError("Erreur réseau lors de la vérification du second facteur.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <AuthShell
      asideBadge={tr("Connexion sécurisée", "Secure sign-in")}
      asideTitle={tr(
        "Retrouvez votre salle et vos réservations en un instant.",
        "Access your dining room and live bookings in a heartbeat.",
      )}
      asideDescription={tr(
        "Accédez à votre cahier de réservations, votre plan de salle 2D et vos alertes de service en temps réel.",
        "Open your reservation book, 2D floor plan, and live service notifications.",
      )}
      topAction={
        <Link
          href={
            nextPath !== "/app"
              ? `/inscription?next=${encodeURIComponent(nextPath)}`
              : "/inscription"
          }
          className="text-sm font-semibold text-[var(--ros-brand-primary)] hover:underline"
        >
          {tr("Créer un compte", "Create account")}
        </Link>
      }
    >
      <Card className="p-6 sm:p-7">
        {nextPath === "/invitations/rejoindre" ? (
          <div className="mb-4">
            <AlertBanner
              variant="pending"
              title={tr("Invitation collaborateur", "Team invitation")}
            >
              {tr(
                "Connectez-vous pour rejoindre l'établissement qui vous a invité.",
                "Sign in to join the venue that invited you.",
              )}
            </AlertBanner>
          </div>
        ) : null}
        {step === "credentials" ? (
          <>
            <h1 className="text-xl font-semibold text-[var(--ros-ink)]">
              {tr("Connexion", "Sign in")}
            </h1>
            <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
              {tr(
                "Accédez à votre espace établissement sécurisé.",
                "Sign in to your secure restaurant workspace.",
              )}
            </p>

            <form onSubmit={handleLogin} className="mt-5 flex flex-col gap-4" noValidate>
              {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}

              <FieldInput
                id="login-email"
                label={tr("Adresse e-mail", "Email address")}
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="contact@example.com"
              />

              <FieldInput
                id="login-password"
                label={tr("Mot de passe", "Password")}
                type="password"
                autoComplete="current-password"
                required
                value={password}
                onChange={(e) => setPassword(e.target.value)}
              />

              <div className="flex justify-end">
                <Link
                  href="/mot-de-passe-oublie"
                  className="text-xs font-semibold text-[var(--ros-brand-primary)] hover:underline"
                >
                  {tr("Mot de passe oublié ?", "Forgot password?")}
                </Link>
              </div>

              <ActionButton type="submit" disabled={submitting} className="mt-1 w-full">
                {submitting
                  ? tr("Connexion...", "Signing in...")
                  : tr("Se connecter", "Sign in")}
              </ActionButton>
            </form>
          </>
        ) : (
          <div key={step} className="ros-anim-panel-swap">
            <h1 className="text-xl font-semibold text-[var(--ros-ink)]">
              {tr("Vérification en deux étapes (2FA)", "Two-factor verification (2FA)")}
            </h1>
            <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
              {step === "totp"
                ? tr(
                    "Saisissez le code à 6 chiffres généré par votre application d'authentification.",
                    "Enter the 6-digit code generated by your authenticator app.",
                  )
                : tr(
                    "Saisissez l'un de vos codes de secours à usage unique.",
                    "Enter one of your single-use backup codes.",
                  )}
            </p>

            <form onSubmit={handleVerify2FA} className="mt-5 flex flex-col gap-4" noValidate>
              {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}

              {step === "totp" ? (
                <FieldInput
                  id="login-totp"
                  label={tr("Code TOTP (6 chiffres)", "TOTP code (6 digits)")}
                  type="text"
                  inputMode="numeric"
                  autoComplete="one-time-code"
                  maxLength={6}
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="123456"
                />
              ) : (
                <FieldInput
                  id="login-backup"
                  label={tr("Code de secours", "Backup code")}
                  type="text"
                  autoComplete="off"
                  required
                  value={backupCode}
                  onChange={(e) => setBackupCode(e.target.value)}
                  placeholder="XXXXX-XXXXX"
                />
              )}

              <ActionButton type="submit" disabled={submitting} className="w-full">
                {submitting
                  ? tr("Vérification...", "Verifying...")
                  : tr("Valider la connexion", "Verify & sign in")}
              </ActionButton>

              <ActionButton
                variant="secondary"
                onClick={() => {
                  setError(null);
                  setStep(step === "totp" ? "backup" : "totp");
                }}
              >
                {step === "totp"
                  ? tr("Utiliser un code de secours", "Use a backup code")
                  : tr("Revenir au code TOTP (6 chiffres)", "Back to 6-digit TOTP code")}
              </ActionButton>
            </form>
          </div>
        )}
      </Card>
    </AuthShell>
  );
}
