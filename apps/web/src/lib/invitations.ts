import "server-only";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import { hashToken, resolveTenantActor } from "@/lib/rbac";
import { syncAndLoadRestaurantSubscriptionInTx } from "@/lib/subscription-engine";
import { withInvitationTokenLookup, withTenantTransaction, type Pool } from "@ros/db";
import { isExpiredAtExclusive, type PlanCode } from "@ros/domain";

const INVITATION_TOKEN_SAFE_REGEX = /^[A-Za-z0-9_-]{16,128}$/;

export function readInvitationTokenFromRequest(
  request: Request,
  fallbackPathToken?: string,
): string | null {
  const headerToken = request.headers.get("x-invitation-token")?.trim();
  const candidate = headerToken || fallbackPathToken?.trim() || "";
  if (!candidate || !INVITATION_TOKEN_SAFE_REGEX.test(candidate)) {
    return null;
  }
  return candidate;
}

export function maskInvitationRecipient(canonical: string): string {
  const trimmed = canonical.trim();
  if (trimmed.includes("@")) {
    const [local = "", domain = ""] = trimmed.split("@");
    const prefix = local.length <= 2 ? (local[0] ?? "*") : local.slice(0, 2);
    return `${prefix}***@${domain}`;
  }
  if (trimmed.length >= 6) {
    return `${trimmed.slice(0, 4)}****${trimmed.slice(-2)}`;
  }
  return "***";
}

