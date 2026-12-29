import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { getGroupConsolidatedOverview } from "@/lib/group-dashboard-engine";
import { groupOverviewPeriodSchema } from "@ros/contracts";

export async function GET(request: Request) {
  const requestId = getRequestId(request);
  try {
    const url = new URL(request.url);
    const rawPeriod = url.searchParams.get("period") ?? "30d";
    const parsedPeriod = groupOverviewPeriodSchema.safeParse(rawPeriod);
    const period = parsedPeriod.success ? parsedPeriod.data : "30d";

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const data = await getGroupConsolidatedOverview(pool, {
        userId: authCtx.user.id,
        period,
      });

      const res = apiSuccess(data, requestId);
      res.headers.set("Cache-Control", "no-store");
      return res;
    });
  } catch (error) {
    logServerError("GET /api/v1/group/overview failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
