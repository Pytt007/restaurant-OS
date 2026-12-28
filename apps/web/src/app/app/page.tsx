"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { DepositSettingsCard } from "@/components/DepositSettingsCard";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import { GoogleReviewSettingsCard } from "@/components/GoogleReviewSettingsCard";
import { RestaurantLogoUploader } from "@/components/RestaurantLogoUploader";
import { TotpQrCard } from "@/components/TotpQrCard";
import {
  clearCachedMeSession,
  getCachedMeSession,
  setCachedMeSession,
} from "@/hooks/useMeSession";
import type { MeResponseData } from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  FieldInput,
  FieldSelect,
  getActionButtonClassName,
  LoadingSkeleton,
  NeutralBadge,
  PageHeader,
  StatusBadge,
} from "@ros/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

interface WidgetSettingsPayload {
  slug: string;
  name: string;
  planCode: "starter" | "pro" | "premium";
  widgetEnabled: boolean;
  publicDescription: string | null;
  widgetAllowedOrigins: string[];
  frameAncestors: string;
  publicBookingPath: string;
  widgetEmbedPath: string | null;
}

function roleLabelFr(roleCode: string): string {
  switch (roleCode) {
    case "owner":
      return "Propriétaire";
    case "manager":
      return "Manager";
    case "receptionist":
      return "Réceptionniste";
    case "custom":
      return "Personnalisé";
    default:
      return roleCode;
  }
}

function restaurantStatusLabelFr(status: string): string {
  switch (status) {
    case "active":
      return "Actif";
    case "draft":
      return "Brouillon";
    case "suspended":
      return "Suspendu";
    case "closed":
      return "Fermé";
    default:
      return status;
  }
}

