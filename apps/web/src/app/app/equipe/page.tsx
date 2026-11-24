"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import type { MeResponseData } from "@ros/contracts";
import { ActionButton, AlertBanner, Card, FieldInput, NeutralBadge, StatusBadge } from "@ros/ui";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

interface MembersPayload {
  restaurant: { id: string; name: string; planCode: "starter" | "pro" | "premium" };
  seats: {
    planCode: "starter" | "pro" | "premium";
    maxSeats: number | null;
    activeMembersCount: number;
    pendingInvitationsCount: number;
    usedSeats: number;
    remainingSeats: number | null;
    canConsumeAdditionalSeat: boolean;
  };
  members: Array<{
    id: string;
    userId: string;
    name: string;
    email: string;
    roleId: string;
    roleCode: string;
    roleLabel: string;
    status: "active" | "suspended" | "left";
    consumesSeat: boolean;
    isPrimaryOwner: boolean;
    joinedAt: string;
  }>;
  invitations: Array<{
    id: string;
    recipient: string;
    roleId: string;
    roleLabel: string;
    status: "pending" | "accepted" | "revoked" | "expired";
    consumesSeat: boolean;
    expiresAt: string;
    createdAt: string;
  }>;
  actorPermissions: string[];
}

interface RoleItem {
  id: string;
  code: string;
  label: string;
  isSystem: boolean;
}

/**
 * Écran de référence 08 — Équipe & sièges (Design System ClickUp V0.4).
 * Conforme DEC-023 (5 sièges Pro), DEC-034 (J+7), DEC-070 (anti-doublon).
 */
