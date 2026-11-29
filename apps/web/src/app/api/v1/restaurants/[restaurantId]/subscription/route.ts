import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import {
  loadPlansCatalogFromDb,
  loadRestaurantActivationReadiness,
  syncAndLoadRestaurantSubscriptionInTx,
} from "@/lib/subscription-engine";
import type { SubscriptionOverviewData } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { evaluateStarterQuota } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z.string().uuid();

/**
 * GET /api/v1/restaurants/{restaurantId}/subscription
 * - Évalue inline l'horloge serveur (essai 14j, grâce 72h, descente DEC-052, mode restreint, cycle prépayé).
 * - Expose le catalogue officiel V4.2 depuis PostgreSQL (priceAmount = null, priceApproved = false — DEC-076).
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
          // P2-7 : lecture abonnement réservée aux rôles d'administration (Propriétaire billing:change ou Manager member:read)
          if (
            !actorHasPermission(actor, "billing:change") &&
            !actorHasPermission(actor, "member:read")
          ) {
            return { kind: "forbidden" as const };
          }

          const nowUtc = new Date();
          const synced = await syncAndLoadRestaurantSubscriptionInTx(client, restaurantId, {
            nowUtc,
          });
          if (!synced) return { kind: "not_found" as const };

          const orgRes = await client.query<{
            id: string;
            name: string;
            trial_claimed_at: Date | null;
          }>(
            `SELECT id, name, trial_claimed_at
             FROM organizations
             WHERE id = $1
             LIMIT 1`,
            [synced.restaurant.organizationId],
          );
          const org = orgRes.rows[0];
          if (!org) return { kind: "not_found" as const };

          const readiness = await loadRestaurantActivationReadiness(client, restaurantId);

          const countsRes = await client.query<{
            active_members: number;
            pending_invitations: number;
            active_zones: number;
          }>(
            `SELECT
               (SELECT count(*)::int FROM memberships WHERE restaurant_id = $1 AND status = 'active') AS active_members,
               (SELECT count(*)::int FROM invitations WHERE restaurant_id = $1 AND status = 'pending' AND expires_at > now()) AS pending_invitations,
               (SELECT count(*)::int FROM zones WHERE restaurant_id = $1 AND is_active = true) AS active_zones`,
            [restaurantId],
          );
          const counts = countsRes.rows[0] ?? {
            active_members: 0,
            pending_invitations: 0,
            active_zones: 0,
          };

          const ledgerRes = await client.query<{
            total_units: number;
            provisional_grace_units: number;
          }>(
            `SELECT
               COALESCE(SUM(units), 0)::int AS total_units,
               COALESCE(SUM(units) FILTER (WHERE entry_kind = 'grace_provisional'), 0)::int AS provisional_grace_units
             FROM quota_ledger
             WHERE restaurant_id = $1 AND cycle_key = $2`,
            [restaurantId, synced.access.quotaCycleKey],
          );
          const totalUnits = Number(ledgerRes.rows[0]?.total_units ?? 0);
          const provisionalGraceUnits = Number(ledgerRes.rows[0]?.provisional_grace_units ?? 0);
          const quotaEval = evaluateStarterQuota(synced.effectivePlanCode, totalUnits);

          const plansCatalog = await loadPlansCatalogFromDb(client);
          const canChangeBilling = actorHasPermission(actor, "billing:change");
          const activeMembers = Number(counts.active_members);
          const pendingInvitations = Number(counts.pending_invitations);

          const data: SubscriptionOverviewData = {
            restaurant: {
              id: synced.restaurant.id,
              name: synced.restaurant.name,
              slug: synced.restaurant.slug,
              status: synced.restaurant.status,
              currentPlanCode: synced.effectivePlanCode,
              activatedAt: synced.restaurant.activatedAt,
            },
            organization: {
              id: org.id,
              name: org.name,
              trialAlreadyClaimed: org.trial_claimed_at !== null,
              trialClaimedAt: org.trial_claimed_at
                ? new Date(org.trial_claimed_at).toISOString()
                : null,
            },
            readiness,
            subscription: synced.subscription,
            effectiveAccess: synced.access,
            usage: {
              activeMembers,
              pendingInvitations,
              seatsUsed: activeMembers + pendingInvitations,
              seatsMax: synced.access.entitlements.maxSeats,
              activeZonesCount: Number(counts.active_zones),
              zonesMax: synced.access.entitlements.maxActiveZones,
              reservationsUsed: quotaEval.usedUnits,
              reservationsMax: quotaEval.maxPerCycle,
              reservationsRemaining: quotaEval.remainingUnits,
              provisionalGraceUnits,
            },
            plansCatalog,
            permissions: {
              isPrimaryOwner: actor.isPrimaryOwner,
              canActivate: canChangeBilling && synced.restaurant.status === "draft",
              canReadCycles: canChangeBilling,
              canChangeBilling,
            },
            generatedAt: nowUtc.toISOString(),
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
          "Accès réservé au propriétaire ou aux rôles habilités à la gestion de l'établissement.",
          requestId,
        );
      }
      return apiSuccess(outcome.data, requestId);
    });
  } catch (error) {
    logServerError("GET /api/v1/restaurants/[id]/subscription failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
