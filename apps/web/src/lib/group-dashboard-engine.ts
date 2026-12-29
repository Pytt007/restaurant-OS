import "server-only";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import type {
  CrossVenueVipGuestDto,
  GroupConsolidatedOverviewDto,
  GroupOverviewPeriodDto,
  GroupVenueMetricsDto,
} from "@ros/contracts";
import {
  withTenantTransaction,
  withUserContextTransaction,
  type Pool,
  type PoolClient,
} from "@ros/db";
import {
  maskEmailForDisplay,
  maskPhoneForDisplay,
  utcToLocalDateString,
} from "@ros/domain";

export interface RawVenueCustomerForGroupMatch {
  venueId: string;
  venueName: string;
  name: string;
  phoneE164: string | null;
  emailNormalized: string | null;
  isVip: boolean;
  visitsCount: number;
  spendXof: number;
}

/**
 * Détecte les clients fidèles / VIP fréquentant au moins 2 établissements différents du même groupe,
 * en agrégeant leurs visites et leur CA cumulé tout en masquant leurs coordonnées.
 */
export function aggregateCrossVenueGuests(
  rows: readonly RawVenueCustomerForGroupMatch[],
  limit = 25,
): CrossVenueVipGuestDto[] {
  const buckets = new Map<
    string,
    {
      identityKey: string;
      displayName: string;
      contactMasked: string;
      venueIds: Set<string>;
      venueNames: Set<string>;
      totalVisits: number;
      totalSpendXof: number;
      isVipTagged: boolean;
    }
  >();

  for (const r of rows) {
    const cleanPhone = r.phoneE164?.trim() || null;
    const cleanEmail = r.emailNormalized?.trim().toLowerCase() || null;
    const identityKey = cleanPhone
      ? `phone:${cleanPhone}`
      : cleanEmail
        ? `email:${cleanEmail}`
        : null;
    if (!identityKey) continue;

    const contactMasked = cleanPhone
      ? (maskPhoneForDisplay(cleanPhone) ?? "***")
      : (maskEmailForDisplay(cleanEmail!) ?? "***");

    const existing = buckets.get(identityKey);
    if (!existing) {
      buckets.set(identityKey, {
        identityKey,
        displayName: r.name.trim() || "Client",
        contactMasked,
        venueIds: new Set([r.venueId]),
        venueNames: new Set([r.venueName]),
        totalVisits: Math.max(0, r.visitsCount),
        totalSpendXof: Math.max(0, r.spendXof),
        isVipTagged: r.isVip,
      });
    } else {
      existing.venueIds.add(r.venueId);
      existing.venueNames.add(r.venueName);
      existing.totalVisits += Math.max(0, r.visitsCount);
      existing.totalSpendXof += Math.max(0, r.spendXof);
      if (r.isVip) existing.isVipTagged = true;
    }
  }

  return Array.from(buckets.values())
    .filter((b) => b.venueIds.size >= 2)
    .sort((a, b) => {
      if (a.isVipTagged !== b.isVipTagged) return a.isVipTagged ? -1 : 1;
      if (b.totalSpendXof !== a.totalSpendXof) return b.totalSpendXof - a.totalSpendXof;
      return b.totalVisits - a.totalVisits;
    })
    .slice(0, limit)
    .map((b) => ({
      identityKey: b.identityKey,
      displayName: b.displayName,
      contactMasked: b.contactMasked,
      venuesCount: b.venueIds.size,
      venueNames: Array.from(b.venueNames),
      totalVisitsAcrossGroup: b.totalVisits,
      totalSpendAcrossGroupXof: b.totalSpendXof,
      isVipTagged: b.isVipTagged,
    }));
}

