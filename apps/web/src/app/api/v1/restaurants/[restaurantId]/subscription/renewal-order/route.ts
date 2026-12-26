import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { BillingEngineError, createRenewalOrderInTx } from "@/lib/billing-engine";
import { withAppPool } from "@/lib/db-request";
import {
  assertJekoSimulatorAllowed,
  getActiveJekoGateway,
  isLiveJekoEnabled,
} from "@/lib/payment-provider";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { hashRequestPayload, readRequiredIdempotencyKey } from "@/lib/reservation-engine";
import { createRenewalOrderBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { JekoProductionBlockedError } from "@ros/providers";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * POST /api/v1/restaurants/{restaurantId}/subscription/renewal-order (L08 — 04_Contrats_API §F)
 * - Strictement réservé au propriétaire principal (`billing:change`, DEC-039).
 * - `Idempotency-Key` obligatoire (même payload -> rejeu 200, payload différent -> 409).
 * - Refuse tout tarif non approuvé (DEC-076), tout 2e prépaiement (DEC-048 / PLAN-010)
 *   et tout retard multi-cycles relevant d'une régularisation admin (DEC-028 / PAY-005).
 * - Initialise exclusivement via `JekoLocalSimulator` en local/test (zéro paiement réel).
 */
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

    const idempotencyKey = readRequiredIdempotencyKey(request);
    if (!idempotencyKey) {
      return apiError(
        400,
        "INVALID_INPUT",
        "En-tête Idempotency-Key obligatoire (4 à 128 caractères).",
        requestId,
      );
    }

    // Garde-fou fail-closed immédiat (simulateur en local/test ou Jèko live si explicitement activé)
    if (isLiveJekoEnabled(process.env)) {
      getActiveJekoGateway(process.env);
    } else {
      assertJekoSimulatorAllowed(process.env);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = createRenewalOrderBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const requestHash = hashRequestPayload({
        restaurantId,
        planCode: parsed.data.planCode ?? null,
        clientAcknowledged: parsed.data.clientAcknowledged,
      });

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "billing:change")) {
            return { kind: "forbidden" as const };
          }

          const created = await createRenewalOrderInTx(client, {
            restaurantId,
            actorUserId: authCtx.user.id,
            idempotencyKey,
            requestHash,
            requestedPlanCode: parsed.data.planCode,
          });
          return { kind: "ok" as const, created };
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
          "Permission protégée billing:change (propriétaire principal) requise.",
          requestId,
        );
      }

      return apiSuccess(outcome.created.data, requestId, outcome.created.httpStatus);
    });
  } catch (error) {
    if (error instanceof BillingEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    if (error instanceof JekoProductionBlockedError) {
      return apiError(503, "PROVIDER_UNAVAILABLE", error.message, requestId);
    }
    logServerError(
      "POST /api/v1/restaurants/[id]/subscription/renewal-order failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
