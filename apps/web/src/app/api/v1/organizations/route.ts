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
import { createOrganizationBodySchema } from "@ros/contracts";
import { withUserContextTransaction } from "@ros/db";

interface OrgRow {
  id: string;
  name: string;
  status: string;
  trial_claimed_at: Date | null;
  created_at: Date;
}

export async function GET(request: Request) {
  const requestId = getRequestId(request);
  try {
    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const rows = await withUserContextTransaction(pool, authCtx.user.id, async (client) => {
        const res = await client.query<OrgRow>(
          `SELECT id, name, status, trial_claimed_at, created_at
           FROM organizations
           ORDER BY created_at ASC`,
        );
        return res.rows;
      });

      return apiSuccess(
        rows.map((o) => ({
          id: o.id,
          name: o.name,
          status: o.status,
          trialClaimedAt: o.trial_claimed_at ? o.trial_claimed_at.toISOString() : null,
          createdAt: o.created_at.toISOString(),
        })),
        requestId,
        200,
      );
    });
  } catch (error) {
    logServerError("GET /api/v1/organizations failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

export async function POST(request: Request) {
  const requestId = getRequestId(request);
  try {
    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = createOrganizationBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const created = await withUserContextTransaction(pool, authCtx.user.id, async (client) => {
        const res = await client.query<OrgRow>(
          `INSERT INTO organizations (name, status, trial_claimed_at, created_by_user_id)
           VALUES ($1, 'active', NULL, $2)
           RETURNING id, name, status, trial_claimed_at, created_at`,
          [parsed.data.name, authCtx.user.id],
        );
        const org = res.rows[0]!;

        await client.query(
          `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
           VALUES (NULL, $1, 'organization_created', 'low', 'success', $2::jsonb)`,
          [authCtx.user.id, JSON.stringify({ organizationId: org.id, requestId })],
        );

        return org;
      });

      return apiSuccess(
        {
          id: created.id,
          name: created.name,
          status: created.status,
          trialClaimedAt: created.trial_claimed_at ? created.trial_claimed_at.toISOString() : null,
          createdAt: created.created_at.toISOString(),
        },
        requestId,
        201,
      );
    });
  } catch (error) {
    logServerError("POST /api/v1/organizations failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