export function computeGroupTotals(
  venues: readonly GroupVenueMetricsDto[],
): GroupConsolidatedOverviewDto["totals"] {
  let todayBookings = 0;
  let todayCovers = 0;
  let periodBookings = 0;
  let periodCovers = 0;
  let noShowCount = 0;
  let posRevenueXof = 0;
  let depositsCollectedXof = 0;
  let crmCustomersCount = 0;
  let reviewsCount = 0;
  let weightedRatingSum = 0;
  let privateAlertsOpenCount = 0;

  for (const v of venues) {
    todayBookings += v.todayBookings;
    todayCovers += v.todayCovers;
    periodBookings += v.periodBookings;
    periodCovers += v.periodCovers;
    noShowCount += v.noShowCount;
    posRevenueXof += v.posRevenueXof;
    depositsCollectedXof += v.depositsCollectedXof;
    crmCustomersCount += v.crmCustomersCount;
    privateAlertsOpenCount += v.privateAlertsOpenCount;
    if (v.averageRating !== null && v.reviewsCount > 0) {
      reviewsCount += v.reviewsCount;
      weightedRatingSum += v.averageRating * v.reviewsCount;
    }
  }

  const noShowRatePct =
    periodBookings > 0 ? Math.round((noShowCount / periodBookings) * 1000) / 10 : 0;
  const averageRating =
    reviewsCount > 0 ? Math.round((weightedRatingSum / reviewsCount) * 100) / 100 : null;

  return {
    venuesCount: venues.length,
    todayBookings,
    todayCovers,
    periodBookings,
    periodCovers,
    noShowCount,
    noShowRatePct,
    posRevenueXof,
    depositsCollectedXof,
    crmCustomersCount,
    averageRating,
    reviewsCount,
    privateAlertsOpenCount,
  };
}

function computePeriodStartUtc(period: GroupOverviewPeriodDto, nowUtc: Date): Date {
  const ms = nowUtc.getTime();
  switch (period) {
    case "today":
      return new Date(ms - 24 * 3_600_000);
    case "7d":
      return new Date(ms - 7 * 86_400_000);
    case "90d":
      return new Date(ms - 90 * 86_400_000);
    case "30d":
    default:
      return new Date(ms - 30 * 86_400_000);
  }
}