export default function AppWorkspacePage() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponseData | null>(() => getCachedMeSession());
  const [, setLoading] = useState<boolean>(() => getCachedMeSession() === null);
  const [feedback, setFeedback] = useState<{ type: "success" | "danger"; message: string } | null>(
    null,
  );

  // État édition basique restaurant actif
  const [editName, setEditName] = useState(() => {
    const cached = getCachedMeSession();
    const active = cached?.restaurants.find((r) => r.id === cached.activeRestaurantId);
    return active?.name ?? "";
  });
  const [editTimezone, setEditTimezone] = useState(() => {
    const cached = getCachedMeSession();
    const active = cached?.restaurants.find((r) => r.id === cached.activeRestaurantId);
    return active?.timezone ?? "Africa/Abidjan";
  });

  // État page publique & widget intégrable (P1-5)
  const [widgetSettings, setWidgetSettings] = useState<WidgetSettingsPayload | null>(null);
  const [publicDescription, setPublicDescription] = useState("");
  const [originsText, setOriginsText] = useState("");
  const [savingWidget, setSavingWidget] = useState(false);

  // État activation 2FA TOTP + codes de secours
  const [twoFaPassword, setTwoFaPassword] = useState("");
  const [totpSetup, setTotpSetup] = useState<{ totpURI: string; backupCodes: string[] } | null>(
    null,
  );
  const [totpVerifyCode, setTotpVerifyCode] = useState("");
  const [busy, setBusy] = useState(false);

  async function loadWidgetSettings(restaurantId: string) {
    try {
      const res = await fetch(`/api/v1/restaurants/${restaurantId}/widget-settings`, {
        cache: "no-store",
      });
      if (!res.ok) {
        setWidgetSettings(null);
        return;
      }
      const json = (await res.json()) as { data?: WidgetSettingsPayload };
      if (json.data) {
        setWidgetSettings(json.data);
        setPublicDescription(json.data.publicDescription ?? "");
        setOriginsText(json.data.widgetAllowedOrigins.join("\n"));
      }
    } catch {
      setWidgetSettings(null);
    }
  }

  async function loadMe() {
    const res = await fetch("/api/v1/me", { cache: "no-store" });
    if (res.status === 401) {
      clearCachedMeSession();
      router.push("/connexion");
      return;
    }
    const json = (await res.json()) as { data: MeResponseData };
    setCachedMeSession(json.data);
    setMe(json.data);
    const active = json.data.restaurants.find((r) => r.id === json.data.activeRestaurantId);
    if (active) {
      setEditName(active.name);
      setEditTimezone(active.timezone);
      const canReadWidget =
        active.permissions.length > 0
          ? active.permissions.includes("table:read") || active.permissions.includes("schedule:write")
          : active.roleCode === "owner" || active.roleCode === "manager";
      if (canReadWidget) {
        await loadWidgetSettings(active.id);
      } else {
        setWidgetSettings(null);
      }
    } else {
      setWidgetSettings(null);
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

  async function handleSaveWidgetSettings(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!me?.activeRestaurantId || !widgetSettings) return;
    setFeedback(null);
    setSavingWidget(true);
    try {
      const parsedOrigins = widgetSettings.widgetEnabled
        ? originsText
            .split(/[\n,;]+/)
            .map((line) => line.trim())
            .filter(Boolean)
        : [];
      const res = await fetch(
        `/api/v1/restaurants/${me.activeRestaurantId}/widget-settings`,
        {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            publicDescription: publicDescription.trim() || null,
            widgetAllowedOrigins: parsedOrigins,
          }),
        },
      );
      const json = (await res.json()) as {
        data?: WidgetSettingsPayload;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        setFeedback({
          type: "danger",
          message:
            json.error?.message ?? "Impossible d'enregistrer les paramètres publics et widget.",
        });
        return;
      }
      setWidgetSettings(json.data);
      setPublicDescription(json.data.publicDescription ?? "");
      setOriginsText(json.data.widgetAllowedOrigins.join("\n"));
      setFeedback({
        type: "success",
        message: "Paramètres de la page publique et du widget enregistrés.",
      });
    } finally {
      setSavingWidget(false);
    }
  }

  async function copyToClipboard(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      setFeedback({ type: "success", message: `${label} copié dans le presse-papiers.` });
    } catch {
      setFeedback({
        type: "danger",
        message: "Copie bloquée par le navigateur : sélectionnez et copiez le lien manuellement.",
      });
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

  if (!me) {
    return (
      <div className="flex flex-col gap-4" aria-label="Chargement de l'espace">
        <Card className="flex flex-col gap-3">
          <LoadingSkeleton className="h-6 w-64" />
          <LoadingSkeleton className="h-4 w-80 max-w-full" />
        </Card>
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
          <Card className="flex flex-col gap-3">
            <LoadingSkeleton className="h-5 w-44" />
            <LoadingSkeleton className="h-24 w-full" />
          </Card>
          <Card className="flex flex-col gap-3">
            <LoadingSkeleton className="h-5 w-44" />
            <LoadingSkeleton className="h-24 w-full" />
          </Card>
        </div>
      </div>
    );
  }

  const activeRestaurant =
    me.restaurants.find((r) => r.id === me.activeRestaurantId) ?? null;

  const activePermissions = activeRestaurant?.permissions ?? [];
  const canEditRestaurant = Boolean(activeRestaurant && activeRestaurant.roleCode === "owner");
  const canEditSettings = activeRestaurant
    ? activePermissions.length > 0
      ? activePermissions.includes("schedule:write")
      : activeRestaurant.roleCode === "owner" || activeRestaurant.roleCode === "manager"
    : false;
  const isRestaurantDirty = Boolean(
    canEditRestaurant &&
      activeRestaurant &&
      (editName.trim() !== activeRestaurant.name || editTimezone.trim() !== activeRestaurant.timezone),
  );
  const isWidgetDirty = Boolean(
    canEditSettings &&
      widgetSettings &&
      (publicDescription.trim() !== (widgetSettings.publicDescription ?? "").trim() ||
        (widgetSettings.widgetEnabled &&
          originsText.trim() !== widgetSettings.widgetAllowedOrigins.join("\n").trim())),
  );
  const canManageBilling = activeRestaurant
    ? activePermissions.length > 0
      ? activePermissions.includes("billing:change")
      : activeRestaurant.isPrimaryOwner
    : false;
  const currentOrigin =
    typeof window !== "undefined" ? window.location.origin : "";
  const fullPublicUrl = widgetSettings
    ? `${currentOrigin}${widgetSettings.publicBookingPath}`
    : activeRestaurant
      ? `${currentOrigin}/r/${activeRestaurant.slug}`
      : "";
  const fullWidgetUrl =
    widgetSettings && widgetSettings.widgetEmbedPath
      ? `${currentOrigin}${widgetSettings.widgetEmbedPath}`
      : null;
  const widgetIframeSnippet = fullWidgetUrl
    ? `<iframe src="${fullWidgetUrl}" title="Réserver — ${widgetSettings?.name ?? activeRestaurant?.name ?? "Restaurant"}" width="100%" height="720" style="border:0;border-radius:15px;" loading="lazy"></iframe>`
    : null;

  return (
    <AppShellL02 me={me}>
        <PageHeader
          eyebrow="Paramètres"
          title="Profil & sécurité"
          description="Gérez votre établissement actif, votre lien de réservation et la double authentification."
          actions={
            me.user.twoFactorEnabled ? (
              <StatusBadge variant="success">2FA TOTP activé</StatusBadge>
            ) : (
              <StatusBadge variant="pending">2FA non activé</StatusBadge>
            )
          }
        />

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
                <div className="flex flex-wrap gap-2">
                  <Link
                    href="/app/onboarding"
                    className={getActionButtonClassName("primary")}
                  >
                    Créer une organisation et un restaurant
                  </Link>
                  <Link
                    href="/invitations/rejoindre"
                    className={getActionButtonClassName("secondary")}
                  >
                    Accepter une invitation →
                  </Link>
                </div>
              </div>
            ) : (
              <div className="mt-3 flex flex-col gap-4">
                <FieldSelect
                  id="active-restaurant-select"
                  label="Sélectionner l'établissement courant"
                  labelSize="xs"
                  value={me.activeRestaurantId ?? ""}
                  disabled={busy}
                  onChange={(e) => handleSwitchRestaurant(e.target.value)}
                >
                  {me.restaurants.map((r) => (
                    <option key={r.id} value={r.id}>
                      {r.name} ({r.slug}) — {roleLabelFr(r.roleCode)}
                    </option>
                  ))}
                </FieldSelect>

                {activeRestaurant ? (
                  <form onSubmit={handleUpdateRestaurant} className="flex flex-col gap-3 border-t border-[var(--ros-border)] pt-3">
                    <div className="flex flex-wrap items-center gap-2">
                      <NeutralBadge>Rôle : {roleLabelFr(activeRestaurant.roleCode)}</NeutralBadge>
                      <StatusBadge
                        variant={
                          activeRestaurant.status === "active"
                            ? "success"
                            : activeRestaurant.status === "draft"
                              ? "pending"
                              : "danger"
                        }
                      >
                        Statut : {restaurantStatusLabelFr(activeRestaurant.status)}
                      </StatusBadge>
                      {activeRestaurant.status === "active" ? (
                        <a
                          href={`/r/${activeRestaurant.slug}`}
                          target="_blank"
                          rel="noreferrer"
                          className={getActionButtonClassName("secondary", "min-h-[32px] px-3 py-1 text-xs")}
                        >
                          Page de réservation (/r/{activeRestaurant.slug}) ↗
                        </a>
                      ) : null}
                    </div>
                    <FieldInput
                      id="edit-resto-name"
                      label="Nom du restaurant"
                      value={editName}
                      onChange={(e) => setEditName(e.target.value)}
                      disabled={!canEditRestaurant}
                      required
                      minLength={2}
                    />
                    <FieldInput
                      id="edit-resto-tz"
                      label="Fuseau horaire IANA"
                      value={editTimezone}
                      onChange={(e) => setEditTimezone(e.target.value)}
                      disabled={!canEditRestaurant}
                      required
                    />
                    {canEditRestaurant ? (
                      <div className="flex flex-wrap items-center gap-2">
                        <ActionButton type="submit" disabled={busy}>
                          Enregistrer les modifications
                        </ActionButton>
                        {isRestaurantDirty ? (
                          <StatusBadge variant="pending">Modifications non enregistrées</StatusBadge>
                        ) : null}
                      </div>
                    ) : (
                      <p className="text-xs text-[var(--ros-text-muted)]">
                        Modification réservée au propriétaire.
                      </p>
                    )}
                  </form>
                ) : null}

                {activeRestaurant ? (
                  <>
                    <RestaurantLogoUploader
                      restaurantId={activeRestaurant.id}
                      restaurantName={activeRestaurant.name}
                      logoUrl={activeRestaurant.logoUrl}
                      canEdit={canEditRestaurant || canEditSettings}
                      onChanged={async () => {
                        clearCachedMeSession();
                        await loadMe();
                      }}
                    />
                    <GoogleReviewSettingsCard
                      restaurantId={activeRestaurant.id}
                      canEdit={canEditRestaurant || canEditSettings}
                    />
                    <DepositSettingsCard
                      restaurantId={activeRestaurant.id}
                      canEditPolicy={canEditRestaurant || canEditSettings}
                      isPrimaryOwner={Boolean(activeRestaurant.isPrimaryOwner)}
                    />
                  </>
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
              sensibles.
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
                  Scannez le QR Code ci-dessous dans votre application d&apos;authentification puis
                  saisissez un code à 6 chiffres pour finaliser l&apos;activation.
                </AlertBanner>
                <TotpQrCard
                  totpURI={totpSetup.totpURI}
                  backupCodes={totpSetup.backupCodes}
                />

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

        {/* P1-5 : Page publique de réservation, description & Widget intégrable selon la formule */}
        {activeRestaurant && widgetSettings ? (
          <Card>
            <div className="flex flex-wrap items-start justify-between gap-3">
              <div>
                <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                  Page publique de réservation &amp; Widget intégrable
                </h2>
                <p className="mt-1 text-xs text-[var(--ros-text-muted)]">
                  Partagez votre lien public de réservation sans compte client, personnalisez votre
                  présentation et configurez les origines autorisées du widget.
                </p>
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <NeutralBadge>Formule {widgetSettings.planCode.toUpperCase()}</NeutralBadge>
                <StatusBadge variant={activeRestaurant.status === "active" ? "success" : "pending"}>
                  {activeRestaurant.status === "active"
                    ? "Réservations publiques ouvertes"
                    : "Brouillon — page publique fermée"}
                </StatusBadge>
              </div>
            </div>

            {activeRestaurant.status !== "active" ? (
              <div className="mt-4">
                <AlertBanner variant="pending" title="Établissement non encore activé">
                  Votre lien public ci-dessous ne sera accessible aux clients qu&apos;après
                  activation de l&apos;établissement (horaires, zones et tables configurés).
                  {canManageBilling ? (
                    <>
                      {" "}
                      <Link href="/app/abonnement" className="font-semibold underline">
                        Activer l&apos;établissement →
                      </Link>
                    </>
                  ) : null}
                </AlertBanner>
              </div>
            ) : null}

            <div className="mt-4 grid grid-cols-1 gap-4 lg:grid-cols-2">
              <div className="flex flex-col gap-3 rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-4">
                <p className="text-xs font-semibold text-[var(--ros-ink)]">
                  Lien public de réservation
                </p>
                <code className="block break-all rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-2 text-xs text-[var(--ros-ink)]">
                  {fullPublicUrl}
                </code>
                <div className="flex flex-wrap gap-2">
                  <ActionButton
                    variant="secondary"
                    onClick={() => void copyToClipboard(fullPublicUrl, "Lien public")}
                  >
                    Copier le lien public
                  </ActionButton>
                  {activeRestaurant.status === "active" ? (
                    <Link
                      href={widgetSettings.publicBookingPath}
                      target="_blank"
                      rel="noopener noreferrer"
                      className={getActionButtonClassName("secondary")}
                    >
                      Ouvrir la page publique ↗
                    </Link>
                  ) : null}
                </div>

                <div className="border-t border-[var(--ros-border)] pt-3">
                  <p className="text-xs font-semibold text-[var(--ros-ink)]">
                    Widget intégrable (iframe)
                  </p>
                  {widgetSettings.widgetEnabled && fullWidgetUrl && widgetIframeSnippet ? (
                    <div className="mt-2 flex flex-col gap-2">
                      <code className="block break-all rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-2 text-xs text-[var(--ros-ink)]">
                        {fullWidgetUrl}
                      </code>
                      <div className="flex flex-wrap gap-2">
                        <ActionButton
                          variant="secondary"
                          onClick={() => void copyToClipboard(fullWidgetUrl, "URL du widget")}
                        >
                          Copier l&apos;URL widget
                        </ActionButton>
                        <ActionButton
                          variant="secondary"
                          onClick={() =>
                            void copyToClipboard(widgetIframeSnippet, "Code d'intégration iframe")
                          }
                        >
                          Copier le code iframe
                        </ActionButton>
                      </div>
                      <p className="text-[11px] text-[var(--ros-text-muted)]">
                        Politique CSP active :{" "}
                        <code className="font-mono">{widgetSettings.frameAncestors}</code>
                      </p>
                    </div>
                  ) : (
                    <div className="mt-2">
                      <AlertBanner variant="pending">
                        Le widget intégrable est réservé aux formules Pro et Premium. En Starter,
                        votre page publique <code className="font-mono">{widgetSettings.publicBookingPath}</code>{" "}
                        reste entièrement utilisable.
                      </AlertBanner>
                    </div>
                  )}
                </div>
              </div>

              <form onSubmit={handleSaveWidgetSettings} className="flex flex-col gap-3">
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="public-description-input"
                    className="text-sm font-medium text-[var(--ros-ink)]"
                  >
                    Description publique de l&apos;établissement
                  </label>
                  <textarea
                    id="public-description-input"
                    rows={3}
                    maxLength={400}
                    disabled={!canEditSettings || savingWidget}
                    value={publicDescription}
                    onChange={(e) => setPublicDescription(e.target.value)}
                    placeholder="Ex. Cuisine ivoirienne contemporaine face à la lagune, terrasse ombragée et salon privé."
                    className="w-full rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-2 text-sm text-[var(--ros-ink)] outline-none focus:border-[var(--ros-brand-primary)] disabled:opacity-60"
                  />
                  <span className="text-xs text-[var(--ros-text-muted)]">
                    Affichée sur votre page de réservation publique ({publicDescription.length}/400
                    caractères).
                  </span>
                </div>

                {widgetSettings.widgetEnabled ? (
                  <div className="flex flex-col gap-1.5">
                    <label
                      htmlFor="widget-origins-input"
                      className="text-sm font-medium text-[var(--ros-ink)]"
                    >
                      Origines autorisées pour le widget (1 URL par ligne)
                    </label>
                    <textarea
                      id="widget-origins-input"
                      rows={3}
                      disabled={!canEditSettings || savingWidget}
                      value={originsText}
                      onChange={(e) => setOriginsText(e.target.value)}
                      placeholder={"https://mon-restaurant.ci\nhttps://www.mon-restaurant.ci"}
                      className="w-full rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 py-2 font-mono text-xs text-[var(--ros-ink)] outline-none focus:border-[var(--ros-brand-primary)] disabled:opacity-60"
                    />
                    <span className="text-xs text-[var(--ros-text-muted)]">
                      Origines HTTPS exactes autorisées à intégrer votre widget (zéro wildcard
                      « * »).
                    </span>
                  </div>
                ) : null}

                {canEditSettings ? (
                  <div className="flex flex-wrap items-center gap-2">
                    <ActionButton type="submit" disabled={savingWidget}>
                      {savingWidget
                        ? "Enregistrement..."
                        : "Enregistrer les paramètres publics & widget"}
                    </ActionButton>
                    {isWidgetDirty ? (
                      <StatusBadge variant="pending">Modifications non enregistrées</StatusBadge>
                    ) : null}
                  </div>
                ) : (
                  <p className="text-xs text-[var(--ros-text-muted)]">
                    Permission <code className="font-mono">schedule:write</code> requise pour
                    modifier la description publique ou les origines widget.
                  </p>
                )}
              </form>
            </div>
          </Card>
        ) : null}

        <FloatingFeedbackToast
          variant={feedback?.type ?? "success"}
          message={feedback?.message}
          onDismiss={() => setFeedback(null)}
        />
    </AppShellL02>
  );
}
