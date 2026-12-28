import "server-only";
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
  ReservationEngineError,
  transitionReservationInTransaction,
} from "@/lib/reservation-engine";
import { rejectOrCancelReservationBodySchema, versionedActionBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import type { ReservationState } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

export function mapReservationEngineError(
  error: unknown,
  requestId: string,
  logLabel: string,
): Response {
  if (error instanceof ReservationEngineError) {
    return apiError(error.status, error.code, error.message, requestId);
  }
  logServerError(logLabel, requestId, error);
  return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
}

/**
 * Handler factorisé pour les transitions staff avec permission RBAC, RLS strict et `expectedVersion`.
 */
type PermissionKey = Parameters<typeof actorHasPermission>[1];

export async function handleStaffReservationTransition(
  request: Request,
  paramsPromise: Promise<{ restaurantId: string; reservationId: string }>,
  options: {
    permission: PermissionKey;
    targetState: ReservationState;
    allowReason?: boolean;
    logLabel: string;
  },
): Promise<Response> {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, reservationId } = await paramsPromise;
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

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const schema = options.allowReason
        ? rejectOrCancelReservationBodySchema
        : versionedActionBodySchema;
      const parsed = schema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, options.permission)) {
            return { kind: "forbidden" as const };
          }

          const updated = await transitionReservationInTransaction(client, {
            restaurantId,
            reservationId,
            targetState: options.targetState,
            actorUserId: authCtx.user.id,
            actorKind: "staff",
            expectedVersion: parsed.data.expectedVersion,
            reason:
              "reason" in parsed.data && typeof parsed.data.reason === "string"
                ? parsed.data.reason
                : undefined,
          });
          return { kind: "ok" as const, data: updated };
        },
        { userId: authCtx.user.id },
      );

      if (outcome.kind === "not_found") {
        return apiError(404, "NOT_FOUND", "Ressource inaccessible ou introuvable.", requestId);
      }
      if (outcome.kind === "forbidden") {
        return apiError(
          403,
          "FORBIDDEN",
          `Permission ${options.permission} requise.`,
          requestId,
        );
      }
      await flushLiveEmailOutboxBestEffort(pool, restaurantId);
      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    return mapReservationEngineError(error, requestId, options.logLabel);
  }
}

/**
 * Extrait le jeton privé transmis par en-tête `X-Reservation-Token` ou paramètre de requête `?token=`
 * (jamais journalisé en clair).
 */
export function extractPrivateReservationToken(request: Request, bodyToken?: string): string | null {
  const fromHeader = request.headers.get("x-reservation-token")?.trim();
  if (fromHeader && fromHeader.length >= 16) return fromHeader;
  if (bodyToken && bodyToken.trim().length >= 16) return bodyToken.trim();
  const url = new URL(request.url);
  const fromQuery = url.searchParams.get("token")?.trim();
  if (fromQuery && fromQuery.length >= 16) return fromQuery;
  return null;
}
