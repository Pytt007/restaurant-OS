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

export default function InscriptionPage() {
  const router = useRouter();
  const { tr, isEn } = useI18n();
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
    <AuthShell
      asideBadge={tr("Essai Pro · 14 jours", "Pro Trial · 14 days")}
      asideTitle={tr(
        "Configurez votre restaurant en quelques minutes.",
        "Set up your restaurant in minutes.",
      )}
      asideDescription={tr(
        "Démarrez sans carte bancaire : votre essai Pro ne commence qu'une fois votre salle et vos horaires activés.",
        "Start with no credit card: your 14-day Pro trial begins only after you activate your venue.",
      )}
      asidePoints={
        isEn
          ? [
              "1-click schedules and floor plan presets to go live fast.",
              "Dedicated public booking page (/r/your-restaurant) with your own logo.",
              "Role-based team access, automated reminders, and zero overbooking.",
            ]
          : [
              "Horaires de service et plan de salle pré-configurables en 1 clic.",
              "Lien public de réservation dédié (/r/votre-restaurant) avec votre logo.",
              "Équipe multi-rôles, rappels automatiques et protection anti-surbooking.",
            ]
      }
      topAction={
        <Link
          href={
            nextPath !== "/app/onboarding"
              ? `/connexion?next=${encodeURIComponent(nextPath)}`
              : "/connexion"
          }
          className="text-sm font-semibold text-[var(--ros-brand-primary)] hover:underline"
        >
          {tr("Déjà inscrit ? Connexion", "Already registered? Sign in")}
        </Link>
      }
    >
      <Card className="p-6 sm:p-7">
        {nextPath === "/invitations/rejoindre" ? (
          <div className="mb-4">
            <AlertBanner
              variant="pending"
              title={tr("Rejoindre une équipe invitante", "Join an inviting team")}
            >
              {tr(
                "Créez votre compte avec l'adresse e-mail invitée : vous rejoindrez directement l'établissement sans avoir à en créer un.",
                "Create your account with the invited email address to join the restaurant directly.",
              )}
            </AlertBanner>
          </div>
        ) : null}
        <h1 className="text-xl font-semibold text-[var(--ros-ink)]">
          {tr("Créer votre compte", "Create your account")}
        </h1>
        <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
          {tr(
            "Aucune carte bancaire requise. L'essai Pro de 14 jours ne démarre qu'après la configuration et l'activation de votre établissement.",
            "No credit card required. Your 14-day Pro trial starts only once your restaurant is configured and activated.",
          )}
        </p>

        <form onSubmit={handleSubmit} className="mt-5 flex flex-col gap-4" noValidate>
          {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}

          <FieldInput
            id="signup-name"
            label={tr("Nom complet", "Full name")}
            type="text"
            autoComplete="name"
            required
            minLength={2}
            value={name}
            onChange={(e) => setName(e.target.value)}
            placeholder={tr("Ex. Awa Koné", "e.g. Awa Koné")}
          />

          <FieldInput
            id="signup-email"
            label={tr("Adresse e-mail professionnelle", "Work email address")}
            type="email"
            autoComplete="email"
            required
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="contact@example.com"
          />

          <FieldInput
            id="signup-password"
            label={tr("Mot de passe", "Password")}
            type="password"
            autoComplete="new-password"
            required
            minLength={10}
            hint={tr(
              "Minimum 10 caractères. Vous pourrez activer le second facteur TOTP dès l'accès à votre espace.",
              "Minimum 10 characters. You can enable 2FA TOTP as soon as you enter your workspace.",
            )}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />

          <ActionButton type="submit" disabled={submitting} className="mt-1 w-full">
            {submitting
              ? tr("Création en cours...", "Creating account...")
              : tr("Créer le compte", "Create account")}
          </ActionButton>
        </form>
      </Card>
    </AuthShell>
  );
}
