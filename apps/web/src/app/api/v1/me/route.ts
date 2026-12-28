import { apiError, apiSuccess, getRequestId, logServerError } from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { resolveTenantActor } from "@/lib/rbac";
import {
  buildRestaurantLogoPublicUrl,
  buildRestaurantLogoStaffUrl,
  isMissingLogoColumnError,
} from "@/lib/restaurant-logo";
import { meResponseDataSchema } from "@ros/contracts";
import { withTenantTransaction, withUserContextTransaction } from "@ros/db";

interface OrgRow {
  id: string;
  name: string;
  status: "active" | "suspended" | "closed";
  trial_claimed_at: Date | null;
  created_at: Date;
}

interface RestaurantMembershipRow {
  id: string;
  organization_id: string;
  slug: string;
  name: string;
  timezone: string;
  current_plan_code: "starter" | "pro" | "premium";
  status: "draft" | "active" | "suspended" | "closed";
  activated_at: Date | null;
  primary_owner_user_id: string;
  role_code: "owner" | "manager" | "receptionist" | "custom";
  role_id: string;
  logo_updated_at?: Date | null;
}

export async function GET(request: Request) {
  const requestId = getRequestId(request);
  try {
    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(401, "AUTH_REQUIRED", "Authentification requise.", requestId);
      }

      const base = await withUserContextTransaction(pool, authCtx.user.id, async (client) => {
        const orgsRes = await client.query<OrgRow>(
          `SELECT id, name, status, trial_claimed_at, created_at
           FROM organizations
           ORDER BY created_at ASC`,
        );

        let restRes;
        try {
          restRes = await client.query<RestaurantMembershipRow>(
            `SELECT r.id, r.organization_id, r.slug, r.name, r.timezone, r.current_plan_code,
                    r.status, r.activated_at, r.primary_owner_user_id, r.logo_updated_at,
                    m.role_code, m.role_id
             FROM memberships m
             INNER JOIN restaurants r ON r.id = m.restaurant_id
             WHERE m.user_id = $1 AND m.status = 'active'
             ORDER BY r.created_at ASC`,
            [authCtx.user.id],
          );
        } catch (err) {
          if (!isMissingLogoColumnError(err)) throw err;
          restRes = await client.query<RestaurantMembershipRow>(
            `SELECT r.id, r.organization_id, r.slug, r.name, r.timezone, r.current_plan_code,
                    r.status, r.activated_at, r.primary_owner_user_id, m.role_code, m.role_id
             FROM memberships m
             INNER JOIN restaurants r ON r.id = m.restaurant_id
             WHERE m.user_id = $1 AND m.status = 'active'
             ORDER BY r.created_at ASC`,
            [authCtx.user.id],
          );
        }

        const activeCtxRes = await client.query<{ active_restaurant_id: string }>(
          `SELECT active_restaurant_id
           FROM user_active_contexts
           WHERE session_id = $1 AND user_id = $2`,
          [authCtx.session.id, authCtx.user.id],
        );

        const adminCheckRes = await client.query<{ user_id: string }>(
          `SELECT user_id FROM saas_admins WHERE user_id = $1 AND status = 'active' LIMIT 1`,
          [authCtx.user.id],
        );
        const isSaasAdmin = adminCheckRes.rowCount !== null && adminCheckRes.rowCount > 0;

        // Transferts de propriété en attente destinés à l'utilisateur courant (autorisé par RLS app.user_id)
        const pendingTransfersRes = await client.query<{ restaurant_id: string }>(
          `SELECT restaurant_id
           FROM ownership_transfers
           WHERE to_user_id = $1
             AND state = 'awaiting_acceptance'
             AND expires_at > now()`,
          [authCtx.user.id],
        );
        const pendingTransferRestaurantIds = new Set(
          pendingTransfersRes.rows.map((row) => row.restaurant_id),
        );

        const accessibleIds = new Set(restRes.rows.map((r) => r.id));
        const storedActive = activeCtxRes.rows[0]?.active_restaurant_id ?? null;
        const activeRestaurantId =
          storedActive && accessibleIds.has(storedActive)
            ? storedActive
            : (restRes.rows[0]?.id ?? null);

        return {
          orgs: orgsRes.rows,
          restaurants: restRes.rows,
          isSaasAdmin,
          activeRestaurantId,
          pendingTransferRestaurantIds,
        };
      });

      // Résolution autoritaire des permissions effectives (système + rôles personnalisés Premium + DEC-039)
      const permissionsByRestaurantId = new Map<string, string[]>();
      for (const rest of base.restaurants) {
        const actor = await withTenantTransaction(
          pool,
          rest.id,
          (tc) => resolveTenantActor(tc, rest.id, authCtx.user.id),
          { userId: authCtx.user.id, readOnly: true },
        );
        permissionsByRestaurantId.set(
          rest.id,
          actor ? Array.from(actor.permissions).sort() : [],
        );
      }

      const data = meResponseDataSchema.parse({
        user: {
          id: authCtx.user.id,
          email: authCtx.user.email,
          name: authCtx.user.name,
          twoFactorEnabled: authCtx.user.twoFactorEnabled,
        },
        isSaasAdmin: base.isSaasAdmin,
        organizations: base.orgs.map((o) => ({
          id: o.id,
          name: o.name,
          status: o.status,
          trialClaimedAt: o.trial_claimed_at ? o.trial_claimed_at.toISOString() : null,
          createdAt: o.created_at.toISOString(),
        })),
        restaurants: base.restaurants.map((r) => ({
          id: r.id,
          organizationId: r.organization_id,
          slug: r.slug,
          name: r.name,
          timezone: r.timezone,
          currentPlanCode: r.current_plan_code,
          status: r.status,
          activatedAt: r.activated_at ? r.activated_at.toISOString() : null,
          roleCode: r.role_code,
          roleId: r.role_id,
          isPrimaryOwner: r.primary_owner_user_id === authCtx.user.id,
          permissions: permissionsByRestaurantId.get(r.id) ?? [],
          hasPendingOwnershipTransfer: base.pendingTransferRestaurantIds.has(r.id),
          logoUrl:
            r.status === "active"
              ? buildRestaurantLogoPublicUrl(r.slug, r.logo_updated_at)
              : buildRestaurantLogoStaffUrl(r.id, r.logo_updated_at),
        })),
        activeRestaurantId: base.activeRestaurantId,
      });

      return apiSuccess(data, requestId, 200);
    });
  } catch (error) {
    logServerError("GET /api/v1/me failed", requestId, error);
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
