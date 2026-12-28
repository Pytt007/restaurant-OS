import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import {
  CrmEngineError,
  getCrmCustomerInTx,
  updateCrmCustomerInTx,
} from "@/lib/crm-engine";
import { withAppPool } from "@/lib/db-request";
import { resolveTenantActor } from "@/lib/rbac";
import { updateCrmCustomerBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * GET /api/v1/restaurants/[restaurantId]/customers/[customerId] (L12 — CRM Clients, customer:read)
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string; customerId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, customerId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(customerId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const data = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new CrmEngineError(404, "NOT_FOUND", "Restaurant inaccessible ou introuvable.");
          }
          return getCrmCustomerInTx(client, { restaurantId, actor, customerId });
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    if (error instanceof CrmEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("GET /api/v1/restaurants/[id]/customers/[cid] failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

/**
 * PATCH /api/v1/restaurants/[restaurantId]/customers/[customerId] (L12 — CRM Clients, customer:write)
 */
export async function PATCH(
  request: Request,
  context: { params: Promise<{ restaurantId: string; customerId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, customerId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(customerId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = updateCrmCustomerBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const customer = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new CrmEngineError(404, "NOT_FOUND", "Restaurant inaccessible ou introuvable.");
          }
          return updateCrmCustomerInTx(client, {
            restaurantId,
            actor,
            customerId,
            name: parsed.data.name,
            phoneE164: parsed.data.phoneE164,
            email: parsed.data.email,
            notesRedacted: parsed.data.notesRedacted,
            tags: parsed.data.tags,
            dietaryNotes: parsed.data.dietaryNotes,
            requestId,
          });
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess({ customer }, requestId);
    });
  } catch (error) {
    if (error instanceof CrmEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("PATCH /api/v1/restaurants/[id]/customers/[cid] failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