export type InvitationPreviewResult =
  | {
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
  | {
      status: "invalid" | "expired" | "already_used" | "revoked" | "restaurant_unavailable";
      message: string;
    };

/**
 * Prévisualisation sécurisée d'une invitation par hash SHA-256 (en-tête `X-Invitation-Token`).
 * Ne retourne JAMAIS le jeton brut, aucun identifiant interne ni aucune adresse complète en clair.
 */
export async function previewInvitationByToken(
  pool: Pool,
  rawToken: string,
  authUser?: { email: string } | null,
): Promise<InvitationPreviewResult> {
  const tokenHash = hashToken(rawToken);
  const lookup = await withInvitationTokenLookup(pool, tokenHash, async (client) => {
    const res = await client.query<{
      id: string;
      restaurant_id: string;
      recipient_canonical: string;
      role_id: string;
      status: "pending" | "accepted" | "revoked" | "expired";
      expires_at: Date;
    }>(
      `SELECT id, restaurant_id, recipient_canonical, role_id, status, expires_at
       FROM invitations
       WHERE token_hash = $1
       LIMIT 1`,
      [tokenHash],
    );
    return res.rows[0] ?? null;
  });

  if (!lookup) {
    return {
      status: "invalid",
      message: "Ce lien d'invitation est invalide ou introuvable.",
    };
  }

  if (lookup.status === "accepted") {
    return {
      status: "already_used",
      message: "Cette invitation a déjà été acceptée et ne peut plus être réutilisée.",
    };
  }
  if (lookup.status === "revoked") {
    return {
      status: "revoked",
      message: "Cette invitation a été révoquée par l'établissement.",
    };
  }
  if (lookup.status === "expired" || isExpiredAtExclusive(lookup.expires_at, new Date())) {
    return {
      status: "expired",
      message: "Cette invitation a expiré (validité 7 jours). Demandez un nouveau lien au responsable.",
    };
  }

  const meta = await withTenantTransaction(
    pool,
    lookup.restaurant_id,
    async (client) => {
      const restRes = await client.query<{
        name: string;
        status: "draft" | "active" | "suspended" | "closed";
      }>(`SELECT name, status FROM restaurants WHERE id = $1 LIMIT 1`, [lookup.restaurant_id]);

      const roleRes = await client.query<{
        code: string;
        label: string;
        is_system: boolean;
      }>(`SELECT code, label, is_system FROM roles WHERE id = $1 LIMIT 1`, [lookup.role_id]);

      return {
        restaurant: restRes.rows[0] ?? null,
        role: roleRes.rows[0] ?? null,
      };
    },
    { readOnly: true },
  );

  if (!meta.restaurant || !meta.role) {
    return {
      status: "invalid",
      message: "Cette invitation n'est plus disponible.",
    };
  }
  if (meta.restaurant.status === "closed") {
    return {
      status: "restaurant_unavailable",
      message: "Cet établissement n'est plus actif et ne peut plus accepter de nouveaux membres.",
    };
  }

  const recipientIsEmail = lookup.recipient_canonical.includes("@");
  const normalizedAuthEmail = authUser?.email?.trim().toLowerCase() ?? null;
  const matchesRecipient =
    normalizedAuthEmail === null
      ? false
      : !recipientIsEmail || normalizedAuthEmail === lookup.recipient_canonical;

  return {
    status: "valid",
    restaurantName: meta.restaurant.name,
    roleLabel: meta.role.label,
    roleCode: meta.role.is_system ? meta.role.code : "custom",
    expiresAt: lookup.expires_at.toISOString(),
    recipientMasked: maskInvitationRecipient(lookup.recipient_canonical),
    recipientIsEmail,
    authenticatedUser: normalizedAuthEmail
      ? {
          emailMasked: maskInvitationRecipient(normalizedAuthEmail),
          matchesRecipient,
        }
      : null,
  };
}

export type AcceptInvitationOutcome =
  | {
      kind: "ok";
      data: {
        invitationId: string;
        restaurantId: string;
        restaurantName: string;
        roleCode: string;
        roleId: string;
        roleLabel: string;
        landingPath: string;
        status: "accepted";
      };
    }
  | { kind: "expired"; message: string }
  | { kind: "identity_mismatch"; message: string }
  | { kind: "forbidden_plan"; message: string }
  | {
      kind: "seat_limit";
      message: string;
    };

/**
 * Acceptation transactionnelle d'une invitation par jeton opaque (SHA-256) :
 * - Verrouille `restaurants FOR UPDATE` puis `invitations FOR UPDATE`
 * - Vérifie état `pending` et expiration inline borne exclusive (`DEC-034`)
 * - Vérifie correspondance e-mail si invitation par e-mail
 * - Revalide les quotas de sièges et droits de formule (y compris après descente de plan)
 * - Active le membership, marque l'invitation `accepted` et bascule `user_active_contexts` vers le restaurant rejoint.
 */
export async function acceptInvitationByToken(
  pool: Pool,
  params: {
    rawToken: string;
    userId: string;
    userEmail: string;
    sessionId: string;
    requestId: string;
  },
): Promise<AcceptInvitationOutcome> {
  const tokenHash = hashToken(params.rawToken);

  const lookup = await withInvitationTokenLookup(pool, tokenHash, async (client) => {
    const res = await client.query<{
      id: string;
      restaurant_id: string;
      recipient_canonical: string;
      role_id: string;
      status: "pending" | "accepted" | "revoked" | "expired";
      expires_at: Date;
    }>(
      `SELECT id, restaurant_id, recipient_canonical, role_id, status, expires_at
       FROM invitations
       WHERE token_hash = $1
       LIMIT 1`,
      [tokenHash],
    );
    return res.rows[0] ?? null;
  });

  if (!lookup) {
    return {
      kind: "expired",
      message: "Jeton d'invitation invalide ou expiré.",
    };
  }

  return withTenantTransaction(
    pool,
    lookup.restaurant_id,
    async (client): Promise<AcceptInvitationOutcome> => {
      const restRes = await client.query<{
        id: string;
        name: string;
        status: "draft" | "active" | "suspended" | "closed";
        current_plan_code: PlanCode;
      }>(
        `SELECT id, name, status, current_plan_code
         FROM restaurants
         WHERE id = $1
         FOR UPDATE`,
        [lookup.restaurant_id],
      );
      const restaurant = restRes.rows[0];
      if (!restaurant || restaurant.status === "closed") {
        return {
          kind: "expired",
          message: "Cet établissement n'est plus disponible pour accepter cette invitation.",
        };
      }

      const invRes = await client.query<{
        id: string;
        restaurant_id: string;
        recipient_canonical: string;
        role_id: string;
        status: "pending" | "accepted" | "revoked" | "expired";
        expires_at: Date;
      }>(
        `SELECT id, restaurant_id, recipient_canonical, role_id, status, expires_at
         FROM invitations
         WHERE id = $1
         FOR UPDATE`,
        [lookup.id],
      );
      const inv = invRes.rows[0];
      if (!inv) {
        return { kind: "expired", message: "Cette invitation est introuvable ou n'est plus valide." };
      }
      if (inv.status === "accepted") {
        return {
          kind: "expired",
          message: "Cette invitation a déjà été utilisée.",
        };
      }
      if (inv.status === "revoked") {
        return {
          kind: "expired",
          message: "Cette invitation a été révoquée par l'établissement.",
        };
      }
      if (inv.status !== "pending") {
        return {
          kind: "expired",
          message: "Cette invitation est expirée ou n'est plus valide.",
        };
      }

      // Contrôle inline d'expiration à borne exclusive (SEAT-002 / DEC-034)
      if (isExpiredAtExclusive(inv.expires_at, new Date())) {
        await client.query(
          `UPDATE invitations SET status = 'expired', updated_at = now() WHERE id = $1`,
          [inv.id],
        );
        return {
          kind: "expired",
          message: "Cette invitation a expiré (validité 7 jours).",
        };
      }

      // Vérifie la correspondance d'identité si invitation par e-mail
      if (
        inv.recipient_canonical.includes("@") &&
        params.userEmail.trim().toLowerCase() !== inv.recipient_canonical
      ) {
        return {
          kind: "identity_mismatch",
          message: "Cette invitation est destinée à une autre adresse e-mail.",
        };
      }

      // Synchronisation inline de l'abonnement pour revalider sièges & rôles personnalisés (y compris après descente)
      const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, inv.restaurant_id, {
        lockRestaurant: false,
      });
      const effectivePlanCode: PlanCode =
        syncedSub?.effectivePlanCode ?? restaurant.current_plan_code;
      const maxSeats = syncedSub?.access.entitlements.maxSeats ?? null;

      const roleRes = await client.query<{ code: string; label: string; is_system: boolean }>(
        `SELECT code, label, is_system FROM roles WHERE id = $1`,
        [inv.role_id],
      );
      const roleRow = roleRes.rows[0];
      if (!roleRow) {
        return { kind: "expired", message: "Le rôle associé à cette invitation n'existe plus." };
      }
      if (!roleRow.is_system && effectivePlanCode !== "premium") {
        return {
          kind: "forbidden_plan",
          message:
            "Le rôle personnalisé attribué à cette invitation nécessite la formule Premium (DEC-031).",
        };
      }

      // Revalidation atomique du plafond de sièges actifs (protège en cas de descente de formule post-invitation)
      if (maxSeats !== null) {
        const activeCountRes = await client.query<{ active_other_members: number }>(
          `SELECT count(*)::int AS active_other_members
           FROM memberships
           WHERE restaurant_id = $1
             AND status = 'active'
             AND user_id <> $2`,
          [inv.restaurant_id, params.userId],
        );
        const activeOtherMembers = Number(activeCountRes.rows[0]?.active_other_members ?? 0);
        if (activeOtherMembers >= maxSeats) {
          return {
            kind: "seat_limit",
            message: `Plafond de sièges atteint pour la formule ${effectivePlanCode.toUpperCase()} (${activeOtherMembers}/${maxSeats}). Contactez le propriétaire de l'établissement.`,
          };
        }
      }

      const membershipRoleCode = roleRow.is_system ? roleRow.code : "custom";

      // Convertit le siège réservé pending en siège actif (sans double comptage)
      await client.query(
        `INSERT INTO memberships (user_id, restaurant_id, role_code, role_id, status, joined_at)
         VALUES ($1, $2, $3, $4, 'active', now())
         ON CONFLICT (restaurant_id, user_id)
         DO UPDATE SET role_code = EXCLUDED.role_code,
                       role_id = EXCLUDED.role_id,
                       status = 'active',
                       left_at = NULL,
                       updated_at = now()`,
        [params.userId, inv.restaurant_id, membershipRoleCode, inv.role_id],
      );

      await client.query(
        `UPDATE invitations
         SET status = 'accepted',
             accepted_at = now(),
             accepted_by_user_id = $2,
             updated_at = now()
         WHERE id = $1`,
        [inv.id, params.userId],
      );

      // Bascule immédiatement le contexte actif de la session vers le restaurant rejoint (P0-2)
      await client.query(
        `INSERT INTO user_active_contexts (session_id, user_id, active_restaurant_id)
         VALUES ($1, $2, $3)
         ON CONFLICT (session_id)
         DO UPDATE SET active_restaurant_id = EXCLUDED.active_restaurant_id,
                       updated_at = now()`,
        [params.sessionId, params.userId, inv.restaurant_id],
      );

      await client.query(
        `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
         VALUES ($1, $2, 'invitation_accepted', 'low', 'success', $3::jsonb)`,
        [
          inv.restaurant_id,
          params.userId,
          JSON.stringify({ invitationId: inv.id, requestId: params.requestId }),
        ],
      );

      await recordAuditEventNonBlockingInTx(client, {
        restaurantId: inv.restaurant_id,
        actorUserId: params.userId,
        actorKind: "staff",
        eventFamily: "staff",
        action: "invitation_accepted",
        objectKind: "invitation",
        objectId: inv.id,
        diff: { roleCode: membershipRoleCode, roleLabel: roleRow.label, requestId: params.requestId },
      });

      const actorAfterAccept = await resolveTenantActor(client, inv.restaurant_id, params.userId);
      const landingPath = actorAfterAccept?.permissions.has("dashboard:read")
        ? "/app/vue-ensemble"
        : actorAfterAccept?.permissions.has("reservation:read")
          ? "/app/reservations"
          : "/app";

      return {
        kind: "ok",
        data: {
          invitationId: inv.id,
          restaurantId: inv.restaurant_id,
          restaurantName: restaurant.name,
          roleCode: membershipRoleCode,
          roleId: inv.role_id,
          roleLabel: roleRow.label,
          landingPath,
          status: "accepted",
        },
      };
    },
    { userId: params.userId },
  );
}
