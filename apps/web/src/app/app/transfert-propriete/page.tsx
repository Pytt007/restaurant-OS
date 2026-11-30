"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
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
  LoadingSkeleton,
  NeutralBadge,
  StatusBadge,
} from "@ros/ui";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

interface TransferPayload {
  isPrimaryOwner: boolean;
  isRecipient: boolean;
  currentTransfer: {
    id: string;
    restaurantId: string;
    fromUserId: string;
    fromUserName: string;
    toUserId: string;
    toUserName: string;
    toUserEmail: string;
    state: string;
    initiatedAt: string;
    expiresAt: string;
  } | null;
  eligibleRecipients: Array<{ userId: string; name: string; email: string }>;
}

/**
 * Écran de référence 07 — Transfert de propriété (Design System ClickUp V0.4).
 * Conforme DEC-037, DEC-043 (réauth + TOTP + acceptation bénéficiaire), DEC-046 (48h),
 * DEC-057 (révocation), DEC-067 (procédure exceptionnelle double contrôle Super Admin).
 */
export default function TransfertProprietePage() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponseData | null>(() => getCachedMeSession());
  const [data, setData] = useState<TransferPayload | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "danger"; message: string } | null>(
    null,
  );

  const [toUserId, setToUserId] = useState("");
  const [currentPassword, setCurrentPassword] = useState("");
  const [totpCode, setTotpCode] = useState("");

  async function loadAll() {
    const cached = getCachedMeSession();
    const mePromise = fetch("/api/v1/me", { cache: "no-store" });
    const initialRid = cached?.activeRestaurantId ?? null;
    const initialTransferPromise = initialRid
      ? fetch(`/api/v1/restaurants/${initialRid}/ownership-transfers/current`, {
          cache: "no-store",
        })
      : null;

    const meRes = await mePromise;
    if (meRes.status === 401) {
      clearCachedMeSession();
      router.push("/connexion");
      return;
    }
    const meJson = (await meRes.json()) as { data: MeResponseData };
    setCachedMeSession(meJson.data);
    setMe(meJson.data);

    const rid = meJson.data.activeRestaurantId;
    if (!rid) return;

    const trRes =
      initialTransferPromise && rid === initialRid
        ? await initialTransferPromise
        : await fetch(`/api/v1/restaurants/${rid}/ownership-transfers/current`, {
            cache: "no-store",
          });
    if (trRes.ok) {
      const trJson = (await trRes.json()) as { data: TransferPayload };
      setData(trJson.data);
      if (trJson.data.eligibleRecipients.length > 0 && !toUserId) {
        setToUserId(trJson.data.eligibleRecipients[0]!.userId);
      }
    } else {
      const errJson = (await trRes.json().catch(() => ({}))) as { error?: { message: string } };
      setFeedback({
        type: "danger",
        message: errJson.error?.message ?? "Accès réservé au propriétaire ou bénéficiaire.",
      });
    }
  }

  useEffect(() => {
    loadAll()
      .catch(() =>
        setFeedback({ type: "danger", message: "Erreur de chargement du transfert de propriété." }),
      )
      .finally(() => setLoading(false));
  }, []);

  async function handleInitiate(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!me?.activeRestaurantId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${me.activeRestaurantId}/ownership-transfers`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            toUserId: toUserId.trim(),
            currentPassword,
            totpCode: totpCode.trim(),
          }),
        },
      );
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({
          type: "danger",
          message: json.error?.message ?? "Initiation du transfert refusée.",
        });
        return;
      }
      setCurrentPassword("");
      setTotpCode("");
      setFeedback({
        type: "success",
        message: "Demande de transfert créée (valide 48h). En attente d'acceptation du bénéficiaire.",
      });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke(transferId: string) {
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/ownership-transfers/${transferId}/revoke`, {
        method: "POST",
      });
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Révocation impossible." });
        return;
      }
      setFeedback({ type: "success", message: "Demande de transfert révoquée." });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleAccept(transferId: string) {
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/ownership-transfers/${transferId}/accept`, {
        method: "POST",
      });
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Acceptation refusée." });
        return;
      }
      setFeedback({
        type: "success",
        message: "Transfert finalisé : vous êtes désormais le propriétaire principal.",
      });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  if (!me) {
    return (
      <div className="flex flex-col gap-4" aria-label="Chargement du transfert de propriété">
        <Card className="flex flex-col gap-3">
          <LoadingSkeleton className="h-6 w-52" />
          <LoadingSkeleton className="h-4 w-72 max-w-full" />
        </Card>
      </div>
    );
  }

  if (loading && !data) {
    return (
      <AppShellL02 me={me}>
        <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-2xl font-semibold text-[var(--ros-ink)]">Transfert de propriété</h1>
            <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
              Opération sensible — seuls les propriétaires vérifiés (réauthentification + TOTP) peuvent
              l&apos;initier.
            </p>
          </div>
          <StatusBadge variant="pending">Sécurité renforcée</StatusBadge>
        </header>
        <div
          className="grid grid-cols-1 gap-4 lg:grid-cols-[1.7fr_1fr]"
          aria-label="Chargement des données de transfert"
        >
          <Card className="flex flex-col gap-3">
            <LoadingSkeleton className="h-5 w-48" />
            <LoadingSkeleton className="h-12 w-full" />
            <LoadingSkeleton className="h-24 w-full" />
          </Card>
          <Card className="flex flex-col gap-3">
            <LoadingSkeleton className="h-5 w-36" />
            <LoadingSkeleton className="h-28 w-full" />
          </Card>
        </div>
      </AppShellL02>
    );
  }

  const activeRestaurant =
    me.restaurants.find((r) => r.id === me.activeRestaurantId) ?? null;
  const current = data?.currentTransfer ?? null;
  const currentStep = current ? 3 : 2;

  return (
    <AppShellL02 me={me}>
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--ros-ink)]">Transfert de propriété</h1>
          <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
            Opération sensible — seuls les propriétaires vérifiés (réauthentification + TOTP) peuvent
            l&apos;initier.
          </p>
        </div>
        <StatusBadge variant="pending">Sécurité renforcée</StatusBadge>
      </header>

      {feedback ? <AlertBanner variant={feedback.type}>{feedback.message}</AlertBanner> : null}

      <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1.7fr_1fr]">
        <Card>
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div>
              <p className="text-xs font-medium uppercase tracking-wide text-[var(--ros-brand-primary)]">
                Étape {currentStep} sur 4
              </p>
              <h2 className="mt-1 text-xl font-semibold text-[var(--ros-ink)]">
                {current ? "En attente d'acceptation du bénéficiaire" : "Confirmer votre identité"}
              </h2>
            </div>
            <NeutralBadge>Validité 48h</NeutralBadge>
          </div>

          {/* Stepper 4 étapes conforme à l'écran 07 V0.4 */}
          <ol className="mt-5 grid grid-cols-4 gap-2 text-center text-xs">
            {["Demande", "Vérification", "Acceptation", "Finalisation"].map((label, idx) => {
              const stepNum = idx + 1;
              const done = stepNum <= currentStep;
              return (
                <li key={label} className="flex flex-col items-center gap-1.5">
                  <span
                    className={`flex h-7 w-7 items-center justify-center rounded-full font-semibold ${
                      done
                        ? "bg-[var(--ros-brand-primary)] text-[var(--ros-on-primary)]"
                        : "bg-[var(--ros-bg)] text-[var(--ros-text-muted)]"
                    }`}
                  >
                    {stepNum}
                  </span>
                  <span className="text-[11px] text-[var(--ros-text-muted)]">{label}</span>
                </li>
              );
            })}
          </ol>

          <div className="mt-6 border-t border-[var(--ros-border)] pt-5">
            {current ? (
              <div className="flex flex-col gap-4">
                <AlertBanner variant="pending" title="Transfert en attente d'acceptation">
                  Initié par <strong>{current.fromUserName}</strong> vers{" "}
                  <strong>
                    {current.toUserName} ({current.toUserEmail})
                  </strong>
                  . Expire le{" "}
                  <strong>
                    {new Date(current.expiresAt).toLocaleString("fr-FR", { timeZone: "UTC" })} UTC
                  </strong>
                  .
                </AlertBanner>

                <div className="flex flex-wrap gap-2">
                  {data?.isRecipient ? (
                    <ActionButton
                      variant="primary"
                      disabled={busy}
                      onClick={() => handleAccept(current.id)}
                    >
                      Accepter et devenir propriétaire
                    </ActionButton>
                  ) : null}

                  {data?.isPrimaryOwner ? (
                    <ActionButton
                      variant="danger"
                      disabled={busy}
                      onClick={() => handleRevoke(current.id)}
                    >
                      Révoquer la demande
                    </ActionButton>
                  ) : null}
                </div>
              </div>
            ) : data?.isPrimaryOwner ? (
              <form onSubmit={handleInitiate} className="flex flex-col gap-4">
                {!me.user.twoFactorEnabled ? (
                  <AlertBanner variant="danger" title="TOTP obligatoire">
                    Vous devez d&apos;abord activer la double authentification TOTP dans
                    « Contexte &amp; Sécurité » avant de transférer la propriété.
                  </AlertBanner>
                ) : null}

                {data.eligibleRecipients.length > 0 ? (
                  <FieldSelect
                    id="transfer-recipient"
                    label="Nouveau propriétaire bénéficiaire"
                    value={toUserId}
                    onChange={(e) => setToUserId(e.target.value)}
                  >
                    {data.eligibleRecipients.map((m) => (
                      <option key={m.userId} value={m.userId}>
                        {m.name} ({m.email})
                      </option>
                    ))}
                  </FieldSelect>
                ) : (
                  <FieldInput
                    id="transfer-recipient-id"
                    label="Identifiant utilisateur du bénéficiaire"
                    required
                    value={toUserId}
                    onChange={(e) => setToUserId(e.target.value)}
                    hint="Invitez d'abord le successeur dans Équipe ou renseignez son identifiant."
                  />
                )}

                <FieldInput
                  id="transfer-password"
                  label="Mot de passe actuel (réauthentification)"
                  type="password"
                  autoComplete="current-password"
                  required
                  value={currentPassword}
                  onChange={(e) => setCurrentPassword(e.target.value)}
                />

                <FieldInput
                  id="transfer-totp"
                  label="Code de votre application TOTP (6 chiffres)"
                  type="text"
                  inputMode="numeric"
                  maxLength={6}
                  required
                  value={totpCode}
                  onChange={(e) => setTotpCode(e.target.value)}
                  placeholder="123456"
                />

                <ActionButton
                  type="submit"
                  disabled={busy || !me.user.twoFactorEnabled || !toUserId.trim()}
                >
                  Vérifier et initier le transfert →
                </ActionButton>
              </form>
            ) : (
              <p className="text-sm text-[var(--ros-text-muted)]">
                Aucune demande de transfert ne vous est actuellement destinée.
              </p>
            )}
          </div>
        </Card>

        <Card>
          <h2 className="text-base font-semibold text-[var(--ros-ink)]">Récapitulatif</h2>
          <dl className="mt-4 divide-y divide-[var(--ros-border)] text-sm">
            <div className="flex justify-between gap-2 py-2.5">
              <dt className="text-[var(--ros-text-muted)]">Restaurant</dt>
              <dd className="font-medium text-[var(--ros-ink)]">{activeRestaurant?.name ?? "—"}</dd>
            </div>
            <div className="flex justify-between gap-2 py-2.5">
              <dt className="text-[var(--ros-text-muted)]">Propriétaire actuel</dt>
              <dd className="font-medium text-[var(--ros-ink)]">
                {current ? current.fromUserName : me.user.name}
              </dd>
            </div>
            <div className="flex justify-between gap-2 py-2.5">
              <dt className="text-[var(--ros-text-muted)]">Validité maximale</dt>
              <dd className="font-medium text-[var(--ros-ink)]">48 heures</dd>
            </div>
            <div className="flex justify-between gap-2 py-2.5">
              <dt className="text-[var(--ros-text-muted)]">Demandes parallèles</dt>
              <dd className="font-medium text-[var(--ros-ink)]">1 seule autorisée</dd>
            </div>
          </dl>

          <div className="mt-4">
            <AlertBanner variant="pending">
              Le transfert ne devient effectif qu&apos;après l&apos;acceptation authentifiée du
              bénéficiaire. En cas d&apos;indisponibilité du propriétaire, seule une procédure
              exceptionnelle validée par deux administrateurs SaaS distincts est admissible.
            </AlertBanner>
          </div>
        </Card>
      </div>

      <FloatingFeedbackToast
        variant={feedback?.type ?? "success"}
        message={feedback?.message}
        onDismiss={() => setFeedback(null)}
      />
    </AppShellL02>
  );
}
