import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import {
  actorHasPermission,
  generateOpaqueToken,
  lockAndEvaluateSeats,
  resolveTenantActor,
} from "@/lib/rbac";
import { createInvitationBodySchema } from "@ros/contracts";
import { SYSTEM_ROLE_IDS, withTenantTransaction } from "@ros/db";
import { computeInvitationExpiresAt, normalizeInvitationRecipient } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant de restaurant invalide.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = createInvitationBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const recipientCanonical = normalizeInvitationRecipient(parsed.data.recipient);
      const { rawToken, tokenHash } = generateOpaqueToken();
      const nowUtc = new Date();
      const expiresAt = computeInvitationExpiresAt(nowUtc);

      try {
        const outcome = await withTenantTransaction(
          pool,
          restaurantId,
          async (client) => {
            const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
            if (!actor) return { kind: "not_found" as const };
            if (!actorHasPermission(actor, "member:invite")) {
              return { kind: "forbidden" as const, message: "Permission member:invite requise." };
            }

            // Ne jamais inviter directement au rôle système propriétaire (transfert dédié obligatoire)
            if (parsed.data.roleId === SYSTEM_ROLE_IDS.owner) {
              return {
                kind: "forbidden" as const,
                message:
                  "Le rôle Propriétaire ne s'attribue pas par invitation (utiliser le transfert de propriété).",
              };
            }

            // Verrouillage FOR UPDATE + expiration inline + comptage atomique des sièges (SEAT-001)
            const locked = await lockAndEvaluateSeats(client, restaurantId);
            if (!locked) return { kind: "not_found" as const };

            if (!locked.seats.canConsumeAdditionalSeat) {
              return {
                kind: "seat_limit" as const,
                seats: locked.seats,
              };
            }

            // Vérifie que le rôle existe dans le scope du restaurant et correspond au plan
            const roleRes = await client.query<{
              id: string;
              code: string;
              label: string;
              is_system: boolean;
              restaurant_id: string | null;
            }>(`SELECT id, code, label, is_system, restaurant_id FROM roles WHERE id = $1`, [
              parsed.data.roleId,
            ]);
            const targetRole = roleRes.rows[0];
            if (!targetRole) {
              return { kind: "invalid_role" as const, message: "Rôle introuvable ou hors périmètre." };
            }
            if (!targetRole.is_system && locked.restaurant.currentPlanCode !== "premium") {
              return {
                kind: "forbidden" as const,
                message: "Les rôles personnalisés nécessitent la formule Premium (DEC-031).",
              };
            }

            // Empêche d'inviter un utilisateur déjà membre actif (05_Machines_a_etats.md §6)
            const existingMember = await client.query<{ id: string }>(
              `SELECT m.id
               FROM memberships m
               INNER JOIN auth_user u ON u.id = m.user_id
               WHERE m.restaurant_id = $1
                 AND lower(u.email) = $2
                 AND m.status = 'active'`,
              [restaurantId, recipientCanonical],
            );
            if ((existingMember.rowCount ?? 0) > 0) {
              return {
                kind: "conflict" as const,
                message: "Cet utilisateur est déjà membre actif de l'établissement.",
              };
            }

            // Empêche la duplication d'invitation pending (DEC-070)
            const existingInvite = await client.query<{ id: string }>(
              `SELECT id FROM invitations
               WHERE restaurant_id = $1
                 AND recipient_canonical = $2
                 AND status = 'pending'
                 AND expires_at > now()`,
              [restaurantId, recipientCanonical],
            );
            if ((existingInvite.rowCount ?? 0) > 0) {
              return {
                kind: "conflict" as const,
                message: "Une invitation en attente existe déjà pour ce destinataire (DEC-070).",
              };
            }

            const insertRes = await client.query<{
              id: string;
              expires_at: Date;
              created_at: Date;
            }>(
              `INSERT INTO invitations (
                 restaurant_id, recipient_canonical, recipient_display, role_id,
                 token_hash, status, invited_by_user_id, expires_at
               )
               VALUES ($1, $2, $3, $4, $5, 'pending', $6, $7)
               RETURNING id, expires_at, created_at`,
              [
                restaurantId,
                recipientCanonical,
                parsed.data.recipient.trim(),
                targetRole.id,
                tokenHash,
                authCtx.user.id,
                expiresAt.toISOString(),
              ],
            );
            const inv = insertRes.rows[0]!;

            await client.query(
              `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
               VALUES ($1, $2, 'invitation_created', 'low', 'success', $3::jsonb)`,
              [
                restaurantId,
                authCtx.user.id,
                JSON.stringify({ invitationId: inv.id, roleId: targetRole.id, requestId }),
              ],
            );

            await recordAuditEventNonBlockingInTx(client, {
              restaurantId,
              actorUserId: authCtx.user.id,
              actorKind: actor.isPrimaryOwner ? "owner" : "staff",
              eventFamily: "staff",
              action: "invitation_created",
              objectKind: "invitation",
              objectId: inv.id,
              diff: { roleId: targetRole.id, roleCode: targetRole.code, requestId },
            });

            const appEnv = (process.env.APP_ENV ?? "local").toLowerCase();
            const exposeLocalAcceptToken = appEnv === "local" || appEnv === "test";

            return {
              kind: "ok" as const,
              data: {
                id: inv.id,
                recipient: parsed.data.recipient.trim(),
                roleId: targetRole.id,
                roleLabel: targetRole.label,
                status: "pending" as const,
                expiresAt: inv.expires_at.toISOString(),
                createdAt: inv.created_at.toISOString(),
                // Jeton confiné strictement à local/test (jamais exposé en staging/production)
                ...(exposeLocalAcceptToken ? { acceptToken: rawToken } : {}),
              },
            };
          },
          { userId: authCtx.user.id },
        );

        if (outcome.kind === "not_found") {
          return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
        }
        if (outcome.kind === "forbidden") {
          return apiError(403, "FORBIDDEN", outcome.message, requestId);
        }
        if (outcome.kind === "invalid_role") {
          return apiError(400, "INVALID_INPUT", outcome.message, requestId);
        }
        if (outcome.kind === "conflict") {
          return apiError(409, "CONFLICT", outcome.message, requestId);
        }
        if (outcome.kind === "seat_limit") {
          return apiError(
            422,
            "BUSINESS_RULE",
            `Plafond de sièges atteint pour la formule ${outcome.seats.planCode} (${outcome.seats.usedSeats}/${outcome.seats.maxSeats}).`,
            requestId,
          );
        }

        return apiSuccess(outcome.data, requestId, 201);
      } catch (err) {
        const pgErr = err as { code?: string };
        if (pgErr.code === "23505") {
          return apiError(
            409,
            "CONFLICT",
            "Une invitation en attente existe déjà pour ce destinataire.",
            requestId,
          );
        }
        throw err;
      }
    });
  } catch (error) {
    logServerError("POST /api/v1/restaurants/[id]/invitations failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
