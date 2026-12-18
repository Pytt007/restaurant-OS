import { apiError, getRequestId } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { resolvePortabilityObjectStorage } from "@/lib/object-storage";
import {
  downloadExportArtifactInTx,
  requirePortabilityOwner,
} from "@/lib/portability-engine";
import { mapPortabilityError, uuidParamSchema } from "@/lib/portability-route-helpers";
import { withTenantTransaction } from "@ros/db";

export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string; jobId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, jobId } = await context.params;
    if (
      !uuidParamSchema.safeParse(restaurantId).success ||
      !uuidParamSchema.safeParse(jobId).success
    ) {
      return apiError(400, "INVALID_INPUT", "Identifiants invalides.", requestId);
    }

    const url = new URL(request.url);
    const rawToken =
      request.headers.get("x-export-token")?.trim() ||
      url.searchParams.get("token")?.trim() ||
      null;

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification propriétaire requise.", requestId);
      }

      const storage = await resolvePortabilityObjectStorage();
      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          await requirePortabilityOwner(
            client,
            restaurantId,
            authCtx.user.id,
            "data:export:download",
          );
          return downloadExportArtifactInTx(
            client,
            restaurantId,
            jobId,
            authCtx.user.id,
            rawToken,
            new Date(),
            storage,
          );
        },
        { userId: authCtx.user.id },
      );

      if (!outcome.ok) {
        return apiError(outcome.status, outcome.code, outcome.message, requestId);
      }

      return new Response(Buffer.from(outcome.zipBytes), {
        status: 200,
        headers: {
          "Content-Type": "application/zip",
          "Content-Disposition": `attachment; filename="${outcome.filename}"`,
          "Content-Length": String(outcome.zipBytes.byteLength),
          "X-Content-Type-Options": "nosniff",
          "X-Export-SHA256": outcome.sha256,
          "X-Request-ID": requestId,
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "Referrer-Policy": "no-referrer",
        },
      });
    });
  } catch (error) {
    return mapPortabilityError(error, requestId, "GET /data/exports/[jobId]/download");
  }
}
