import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import {
  mapCycleRowToDto,
  syncAndLoadRestaurantSubscriptionInTx,
} from "@/lib/subscription-engine";
import type { SubscriptionCyclesResponseData } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import type { CyclePaidState, PlanCode } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * GET /api/v1/restaurants/{restaurantId}/subscription/cycles
 * Historique des cycles d'abonnement et des transitions commerciales.
 * Strictement réservé au propriétaire principal (`billing:change`, DEC-039).
 */
export async function GET(
  request: Request,
  context: { params: Promise<{ restaurantId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success) {
      return apiError(400, "INVALID_INPUT", "Identifiant de restaurant invalide.", requestId);
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const outcome = await withTenantTransaction(
        pool,
        restaurantId,
        async (client) => {
          const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
          if (!actor) return { kind: "not_found" as const };
          if (!actorHasPermission(actor, "billing:change")) {
            return { kind: "forbidden" as const };
          }

          const synced = await syncAndLoadRestaurantSubscriptionInTx(client, restaurantId);
          if (!synced) return { kind: "not_found" as const };

          if (!synced.subscription) {
            const emptyData: SubscriptionCyclesResponseData = {
              restaurantId,
              subscriptionId: null,
              billingAnchorDay: null,
              cycles: [],
              events: [],
            };
            return { kind: "ok" as const, data: emptyData };
          }

          const cyclesRes = await client.query<{
            id: string;
            restaurant_id: string;
            subscription_id: string;
            plan_version_id: string;
            plan_code: PlanCode;
            cycle_key: string;
            starts_at: Date;
            ends_at: Date;
            paid_state: CyclePaidState;
            paid_at: Date | null;
            grace_ends_at: Date | null;
            is_prepaid_future: boolean;
          }>(
            `SELECT id, restaurant_id, subscription_id, plan_version_id, plan_code, cycle_key,
                    starts_at, ends_at, paid_state, paid_at, grace_ends_at, is_prepaid_future
             FROM subscription_cycles
             WHERE restaurant_id = $1 AND subscription_id = $2
             ORDER BY starts_at DESC
             LIMIT 50`,
            [restaurantId, synced.subscription.id],
          );

          const eventsRes = await client.query<{
            id: string;
            actor_kind: "staff" | "system" | "saas_admin";
            from_state: string | null;
            to_state: string;
            event_type: string;
            metadata_redacted: Record<string, unknown>;
            occurred_at: Date;
          }>(
            `SELECT id, actor_kind, from_state, to_state, event_type, metadata_redacted, occurred_at
             FROM subscription_events
             WHERE restaurant_id = $1 AND subscription_id = $2
             ORDER BY occurred_at DESC
             LIMIT 100`,
            [restaurantId, synced.subscription.id],
          );

          const data: SubscriptionCyclesResponseData = {
            restaurantId,
            subscriptionId: synced.subscription.id,
            billingAnchorDay: synced.subscription.billingAnchorDay,
            cycles: cyclesRes.rows.map(mapCycleRowToDto),
            events: eventsRes.rows.map((ev) => ({
              id: ev.id,
              actorKind: ev.actor_kind,
              fromState: ev.from_state,
              toState: ev.to_state,
              eventType: ev.event_type,
              metadataRedacted: ev.metadata_redacted ?? {},
              occurredAt: new Date(ev.occurred_at).toISOString(),
            })),
          };

          return { kind: "ok" as const, data };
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
      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    logServerError("GET /api/v1/restaurants/[id]/subscription/cycles failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
