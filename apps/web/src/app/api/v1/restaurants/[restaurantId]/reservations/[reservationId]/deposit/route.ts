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
import {
  DepositEngineError,
  loadReservationDepositSummaryInTx,
  staffManageReservationDepositInTx,
} from "@/lib/deposit-engine";
import { flushLiveEmailOutboxBestEffort } from "@/lib/notification-engine";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { staffManageDepositBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string; reservationId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, reservationId } = await context.params;
    if (
      !uuidSchema.safeParse(restaurantId).success ||
      !uuidSchema.safeParse(reservationId).success
    ) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const deposit = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new DepositEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          if (!actorHasPermission(actor, "reservation:read")) {
            throw new DepositEngineError(403, "FORBIDDEN", "Permission reservation:read requise.");
          }
          return loadReservationDepositSummaryInTx(client, restaurantId, reservationId);
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      return apiSuccess({ deposit }, requestId);
    });
  } catch (error) {
    if (error instanceof DepositEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "GET /api/v1/restaurants/[restaurantId]/reservations/[reservationId]/deposit failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string; reservationId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, reservationId } = await context.params;
    if (
      !uuidSchema.safeParse(restaurantId).success ||
      !uuidSchema.safeParse(reservationId).success
    ) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = staffManageDepositBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const deposit = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new DepositEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          return staffManageReservationDepositInTx(client, {
            restaurantId,
            actor,
            reservationId,
            action: parsed.data.action,
            paymentMethod: parsed.data.paymentMethod,
            notes: parsed.data.notes,
          });
        },
        { userId: authCtx.user.id },
      );

      if (parsed.data.action === "mark_paid") {
        await flushLiveEmailOutboxBestEffort(pool, restaurantId);
      }

      return apiSuccess({ deposit }, requestId);
    });
  } catch (error) {
    if (error instanceof DepositEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "POST /api/v1/restaurants/[restaurantId]/reservations/[reservationId]/deposit failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
