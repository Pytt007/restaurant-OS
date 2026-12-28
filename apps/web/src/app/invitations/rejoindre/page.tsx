"use client";

import { AuthShell } from "@/components/AuthShell";
import { clearCachedMeSession } from "@/hooks/useMeSession";
import { useI18n } from "@/lib/i18n";
import {
  clearPendingInvitationToken,
  consumePendingInvitationToken,
  extractInvitationToken,
  storePendingInvitationToken,
} from "@/lib/invitation-client";
import {
  ActionButton,
  AlertBanner,
  Card,
  FieldInput,
  getActionButtonClassName,
  NeutralBadge,
  StatusBadge,
} from "@ros/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";

interface InvitationPreviewValid {
  status: "valid";
  restaurantName: string;
  roleLabel: string;
  roleCode: string;
  expiresAt: string;
  recipientMasked: string;
  recipientIsEmail: boolean;
  authenticatedUser: {
    emailMasked: string;
    matchesRecipient: boolean;
  } | null;
}

interface InvitationPreviewError {
  status: "invalid" | "expired" | "already_used" | "revoked" | "restaurant_unavailable";
  message: string;
}

type InvitationPreviewPayload = InvitationPreviewValid | InvitationPreviewError;

function formatExpiryFr(iso: string): string {
  try {
    return new Intl.DateTimeFormat("fr-FR", {
      day: "2-digit",
      month: "long",
      year: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(new Date(iso));
  } catch {
    return iso.slice(0, 16).replace("T", " ");
  }
}

/**
 * Page dédiée d'acceptation d'invitation collaborateur (`/invitations/rejoindre`, P0-2).
 *
 * Sécurité :
 * - Lit le jeton depuis le fragment `#token=...` (jamais transmis dans les logs HTTP serveur)
 *   puis efface immédiatement le fragment de la barre d'adresse via `history.replaceState`.
 * - Conserve le jeton uniquement dans un `useRef` en mémoire volatile (jamais affiché dans le DOM,
 *   jamais stocké dans `localStorage`).
 * - Utilise exclusivement l'en-tête HTTP `X-Invitation-Token` vers `/api/v1/invitations/preview`
 *   et `/api/v1/invitations/accept`.
 */
export default function RejoindreInvitationPage() {
  const router = useRouter();
  const { tr } = useI18n();
  const tokenRef = useRef<string | null>(null);

  const [phase, setPhase] = useState<
    "loading" | "needs_token" | "valid" | "error_state" | "accepted"
  >("loading");
  const [preview, setPreview] = useState<InvitationPreviewValid | null>(null);
  const [errorState, setErrorState] = useState<InvitationPreviewError | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [acceptedInfo, setAcceptedInfo] = useState<{
    restaurantName: string;
    roleLabel: string;
    landingPath: string;
  } | null>(null);
  const [manualInput, setManualInput] = useState("");
  const [busy, setBusy] = useState(false);

  const loadPreview = useCallback(async (rawToken: string) => {
    setPhase("loading");
    setActionError(null);
    setErrorState(null);
    try {
      const res = await fetch("/api/v1/invitations/preview", {
        method: "POST",
        headers: {
          "x-invitation-token": rawToken,
        },
        cache: "no-store",
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: InvitationPreviewPayload;
        error?: { message?: string };
      };
      if (!res.ok || !json.data) {
        tokenRef.current = null;
        setPreview(null);
        setErrorState({
          status: "invalid",
          message: json.error?.message ?? "Impossible de vérifier cette invitation.",
        });
        setPhase("error_state");
        return;
      }

      if (json.data.status === "valid") {
        tokenRef.current = rawToken;
        setPreview(json.data);
        setPhase("valid");
      } else {
        tokenRef.current = null;
        clearPendingInvitationToken();
        setPreview(null);
        setErrorState(json.data);
        setPhase("error_state");
      }
    } catch {
      setErrorState({
        status: "invalid",
        message: "Erreur réseau lors de la vérification du lien d'invitation.",
      });
      setPhase("error_state");
    }
  }, []);

  useEffect(() => {
    if (typeof window === "undefined") return;
    const rawHash = window.location.hash;
    const fromHash = extractInvitationToken(rawHash);
    if (rawHash) {
      // Efface immédiatement le fragment de la barre d'adresse et de l'historique navigateur
      window.history.replaceState(null, "", "/invitations/rejoindre");
    }
    const fromStorage = consumePendingInvitationToken();
    const initialToken = fromHash ?? fromStorage;

    if (initialToken) {
      void loadPreview(initialToken);
    } else {
      setPhase("needs_token");
    }
  }, [loadPreview]);

  async function handleManualSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const extracted = extractInvitationToken(manualInput);
    setManualInput("");
    if (!extracted) {
      setActionError("Lien ou jeton d'invitation invalide. Vérifiez le lien transmis par votre responsable.");
      return;
    }
    await loadPreview(extracted);
  }

  function handleNavigateAuth(target: "/connexion" | "/inscription") {
    const token = tokenRef.current;
    if (token) {
      storePendingInvitationToken(token);
    }
    router.push(`${target}?next=${encodeURIComponent("/invitations/rejoindre")}`);
  }

  async function handleSwitchAccount() {
    const token = tokenRef.current;
    setBusy(true);
    setActionError(null);
    try {
      if (token) {
        storePendingInvitationToken(token);
      }
      clearCachedMeSession();
      await fetch("/api/auth/sign-out", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({}),
      });
      router.push(`/connexion?next=${encodeURIComponent("/invitations/rejoindre")}`);
    } finally {
      setBusy(false);
    }
  }

  async function handleAccept() {
    const token = tokenRef.current;
    if (!token) {
      setPhase("needs_token");
      return;
    }
    setBusy(true);
    setActionError(null);
    try {
      const res = await fetch("/api/v1/invitations/accept", {
        method: "POST",
        headers: {
          "x-invitation-token": token,
        },
        cache: "no-store",
      });
      const json = (await res.json().catch(() => ({}))) as {
        data?: {
          restaurantId: string;
          restaurantName: string;
          roleLabel: string;
          landingPath?: string;
          status: "accepted";
        };
        error?: { code?: string; message?: string };
      };

      if (res.status === 401) {
        handleNavigateAuth("/connexion");
        return;
      }

      if (res.status === 410) {
        tokenRef.current = null;
        clearPendingInvitationToken();
        setPreview(null);
        setErrorState({
          status: "expired",
          message: json.error?.message ?? "Cette invitation est expirée, révoquée ou déjà utilisée.",
        });
        setPhase("error_state");
        return;
      }

      if (!res.ok || !json.data) {
        setActionError(json.error?.message ?? "Impossible d'accepter cette invitation.");
        return;
      }

      tokenRef.current = null;
      clearPendingInvitationToken();
      clearCachedMeSession();
      const targetPath = json.data.landingPath || "/app/vue-ensemble";
      setAcceptedInfo({
        restaurantName: json.data.restaurantName,
        roleLabel: json.data.roleLabel,
        landingPath: targetPath,
      });
      setPhase("accepted");
      router.push(targetPath);
    } catch {
      setActionError("Erreur réseau lors de l'acceptation de l'invitation.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthShell
      asideBadge={tr("Invitation équipe", "Team invitation")}
      asideTitle={tr(
        "Rejoignez votre établissement en un clic.",
        "Join your restaurant team in one click.",
      )}
      asideDescription={tr(
        "Votre responsable vous a attribué un rôle dédié : acceptez votre invitation pour accéder directement au service.",
        "Your manager assigned you a dedicated role: accept your invitation to access service operations directly.",
      )}
      topAction={
        <NeutralBadge>{tr("Invitation collaborateur", "Staff invitation")}</NeutralBadge>
      }
    >
      <Card className="ros-anim-card p-6 sm:p-7">
        {phase === "loading" ? (
          <div className="space-y-2">
            <h1 className="text-xl font-semibold text-[var(--ros-ink)]">
              {tr("Vérification de votre invitation…", "Verifying your invitation…")}
            </h1>
            <p className="text-sm text-[var(--ros-text-muted)]">
              {tr(
                "Contrôle sécurisé de la validité de votre lien d'accès.",
                "Securely checking the validity of your access link.",
              )}
            </p>
          </div>
        ) : phase === "accepted" && acceptedInfo ? (
          <div className="space-y-4">
            <StatusBadge variant="success">Invitation acceptée</StatusBadge>
            <h1 className="text-xl font-semibold text-[var(--ros-ink)]">
              Bienvenue chez {acceptedInfo.restaurantName}
            </h1>
            <p className="text-sm text-[var(--ros-text-muted)]">
              Vous avez rejoint l&apos;équipe avec le rôle{" "}
              <strong className="text-[var(--ros-ink)]">{acceptedInfo.roleLabel}</strong>.
              Redirection vers votre espace…
            </p>
            <div>
              <Link href={acceptedInfo.landingPath} className={getActionButtonClassName("primary")}>
                Ouvrir l&apos;espace restaurant →
              </Link>
            </div>
          </div>
        ) : phase === "valid" && preview ? (
          <div className="space-y-5">
            <div>
              <StatusBadge variant="success">Invitation valide</StatusBadge>
              <h1 className="mt-3 text-xl font-semibold text-[var(--ros-ink)]">
                Rejoindre {preview.restaurantName}
              </h1>
              <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
                Vous avez été invité(e) à rejoindre cet établissement existant sans avoir à créer
                votre propre restaurant.
              </p>
            </div>

            <dl className="divide-y divide-[var(--ros-border)] rounded-[var(--ros-radius-control)] border border-[var(--ros-border)] bg-[var(--ros-bg)] px-4 text-sm">
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-[var(--ros-text-muted)]">Établissement</dt>
                <dd className="font-semibold text-[var(--ros-ink)]">{preview.restaurantName}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-[var(--ros-text-muted)]">Rôle attribué</dt>
                <dd className="font-semibold text-[var(--ros-ink)]">{preview.roleLabel}</dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-[var(--ros-text-muted)]">Destinataire</dt>
                <dd className="font-mono text-xs text-[var(--ros-ink)]">
                  {preview.recipientMasked}
                </dd>
              </div>
              <div className="flex items-center justify-between gap-3 py-2.5">
                <dt className="text-[var(--ros-text-muted)]">Validité jusqu&apos;au</dt>
                <dd className="text-right text-xs text-[var(--ros-ink)]">
                  {formatExpiryFr(preview.expiresAt)}
                </dd>
              </div>
            </dl>

            {actionError ? <AlertBanner variant="danger">{actionError}</AlertBanner> : null}

            {!preview.authenticatedUser ? (
              <div className="space-y-3">
                <p className="text-xs leading-relaxed text-[var(--ros-text-muted)]">
                  Connectez-vous à votre compte DJI&apos;DÈDI ou créez un compte avec l&apos;adresse
                  invitée (<span className="font-mono">{preview.recipientMasked}</span>) pour
                  accepter l&apos;accès.
                </p>
                <div className="flex flex-col gap-2 sm:flex-row">
                  <ActionButton
                    variant="primary"
                    disabled={busy}
                    onClick={() => handleNavigateAuth("/connexion")}
                    className="flex-1"
                  >
                    Se connecter pour accepter
                  </ActionButton>
                  <ActionButton
                    variant="secondary"
                    disabled={busy}
                    onClick={() => handleNavigateAuth("/inscription")}
                    className="flex-1"
                  >
                    Créer un compte
                  </ActionButton>
                </div>
              </div>
            ) : !preview.authenticatedUser.matchesRecipient ? (
              <div className="space-y-3">
                <AlertBanner variant="pending" title="Compte connecté différent">
                  Vous êtes actuellement connecté(e) avec{" "}
                  <span className="font-mono">{preview.authenticatedUser.emailMasked}</span>, alors
                  que cette invitation est destinée à{" "}
                  <span className="font-mono">{preview.recipientMasked}</span>.
                </AlertBanner>
                <ActionButton
                  variant="primary"
                  disabled={busy}
                  onClick={() => void handleSwitchAccount()}
                  className="w-full"
                >
                  {busy ? "Déconnexion…" : "Changer de compte pour accepter"}
                </ActionButton>
              </div>
            ) : (
              <div className="space-y-3">
                <p className="text-xs text-[var(--ros-text-muted)]">
                  Connecté(e) en tant que{" "}
                  <span className="font-mono text-[var(--ros-ink)]">
                    {preview.authenticatedUser.emailMasked}
                  </span>
                  .
                </p>
                <ActionButton
                  variant="primary"
                  disabled={busy}
                  onClick={() => void handleAccept()}
                  className="w-full"
                >
                  {busy
                    ? "Validation en cours…"
                    : `Accepter et rejoindre ${preview.restaurantName}`}
                </ActionButton>
              </div>
            )}
          </div>
        ) : phase === "error_state" && errorState ? (
          <div className="space-y-4">
            <StatusBadge variant="danger">
              {errorState.status === "expired"
                ? "Invitation expirée"
                : errorState.status === "already_used"
                  ? "Déjà utilisée"
                  : errorState.status === "revoked"
                    ? "Invitation révoquée"
                    : "Lien invalide"}
            </StatusBadge>
            <h1 className="text-xl font-semibold text-[var(--ros-ink)]">
              Impossible d&apos;utiliser cette invitation
            </h1>
            <AlertBanner variant={errorState.status === "expired" ? "pending" : "danger"}>
              {errorState.message}
            </AlertBanner>
            <div className="flex flex-wrap gap-2">
              <ActionButton
                variant="secondary"
                onClick={() => {
                  setErrorState(null);
                  setActionError(null);
                  setPhase("needs_token");
                }}
              >
                Saisir un autre lien
              </ActionButton>
              <Link href="/connexion" className={getActionButtonClassName("primary")}>
                Aller à la connexion
              </Link>
            </div>
          </div>
        ) : (
          <div className="space-y-4">
            <h1 className="text-xl font-semibold text-[var(--ros-ink)]">
              {tr("Rejoindre un restaurant existant", "Join an existing restaurant")}
            </h1>
            <p className="text-sm text-[var(--ros-text-muted)]">
              {tr(
                "Ouvrez le lien d'invitation transmis par votre responsable ou collez-le dans le champ masqué ci-dessous.",
                "Open the invitation link shared by your manager or paste it into the masked field below.",
              )}
            </p>
            {actionError ? <AlertBanner variant="danger">{actionError}</AlertBanner> : null}
            <form onSubmit={handleManualSubmit} className="flex flex-col gap-3">
              <FieldInput
                id="invite-token-input"
                label={tr("Lien ou jeton d'invitation (masqué)", "Invitation link or token (masked)")}
                type="password"
                autoComplete="off"
                required
                value={manualInput}
                onChange={(e) => setManualInput(e.target.value)}
                placeholder={tr(
                  "Collez le lien ou jeton d'invitation…",
                  "Paste your invitation link or token…",
                )}
              />
              <ActionButton type="submit" variant="primary" disabled={busy || !manualInput.trim()}>
                {tr("Vérifier l'invitation", "Verify invitation")}
              </ActionButton>
            </form>
            <div className="border-t border-[var(--ros-border)] pt-3 text-xs text-[var(--ros-text-muted)]">
              {tr("Vous créez votre propre établissement ?", "Setting up your own restaurant?")}{" "}
              <Link
                href="/app/onboarding"
                className="font-semibold text-[var(--ros-brand-primary)] hover:underline"
              >
                {tr("Accéder à l'onboarding →", "Go to onboarding →")}
              </Link>
            </div>
          </div>
        )}
      </Card>
    </AuthShell>
  );
}