async function loadVenueMetricsInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    organizationId: string;
    slug: string;
    name: string;
    timezone: string;
    planCode: "starter" | "pro" | "premium";
    status: "draft" | "active" | "suspended" | "closed";
    roleCode: string;
    period: GroupOverviewPeriodDto;
    nowUtc: Date;
  },
): Promise<{
  metrics: GroupVenueMetricsDto;
  customersForGroupMatch: RawVenueCustomerForGroupMatch[];
}> {
  const localToday = utcToLocalDateString(params.nowUtc, params.timezone);
  const periodStartIso = computePeriodStartUtc(params.period, params.nowUtc).toISOString();

  const schemaCheck = await client.query<{
    has_pos: boolean;
    has_deposits: boolean;
    has_reviews: boolean;
    has_tags: boolean;
  }>(
    `SELECT (to_regclass('public.pos_transactions') IS NOT NULL) AS has_pos,
            (to_regclass('public.reservation_deposits') IS NOT NULL) AS has_deposits,
            (to_regclass('public.guest_feedback_reviews') IS NOT NULL) AS has_reviews,
            EXISTS (
              SELECT 1 FROM pg_attribute
              WHERE attrelid = to_regclass('public.customers')
                AND attname = 'tags'
                AND NOT attisdropped
            ) AS has_tags`,
  );
  const sc = schemaCheck.rows[0]!;

  const resStats = await client.query<{
    today_bookings: string;
    today_covers: string;
    period_bookings: string;
    period_covers: string;
    noshow_count: string;
  }>(
    `SELECT
       COUNT(*) FILTER (
         WHERE (service_start AT TIME ZONE $2)::date = $3::date
           AND state IN ('confirmed', 'checked_in', 'seated', 'completed')
       )::text AS today_bookings,
       COALESCE(SUM(party_size) FILTER (
         WHERE (service_start AT TIME ZONE $2)::date = $3::date
           AND state IN ('confirmed', 'checked_in', 'seated', 'completed')
       ), 0)::text AS today_covers,
       COUNT(*) FILTER (
         WHERE service_start >= $4::timestamptz
           AND state IN ('confirmed', 'checked_in', 'seated', 'completed', 'no_show')
       )::text AS period_bookings,
       COALESCE(SUM(party_size) FILTER (
         WHERE service_start >= $4::timestamptz
           AND state IN ('confirmed', 'checked_in', 'seated', 'completed', 'no_show')
       ), 0)::text AS period_covers,
       COUNT(*) FILTER (
         WHERE service_start >= $4::timestamptz
           AND state = 'no_show'
       )::text AS noshow_count
     FROM reservations
     WHERE restaurant_id = $1`,
    [params.restaurantId, params.timezone, localToday, periodStartIso],
  );
  const rs = resStats.rows[0];
  const periodBookings = Number(rs?.period_bookings ?? 0);
  const noShowCount = Number(rs?.noshow_count ?? 0);
  const noShowRatePct =
    periodBookings > 0 ? Math.round((noShowCount / periodBookings) * 1000) / 10 : 0;

  let posRevenueXof = 0;
  let averageTicketXof = 0;
  if (sc.has_pos) {
    const posRes = await client.query<{ total_xof: string; cnt: string }>(
      `SELECT COALESCE(SUM(amount_xof), 0)::text AS total_xof,
              COUNT(*)::text AS cnt
       FROM pos_transactions
       WHERE restaurant_id = $1 AND closed_at >= $2::timestamptz`,
      [params.restaurantId, periodStartIso],
    );
    posRevenueXof = Number(posRes.rows[0]?.total_xof ?? 0);
    const cnt = Number(posRes.rows[0]?.cnt ?? 0);
    averageTicketXof = cnt > 0 ? Math.round(posRevenueXof / cnt) : 0;
  }

  let depositsCollectedXof = 0;
  if (sc.has_deposits) {
    const depRes = await client.query<{ total_xof: string }>(
      `SELECT COALESCE(SUM(amount_xof), 0)::text AS total_xof
       FROM reservation_deposits
       WHERE restaurant_id = $1
         AND state = 'paid'
         AND COALESCE(paid_at, created_at) >= $2::timestamptz`,
      [params.restaurantId, periodStartIso],
    );
    depositsCollectedXof = Number(depRes.rows[0]?.total_xof ?? 0);
  }

  let averageRating: number | null = null;
  let reviewsCount = 0;
  let privateAlertsOpenCount = 0;
  if (sc.has_reviews) {
    const revRes = await client.query<{
      cnt: string;
      avg_r: string | null;
      open_alerts: string;
    }>(
      `SELECT COUNT(*)::text AS cnt,
              ROUND(AVG(rating)::numeric, 2)::text AS avg_r,
              COUNT(*) FILTER (WHERE rating <= 3 AND status IN ('new', 'acknowledged'))::text AS open_alerts
       FROM guest_feedback_reviews
       WHERE restaurant_id = $1`,
      [params.restaurantId],
    );
    reviewsCount = Number(revRes.rows[0]?.cnt ?? 0);
    averageRating = revRes.rows[0]?.avg_r ? Number(revRes.rows[0].avg_r) : null;
    privateAlertsOpenCount = Number(revRes.rows[0]?.open_alerts ?? 0);
  }

  const crmCntRes = await client.query<{ cnt: string }>(
    `SELECT COUNT(*)::text AS cnt FROM customers WHERE restaurant_id = $1`,
    [params.restaurantId],
  );
  const crmCustomersCount = Number(crmCntRes.rows[0]?.cnt ?? 0);

  // Échantillon des clients actifs de l'établissement pour la détection VIP inter-établissements
  const custSql = sc.has_pos
    ? `SELECT c.name,
              c.phone_e164,
              c.email_normalized,
              ${sc.has_tags ? "c.tags" : "ARRAY[]::text[] AS tags"},
              (
                SELECT COUNT(*)::int FROM reservations r
                WHERE r.restaurant_id = c.restaurant_id
                  AND r.customer_id = c.id
                  AND r.state IN ('completed', 'seated', 'checked_in')
              ) AS visits_count,
              (
                SELECT COALESCE(SUM(p.amount_xof), 0)::int FROM pos_transactions p
                WHERE p.restaurant_id = c.restaurant_id
                  AND p.customer_id = c.id
              ) AS spend_xof
       FROM customers c
       WHERE c.restaurant_id = $1
         AND (c.phone_e164 IS NOT NULL OR c.email_normalized IS NOT NULL)
       ORDER BY c.created_at DESC
       LIMIT 300`
    : `SELECT c.name,
              c.phone_e164,
              c.email_normalized,
              ${sc.has_tags ? "c.tags" : "ARRAY[]::text[] AS tags"},
              (
                SELECT COUNT(*)::int FROM reservations r
                WHERE r.restaurant_id = c.restaurant_id
                  AND r.customer_id = c.id
                  AND r.state IN ('completed', 'seated', 'checked_in')
              ) AS visits_count,
              0::int AS spend_xof
       FROM customers c
       WHERE c.restaurant_id = $1
         AND (c.phone_e164 IS NOT NULL OR c.email_normalized IS NOT NULL)
       ORDER BY c.created_at DESC
       LIMIT 300`;

  const custRes = await client.query<{
    name: string;
    phone_e164: string | null;
    email_normalized: string | null;
    tags: string[] | null;
    visits_count: number;
    spend_xof: number;
  }>(custSql, [params.restaurantId]);

  const customersForGroupMatch: RawVenueCustomerForGroupMatch[] = custRes.rows.map((c) => ({
    venueId: params.restaurantId,
    venueName: params.name,
    name: c.name,
    phoneE164: c.phone_e164,
    emailNormalized: c.email_normalized,
    isVip: Array.isArray(c.tags) && c.tags.includes("vip"),
    visitsCount: Number(c.visits_count ?? 0),
    spendXof: Number(c.spend_xof ?? 0),
  }));

  return {
    metrics: {
      restaurantId: params.restaurantId,
      organizationId: params.organizationId,
      slug: params.slug,
      name: params.name,
      timezone: params.timezone,
      planCode: params.planCode,
      status: params.status,
      roleCode: params.roleCode,
      todayBookings: Number(rs?.today_bookings ?? 0),
      todayCovers: Number(rs?.today_covers ?? 0),
      periodBookings,
      periodCovers: Number(rs?.period_covers ?? 0),
      noShowCount,
      noShowRatePct,
      posRevenueXof,
      depositsCollectedXof,
      averageTicketXof,
      crmCustomersCount,
      averageRating,
      reviewsCount,
      privateAlertsOpenCount,
    },
    customersForGroupMatch,
  };
}

