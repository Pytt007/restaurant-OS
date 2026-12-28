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
import { flushLiveEmailOutboxBestEffort } from "@/lib/notification-engine";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import {
  WaitlistEngineError,
  createWaitlistEntryInTx,
  listWaitlistEntriesInTx,
} from "@/lib/waitlist-engine";
import {
  createStaffWaitlistBodySchema,
  waitlistListQuerySchema,
} from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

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
    const parsedQuery = waitlistListQuerySchema.safeParse({
      date: url.searchParams.get("date") ?? undefined,
      state: url.searchParams.get("state") ?? undefined,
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
            throw new WaitlistEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          return listWaitlistEntriesInTx(client, {
            restaurantId,
            actor,
            date: parsedQuery.data.date,
            state: parsedQuery.data.state,
            limit: parsedQuery.data.limit,
          });
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    if (error instanceof WaitlistEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("GET /api/v1/restaurants/[restaurantId]/waitlist failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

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

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = createStaffWaitlistBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const entry = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new WaitlistEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          if (!actor.isPrimaryOwner && !actorHasPermission(actor, "reservation:create")) {
            throw new WaitlistEngineError(
              403,
              "FORBIDDEN",
              "Permission reservation:create requise.",
            );
          }

          return createWaitlistEntryInTx(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
            actorKind: "staff",
            requestedDate: parsed.data.date,
            partySize: parsed.data.partySize,
            preferredServiceName: parsed.data.preferredServiceName,
            preferredTimeLabel: parsed.data.preferredTimeLabel,
            name: parsed.data.name,
            phone: parsed.data.phone,
            email: parsed.data.email,
            notes: parsed.data.notes,
            source: "staff",
            locale: "fr",
          });
        },
        { userId: authCtx.user.id },
      );

      await flushLiveEmailOutboxBestEffort(pool, restaurantId);
      return apiSuccess({ entry }, requestId, 201);
    });
  } catch (error) {
    if (error instanceof WaitlistEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("POST /api/v1/restaurants/[restaurantId]/waitlist failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