export default function EquipePage() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponseData | null>(null);
  const [data, setData] = useState<MembersPayload | null>(null);
  const [roles, setRoles] = useState<RoleItem[]>([]);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "danger"; message: string } | null>(
    null,
  );
  const [recipient, setRecipient] = useState("");
  const [selectedRoleId, setSelectedRoleId] = useState("");
  const [lastCreatedToken, setLastCreatedToken] = useState<string | null>(null);
  const [acceptTokenInput, setAcceptTokenInput] = useState("");

  async function loadAll() {
    const meRes = await fetch("/api/v1/me", { cache: "no-store" });
    if (meRes.status === 401) {
      router.push("/connexion");
      return;
    }
    const meJson = (await meRes.json()) as { data: MeResponseData };
    setMe(meJson.data);

    const rid = meJson.data.activeRestaurantId;
    if (!rid) return;

    const [membersRes, rolesRes] = await Promise.all([
      fetch(`/api/v1/restaurants/${rid}/members`, { cache: "no-store" }),
      fetch(`/api/v1/restaurants/${rid}/roles`, { cache: "no-store" }),
    ]);

    if (membersRes.ok) {
      const mJson = (await membersRes.json()) as { data: MembersPayload };
      setData(mJson.data);
    } else {
      const errJson = (await membersRes.json().catch(() => ({}))) as { error?: { message: string } };
      setFeedback({
        type: "danger",
        message: errJson.error?.message ?? "Accès refusé à la liste d'équipe.",
      });
    }

    if (rolesRes.ok) {
      const rJson = (await rolesRes.json()) as { data: { roles: RoleItem[] } };
      const assignable = rJson.data.roles.filter((r) => r.code !== "owner");
      setRoles(assignable);
      if (assignable.length > 0 && !selectedRoleId) {
        setSelectedRoleId(assignable[0]!.id);
      }
    }
  }

  useEffect(() => {
    loadAll()
      .catch(() => setFeedback({ type: "danger", message: "Erreur de chargement de l'équipe." }))
      .finally(() => setLoading(false));
  }, []);

  async function handleInvite(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!me?.activeRestaurantId || !selectedRoleId) return;
    setFeedback(null);
    setLastCreatedToken(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/restaurants/${me.activeRestaurantId}/invitations`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ recipient: recipient.trim(), roleId: selectedRoleId }),
      });
      const json = (await res.json()) as {
        data?: { acceptToken?: string; recipient: string };
        error?: { message: string };
      };
      if (!res.ok || !json.data) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Invitation refusée." });
        return;
      }
      setRecipient("");
      setLastCreatedToken(json.data.acceptToken ?? null);
      setFeedback({
        type: "success",
        message: `Invitation créée pour ${json.data.recipient} (valide 7 jours).`,
      });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleMemberAction(memberId: string, action: "suspend" | "reactivate") {
    if (!me?.activeRestaurantId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${me.activeRestaurantId}/members/${memberId}/${action}`,
        { method: "POST" },
      );
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Action refusée." });
        return;
      }
      setFeedback({
        type: "success",
        message:
          action === "suspend"
            ? "Collaborateur suspendu — siège libéré sans suppression d'historique."
            : "Collaborateur réactivé.",
      });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleRevokeInvite(invitationId: string) {
    if (!me?.activeRestaurantId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${me.activeRestaurantId}/invitations/${invitationId}/revoke`,
        { method: "POST" },
      );
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Révocation refusée." });
        return;
      }
      setFeedback({ type: "success", message: "Invitation révoquée et siège libéré." });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  async function handleAcceptToken(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!acceptTokenInput.trim()) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/invitations/${encodeURIComponent(acceptTokenInput.trim())}/accept`, {
        method: "POST",
      });
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Acceptation refusée." });
        return;
      }
      setAcceptTokenInput("");
      setFeedback({ type: "success", message: "Invitation acceptée : vous êtes membre actif." });
      await loadAll();
    } finally {
      setBusy(false);
    }
  }

  if (loading || !me) {
    return (
      <main className="mx-auto max-w-5xl px-4 py-8">
        <p className="text-sm text-[var(--ros-text-muted)]">Chargement de l&apos;équipe...</p>
      </main>
    );
  }

  const canInvite = data?.actorPermissions.includes("member:invite") ?? false;
  const canSuspend = data?.actorPermissions.includes("member:suspend") ?? false;
  const canReactivate = data?.actorPermissions.includes("member:reactivate") ?? false;

  return (
    <AppShellL02 me={me}>
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--ros-ink)]">
            Équipe &amp; invitations
          </h1>
          <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
            Gardez le contrôle de l&apos;accès au restaurant et de vos sièges.
          </p>
        </div>
        <div className="flex flex-wrap gap-2">
          <Link
            href="/app/roles"
            className="inline-flex min-h-[40px] items-center rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-4 text-sm font-medium text-[var(--ros-ink)]"
          >
            Rôles &amp; permissions
          </Link>
        </div>
      </header>

      {feedback ? <AlertBanner variant={feedback.type}>{feedback.message}</AlertBanner> : null}

      {!data ? (
        <Card>
          <p className="text-sm text-[var(--ros-text-muted)]">
            Sélectionnez ou créez d&apos;abord un restaurant pour gérer votre équipe.
          </p>
        </Card>
      ) : (
        <>
          {/* 3 cartes KPI conformes à l'écran 08 V0.4 */}
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-3" aria-label="Compteurs sièges">
            <Card>
              <p className="text-xs font-medium text-[var(--ros-text-muted)]">
                Sièges {data.seats.planCode.toUpperCase()} occupés
              </p>
              <p className="mt-2 text-3xl font-semibold text-[var(--ros-ink)]">
                {data.seats.maxSeats === null
                  ? `${data.seats.usedSeats}`
                  : `${data.seats.usedSeats} / ${data.seats.maxSeats}`}
              </p>
              <div className="mt-3">
                {data.seats.maxSeats === null ? (
                  <NeutralBadge>Sans plafond commercial</NeutralBadge>
                ) : data.seats.remainingSeats && data.seats.remainingSeats > 0 ? (
                  <StatusBadge variant="success">
                    {data.seats.remainingSeats} place(s) libre(s)
                  </StatusBadge>
                ) : (
                  <StatusBadge variant="pending">Plafond atteint</StatusBadge>
                )}
              </div>
            </Card>

            <Card>
              <p className="text-xs font-medium text-[var(--ros-text-muted)]">Membres actifs</p>
              <p className="mt-2 text-3xl font-semibold text-[var(--ros-ink)]">
                {data.seats.activeMembersCount}
              </p>
              <p className="mt-3 text-xs text-[var(--ros-text-muted)]">
                Propriétaire compris · suspendus exclus
              </p>
            </Card>

            <Card>
              <p className="text-xs font-medium text-[var(--ros-text-muted)]">
                Invitations en attente
              </p>
              <p className="mt-2 text-3xl font-semibold text-[var(--ros-ink)]">
                {data.seats.pendingInvitationsCount}
              </p>
              <div className="mt-3">
                <StatusBadge variant="pending">Expiration J+7</StatusBadge>
              </div>
            </Card>
          </section>

          {canInvite ? (
            <Card>
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">
                + Inviter un collaborateur
              </h2>
              <form
                onSubmit={handleInvite}
                className="mt-4 grid grid-cols-1 gap-3 sm:grid-cols-[1fr_220px_auto] sm:items-end"
              >
                <FieldInput
                  id="invite-recipient"
                  label="Adresse e-mail ou téléphone"
                  required
                  value={recipient}
                  onChange={(e) => setRecipient(e.target.value)}
                  placeholder="collaborateur@exemple.test"
                />
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor="invite-role"
                    className="text-sm font-medium text-[var(--ros-ink)]"
                  >
                    Rôle attribué
                  </label>
                  <select
                    id="invite-role"
                    value={selectedRoleId}
                    onChange={(e) => setSelectedRoleId(e.target.value)}
                    className="min-h-[42px] w-full max-w-full rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-surface)] px-3 text-sm text-[var(--ros-ink)]"
                  >
                    {roles.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.label} {r.isSystem ? "(Standard)" : "(Personnalisé)"}
                      </option>
                    ))}
                  </select>
                </div>
                <ActionButton
                  type="submit"
                  disabled={busy || !data.seats.canConsumeAdditionalSeat}
                >
                  Envoyer l&apos;invitation
                </ActionButton>
              </form>

              {lastCreatedToken ? (
                <div className="mt-4 rounded-[11px] border border-[var(--ros-border)] bg-[var(--ros-bg)] p-3">
                  <p className="text-xs font-medium text-[var(--ros-text-muted)]">
                    Jeton d&apos;acceptation (environnement local uniquement — non conservé en clair)
                  </p>
                  <code className="mt-1 block break-all text-xs text-[var(--ros-ink)]">
                    {lastCreatedToken}
                  </code>
                </div>
              ) : null}
            </Card>
          ) : null}

          <Card>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">Collaborateurs</h2>
            <div
              role="region"
              tabIndex={0}
              aria-label="Tableau des collaborateurs, défilement horizontal possible sur petit écran"
              className="mt-4 overflow-x-auto"
            >
              <table className="w-full min-w-[560px] border-collapse text-left text-sm">
                <thead>
                  <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                    <th className="py-2.5 pr-4">Utilisateur</th>
                    <th className="py-2.5 pr-4">Rôle</th>
                    <th className="py-2.5 pr-4">Statut</th>
                    <th className="py-2.5 pr-4">Siège</th>
                    <th className="py-2.5 text-right">Actions</th>
                  </tr>
                </thead>
                <tbody>
                  {data.members.map((m) => (
                    <tr key={m.id} className="border-b border-[var(--ros-border)] last:border-b-0">
                      <td className="py-3 pr-4">
                        <p className="font-medium text-[var(--ros-ink)]">{m.name}</p>
                        <p className="text-xs text-[var(--ros-text-muted)]">{m.email}</p>
                      </td>
                      <td className="py-3 pr-4 text-[var(--ros-ink)]">{m.roleLabel}</td>
                      <td className="py-3 pr-4">
                        {m.status === "active" ? (
                          <StatusBadge variant="success">Actif</StatusBadge>
                        ) : m.status === "suspended" ? (
                          <NeutralBadge>Suspendu</NeutralBadge>
                        ) : (
                          <StatusBadge variant="danger">Parti</StatusBadge>
                        )}
                      </td>
                      <td className="py-3 pr-4 text-[var(--ros-ink)]">
                        {m.consumesSeat ? "Oui" : "Non"}
                      </td>
                      <td className="py-3 text-right">
                        {m.isPrimaryOwner ? (
                          <NeutralBadge>Propriétaire protégé</NeutralBadge>
                        ) : m.status === "active" && canSuspend ? (
                          <ActionButton
                            variant="secondary"
                            disabled={busy}
                            onClick={() => handleMemberAction(m.id, "suspend")}
                          >
                            Suspendre
                          </ActionButton>
                        ) : m.status === "suspended" && canReactivate ? (
                          <ActionButton
                            variant="primary"
                            disabled={busy || !data.seats.canConsumeAdditionalSeat}
                            onClick={() => handleMemberAction(m.id, "reactivate")}
                          >
                            Réactiver
                          </ActionButton>
                        ) : (
                          <span className="text-xs text-[var(--ros-text-muted)]">—</span>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>

          <Card>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">Invitations (J+7)</h2>
            {data.invitations.length === 0 ? (
              <p className="mt-3 text-sm text-[var(--ros-text-muted)]">Aucune invitation enregistrée.</p>
            ) : (
              <div
                role="region"
                tabIndex={0}
                aria-label="Tableau des invitations, défilement horizontal possible sur petit écran"
                className="mt-4 overflow-x-auto"
              >
                <table className="w-full min-w-[540px] border-collapse text-left text-sm">
                  <thead>
                    <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                      <th className="py-2.5 pr-4">Destinataire</th>
                      <th className="py-2.5 pr-4">Rôle</th>
                      <th className="py-2.5 pr-4">Statut</th>
                      <th className="py-2.5 pr-4">Expiration (UTC)</th>
                      <th className="py-2.5 text-right">Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {data.invitations.map((inv) => (
                      <tr
                        key={inv.id}
                        className="border-b border-[var(--ros-border)] last:border-b-0"
                      >
                        <td className="py-3 pr-4 font-medium text-[var(--ros-ink)]">
                          {inv.recipient}
                        </td>
                        <td className="py-3 pr-4 text-[var(--ros-ink)]">{inv.roleLabel}</td>
                        <td className="py-3 pr-4">
                          {inv.status === "pending" ? (
                            <StatusBadge variant="pending">En attente</StatusBadge>
                          ) : inv.status === "accepted" ? (
                            <StatusBadge variant="success">Acceptée</StatusBadge>
                          ) : (
                            <StatusBadge variant="danger">
                              {inv.status === "revoked" ? "Révoquée" : "Expirée"}
                            </StatusBadge>
                          )}
                        </td>
                        <td className="py-3 pr-4 text-xs text-[var(--ros-text-muted)]">
                          {new Date(inv.expiresAt).toLocaleString("fr-FR", { timeZone: "UTC" })} UTC
                        </td>
                        <td className="py-3 text-right">
                          {inv.status === "pending" && canInvite ? (
                            <ActionButton
                              variant="danger"
                              disabled={busy}
                              onClick={() => handleRevokeInvite(inv.id)}
                            >
                              Révoquer
                            </ActionButton>
                          ) : (
                            <span className="text-xs text-[var(--ros-text-muted)]">—</span>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </Card>

          <Card>
            <h2 className="text-base font-semibold text-[var(--ros-ink)]">
              Accepter une invitation reçue
            </h2>
            <form
              onSubmit={handleAcceptToken}
              className="mt-3 flex flex-col gap-3 sm:flex-row sm:items-end"
            >
              <div className="flex-1">
                <FieldInput
                  id="accept-invitation-token"
                  label="Jeton d'invitation"
                  value={acceptTokenInput}
                  onChange={(e) => setAcceptTokenInput(e.target.value)}
                  placeholder="Collez le jeton reçu..."
                />
              </div>
              <ActionButton type="submit" disabled={busy || !acceptTokenInput.trim()}>
                Accepter l&apos;invitation
              </ActionButton>
            </form>
          </Card>
        </>
      )}
    </AppShellL02>
  );
}
