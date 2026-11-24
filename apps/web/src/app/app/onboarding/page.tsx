"use client";

import type { MeResponseData } from "@ros/contracts";
import { ActionButton, AlertBanner, Card, FieldInput, NeutralBadge, StatusBadge } from "@ros/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

const COMMON_TIMEZONES = [
  "Africa/Abidjan",
  "Africa/Dakar",
  "Africa/Accra",
  "Africa/Lagos",
  "Europe/Paris",
] as const;

export default function OnboardingPage() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponseData | null>(null);
  const [loading, setLoading] = useState(true);
  const [selectedOrgId, setSelectedOrgId] = useState<string>("");
  const [orgName, setOrgName] = useState("");
  const [restaurantName, setRestaurantName] = useState("");
  const [slug, setSlug] = useState("");
  const [timezone, setTimezone] = useState<string>("Africa/Abidjan");
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  async function refreshMe() {
    const res = await fetch("/api/v1/me", { cache: "no-store" });
    if (res.status === 401) {
      router.push("/connexion");
      return;
    }
    const json = (await res.json()) as { data: MeResponseData };
    setMe(json.data);
    if (json.data.organizations.length > 0 && !selectedOrgId) {
      setSelectedOrgId(json.data.organizations[0]!.id);
    }
  }

  useEffect(() => {
    refreshMe()
      .catch(() => setError("Impossible de charger votre profil."))
      .finally(() => setLoading(false));
  }, []);

  async function handleCreateOrg(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const res = await fetch("/api/v1/organizations", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: orgName.trim() }),
      });
      const payload = (await res.json()) as {
        data?: { id: string; name: string };
        error?: { message: string };
      };
      if (!res.ok || !payload.data) {
        setError(payload.error?.message ?? "Erreur lors de la création de l'organisation.");
        return;
      }
      setOrgName("");
      setSelectedOrgId(payload.data.id);
      setSuccess(`Organisation « ${payload.data.name} » créée.`);
      await refreshMe();
    } finally {
      setSubmitting(false);
    }
  }

  async function handleCreateRestaurant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!selectedOrgId) {
      setError("Créez ou sélectionnez d'abord une organisation.");
      return;
    }
    setError(null);
    setSuccess(null);
    setSubmitting(true);
    try {
      const res = await fetch(`/api/v1/organizations/${selectedOrgId}/restaurants`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          name: restaurantName.trim(),
          ...(slug.trim() ? { slug: slug.trim() } : {}),
          timezone,
        }),
      });
      const payload = (await res.json()) as {
        data?: { id: string; name: string };
        error?: { message: string };
      };
      if (!res.ok || !payload.data) {
        setError(payload.error?.message ?? "Erreur lors de la création du restaurant.");
        return;
      }
      router.push("/app");
    } finally {
      setSubmitting(false);
    }
  }

  if (loading) {
    return (
      <main className="mx-auto max-w-3xl px-4 py-8">
        <p className="text-sm text-[var(--ros-text-muted)]">Chargement de votre espace...</p>
      </main>
    );
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-3xl flex-col gap-6 px-4 py-6 sm:px-6 sm:py-8">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <div className="mb-2 flex items-center gap-2">
            <NeutralBadge>Onboarding L01</NeutralBadge>
            <StatusBadge variant="pending">Brouillon (essai non démarré)</StatusBadge>
          </div>
          <h1 className="text-2xl font-semibold text-[var(--ros-ink)]">
            Configuration initiale organisation &amp; restaurant
          </h1>
          <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
            Un seul essai Pro de 14 jours est accordé par organisation et ne commence
            qu&apos;après activation explicite de l&apos;établissement (DEC-013, DEC-016).
          </p>
        </div>
        <Link
          href="/app"
          className="inline-flex min-h-[40px] items-center rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-4 text-sm font-medium text-[var(--ros-ink)]"
        >
          Retour à l&apos;espace
        </Link>
      </header>

      {error ? <AlertBanner variant="danger">{error}</AlertBanner> : null}
      {success ? <AlertBanner variant="success">{success}</AlertBanner> : null}

      <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
        <Card>
          <h2 className="text-base font-semibold text-[var(--ros-ink)]">1. Organisation</h2>
          <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
            Regroupe un ou plusieurs établissements sous une même entité.
          </p>

          <form onSubmit={handleCreateOrg} className="mt-4 flex flex-col gap-3">
            <FieldInput
              id="org-name"
              label="Nom de l'organisation"
              required
              minLength={2}
              value={orgName}
              onChange={(e) => setOrgName(e.target.value)}
              placeholder="Ex. Groupe Saveurs d'Abidjan"
            />
            <ActionButton type="submit" disabled={submitting}>
              Créer l&apos;organisation
            </ActionButton>
          </form>

          {me && me.organizations.length > 0 ? (
            <div className="mt-4 border-t border-[var(--ros-border)] pt-3">
              <label
                htmlFor="select-org"
                className="block text-xs font-medium text-[var(--ros-text-muted)]"
              >
                Organisation sélectionnée
              </label>
              <select
                id="select-org"
                value={selectedOrgId}
                onChange={(e) => setSelectedOrgId(e.target.value)}
                className="mt-1.5 min-h-[40px] w-full rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 text-sm text-[var(--ros-ink)]"
              >
                {me.organizations.map((org) => (
                  <option key={org.id} value={org.id}>
                    {org.name}
                  </option>
                ))}
              </select>
            </div>
          ) : null}
        </Card>

        <Card>
          <h2 className="text-base font-semibold text-[var(--ros-ink)]">2. Restaurant</h2>
          <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
            Créé en statut brouillon avec le fuseau IANA du restaurant (DEC-064).
          </p>

          <form onSubmit={handleCreateRestaurant} className="mt-4 flex flex-col gap-3">
            <FieldInput
              id="resto-name"
              label="Nom du restaurant"
              required
              minLength={2}
              value={restaurantName}
              onChange={(e) => setRestaurantName(e.target.value)}
              placeholder="Ex. Le Maquis Étoile"
            />

            <FieldInput
              id="resto-slug"
              label="Identifiant URL (slug, facultatif)"
              hint="Généré automatiquement depuis le nom si laissé vide (ex. le-maquis-etoile)."
              value={slug}
              onChange={(e) => setSlug(e.target.value)}
              placeholder="le-maquis-etoile"
            />

            <div className="flex flex-col gap-1.5">
              <label htmlFor="resto-tz" className="text-sm font-medium text-[var(--ros-ink)]">
                Fuseau horaire (IANA)
              </label>
              <select
                id="resto-tz"
                value={timezone}
                onChange={(e) => setTimezone(e.target.value)}
                className="min-h-[42px] w-full rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 text-sm text-[var(--ros-ink)]"
              >
                {COMMON_TIMEZONES.map((tz) => (
                  <option key={tz} value={tz}>
                    {tz}
                  </option>
                ))}
              </select>
            </div>

            <ActionButton type="submit" disabled={submitting || !selectedOrgId}>
              Créer le restaurant
            </ActionButton>
          </form>
        </Card>
      </div>
    </main>
  );
}
