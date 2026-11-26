"use client";

import { formatAuthErrorFr, type AuthErrorPayload } from "@/lib/auth-errors";
import { ActionButton, AlertBanner, Card, FieldInput, NeutralBadge } from "@ros/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";

export default function InscriptionPage() {
  const router = useRouter();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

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

      router.push("/app/onboarding");
    } catch {
      setError("Erreur réseau lors de la création du compte.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center px-4 py-8">
      <div className="mb-4 flex items-center justify-between">
        <NeutralBadge>Restaurant OS</NeutralBadge>
        <Link
          href="/connexion"
          className="text-sm font-medium text-[var(--ros-brand-primary)] hover:underline"
        >
          Déjà inscrit ? Connexion
        </Link>
      </div>

      <Card>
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
