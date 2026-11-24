import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { createOwnershipRecoveryCaseBodySchema } from "@ros/contracts";
import { withSaasAdminTransaction } from "@ros/db";

/**
 * Super Administration SaaS — Ouverture d'un dossier de transfert exceptionnel (DEC-067).
 * Aucun changement de propriétaire à l'ouverture : exige 2 approbations d'administrateurs distincts.
 */
export async function POST(request: Request) {
  const requestId = getRequestId(request);
  try {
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

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = createOwnershipRecoveryCaseBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const created = await withSaasAdminTransaction(
        pool,
        authCtx.user.id,
        async (client) => {
          const restExists = await client.query<{ id: string }>(
            `SELECT id FROM restaurants WHERE id = $1`,
            [parsed.data.restaurantId],
          );
          if (restExists.rowCount === 0) return null;

          const targetExists = await client.query<{ id: string }>(
            `SELECT id FROM auth_user WHERE id = $1`,
            [parsed.data.targetNewOwnerUserId],
          );
          if (targetExists.rowCount === 0) return "invalid_target" as const;

          const res = await client.query<{ id: string; state: string; created_at: Date }>(
            `INSERT INTO ownership_recovery_cases (
               restaurant_id, target_new_owner_user_id, justification,
               evidence_summary_redacted, state, opened_by_admin_id
             )
             VALUES ($1, $2, $3, $4, 'open', $5)
             RETURNING id, state, created_at`,
            [
              parsed.data.restaurantId,
              parsed.data.targetNewOwnerUserId,
              parsed.data.justification,
              parsed.data.evidenceSummaryRedacted,
              authCtx.user.id,
            ],
          );
          const row = res.rows[0]!;

          await client.query(
            `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
             VALUES ($1, $2, 'ownership_recovery_case_opened', 'critical', 'success', $3::jsonb)`,
            [
              parsed.data.restaurantId,
              authCtx.user.id,
              JSON.stringify({ caseId: row.id, requestId }),
            ],
          );

          return row;
        },
        { tenantId: parsed.data.restaurantId },
      );

      if (created === null) {
        return apiError(404, "NOT_FOUND", "Restaurant introuvable.", requestId);
      }
      if (created === "invalid_target") {
        return apiError(400, "INVALID_INPUT", "Utilisateur bénéficiaire introuvable.", requestId);
      }

      return apiSuccess(
        {
          id: created.id,
          restaurantId: parsed.data.restaurantId,
          targetNewOwnerUserId: parsed.data.targetNewOwnerUserId,
          state: created.state,
          createdAt: created.created_at.toISOString(),
        },
        requestId,
        201,
      );
    });
  } catch (error) {
    logServerError("POST /api/v1/admin/ownership-recovery-cases failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
