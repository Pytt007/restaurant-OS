import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { previewInvitationByToken, readInvitationTokenFromRequest } from "@/lib/invitations";

/**
 * POST /api/v1/invitations/preview (P0-2)
 * - Lit le jeton exclusivement depuis l'en-tête HTTP `X-Invitation-Token` (jamais en query string).
 * - Retourne un résumé minimisé (nom du restaurant, rôle, expiration, destinataire masqué) ou un statut explicite.
 * - Zéro fuite de jeton, zéro PII complète, `Cache-Control: no-store`.
 */
export async function POST(request: Request) {
  const requestId = getRequestId(request);
  try {
    const rawToken = readInvitationTokenFromRequest(request);
    if (!rawToken) {
      const res = apiSuccess(
        {
          status: "invalid" as const,
          message: "Jeton d'invitation invalide ou manquant.",
        },
        requestId,
        200,
      );
      res.headers.set("Cache-Control", "no-store");
      return res;
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request).catch(() => null);
      const preview = await previewInvitationByToken(
        pool,
        rawToken,
        authCtx ? { email: authCtx.user.email } : null,
      );
      const res = apiSuccess(preview, requestId, 200);
      res.headers.set("Cache-Control", "no-store");
      return res;
    });
  } catch (error) {
    logServerError("POST /api/v1/invitations/preview failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
