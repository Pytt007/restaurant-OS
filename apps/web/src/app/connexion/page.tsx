"use client";

import { clearCachedMeSession } from "@/hooks/useMeSession";
import { formatAuthErrorFr, type AuthErrorPayload } from "@/lib/auth-errors";
import { sanitizeRelativeNextPath } from "@/lib/invitation-client";
import { ActionButton, AlertBanner, Card, FieldInput } from "@ros/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

export default function ConnexionPage() {
  const router = useRouter();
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
          href={
            nextPath !== "/app"
              ? `/inscription?next=${encodeURIComponent(nextPath)}`
              : "/inscription"
          }
          className="text-sm font-semibold text-[var(--ros-brand-primary)] hover:underline"
        >
          Créer un compte
        </Link>
      </div>

      <Card>
        {nextPath === "/invitations/rejoindre" ? (
          <div className="mb-4">
            <AlertBanner variant="pending" title="Invitation collaborateur">
              Connectez-vous pour rejoindre l&apos;établissement qui vous a invité.
            </AlertBanner>
          </div>
        ) : null}
        {step === "credentials" ? (
          <>
            <h1 className="text-xl font-semibold text-[var(--ros-ink)]">Connexion</h1>
            <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
              Accédez à votre espace établissement sécurisé.
            </p>

            <form onSubmit={handleLogin} className="mt-5 flex flex-col gap-4" noValidate>
              {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}

              <FieldInput
                id="login-email"
                label="Adresse e-mail"
                type="email"
                autoComplete="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="contact@exemple.test"
              />

              <FieldInput
                id="login-password"
                label="Mot de passe"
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
                  Mot de passe oublié ?
                </Link>
              </div>

              <ActionButton type="submit" disabled={submitting} className="mt-1 w-full">
                {submitting ? "Connexion..." : "Se connecter"}
              </ActionButton>
            </form>
          </>
        ) : (
          <div key={step} className="ros-anim-panel-swap">
            <h1 className="text-xl font-semibold text-[var(--ros-ink)]">
              Vérification en deux étapes (2FA)
            </h1>
            <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
              {step === "totp"
                ? "Saisissez le code à 6 chiffres généré par votre application d'authentification."
                : "Saisissez l'un de vos codes de secours à usage unique."}
            </p>

            <form onSubmit={handleVerify2FA} className="mt-5 flex flex-col gap-4" noValidate>
              {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}

              {step === "totp" ? (
                <FieldInput
                  id="login-totp"
                  label="Code TOTP (6 chiffres)"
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
                  label="Code de secours"
                  type="text"
                  autoComplete="off"
                  required
                  value={backupCode}
                  onChange={(e) => setBackupCode(e.target.value)}
                  placeholder="XXXXX-XXXXX"
                />
              )}

              <ActionButton type="submit" disabled={submitting} className="w-full">
                {submitting ? "Vérification..." : "Valider la connexion"}
              </ActionButton>

              <ActionButton
                variant="secondary"
                onClick={() => {
                  setError(null);
                  setStep(step === "totp" ? "backup" : "totp");
                }}
              >
                {step === "totp"
                  ? "Utiliser un code de secours"
                  : "Revenir au code TOTP (6 chiffres)"}
              </ActionButton>
            </form>
          </div>
        )}
      </Card>
    </main>
  );
}
