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
import { FneEngineError, certifyBillingDocumentFneInTx } from "@/lib/fne-engine";
import { withSaasAdminTransaction } from "@ros/db";
import { z } from "zod";

const uuidSchema = z.string().uuid();

const certifyFneBodySchema = z.discriminatedUnion("mode", [
  z.object({
    mode: z.literal("portal_manual"),
    fneReference: z.string().trim().min(6).max(64),
    fneVerificationUrl: z.string().trim().url().optional().nullable(),
    notes: z.string().trim().max(500).optional().nullable(),
  }),
  z.object({
    mode: z.literal("dgi_api"),
    clientCompanyName: z.string().trim().min(2).max(160).optional().nullable(),
    clientEmail: z.string().trim().email().optional().nullable(),
    clientPhone: z.string().trim().max(32).optional().nullable(),
    clientNcc: z.string().trim().max(16).optional().nullable(),
    paymentMethod: z
      .enum(["mobile-money", "card", "transfer", "cash", "check", "deferred"])
      .optional(),
  }),
]);

/**
 * POST /api/v1/admin/billing-documents/{documentId}/certify-fne
 * Certifie un reçu de paiement en Facture Normalisée Électronique (FNE DGI Côte d'Ivoire)
 * soit via référence officielle générée sur le portail web DGI (`portal_manual`),
 * soit via appel API FNE (`dgi_api`, fail-closed tant que non configuré).
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ documentId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { documentId } = await context.params;
    if (!uuidSchema.safeParse(documentId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant de document invalide.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const adminCheck = await pool.query<{ user_id: string }>(
        `SELECT user_id FROM saas_admins WHERE user_id = $1 AND status = 'active'`,
        [authCtx.user.id],
      );
      if (adminCheck.rowCount === 0) {
        return apiError(
          403,
          "FORBIDDEN",
          "Accès réservé à la Super Administration Financière SaaS.",
          requestId,
        );
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = certifyFneBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const targetTenantId = await withSaasAdminTransaction(pool, authCtx.user.id, async (client) => {
        const res = await client.query<{ restaurant_id: string }>(
          `SELECT restaurant_id FROM billing_documents WHERE id = $1 LIMIT 1`,
          [documentId],
        );
        return res.rows[0]?.restaurant_id ?? null;
      });
      if (!targetTenantId) {
        return apiError(404, "NOT_FOUND", "Document de facturation introuvable.", requestId);
      }

      const document = await withSaasAdminTransaction(
        pool,
        authCtx.user.id,
        async (client) => {
          return certifyBillingDocumentFneInTx(client, {
            adminUserId: authCtx.user.id,
            documentId,
            ...parsed.data,
          });
        },
        { tenantId: targetTenantId },
      );

      return apiSuccess({ document }, requestId);
    });
  } catch (error) {
    if (error instanceof FneEngineError) {
      return apiError(error.status, error.code, error.message, requestId, error.details);
    }
    logServerError("POST /api/v1/admin/billing-documents/[id]/certify-fne failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
