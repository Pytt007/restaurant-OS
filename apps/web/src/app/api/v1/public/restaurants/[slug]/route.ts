import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import {
  applyPublicWidgetCors,
  handlePublicWidgetPreflight,
  loadPublicRestaurantBySlug,
} from "@/lib/widget-cors";
import { withTenantTransaction } from "@ros/db";
import { AVAILABILITY_POLICY_V42, isWidgetEnabledForPlan } from "@ros/domain";

/**
 * OPTIONS /api/v1/public/restaurants/{slug} — preflight CORS widget strict.
 */
export async function OPTIONS(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const requestId = getRequestId(request);
  const { slug } = await context.params;
  return handlePublicWidgetPreflight(request, slug, "GET, OPTIONS", requestId);
}

/**
 * GET /api/v1/public/restaurants/{slug} (04_Contrats_API.md §B)
 * Retourne exclusivement les métadonnées publiques de réservation :
 * nom, slug, fuseau, description publique, politique de réservation, horaires publics,
 * et disponibilité du widget selon la formule (false en Starter, true en Pro/Premium).
 * Ne révèle JAMAIS l'UUID interne, l'équipe, le CRM, les tables, les zones ni les paramètres privés.
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ slug: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { slug } = await context.params;
    const ctx = await loadPublicRestaurantBySlug(slug);
    if (!ctx) {
      return apiError(404, "NOT_FOUND", "Établissement introuvable.", requestId);
    }

    const services = await withAppPool(async (pool) =>
      withTenantTransaction(
        pool,
        ctx.id,
        async (client) => {
          const res = await client.query<{
            id: string;
            weekday: number;
            service_name: string;
            local_start: string;
            local_end: string;
            duration_minutes: number;
            slot_step_minutes: number;
          }>(
            `SELECT id, weekday, service_name, local_start, local_end, duration_minutes, slot_step_minutes
             FROM service_schedules
             WHERE restaurant_id = $1 AND is_active = true
             ORDER BY weekday ASC, local_start ASC`,
            [ctx.id],
          );
          return res.rows.map((r) => ({
            serviceId: r.id,
            weekday: Number(r.weekday),
            serviceName: r.service_name,
            localStart: String(r.local_start).slice(0, 5),
            localEnd: String(r.local_end).slice(0, 5),
            durationMinutes: Number(r.duration_minutes),
            slotStepMinutes: Number(r.slot_step_minutes),
          }));
        },
        { readOnly: true },
      ),
    );

    const response = apiSuccess(
      {
        slug: ctx.slug,
        name: ctx.name,
        timezone: ctx.timezone,
        publicDescription: ctx.publicDescription,
        confirmationMode: ctx.confirmationMode,
        pendingTtlMinutes: ctx.pendingTtlMinutes,
        selfCancelCutoffHours: ctx.selfCancelCutoffHours,
        widgetEnabled: isWidgetEnabledForPlan(ctx.planCode),
        policy: {
          slotStepMinutes: AVAILABILITY_POLICY_V42.slotStepMinutes,
          bookingHorizonDays: AVAILABILITY_POLICY_V42.bookingHorizonDays,
          minNoticeMinutes: AVAILABILITY_POLICY_V42.minNoticeMinutes,
        },
        services,
      },
      requestId,
    );
    response.headers.set("Cache-Control", "no-store");
    return applyPublicWidgetCors(response, request, ctx, "GET, OPTIONS");
  } catch (error) {
    logServerError("GET /api/v1/public/restaurants/[slug] failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
