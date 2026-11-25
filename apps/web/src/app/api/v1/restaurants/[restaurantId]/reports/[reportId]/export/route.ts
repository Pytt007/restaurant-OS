import {
  apiError,
  apiValidationError,
  getRequestId,
  logServerError,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { resolveTenantActor } from "@/lib/rbac";
import { ReportsEngineError, exportReportCsvInTx } from "@/lib/reports-engine";
import { exportReportBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { NextResponse } from "next/server";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * POST /api/v1/restaurants/[restaurantId]/reports/[reportId]/export (L12 — CSV UTF-8 neutralisé, report:export)
 * Accepte `reportId = "live"` (stats Pro/Premium) ou un UUID de rapport sauvegardé Premium.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string; reportId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, reportId } = await context.params;
    if (
      !uuidSchema.safeParse(restaurantId).success ||
      (reportId !== "live" && !uuidSchema.safeParse(reportId).success)
    ) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const rawText = await request.text();
      let body: unknown = {};
      if (rawText.trim().length > 0) {
        try {
          body = JSON.parse(rawText);
        } catch {
          return apiError(400, "INVALID_INPUT", "Corps JSON invalide.", requestId);
        }
      }

      const parsed = exportReportBodySchema.safeParse(body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      const exported = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) {
            throw new ReportsEngineError(404, "NOT_FOUND", "Restaurant inaccessible ou introuvable.");
          }
          return exportReportCsvInTx(client, {
            restaurantId,
            actor,
            reportId,
            delimiter: parsed.data.delimiter,
            overrideConfig: parsed.data.config,
            requestId,
          });
        },
        { userId: authCtx.user.id },
      );

      return new NextResponse(exported.csv, {
        status: 200,
        headers: {
          "Content-Type": "text/csv; charset=utf-8",
          "Content-Disposition": `attachment; filename="${exported.filename}"`,
          "X-Request-ID": requestId,
          "X-Export-Row-Count": String(exported.rowCount),
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "Referrer-Policy": "no-referrer",
        },
      });
    });
  } catch (error) {
    if (error instanceof ReportsEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError("POST /api/v1/restaurants/[id]/reports/[rid]/export failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
