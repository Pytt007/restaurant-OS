"use client";

import type { MeResponseData } from "@ros/contracts";
import { ActionButton, AlertBanner, Card, FieldInput, NeutralBadge, StatusBadge } from "@ros/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

export default function AppWorkspacePage() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponseData | null>(null);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{ type: "success" | "danger"; message: string } | null>(
    null,
  );

  // État édition basique restaurant actif
  const [editName, setEditName] = useState("");
  const [editTimezone, setEditTimezone] = useState("Africa/Abidjan");

  // État activation 2FA TOTP + codes de secours
  const [twoFaPassword, setTwoFaPassword] = useState("");
  const [totpSetup, setTotpSetup] = useState<{ totpURI: string; backupCodes: string[] } | null>(
    null,
  );
  const [totpVerifyCode, setTotpVerifyCode] = useState("");
  const [busy, setBusy] = useState(false);

  async function loadMe() {
    const res = await fetch("/api/v1/me", { cache: "no-store" });
    if (res.status === 401) {
      router.push("/connexion");
      return;
    }
    const json = (await res.json()) as { data: MeResponseData };
    setMe(json.data);
    const active = json.data.restaurants.find((r) => r.id === json.data.activeRestaurantId);
    if (active) {
      setEditName(active.name);
      setEditTimezone(active.timezone);
    }
  }

  useEffect(() => {
    loadMe()
      .catch(() =>
        setFeedback({ type: "danger", message: "Impossible de charger votre contexte." }),
      )
      .finally(() => setLoading(false));
  }, []);

  async function handleSwitchRestaurant(restaurantId: string) {
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch("/api/v1/me/active-restaurant", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ restaurantId }),
      });
      if (!res.ok) {
        setFeedback({ type: "danger", message: "Changement d'établissement refusé." });
        return;
      }
      await loadMe();
      setFeedback({ type: "success", message: "Contexte établissement mis à jour." });
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateRestaurant(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!me?.activeRestaurantId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/restaurants/${me.activeRestaurantId}`, {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: editName.trim(), timezone: editTimezone.trim() }),
      });
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Mise à jour refusée." });
        return;
      }
      await loadMe();
      setFeedback({ type: "success", message: "Paramètres de l'établissement enregistrés." });
    } finally {
      setBusy(false);
    }
  }

  async function handleStartTwoFactor(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth/two-factor/enable", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ password: twoFaPassword }),
      });
      const payload = (await res.json().catch(() => ({}))) as {
        totpURI?: string;
        backupCodes?: string[];
        message?: string;
      };
      if (!res.ok || !payload.totpURI || !payload.backupCodes) {
        setFeedback({
          type: "danger",
          message: payload.message ?? "Mot de passe invalide ou impossible d'initier le 2FA.",
        });
        return;
      }
      setTotpSetup({ totpURI: payload.totpURI, backupCodes: payload.backupCodes });
      setTwoFaPassword("");
    } finally {
      setBusy(false);
    }
  }

  async function handleVerifyTotp(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch("/api/auth/two-factor/verify-totp", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ code: totpVerifyCode.trim() }),
      });
      const payload = (await res.json().catch(() => ({}))) as { message?: string };
      if (!res.ok) {
        setFeedback({ type: "danger", message: payload.message ?? "Code TOTP invalide." });
        return;
      }
      setTotpVerifyCode("");
      await loadMe();
      setFeedback({
        type: "success",
        message: "Double authentification TOTP activée. Conservez vos codes de secours hors ligne.",
      });
    } finally {
      setBusy(false);
    }
  }

  async function handleLogout() {
    setBusy(true);
    try {
      await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      if ("serviceWorker" in navigator && navigator.serviceWorker.controller) {
        navigator.serviceWorker.controller.postMessage({ type: "ROS_CLEAR_CACHE" });
      }
      router.push("/connexion");
    } finally {
      setBusy(false);
    }
  }

  if (loading || !me) {
    return (
      <main className="mx-auto max-w-6xl px-4 py-8">
        <p className="text-sm text-[var(--ros-text-muted)]">Chargement de l&apos;espace...</p>
      </main>
    );
  }

  const activeRestaurant =
    me.restaurants.find((r) => r.id === me.activeRestaurantId) ?? null;

  return (
    <div className="min-h-screen bg-[var(--ros-bg)] lg:grid lg:grid-cols-[248px_1fr]">
      {/* Navigation latérale desktop (>1000px) et barre horizontale mobile (<=1000px) — V0.4 */}
      <aside className="border-b border-[var(--ros-border)] bg-[var(--ros-surface)] p-4 lg:border-r lg:border-b-0">
        <div className="flex items-center justify-between lg:flex-col lg:items-start lg:gap-2">
          <div className="flex items-center gap-2">
            <span className="inline-block h-2.5 w-2.5 rounded-full bg-[var(--ros-brand-primary)]" />
            <span className="text-base font-semibold text-[var(--ros-ink)]">Restaurant OS</span>
          </div>
          <NeutralBadge>Périmètre L01</NeutralBadge>
        </div>

        <nav
          aria-label="Navigation principale"
          className="mt-4 flex gap-2 overflow-x-auto pb-1 lg:flex-col lg:overflow-visible"
        >
          <Link
            href="/app"
            className="whitespace-nowrap rounded-[11px] bg-[#F1EDFF] px-3 py-2 text-sm font-medium text-[#5E45BD]"
          >
            Contexte &amp; Sécurité
          </Link>
          <Link
            href="/app/onboarding"
            className="whitespace-nowrap rounded-[11px] px-3 py-2 text-sm font-medium text-[var(--ros-text-muted)] hover:bg-[var(--ros-bg)] hover:text-[var(--ros-ink)]"
          >
            Nouvelle org / resto
          </Link>
        </nav>

        <div className="mt-4 border-t border-[var(--ros-border)] pt-4">
          <p className="truncate text-xs font-medium text-[var(--ros-ink)]">{me.user.name}</p>
          <p className="truncate text-xs text-[var(--ros-text-muted)]">{me.user.email}</p>
          <ActionButton
            variant="secondary"
            onClick={handleLogout}
            disabled={busy}
            className="mt-3 w-full"
          >
            Déconnexion
          </ActionButton>
        </div>
      </aside>

      <main className="mx-auto flex w-full max-w-5xl flex-col gap-6 p-4 sm:p-6">
        <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold text-[var(--ros-ink)]">
              Contexte établissement &amp; Sécurité
            </h1>
            <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
              Gestion de votre identité, du restaurant actif et du second facteur TOTP (L01).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            {me.user.twoFactorEnabled ? (
              <StatusBadge variant="success">2FA TOTP activé</StatusBadge>
            ) : (
              <StatusBadge variant="pending">2FA non activé</StatusBadge>
            )}
          </div>
        </header>

        {feedback ? (
          <AlertBanner variant={feedback.type}>{feedback.message}</AlertBanner>
        ) : null}

        <section className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <Card>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Restaurant actif ({me.restaurants.length})
            </h2>
            {me.restaurants.length === 0 ? (
              <div className="mt-3 flex flex-col gap-3">
                <p className="text-sm text-[var(--ros-text-muted)]">
                  Aucun établissement configuré pour le moment.
                </p>
                <Link
                  href="/app/onboarding"
                  className="inline-flex min-h-[40px] items-center justify-center rounded-[11px] bg-[var(--ros-brand-primary)] px-4 text-sm font-medium text-white"
                >
                  Créer une organisation et un restaurant
                </Link>
              </div>
            ) : (
              <div className="mt-3 flex flex-col gap-4">
                <div>
                  <label
                    htmlFor="active-restaurant-select"
                    className="block text-xs font-medium text-[var(--ros-text-muted)]"
                  >
                    Sélectionner l&apos;établissement courant
                  </label>
                  <select
                    id="active-restaurant-select"
                    value={me.activeRestaurantId ?? ""}
                    disabled={busy}
                    onChange={(e) => handleSwitchRestaurant(e.target.value)}
                    className="mt-1.5 min-h-[42px] w-full rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 text-sm text-[var(--ros-ink)]"
                  >
                    {me.restaurants.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.name} ({r.slug}) — {r.roleCode}
                      </option>
                    ))}
                  </select>
                </div>

                {activeRestaurant ? (
                  <form onSubmit={handleUpdateRestaurant} className="flex flex-col gap-3 border-t border-[var(--ros-border)] pt-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <NeutralBadge>Rôle : {activeRestaurant.roleCode}</NeutralBadge>
                      <StatusBadge variant="pending">Statut : {activeRestaurant.status}</StatusBadge>
                    </div>
                    <FieldInput
                      id="edit-resto-name"
                      label="Nom du restaurant"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      required
                      minLength={2}
                    />
                    <FieldInput
                      id="edit-resto-tz"
                      label="Fuseau horaire IANA"
                      value={editTimezone}
                      onChange={(e) => setEditTimezone(e.target.value)}
                      required
                    />
                    <ActionButton type="submit" disabled={busy}>
                      Enregistrer les modifications
                    </ActionButton>
                  </form>
                ) : null}
              </div>
            )}
          </Card>

          <Card>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Double authentification (TOTP &amp; codes de secours)
            </h2>
            <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
              Recommandée pour protéger le compte propriétaire et requise pour les opérations
              sensibles (DEC-066).
            </p>

            {!me.user.twoFactorEnabled && !totpSetup ? (
              <form onSubmit={handleStartTwoFactor} className="mt-4 flex flex-col gap-3">
                <FieldInput
                  id="twofa-password"
                  label="Confirmez votre mot de passe actuel"
                  type="password"
                  required
                  value={twoFaPassword}
                  onChange={(e) => setTwoFaPassword(e.target.value)}
                />
                <ActionButton type="submit" disabled={busy}>
                  Configurer le 2FA TOTP
                </ActionButton>
              </form>
            ) : null}

            {totpSetup ? (
              <div className="mt-4 flex flex-col gap-3">
                <AlertBanner variant="pending" title="Configuration TOTP en attente">
                  Ajoutez l&apos;URI dans votre application TOTP puis saisissez un code à 6 chiffres
                  pour finaliser l&apos;activation.
                </AlertBanner>
                <div className="rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3">
                  <p className="text-xs font-medium text-[var(--ros-text-muted)]">URI TOTP</p>
                  <code className="mt-1 block break-all text-xs text-[var(--ros-ink)]">
                    {totpSetup.totpURI}
                  </code>
                </div>

                <div className="rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3">
                  <p className="text-xs font-medium text-[var(--ros-text-muted)]">
                    Codes de secours (usage unique — sauvegardez-les maintenant)
                  </p>
                  <ul className="mt-2 grid grid-cols-2 gap-1.5 font-mono text-xs text-[var(--ros-ink)]">
                    {totpSetup.backupCodes.map((code) => (
                      <li key={code}>{code}</li>
                    ))}
                  </ul>
                </div>

                {!me.user.twoFactorEnabled ? (
                  <form onSubmit={handleVerifyTotp} className="flex flex-col gap-3">
                    <FieldInput
                      id="verify-totp-code"
                      label="Code TOTP à 6 chiffres"
                      inputMode="numeric"
                      maxLength={6}
                      required
                      value={totpVerifyCode}
                      onChange={(e) => setTotpVerifyCode(e.target.value)}
                      placeholder="123456"
                    />
                    <ActionButton type="submit" disabled={busy}>
                      Activer le 2FA
                    </ActionButton>
                  </form>
                ) : null}
              </div>
            ) : null}

            {me.user.twoFactorEnabled && !totpSetup ? (
              <div className="mt-4">
                <AlertBanner variant="success">
                  Votre compte est protégé par TOTP et codes de secours à usage unique.
                </AlertBanner>
              </div>
            ) : null}
          </Card>
        </section>
      </main>
    </div>
  );
}
