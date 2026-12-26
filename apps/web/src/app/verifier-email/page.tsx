"use client";

import { formatAuthErrorFr, type AuthErrorPayload } from "@/lib/auth-errors";
import { ActionButton, AlertBanner, Card, FieldInput } from "@ros/ui";
import Link from "next/link";
import { useEffect, useState, type FormEvent } from "react";

export default function VerifierEmailPage() {
  const [status, setStatus] = useState<"checking" | "verified" | "idle" | "error">("checking");
  const [message, setMessage] = useState<string | null>(null);
  const [email, setEmail] = useState("");
  const [resending, setResending] = useState(false);
  const [resent, setResent] = useState(false);
  const [resendError, setResendError] = useState<string | null>(null);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    const token = sp.get("token")?.trim() || null;
    const verifiedFlag = sp.get("verified")?.trim() || null;
    const errorParam = sp.get("error")?.trim() || null;

    // Purge immédiate du jeton dans la barre d'adresse / historique navigateur
    if (window.location.search) {
      window.history.replaceState({}, "", "/verifier-email");
    }

    if (verifiedFlag === "1" || verifiedFlag === "true") {
      setStatus("verified");
      setMessage("Votre adresse e-mail est confirmée. Vous pouvez accéder à votre espace.");
      return;
    }

    if (errorParam) {
      setStatus("error");
      setMessage("Ce lien de confirmation est invalide ou a expiré. Demandez un nouveau lien.");
      return;
    }

    if (!token) {
      setStatus("idle");
      return;
    }

    let cancelled = false;
    void (async () => {
      try {
        const res = await fetch(`/api/auth/verify-email?token=${encodeURIComponent(token)}`, {
          method: "GET",
          credentials: "include",
        });
        if (cancelled) return;
        if (res.ok) {
          setStatus("verified");
          setMessage("Votre adresse e-mail a été confirmée avec succès.");
        } else {
          const payload = (await res.json().catch(() => ({}))) as AuthErrorPayload;
          setStatus("error");
          setMessage(formatAuthErrorFr(res.status, payload, "verify"));
        }
      } catch {
        if (!cancelled) {
          setStatus("error");
          setMessage("Erreur réseau lors de la vérification du lien.");
        }
      }
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  async function handleResend(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setResendError(null);
    const normalized = email.trim().toLowerCase();
    if (!normalized || !normalized.includes("@")) {
      setResendError("Veuillez saisir une adresse e-mail valide.");
      return;
    }

    setResending(true);
    try {
      const response = await fetch("/api/auth/send-verification-email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email: normalized,
          callbackURL: "/verifier-email?verified=1",
        }),
      });
      const payload = (await response.json().catch(() => ({}))) as AuthErrorPayload;
      if (!response.ok) {
        setResendError(formatAuthErrorFr(response.status, payload, "verify"));
        return;
      }
      setResent(true);
    } catch {
      setResendError("Erreur réseau lors de l'envoi du lien de confirmation.");
    } finally {
      setResending(false);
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
          Vérification d&apos;adresse e-mail
        </h1>

        {status === "checking" ? (
          <p className="mt-3 text-sm text-[var(--ros-text-muted)]">
            Vérification du lien en cours...
          </p>
        ) : status === "verified" ? (
          <div className="mt-4 flex flex-col gap-4">
            <AlertBanner variant="success" title="Adresse e-mail confirmée">
              {message}
            </AlertBanner>
            <Link
              href="/connexion"
              className="inline-flex h-10 w-full items-center justify-center rounded-[10px] bg-[var(--ros-action-primary-bg)] px-4 text-sm font-semibold text-white hover:opacity-95"
            >
              Accéder à la connexion
            </Link>
          </div>
        ) : (
          <div className="mt-4 flex flex-col gap-4">
            {status === "error" && message ? (
              <AlertBanner variant="danger" title="Confirmation impossible">
                {message}
              </AlertBanner>
            ) : (
              <p className="text-sm text-[var(--ros-text-muted)]">
                Saisissez votre adresse e-mail pour recevoir un nouveau lien de confirmation valable
                1 heure.
              </p>
            )}

            {resent ? (
              <AlertBanner variant="success" title="Lien envoyé">
                Si un compte non confirmé correspond à cette adresse, un nouveau lien vient
                d&apos;être expédié.
              </AlertBanner>
            ) : (
              <form onSubmit={handleResend} className="flex flex-col gap-4" noValidate>
                {resendError ? <AlertBanner variant="danger">{resendError}</AlertBanner> : null}

                <FieldInput
                  id="verify-email-input"
                  label="Adresse e-mail"
                  type="email"
                  autoComplete="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="contact@exemple.test"
                />

                <ActionButton type="submit" disabled={resending} className="w-full">
                  {resending ? "Envoi..." : "Renvoyer le lien de confirmation"}
                </ActionButton>
              </form>
            )}
          </div>
        )}
      </Card>
    </main>
  );
}
