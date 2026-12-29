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
  CampaignsSmsEngineError,
  getSmsSettingsInTx,
  sendTestSmsForRestaurant,
  updateSmsSettingsInTx,
} from "@/lib/campaigns-sms-engine";
import { withAppPool } from "@/lib/db-request";
import { resolveTenantActor } from "@/lib/rbac";
import { putSmsSettingsBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { normalizeCrmPhoneE164 } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();
const testSmsBodySchema = z.object({
  toPhone: z.string().trim().min(7).max(30),
});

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
            throw new CampaignsSmsEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          return getSmsSettingsInTx(client, restaurantId, actor);
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    if (error instanceof CampaignsSmsEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "GET /api/v1/restaurants/[restaurantId]/sms-settings failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}

export async function PUT(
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

    const parsed = putSmsSettingsBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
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
            throw new CampaignsSmsEngineError(404, "NOT_FOUND", "Établissement introuvable.");
          }
          return updateSmsSettingsInTx(client, restaurantId, actor, parsed.data);
        },
        { userId: authCtx.user.id },
      );

      return apiSuccess(data, requestId);
    });
  } catch (error) {
    if (error instanceof CampaignsSmsEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "PUT /api/v1/restaurants/[restaurantId]/sms-settings failed",
      requestId,
      error,
    );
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

    const parsed = testSmsBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    const cleanPhone = normalizeCrmPhoneE164(parsed.data.toPhone);
    if (!cleanPhone) {
      return apiError(
        400,
        "INVALID_INPUT",
        "Numéro international E.164 requis (ex. +2250701020304).",
        requestId,
      );
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const result = await sendTestSmsForRestaurant(pool, {
        restaurantId,
        userId: authCtx.user.id,
        toPhoneE164: cleanPhone,
      });

      return apiSuccess(result, requestId);
    });
  } catch (error) {
    if (error instanceof CampaignsSmsEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "POST /api/v1/restaurants/[restaurantId]/sms-settings failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
