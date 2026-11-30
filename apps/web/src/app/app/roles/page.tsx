"use client";

import { AppShellL02 } from "@/components/AppShellL02";
import { FloatingFeedbackToast } from "@/components/FloatingFeedbackToast";
import {
  clearCachedMeSession,
  getCachedMeSession,
  setCachedMeSession,
} from "@/hooks/useMeSession";
import type { MeResponseData, PermissionDefinition } from "@ros/contracts";
import {
  ActionButton,
  AlertBanner,
  Card,
  DataTable,
  FieldInput,
  LoadingSkeleton,
  NeutralBadge,
  StatusBadge,
} from "@ros/ui";
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";

interface RoleRecord {
  id: string;
  code: string;
  label: string;
  isSystem: boolean;
  permissions: string[];
}

interface RolesPayload {
  planCode: "starter" | "pro" | "premium";
  customRolesAllowed: boolean;
  canWriteRoles: boolean;
  permissionCatalog: PermissionDefinition[];
  roles: RoleRecord[];
}

/**
 * Écran de référence 17 — Rôles & permissions Premium (Design System ClickUp V0.4).
 * Conforme DEC-031 (personnalisation Premium) et DEC-039 (droits protégés grisés/non délégables).
 */
export default function RolesPage() {
  const router = useRouter();
  const [me, setMe] = useState<MeResponseData | null>(() => getCachedMeSession());
  const [data, setData] = useState<RolesPayload | null>(null);
  const [selectedRoleId, setSelectedRoleId] = useState<string>("");
  const [editedPermissions, setEditedPermissions] = useState<Set<string>>(new Set());
  const [newCode, setNewCode] = useState("");
  const [newLabel, setNewLabel] = useState("");
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "danger"; message: string } | null>(
    null,
  );

  async function loadAll(keepRoleId?: string) {
    const cached = getCachedMeSession();
    const mePromise = fetch("/api/v1/me", { cache: "no-store" });
    const initialRid = cached?.activeRestaurantId ?? null;
    const initialRolesPromise = initialRid
      ? fetch(`/api/v1/restaurants/${initialRid}/roles`, { cache: "no-store" })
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

    const rolesRes =
      initialRolesPromise && rid === initialRid
        ? await initialRolesPromise
        : await fetch(`/api/v1/restaurants/${rid}/roles`, { cache: "no-store" });
    if (!rolesRes.ok) {
      const errJson = (await rolesRes.json().catch(() => ({}))) as { error?: { message: string } };
      setFeedback({
        type: "danger",
        message: errJson.error?.message ?? "Accès refusé aux rôles.",
      });
      return;
    }
    const rJson = (await rolesRes.json()) as { data: RolesPayload };
    setData(rJson.data);

    const targetId = keepRoleId || selectedRoleId || rJson.data.roles[0]?.id || "";
    const targetRole = rJson.data.roles.find((r) => r.id === targetId) ?? rJson.data.roles[0];
    if (targetRole) {
      setSelectedRoleId(targetRole.id);
      setEditedPermissions(new Set(targetRole.permissions));
    }
  }

  useEffect(() => {
    loadAll()
      .catch(() => setFeedback({ type: "danger", message: "Impossible de charger les rôles." }))
      .finally(() => setLoading(false));
  }, []);

  function selectRole(role: RoleRecord) {
    setSelectedRoleId(role.id);
    setEditedPermissions(new Set(role.permissions));
    setFeedback(null);
  }

  function togglePermission(code: string) {
    setEditedPermissions((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
  }

  async function handleCreateRole(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!me?.activeRestaurantId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(`/api/v1/restaurants/${me.activeRestaurantId}/roles`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          code: newCode.trim().toLowerCase(),
          label: newLabel.trim(),
          permissions: ["dashboard:read", "reservation:read"],
        }),
      });
      const json = (await res.json()) as {
        data?: RoleRecord;
        error?: { message: string };
      };
      if (!res.ok || !json.data) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Création refusée." });
        return;
      }
      setNewCode("");
      setNewLabel("");
      setFeedback({ type: "success", message: `Rôle personnalisé « ${json.data.label} » créé.` });
      await loadAll(json.data.id);
    } finally {
      setBusy(false);
    }
  }

  async function handleSavePermissions() {
    if (!me?.activeRestaurantId || !selectedRoleId) return;
    setFeedback(null);
    setBusy(true);
    try {
      const res = await fetch(
        `/api/v1/restaurants/${me.activeRestaurantId}/roles/${selectedRoleId}`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ permissions: Array.from(editedPermissions) }),
        },
      );
      const json = (await res.json()) as { error?: { message: string } };
      if (!res.ok) {
        setFeedback({ type: "danger", message: json.error?.message ?? "Sauvegarde refusée." });
        return;
      }
      setFeedback({ type: "success", message: "Permissions enregistrées." });
      await loadAll(selectedRoleId);
    } finally {
      setBusy(false);
    }
  }

  const activeRole = data?.roles.find((r) => r.id === selectedRoleId) ?? null;
  const delegablePerms = data?.permissionCatalog.filter((p) => !p.protected) ?? [];
  const protectedPerms = data?.permissionCatalog.filter((p) => p.protected) ?? [];
  const canEditSelected =
    Boolean(data?.customRolesAllowed && data?.canWriteRoles && activeRole && !activeRole.isSystem);
  const hasUnsavedRoleChanges = Boolean(
    canEditSelected &&
      activeRole &&
      (editedPermissions.size !== activeRole.permissions.length ||
        activeRole.permissions.some((p) => !editedPermissions.has(p))),
  );

  useEffect(() => {
    if (!hasUnsavedRoleChanges) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [hasUnsavedRoleChanges]);

  if (!me) {
    return (
      <div className="flex flex-col gap-4" aria-label="Chargement des rôles">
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
            <h1 className="text-2xl font-semibold text-[var(--ros-ink)]">
              Rôles &amp; permissions
            </h1>
            <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
              Attribuez les capacités opérationnelles tout en protégeant les actions sensibles.
            </p>
          </div>
        </header>
        <div
          className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]"
          aria-label="Chargement de la matrice des rôles"
        >
          <Card className="flex flex-col gap-3">
            <LoadingSkeleton className="h-5 w-40" />
            <LoadingSkeleton className="h-11 w-full" />
            <LoadingSkeleton className="h-11 w-full" />
            <LoadingSkeleton className="h-11 w-full" />
          </Card>
          <Card className="flex flex-col gap-3">
            <LoadingSkeleton className="h-5 w-52" />
            <LoadingSkeleton className="h-10 w-full" />
            <LoadingSkeleton className="h-10 w-full" />
            <LoadingSkeleton className="h-10 w-full" />
          </Card>
        </div>
      </AppShellL02>
    );
  }

  return (
    <AppShellL02 me={me}>
      <header className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold text-[var(--ros-ink)]">
            Rôles &amp; permissions
          </h1>
          <p className="mt-1 text-sm text-[var(--ros-text-muted)]">
            Attribuez les capacités opérationnelles tout en protégeant les actions sensibles.
          </p>
        </div>
        {data ? <NeutralBadge>Formule : {data.planCode.toUpperCase()}</NeutralBadge> : null}
      </header>

      {feedback ? <AlertBanner variant={feedback.type}>{feedback.message}</AlertBanner> : null}

      {data && !data.customRolesAllowed ? (
        <AlertBanner variant="pending" title="Rôles personnalisés réservés à la formule Premium">
          Votre formule actuelle ({data.planCode.toUpperCase()}) utilise les rôles standards. Les
          rôles personnalisés granulaires sont disponibles en formule Premium.
        </AlertBanner>
      ) : null}

      {data ? (
        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)]">
          <div className="flex min-w-0 flex-col gap-4">
            <Card>
              <h2 className="text-base font-semibold text-[var(--ros-ink)]">Rôles du restaurant</h2>
              <div className="mt-3 flex flex-col gap-2">
                {data.roles.map((role) => {
                  const selected = role.id === selectedRoleId;
                  return (
                    <button
                      key={role.id}
                      type="button"
                      onClick={() => selectRole(role)}
                      className={`flex w-full items-center justify-between rounded-[var(--ros-radius-control)] border px-3 py-2.5 text-left text-sm transition-colors duration-150 ${
                        selected
                          ? "border-[var(--ros-neutral-active-border)] bg-[var(--ros-neutral-badge-bg)] text-[var(--ros-neutral-badge-text)]"
                          : "border-[var(--ros-border)] bg-[var(--ros-surface)] text-[var(--ros-ink)] hover:bg-[var(--ros-bg)]"
                      }`}
                    >
                      <span>
                        <strong className="block font-medium">{role.label}</strong>
                        <span className="text-xs text-[var(--ros-text-muted)]">
                          {role.permissions.length} permission(s)
                        </span>
                      </span>
                      <NeutralBadge>{role.isSystem ? "Standard" : "Personnalisé"}</NeutralBadge>
                    </button>
                  );
                })}
              </div>
            </Card>

            {data.customRolesAllowed && data.canWriteRoles ? (
              <Card>
                <h2 className="text-base font-semibold text-[var(--ros-ink)]">+ Créer un rôle</h2>
                <form onSubmit={handleCreateRole} className="mt-3 flex flex-col gap-3">
                  <FieldInput
                    id="custom-role-label"
                    label="Libellé du rôle"
                    required
                    minLength={2}
                    value={newLabel}
                    onChange={(e) => setNewLabel(e.target.value)}
                    placeholder="Ex. Responsable de salle"
                  />
                  <FieldInput
                    id="custom-role-code"
                    label="Code technique"
                    required
                    value={newCode}
                    onChange={(e) => setNewCode(e.target.value)}
                    placeholder="responsable_salle"
                    hint="Minuscules, chiffres, tirets ou underscores."
                  />
                  <ActionButton type="submit" disabled={busy}>
                    Créer le rôle personnalisé
                  </ActionButton>
                </form>
              </Card>
            ) : null}
          </div>

          <Card>
            {activeRole ? (
              <>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <p className="text-xs font-medium uppercase tracking-wide text-[var(--ros-brand-primary)]">
                      {activeRole.isSystem ? "Rôle système" : "Rôle personnalisé"}
                    </p>
                    <h2 className="mt-1 text-xl font-semibold text-[var(--ros-ink)]">
                      {activeRole.label}
                    </h2>
                  </div>
                  <NeutralBadge>
                    {activeRole.isSystem ? "Lecture seule" : "PREMIUM"}
                  </NeutralBadge>
                </div>

                <DataTable
                  ariaLabel="Matrice des permissions délégables"
                  minWidthClass="min-w-[440px]"
                >
                    <thead>
                      <tr className="border-b border-[var(--ros-border)] text-xs font-medium text-[var(--ros-text-muted)]">
                        <th className="py-2 pr-3">Permission</th>
                        <th className="py-2 pr-3">Description</th>
                        <th className="py-2 text-right">Accordée</th>
                      </tr>
                    </thead>
                    <tbody>
                      {delegablePerms.map((perm) => {
                        const checked = editedPermissions.has(perm.code);
                        return (
                          <tr
                            key={perm.code}
                            className="border-b border-[var(--ros-border)] last:border-b-0"
                          >
                            <td className="py-2.5 pr-3 font-mono text-xs text-[var(--ros-ink)]">
                              {perm.code}
                            </td>
                            <td className="py-2.5 pr-3 text-xs text-[var(--ros-text-muted)]">
                              {perm.description}
                            </td>
                            <td className="py-2.5 text-right">
                              <input
                                type="checkbox"
                                aria-label={perm.code}
                                checked={checked}
                                disabled={!canEditSelected || busy}
                                onChange={() => togglePermission(perm.code)}
                                className="h-4 w-4 accent-[var(--ros-brand-primary)]"
                              />
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                </DataTable>

                <div className="mt-5 rounded-[var(--ros-radius-control)] border border-[var(--ros-pending-border)] bg-[var(--ros-pending-bg)] p-4">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <p className="text-sm font-semibold text-[var(--ros-pending)]">
                      Droits protégés non délégables
                    </p>
                    <StatusBadge variant="pending">Verrouillés propriétaire</StatusBadge>
                  </div>
                  <p className="mt-1 text-xs text-[var(--ros-pending)]">
                    Transfert de propriété, facturation, moyens de paiement, secrets d&apos;intégration,
                    administration des droits protégés et portabilité complète ne peuvent jamais être
                    attribués à un rôle personnalisé.
                  </p>
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {protectedPerms.map((p) => (
                      <span
                        key={p.code}
                        className="rounded-full border border-[var(--ros-border)] bg-[var(--ros-surface)] px-2.5 py-0.5 font-mono text-[11px] text-[var(--ros-text-muted)] line-through"
                      >
                        {p.code}
                      </span>
                    ))}
                  </div>
                </div>

                {canEditSelected ? (
                  <div className="mt-5 flex flex-wrap items-center gap-3">
                    <ActionButton onClick={handleSavePermissions} disabled={busy}>
                      Sauvegarder les permissions
                    </ActionButton>
                    {hasUnsavedRoleChanges ? (
                      <StatusBadge variant="pending">Modifications non enregistrées</StatusBadge>
                    ) : null}
                  </div>
                ) : null}
              </>
            ) : null}
          </Card>
        </div>
      ) : null}

      <FloatingFeedbackToast
        variant={feedback?.type ?? "success"}
        message={feedback?.message}
        onDismiss={() => setFeedback(null)}
      />
    </AppShellL02>
  );
}
