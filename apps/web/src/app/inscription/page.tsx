"use client";

import { clearCachedMeSession } from "@/hooks/useMeSession";
import { formatAuthErrorFr, type AuthErrorPayload } from "@/lib/auth-errors";
import { sanitizeRelativeNextPath } from "@/lib/invitation-client";
import { ActionButton, AlertBanner, Card, FieldInput } from "@ros/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

export default function InscriptionPage() {
  const router = useRouter();
  const [nextPath, setNextPath] = useState<string>("/app/onboarding");
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const sp = new URLSearchParams(window.location.search);
    setNextPath(sanitizeRelativeNextPath(sp.get("next"), "/app/onboarding"));
  }, []);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSubmitting(true);

    try {
      const response = await fetch("/api/auth/sign-up/email", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          email: email.trim().toLowerCase(),
          password,
        }),
      });

      const payload = (await response.json().catch(() => ({}))) as AuthErrorPayload;
      if (!response.ok) {
        setError(formatAuthErrorFr(response.status, payload, "signup"));
        return;
      }

      clearCachedMeSession();
      router.push(nextPath);
    } catch {
      setError("Erreur réseau lors de la création du compte.");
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
            nextPath !== "/app/onboarding"
              ? `/connexion?next=${encodeURIComponent(nextPath)}`
              : "/connexion"
          }
          className="text-sm font-semibold text-[var(--ros-brand-primary)] hover:underline"
        >
          Déjà inscrit ? Connexion
        </Link>
      </div>

      <Card>
        {nextPath === "/invitations/rejoindre" ? (
          <div className="mb-4">
            <AlertBanner variant="pending" title="Rejoindre une équipe invitante">
              Créez votre compte avec l&apos;adresse e-mail invitée : vous rejoindrez directement
              l&apos;établissement sans avoir à en créer un.
            </AlertBanner>
          </div>
        ) : null}
        <h1 className="text-xl font-semibold text-[var(--ros-ink)]">Créer votre compte</h1>
        <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
          Aucune carte bancaire requise. L&apos;essai Pro de 14 jours ne démarre qu&apos;après la
          configuration et l&apos;activation de votre établissement.
        </p>

        <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate>
          {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}

          <FieldInput
            id="signup-name"
            label="Nom complet"
            type="text"
            autoComplete="name"
            required
            minLength={2}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder="Ex. Awa Koné"
          />

          <FieldInput
            id="signup-email"
            label="Adresse e-mail professionnelle"
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="contact@exemple.test"
          />

          <FieldInput
            id="signup-password"
            label="Mot de passe"
            type="password"
            autoComplete="new-password"
            required
            minLength={10}
            hint="Minimum 10 caractères. Vous pourrez activer le second facteur TOTP dès l'accès à votre espace."
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />

          <ActionButton type="submit" disabled={submitting} className="mt-1 w-full">
            {submitting ? "Création en cours..." : "Créer le compte"}
          </ActionButton>
        </form>
      </Card>
    </main>
  );
}