export async function getGroupConsolidatedOverview(
  pool: Pool,
  params: {
    userId: string;
    period: GroupOverviewPeriodDto;
    nowUtc?: Date;
  },
): Promise<GroupConsolidatedOverviewDto> {
  const nowUtc = params.nowUtc ?? new Date();

  const memberships = await withUserContextTransaction(
    pool,
    params.userId,
    async (client) => {
      const res = await client.query<{
        id: string;
        organization_id: string;
        slug: string;
        name: string;
        timezone: string;
        current_plan_code: "starter" | "pro" | "premium";
        status: "draft" | "active" | "suspended" | "closed";
        role_code: string;
      }>(
        `SELECT r.id, r.organization_id, r.slug, r.name, r.timezone,
                r.current_plan_code, r.status, m.role_code
         FROM memberships m
         INNER JOIN restaurants r ON r.id = m.restaurant_id
         WHERE m.user_id = $1 AND m.status = 'active'
         ORDER BY r.created_at ASC`,
        [params.userId],
      );
      return res.rows;
    },
  );

  const venues: GroupVenueMetricsDto[] = [];
  const allCustomers: RawVenueCustomerForGroupMatch[] = [];

  for (const m of memberships) {
    const venueSnapshot = await withTenantTransaction(
      pool,
      m.id,
      async (client) => {
        const actor = await resolveTenantActor(client, m.id, params.userId);
        if (
          !actor ||
          (!actor.isPrimaryOwner &&
            !actorHasPermission(actor, "dashboard:read") &&
            !actorHasPermission(actor, "report:read"))
        ) {
          return null;
        }
        return loadVenueMetricsInTx(client, {
          restaurantId: m.id,
          organizationId: m.organization_id,
          slug: m.slug,
          name: m.name,
          timezone: m.timezone,
          planCode: m.current_plan_code,
          status: m.status,
          roleCode: m.role_code,
          period: params.period,
          nowUtc,
        });
      },
      { userId: params.userId, readOnly: true },
    );

    if (venueSnapshot) {
      venues.push(venueSnapshot.metrics);
      allCustomers.push(...venueSnapshot.customersForGroupMatch);
    }
  }

  venues.sort(
    (a, b) =>
      b.posRevenueXof + b.depositsCollectedXof - (a.posRevenueXof + a.depositsCollectedXof) ||
      b.periodCovers - a.periodCovers,
  );

  return {
    period: params.period,
    generatedAt: nowUtc.toISOString(),
    totals: computeGroupTotals(venues),
    venues,
    crossVenueGuests: venues.length >= 2 ? aggregateCrossVenueGuests(allCustomers) : [],
  };
}
