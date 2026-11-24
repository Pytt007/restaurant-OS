import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { SYSTEM_ROLE_IDS, withSaasAdminTransaction } from "@ros/db";
import { evaluateExceptionalApproval } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * Super Administration SaaS — Approbation en double contrôle (2 administrateurs distincts, DEC-067).
 * - 1re approbation : open -> first_approved (aucune mutation de propriété)
 * - 2e approbation par un 2e admin distinct : first_approved -> completed + transfert atomique
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ caseId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { caseId } = await context.params;
    if (!uuidSchema.safeParse(caseId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant de dossier invalide.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const adminCheck = await pool.query<{ user_id: string }>(
        `SELECT user_id FROM saas_admins WHERE user_id = $1 AND status = 'active'`,
        [authCtx.user.id],
      );
      if (adminCheck.rowCount === 0) {
        return apiError(403, "FORBIDDEN", "Accès réservé à la Super Administration SaaS.", requestId);
      }

      // Étape 1 : lire le dossier pour récupérer restaurant_id
      const caseInfo = await withSaasAdminTransaction(pool, authCtx.user.id, async (client) => {
        const res = await client.query<{
          id: string;
          restaurant_id: string;
          target_new_owner_user_id: string;
          state: "open" | "first_approved" | "completed" | "rejected";
          first_approver_admin_id: string | null;
        }>(
          `SELECT id, restaurant_id, target_new_owner_user_id, state, first_approver_admin_id
           FROM ownership_recovery_cases
           WHERE id = $1`,
          [caseId],
        );
        return res.rows[0] ?? null;
      });

      if (!caseInfo) {
        return apiError(404, "NOT_FOUND", "Dossier de récupération introuvable.", requestId);
      }

      // Étape 2 : verrouiller restaurant + dossier et appliquer la transition DEC-067
      const outcome = await withSaasAdminTransaction(
        pool,
        authCtx.user.id,
        async (client) => {
          const restRes = await client.query<{ id: string; primary_owner_user_id: string }>(
            `SELECT id, primary_owner_user_id FROM restaurants WHERE id = $1 FOR UPDATE`,
            [caseInfo.restaurant_id],
          );
          const rest = restRes.rows[0];
          if (!rest) return { kind: "not_found" as const };

          const cRes = await client.query<{
            id: string;
            restaurant_id: string;
            target_new_owner_user_id: string;
            state: "open" | "first_approved" | "completed" | "rejected";
            first_approver_admin_id: string | null;
          }>(
            `SELECT id, restaurant_id, target_new_owner_user_id, state, first_approver_admin_id
             FROM ownership_recovery_cases
             WHERE id = $1
             FOR UPDATE`,
            [caseId],
          );
          const c = cRes.rows[0];
          if (!c) return { kind: "not_found" as const };

          const evalRes = evaluateExceptionalApproval({
            state: c.state,
            firstApproverAdminId: c.first_approver_admin_id,
            actingAdminId: authCtx.user.id,
          });

          if (!evalRes.ok) {
            await client.query(
              `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
               VALUES ($1, $2, 'ownership_recovery_double_control_denied', 'critical', 'denied', $3::jsonb)`,
              [c.restaurant_id, authCtx.user.id, JSON.stringify({ caseId: c.id, requestId })],
            );
            return { kind: "forbidden" as const, message: evalRes.reason };
          }

          if (evalRes.nextState === "first_approved") {
            await client.query(
              `UPDATE ownership_recovery_cases
               SET state = 'first_approved',
                   first_approver_admin_id = $2,
                   first_approved_at = now(),
                   updated_at = now()
               WHERE id = $1`,
              [c.id, authCtx.user.id],
            );

            await client.query(
              `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
               VALUES ($1, $2, 'ownership_recovery_first_approved', 'critical', 'success', $3::jsonb)`,
              [c.restaurant_id, authCtx.user.id, JSON.stringify({ caseId: c.id, requestId })],
            );

            return {
              kind: "ok" as const,
              data: { caseId: c.id, state: "first_approved" as const, ownershipTransferred: false },
            };
          }

          // 2e approbation par un 2e administrateur distinct : transfert atomique
          const prevOwnerId = rest.primary_owner_user_id;

          await client.query(
            `UPDATE ownership_transfers
             SET state = 'revoked', revoked_at = now(), updated_at = now()
             WHERE restaurant_id = $1 AND state = 'awaiting_acceptance'`,
            [c.restaurant_id],
          );

          await client.query(
            `UPDATE restaurants
             SET primary_owner_user_id = $2, updated_at = now()
             WHERE id = $1`,
            [c.restaurant_id, c.target_new_owner_user_id],
          );

          if (prevOwnerId !== c.target_new_owner_user_id) {
            await client.query(
              `UPDATE memberships
               SET role_code = 'manager', role_id = $3, updated_at = now()
               WHERE restaurant_id = $1 AND user_id = $2`,
              [c.restaurant_id, prevOwnerId, SYSTEM_ROLE_IDS.manager],
            );
          }

          await client.query(
            `INSERT INTO memberships (user_id, restaurant_id, role_code, role_id, status, joined_at)
             VALUES ($1, $2, 'owner', $3, 'active', now())
             ON CONFLICT (restaurant_id, user_id)
             DO UPDATE SET role_code = 'owner',
                           role_id = $3,
                           status = 'active',
                           left_at = NULL,
                           updated_at = now()`,
            [c.target_new_owner_user_id, c.restaurant_id, SYSTEM_ROLE_IDS.owner],
          );

          await client.query(
            `UPDATE ownership_recovery_cases
             SET state = 'completed',
                 second_approver_admin_id = $2,
                 second_approved_at = now(),
                 completed_at = now(),
                 updated_at = now()
             WHERE id = $1`,
            [c.id, authCtx.user.id],
          );

          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES ($1, $2, 'ownership_recovery_completed', 'critical', 'success', $3::jsonb)`,
            [
              c.restaurant_id,
              authCtx.user.id,
              JSON.stringify({
                caseId: c.id,
                firstApproverAdminId: c.first_approver_admin_id,
                secondApproverAdminId: authCtx.user.id,
                previousOwnerId: prevOwnerId,
                newOwnerId: c.target_new_owner_user_id,
                requestId,
              }),
            ],
          );

          return {
            kind: "ok" as const,
            data: {
              caseId: c.id,
              state: "completed" as const,
              ownershipTransferred: true,
              newOwnerUserId: c.target_new_owner_user_id,
            },
          };
        },
        { tenantId: caseInfo.restaurant_id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Dossier ou restaurant introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(403, "FORBIDDEN", outcome.message, requestId);
      }

      return apiSuccess(outcome.data, requestId, 200);
    });
  } catch (error) {
    logServerError("POST /api/v1/admin/ownership-recovery-cases/[id]/approve failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
