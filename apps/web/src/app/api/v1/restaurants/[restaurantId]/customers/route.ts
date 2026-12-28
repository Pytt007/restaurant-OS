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
  createCrmCustomerInTx,
  listCrmCustomersInTx,
} from "@/lib/crm-engine";
import { withAppPool } from "@/lib/db-request";
import { resolveTenantActor } from "@/lib/rbac";
import { createCrmCustomerBodySchema, crmCustomersQuerySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * GET /api/v1/restaurants/[restaurantId]/customers (L12 — CRM Clients, customer:read)
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant restaurant invalide.", requestId);
    }

    const url = new URL(request.url);
    const parsedQuery = crmCustomersQuerySchema.safeParse({
      search: url.searchParams.get("search") ?? undefined,
      period: url.searchParams.get("period") ?? undefined,
      tag: url.searchParams.get("tag") ?? undefined,
      cursor: url.searchParams.get("cursor") ?? undefined,
      limit: url.searchParams.get("limit") ?? undefined,
    });
    if (!parsedQuery.success) {
      return apiValidationError(parsedQuery.error, requestId);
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
          return listCrmCustomersInTx(client, {
            restaurantId,
            actor,
            search: parsedQuery.data.search,
            period: parsedQuery.data.period,
            tag: parsedQuery.data.tag,
            cursor: parsedQuery.data.cursor,
            limit: parsedQuery.data.limit,
          });
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    if (error instanceof CrmEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("GET /api/v1/restaurants/[id]/customers failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

/**
 * POST /api/v1/restaurants/[restaurantId]/customers (L12 — CRM Clients, customer:write)
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant restaurant invalide.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = createCrmCustomerBodySchema.safeParse(parsedJson.body);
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
          return createCrmCustomerInTx(client, {
            restaurantId,
            actor,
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

      return apiSuccess({ customer }, requestId, 201);
    });
  } catch (error) {
    if (error instanceof CrmEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("POST /api/v1/restaurants/[id]/customers failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
