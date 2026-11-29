import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { acceptInvitationByToken, readInvitationTokenFromRequest } from "@/lib/invitations";

/**
 * POST /api/v1/invitations/accept (P0-2)
 * - Endpoint sécurisé par en-tête `X-Invitation-Token` (évite toute présence du jeton dans les URL/logs HTTP).
 * - Exige un utilisateur authentifié, revalide expiration, e-mail, quotas sièges et bascule le contexte actif.
 */
export async function POST(request: Request) {
  const requestId = getRequestId(request);
  try {
    const rawToken = readInvitationTokenFromRequest(request);
    if (!rawToken) {
      return apiError(410, "LINK_EXPIRED", "Jeton d'invitation invalide ou expiré.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(
          401,
          "AUTH_REQUIRED",
          "Authentification requise pour accepter l'invitation.",
          requestId,
        );
      }

      const outcome = await acceptInvitationByToken(pool, {
        rawToken,
        userId: authCtx.user.id,
        userEmail: authCtx.user.email,
        sessionId: authCtx.session.id,
        requestId,
      });

      if (outcome.kind === "expired") {
        return apiError(410, "LINK_EXPIRED", outcome.message, requestId);
      }
      if (outcome.kind === "identity_mismatch" || outcome.kind === "forbidden_plan") {
        return apiError(403, "FORBIDDEN", outcome.message, requestId);
      }
      if (outcome.kind === "seat_limit") {
        return apiError(422, "BUSINESS_RULE", outcome.message, requestId);
      }

      const res = apiSuccess(outcome.data, requestId, 200);
      res.headers.set("Cache-Control", "no-store");
      return res;
    });
  } catch (error) {
    logServerError("POST /api/v1/invitations/accept failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
