import "server-only";
import { getAuthenticatedContext, requestMayCarryAuthCredentials } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { loadPublicDepositPolicyInTx } from "@/lib/deposit-policy-db";
import {
  buildRestaurantLogoStaffUrl,
  isMissingLogoColumnError,
} from "@/lib/restaurant-logo";
import type { PublicDepositPolicyDto } from "@ros/contracts";
import { withTenantTransaction, withUserContextTransaction } from "@ros/db";
import type { PlanCode } from "@ros/domain";

const SLUG_REGEX = /^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/;

export interface OwnerPreviewRestaurantContext {
  id: string;
  slug: string;
  name: string;
  status: "draft" | "suspended" | "closed";
  timezone: string;
  planCode: PlanCode;
  confirmationMode: "auto" | "manual";
  pendingTtlMinutes: number;
  selfCancelCutoffHours: number;
  publicDescription: string | null;
  logoUrl: string | null;
  depositPolicy: PublicDepositPolicyDto | null;
  activeSchedulesCount: number;
}

/**
 * Permet à un membre actif authentifié (propriétaire / manager / équipe) de prévisualiser
 * ses propres pages `/r/{slug}` et `/r/{slug}/carte` tant que l'établissement est en `draft`
 * (ou suspendu/clôturé), SANS jamais exposer l'établissement aux visiteurs anonymes ni aux autres tenants.
 */
export async function resolveOwnerPreviewForSlug(
  slug: string,
  reqHeaders: Headers,
): Promise<OwnerPreviewRestaurantContext | null> {
  const normalizedSlug = slug.trim().toLowerCase();
  if (!SLUG_REGEX.test(normalizedSlug)) return null;
  if (!requestMayCarryAuthCredentials(reqHeaders)) return null;

  try {
    return await withAppPool(async (pool) => {
      const syntheticReq = new Request("http://internal.ros.local/preview", {
        headers: reqHeaders,
      });
      const authCtx = await getAuthenticatedContext(pool, syntheticReq);
      if (!authCtx) return null;

      type MemberRestaurantRow = {
        id: string;
        slug: string;
        name: string;
        status: "draft" | "active" | "suspended" | "closed";
        timezone: string;
        current_plan_code: PlanCode;
        confirmation_mode: "auto" | "manual";
        pending_ttl_minutes: number;
        self_cancel_cutoff_hours: number;
        public_description: string | null;
        logo_updated_at?: Date | null;
      };

      const matched = await withUserContextTransaction(
        pool,
        authCtx.user.id,
        async (client) => {
          let res;
          try {
            res = await client.query<MemberRestaurantRow>(
              `SELECT r.id, r.slug, r.name, r.status, r.timezone, r.current_plan_code,
                      r.confirmation_mode, r.pending_ttl_minutes, r.self_cancel_cutoff_hours,
                      r.public_description, r.logo_updated_at
               FROM memberships m
               INNER JOIN restaurants r ON r.id = m.restaurant_id
               WHERE m.user_id = $1
                 AND m.status = 'active'
                 AND r.slug = $2
               LIMIT 1`,
              [authCtx.user.id, normalizedSlug],
            );
          } catch (err) {
            if (!isMissingLogoColumnError(err)) throw err;
            res = await client.query<MemberRestaurantRow>(
              `SELECT r.id, r.slug, r.name, r.status, r.timezone, r.current_plan_code,
                      r.confirmation_mode, r.pending_ttl_minutes, r.self_cancel_cutoff_hours,
                      r.public_description
               FROM memberships m
               INNER JOIN restaurants r ON r.id = m.restaurant_id
               WHERE m.user_id = $1
                 AND m.status = 'active'
                 AND r.slug = $2
               LIMIT 1`,
              [authCtx.user.id, normalizedSlug],
            );
          }
          return res.rows[0] ?? null;
        },
      );

      if (!matched || matched.status === "active") {
        return null;
      }

      const details = await withTenantTransaction(
        pool,
        matched.id,
        async (tc) => {
          const schedRes = await tc.query<{ cnt: number }>(
            `SELECT COUNT(*)::int AS cnt
             FROM service_schedules
             WHERE restaurant_id = $1 AND is_active = true`,
            [matched.id],
          );
          const depositPolicy = await loadPublicDepositPolicyInTx(tc, matched.id);
          return {
            activeSchedulesCount: Number(schedRes.rows[0]?.cnt ?? 0),
            depositPolicy,
          };
        },
        { userId: authCtx.user.id, readOnly: true },
      );

      return {
        id: matched.id,
        slug: matched.slug,
        name: matched.name,
        status: matched.status,
        timezone: matched.timezone,
        planCode: matched.current_plan_code,
        confirmationMode: matched.confirmation_mode,
        pendingTtlMinutes: Number(matched.pending_ttl_minutes),
        selfCancelCutoffHours: Number(matched.self_cancel_cutoff_hours),
        publicDescription: matched.public_description,
        logoUrl: buildRestaurantLogoStaffUrl(matched.id, matched.logo_updated_at),
        depositPolicy: details.depositPolicy,
        activeSchedulesCount: details.activeSchedulesCount,
      };
    });
  } catch {
    return null;
  }
}
