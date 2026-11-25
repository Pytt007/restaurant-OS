import "server-only";
import {
  reportConfigSchema,
  type ReportAnalyticsSnapshotDto,
  type ReportConfigDto,
  type ReportShareItemDto,
  type ReportsOverviewData,
  type SavedReportItemDto,
} from "@ros/contracts";
import type { PoolClient } from "@ros/db";
import {
  canAccessAdvancedReportsAndExport,
  canAccessSavedAndSharedReports,
  evaluateSavedReportAccess,
  evaluateShareRecipientEligibility,
  serializeSafeCsv,
  type PlanCode,
} from "@ros/domain";
import { recordAuditEventInTx } from "./audit-engine";
import { actorHasPermission, type TenantActor } from "./rbac";
import { syncAndLoadRestaurantSubscriptionInTx } from "./subscription-engine";

export class ReportsEngineError extends Error {
  readonly status: number;
  readonly code: "INVALID_INPUT" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT";

  constructor(status: number, code: ReportsEngineError["code"], message: string) {
    super(message);
    this.name = "ReportsEngineError";
    this.status = status;
    this.code = code;
  }
}

interface RestaurantInfo {
  id: string;
  name: string;
  timezone: string;
  effectivePlanCode: PlanCode;
}

async function loadRestaurantWithEffectivePlan(
  client: PoolClient,
  restaurantId: string,
): Promise<RestaurantInfo> {
  const restRes = await client.query<{
    id: string;
    name: string;
    timezone: string;
    current_plan_code: PlanCode;
  }>(`SELECT id, name, timezone, current_plan_code FROM restaurants WHERE id = $1`, [restaurantId]);
  const rest = restRes.rows[0];
  if (!rest) {
    throw new ReportsEngineError(404, "NOT_FOUND", "Restaurant introuvable.");
  }
  const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, restaurantId, {
    lockRestaurant: false,
  });
  return {
    id: rest.id,
    name: rest.name,
    timezone: rest.timezone,
    effectivePlanCode: syncedSub?.effectivePlanCode ?? rest.current_plan_code,
  };
}

/**
 * Réconciliation serveur déterministe (REPORT-004 & REPORT-005, DEC-047 & DEC-050) :
 * 1. Tout rapport dont le créateur n'est plus un membre actif (`suspended`/`left`/absent)
 *    passe immédiatement à `historical_readonly = true`.
 * 2. Tout partage actif dont le destinataire n'est plus membre actif OU ne détient plus
 *    `report:read` dans son rôle courant est immédiatement révoqué (`revoked_at = now()`).
 */
export async function reconcileReportLifecycleInTx(
  client: PoolClient,
  restaurantId: string,
): Promise<void> {
  await client.query(
    `UPDATE saved_reports sr
     SET historical_readonly = true,
         updated_at = now()
     WHERE sr.restaurant_id = $1
       AND sr.historical_readonly = false
       AND NOT EXISTS (
         SELECT 1
         FROM memberships m
         WHERE m.restaurant_id = sr.restaurant_id
           AND m.user_id = sr.creator_user_id
           AND m.status = 'active'
       )`,
    [restaurantId],
  );

  await client.query(
    `UPDATE report_shares rs
     SET revoked_at = now()
     WHERE rs.restaurant_id = $1
       AND rs.revoked_at IS NULL
       AND NOT EXISTS (
         SELECT 1
         FROM memberships m
         INNER JOIN role_permissions rp ON rp.role_id = m.role_id
         WHERE m.id = rs.recipient_membership_id
           AND m.restaurant_id = rs.restaurant_id
           AND m.status = 'active'
           AND rp.permission_code = 'report:read'
       )`,
    [restaurantId],
  );
}

export async function computeReportAnalyticsInTx(
  client: PoolClient,
  restaurantId: string,
  config: ReportConfigDto,
): Promise<ReportAnalyticsSnapshotDto> {
  const conditions: string[] = [`r.restaurant_id = $1`];
  const values: unknown[] = [restaurantId];
  let idx = 2;

  let periodLabel = `${config.periodDays} derniers jours`;
  if (config.dateFrom && config.dateTo) {
    conditions.push(`r.service_start >= ($${idx}::date)::timestamptz`);
    values.push(config.dateFrom);
    idx++;
    conditions.push(`r.service_start < (($${idx}::date + interval '1 day'))::timestamptz`);
    values.push(config.dateTo);
    idx++;
    periodLabel = `${config.dateFrom} au ${config.dateTo}`;
  } else {
    conditions.push(`r.service_start >= now() - ($${idx}::int * interval '1 day')`);
    values.push(config.periodDays);
    idx++;
  }

  if (config.serviceName && config.serviceName.trim().length > 0) {
    conditions.push(`r.service_name = $${idx++}`);
    values.push(config.serviceName.trim());
  }

  if (config.zoneId) {
    conditions.push(
      `EXISTS (
         SELECT 1
         FROM reservation_table_allocations rta
         INNER JOIN dining_tables dt ON dt.id = rta.table_id AND dt.restaurant_id = rta.restaurant_id
         WHERE rta.restaurant_id = r.restaurant_id
           AND rta.reservation_id = r.id
           AND dt.zone_id = $${idx++}
       )`,
    );
    values.push(config.zoneId);
  }

  if (config.stateFilter === "active") {
    conditions.push(`r.state IN ('pending', 'confirmed', 'checked_in', 'seated')`);
  } else if (config.stateFilter !== "all") {
    conditions.push(`r.state = $${idx++}`);
    values.push(config.stateFilter);
  }

  const whereSql = conditions.join(" AND ");

  const totalsRes = await client.query<{
    total_reservations: number;
    total_covers: number;
    confirmed_or_completed: number;
    cancellations: number;
    no_shows: number;
  }>(
    `SELECT
       count(*)::int AS total_reservations,
       COALESCE(sum(r.party_size), 0)::int AS total_covers,
       count(*) FILTER (WHERE r.state IN ('confirmed', 'checked_in', 'seated', 'completed'))::int AS confirmed_or_completed,
       count(*) FILTER (WHERE r.state = 'canceled')::int AS cancellations,
       count(*) FILTER (WHERE r.state = 'no_show')::int AS no_shows
     FROM reservations r
     WHERE ${whereSql}`,
    values,
  );
  const totals = totalsRes.rows[0];

  const groupExpr =
    config.groupBy === "service"
      ? "r.service_name"
      : config.groupBy === "source"
        ? "r.source"
        : "to_char(r.service_start AT TIME ZONE 'UTC', 'YYYY-MM-DD')";

  const bucketsRes = await client.query<{
    label: string;
    reservations: number;
    covers: number;
    cancellations: number;
  }>(
    `SELECT ${groupExpr} AS label,
            count(*)::int AS reservations,
            COALESCE(sum(r.party_size), 0)::int AS covers,
            count(*) FILTER (WHERE r.state = 'canceled')::int AS cancellations
     FROM reservations r
     WHERE ${whereSql}
     GROUP BY 1
     ORDER BY 1 ASC
     LIMIT 60`,
    values,
  );

  return {
    periodLabel,
    totalReservations: totals?.total_reservations ?? 0,
    totalCovers: totals?.total_covers ?? 0,
    confirmedOrCompleted: totals?.confirmed_or_completed ?? 0,
    cancellations: totals?.cancellations ?? 0,
    noShows: totals?.no_shows ?? 0,
    buckets: bucketsRes.rows.map((b) => ({
      label: b.label,
      reservations: b.reservations,
      covers: b.covers,
      cancellations: b.cancellations,
    })),
  };
}

interface RawSavedReportRow {
  id: string;
  restaurant_id: string;
  creator_user_id: string;
  creator_name: string;
  creator_status: "active" | "suspended" | "left" | null;
  title: string;
  config: unknown;
  visibility: "private";
  historical_readonly: boolean;
  original_report_id: string | null;
  version: number;
  created_at: Date;
  updated_at: Date;
}

async function loadSharesByReportIds(
  client: PoolClient,
  restaurantId: string,
  reportIds: string[],
): Promise<Map<string, ReportShareItemDto[]>> {
  const map = new Map<string, ReportShareItemDto[]>();
  if (reportIds.length === 0) return map;

  const res = await client.query<{
    id: string;
    report_id: string;
    recipient_membership_id: string;
    recipient_user_id: string;
    recipient_name: string;
    recipient_role_label: string;
    granted_by_user_id: string;
    granted_at: Date;
    revoked_at: Date | null;
  }>(
    `SELECT rs.id,
            rs.report_id,
            rs.recipient_membership_id,
            m.user_id AS recipient_user_id,
            u.name AS recipient_name,
            ro.label AS recipient_role_label,
            rs.granted_by_user_id,
            rs.granted_at,
            rs.revoked_at
     FROM report_shares rs
     INNER JOIN memberships m ON m.id = rs.recipient_membership_id
     INNER JOIN auth_user u ON u.id = m.user_id
     INNER JOIN roles ro ON ro.id = m.role_id
     WHERE rs.restaurant_id = $1
       AND rs.report_id = ANY($2::uuid[])
       AND rs.revoked_at IS NULL
     ORDER BY rs.granted_at ASC`,
    [restaurantId, reportIds],
  );

  for (const row of res.rows) {
    const arr = map.get(row.report_id) ?? [];
    arr.push({
      id: row.id,
      reportId: row.report_id,
      recipientMembershipId: row.recipient_membership_id,
      recipientUserId: row.recipient_user_id,
      recipientName: row.recipient_name,
      recipientRoleLabel: row.recipient_role_label,
      grantedByUserId: row.granted_by_user_id,
      grantedAt: new Date(row.granted_at).toISOString(),
      revokedAt: row.revoked_at ? new Date(row.revoked_at).toISOString() : null,
    });
    map.set(row.report_id, arr);
  }
  return map;
}

async function buildSavedReportDto(
  client: PoolClient,
  restaurant: RestaurantInfo,
  actor: TenantActor,
  row: RawSavedReportRow,
  shares: ReportShareItemDto[],
): Promise<{ dto: SavedReportItemDto; access: ReturnType<typeof evaluateSavedReportAccess> }> {
  const hasActiveShareForActor = shares.some(
    (s) => s.recipientMembershipId === actor.membershipId && s.revokedAt === null,
  );
  const creatorStatus = row.creator_status ?? "missing";
  const access = evaluateSavedReportAccess({
    planCode: restaurant.effectivePlanCode,
    actorUserId: actor.userId,
    actorMembershipStatus: "active",
    actorIsPrimaryOwner: actor.isPrimaryOwner,
    actorPermissions: actor.permissions,
    reportCreatorUserId: row.creator_user_id,
    creatorMembershipStatus: creatorStatus,
    storedHistoricalReadonly: row.historical_readonly,
    hasActiveShareForActor,
  });

  const parsedConfig = reportConfigSchema.safeParse(row.config);
  const config: ReportConfigDto = parsedConfig.success
    ? parsedConfig.data
    : { periodDays: 7, stateFilter: "all", groupBy: "day" };

  const analytics = await computeReportAnalyticsInTx(client, restaurant.id, config);

  const scope: SavedReportItemDto["scope"] = access.isHistoricalReadonly
    ? "archive"
    : access.isCreator
      ? "own"
      : "shared_with_me";

  return {
    access,
    dto: {
      id: row.id,
      restaurantId: row.restaurant_id,
      creatorUserId: row.creator_user_id,
      creatorName: row.creator_name,
      creatorStatus,
      title: row.title,
      config,
      visibility: "private",
      historicalReadonly: access.isHistoricalReadonly,
      originalReportId: row.original_report_id,
      version: row.version,
      createdAt: new Date(row.created_at).toISOString(),
      updatedAt: new Date(row.updated_at).toISOString(),
      scope,
      // Les destinataires ne voient pas les autres destinataires : minimisation
      shares: access.isCreator || actor.isPrimaryOwner ? shares : [],
      capabilities: {
        canEdit: access.canEdit,
        canShare: access.canShare,
        canRevokeShare: access.canRevokeShare,
        canCopy: access.canCopy,
        canExport: access.canExport,
      },
      analytics,
    },
  };
}

export async function getReportsOverviewInTx(
  client: PoolClient,
  params: { restaurantId: string; actor: TenantActor },
): Promise<ReportsOverviewData> {
  const restaurant = await loadRestaurantWithEffectivePlan(client, params.restaurantId);

  if (!canAccessAdvancedReportsAndExport(restaurant.effectivePlanCode)) {
    throw new ReportsEngineError(
      403,
      "FORBIDDEN",
      "Les rapports analytiques et exports ne sont pas inclus dans la formule Starter (formule Pro ou Premium requise).",
    );
  }

  if (!actorHasPermission(params.actor, "report:read")) {
    throw new ReportsEngineError(403, "FORBIDDEN", "Permission report:read requise.");
  }

  const savedAndShared = canAccessSavedAndSharedReports(restaurant.effectivePlanCode);
  const liveAnalytics = await computeReportAnalyticsInTx(client, restaurant.id, {
    periodDays: 7,
    stateFilter: "all",
    groupBy: "day",
  });

  const zonesRes = await client.query<{ id: string; name: string }>(
    `SELECT id, name FROM zones WHERE restaurant_id = $1 AND is_active = true ORDER BY sort_order ASC, name ASC`,
    [restaurant.id],
  );

  if (!savedAndShared) {
    // Formule Pro : statistiques et export CSV basique uniquement, zéro sauvegarde/partage Premium
    return {
      restaurant: {
        id: restaurant.id,
        name: restaurant.name,
        timezone: restaurant.timezone,
        planCode: restaurant.effectivePlanCode,
      },
      entitlements: {
        advancedReportsAndExport: true,
        savedAndSharedReports: false,
      },
      permissions: {
        canCreate: false,
        canEditOwn: false,
        canShare: false,
        canExport: actorHasPermission(params.actor, "report:export"),
        isPrimaryOwner: params.actor.isPrimaryOwner,
      },
      liveAnalytics,
      reports: [],
      shareableMembers: [],
      zones: zonesRes.rows,
    };
  }

  // Formule Premium : réconciliation déterministe + filtrage strict REPORT-001..005
  await reconcileReportLifecycleInTx(client, restaurant.id);

  const reportsRes = await client.query<RawSavedReportRow>(
    `SELECT sr.id,
            sr.restaurant_id,
            sr.creator_user_id,
            u.name AS creator_name,
            m.status AS creator_status,
            sr.title,
            sr.config,
            sr.visibility,
            sr.historical_readonly,
            sr.original_report_id,
            sr.version,
            sr.created_at,
            sr.updated_at
     FROM saved_reports sr
     INNER JOIN auth_user u ON u.id = sr.creator_user_id
     LEFT JOIN memberships m ON m.restaurant_id = sr.restaurant_id AND m.user_id = sr.creator_user_id
     WHERE sr.restaurant_id = $1
     ORDER BY sr.updated_at DESC, sr.created_at DESC`,
    [restaurant.id],
  );

  const sharesByReport = await loadSharesByReportIds(
    client,
    restaurant.id,
    reportsRes.rows.map((r) => r.id),
  );

  const visibleReports: SavedReportItemDto[] = [];
  for (const row of reportsRes.rows) {
    const shares = sharesByReport.get(row.id) ?? [];
    const { dto, access } = await buildSavedReportDto(
      client,
      restaurant,
      params.actor,
      row,
      shares,
    );
    if (access.canRead) {
      visibleReports.push(dto);
    }
  }

  const shareableRes = await client.query<{
    membership_id: string;
    user_id: string;
    name: string;
    role_label: string;
  }>(
    `SELECT m.id AS membership_id,
            m.user_id,
            u.name,
            ro.label AS role_label
     FROM memberships m
     INNER JOIN auth_user u ON u.id = m.user_id
     INNER JOIN roles ro ON ro.id = m.role_id
     WHERE m.restaurant_id = $1
       AND m.status = 'active'
       AND m.user_id <> $2
       AND EXISTS (
         SELECT 1 FROM role_permissions rp
         WHERE rp.role_id = m.role_id
           AND rp.permission_code = 'report:read'
       )
     ORDER BY u.name ASC`,
    [restaurant.id, params.actor.userId],
  );

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      timezone: restaurant.timezone,
      planCode: restaurant.effectivePlanCode,
    },
    entitlements: {
      advancedReportsAndExport: true,
      savedAndSharedReports: true,
    },
    permissions: {
      canCreate: actorHasPermission(params.actor, "report:create"),
      canEditOwn: actorHasPermission(params.actor, "report:edit_own"),
      canShare: actorHasPermission(params.actor, "report:share"),
      canExport: actorHasPermission(params.actor, "report:export"),
      isPrimaryOwner: params.actor.isPrimaryOwner,
    },
    liveAnalytics,
    reports: visibleReports,
    shareableMembers: shareableRes.rows.map((m) => ({
      membershipId: m.membership_id,
      userId: m.user_id,
      name: m.name,
      roleLabel: m.role_label,
    })),
    zones: zonesRes.rows,
  };
}

async function loadSingleSavedReportRow(
  client: PoolClient,
  restaurantId: string,
  reportId: string,
  forUpdate = false,
): Promise<RawSavedReportRow | null> {
  const res = await client.query<RawSavedReportRow>(
    `SELECT sr.id,
            sr.restaurant_id,
            sr.creator_user_id,
            u.name AS creator_name,
            m.status AS creator_status,
            sr.title,
            sr.config,
            sr.visibility,
            sr.historical_readonly,
            sr.original_report_id,
            sr.version,
            sr.created_at,
            sr.updated_at
     FROM saved_reports sr
     INNER JOIN auth_user u ON u.id = sr.creator_user_id
     LEFT JOIN memberships m ON m.restaurant_id = sr.restaurant_id AND m.user_id = sr.creator_user_id
     WHERE sr.restaurant_id = $1 AND sr.id = $2
     ${forUpdate ? "FOR UPDATE OF sr" : ""}`,
    [restaurantId, reportId],
  );
  return res.rows[0] ?? null;
}

export async function createSavedReportInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    title: string;
    config: ReportConfigDto;
    requestId: string;
  },
): Promise<SavedReportItemDto> {
  const restaurant = await loadRestaurantWithEffectivePlan(client, params.restaurantId);
  if (!canAccessSavedAndSharedReports(restaurant.effectivePlanCode)) {
    throw new ReportsEngineError(
      403,
      "FORBIDDEN",
      "La sauvegarde et le partage de rapports sont réservés à la formule Premium (DEC-040).",
    );
  }
  if (!actorHasPermission(params.actor, "report:create")) {
    throw new ReportsEngineError(403, "FORBIDDEN", "Permission report:create requise.");
  }

  const ins = await client.query<{ id: string }>(
    `INSERT INTO saved_reports (restaurant_id, creator_user_id, title, config, visibility, historical_readonly)
     VALUES ($1, $2, $3, $4::jsonb, 'private', false)
     RETURNING id`,
    [restaurant.id, params.actor.userId, params.title.trim(), JSON.stringify(params.config)],
  );
  const reportId = ins.rows[0]!.id;

  await recordAuditEventInTx(client, {
    restaurantId: restaurant.id,
    actorUserId: params.actor.userId,
    actorKind: params.actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "reports",
    action: "report_created",
    objectKind: "saved_report",
    objectId: reportId,
    diff: {
      title: params.title.trim(),
      visibility: "private",
      periodDays: params.config.periodDays,
      groupBy: params.config.groupBy,
      requestId: params.requestId,
    },
  });

  const row = await loadSingleSavedReportRow(client, restaurant.id, reportId);
  const { dto } = await buildSavedReportDto(client, restaurant, params.actor, row!, []);
  return dto;
}

export async function getSavedReportInTx(
  client: PoolClient,
  params: { restaurantId: string; actor: TenantActor; reportId: string },
): Promise<SavedReportItemDto> {
  const restaurant = await loadRestaurantWithEffectivePlan(client, params.restaurantId);
  if (!canAccessSavedAndSharedReports(restaurant.effectivePlanCode)) {
    throw new ReportsEngineError(
      403,
      "FORBIDDEN",
      "Les rapports sauvegardés sont réservés à la formule Premium.",
    );
  }
  if (!actorHasPermission(params.actor, "report:read")) {
    await reconcileReportLifecycleInTx(client, restaurant.id);
    throw new ReportsEngineError(403, "FORBIDDEN", "Permission report:read requise.");
  }

  await reconcileReportLifecycleInTx(client, restaurant.id);
  const row = await loadSingleSavedReportRow(client, restaurant.id, params.reportId);
  if (!row) {
    throw new ReportsEngineError(404, "NOT_FOUND", "Rapport introuvable.");
  }

  const shares = (await loadSharesByReportIds(client, restaurant.id, [row.id])).get(row.id) ?? [];
  const { dto, access } = await buildSavedReportDto(client, restaurant, params.actor, row, shares);

  if (!access.canRead) {
    throw new ReportsEngineError(404, "NOT_FOUND", "Rapport introuvable ou privé.");
  }

  return dto;
}

export async function updateSavedReportInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    reportId: string;
    title?: string | undefined;
    config?: ReportConfigDto | undefined;
    expectedVersion: number;
    requestId: string;
  },
): Promise<SavedReportItemDto> {
  const restaurant = await loadRestaurantWithEffectivePlan(client, params.restaurantId);
  if (!canAccessSavedAndSharedReports(restaurant.effectivePlanCode)) {
    throw new ReportsEngineError(
      403,
      "FORBIDDEN",
      "La modification de rapports sauvegardés est réservée à la formule Premium.",
    );
  }

  await reconcileReportLifecycleInTx(client, restaurant.id);
  const row = await loadSingleSavedReportRow(client, restaurant.id, params.reportId, true);
  if (!row) {
    throw new ReportsEngineError(404, "NOT_FOUND", "Rapport introuvable.");
  }

  const shares = (await loadSharesByReportIds(client, restaurant.id, [row.id])).get(row.id) ?? [];
  const { access } = await buildSavedReportDto(client, restaurant, params.actor, row, shares);

  // REPORT-003 : un destinataire partagé qui tente de modifier l'original reçoit 403 !
  // REPORT-004 : un rapport historical_readonly ne peut jamais être modifié (403) !
  if (!access.canRead) {
    throw new ReportsEngineError(404, "NOT_FOUND", "Rapport introuvable ou privé.");
  }
  if (!access.canEdit) {
    const message = access.isHistoricalReadonly
      ? "Ce rapport historique est en lecture seule (créateur parti/suspendu). Créez une copie modifiable (DEC-047)."
      : !access.isCreator
        ? "Un destinataire de partage ne peut jamais modifier le rapport original (DEC-045 / REPORT-003)."
        : "Permission report:edit_own requise pour modifier votre rapport.";
    throw new ReportsEngineError(403, "FORBIDDEN", message);
  }

  if (row.version !== params.expectedVersion) {
    throw new ReportsEngineError(
      409,
      "CONFLICT",
      "Le rapport a été modifié entre-temps (conflit de version optimiste).",
    );
  }

  const nextTitle = params.title !== undefined ? params.title.trim() : row.title;
  const nextConfig = params.config !== undefined ? params.config : row.config;

  await client.query(
    `UPDATE saved_reports
     SET title = $3,
         config = $4::jsonb,
         version = version + 1,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2`,
    [restaurant.id, row.id, nextTitle, JSON.stringify(nextConfig)],
  );

  await recordAuditEventInTx(client, {
    restaurantId: restaurant.id,
    actorUserId: params.actor.userId,
    actorKind: params.actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "reports",
    action: "report_updated",
    objectKind: "saved_report",
    objectId: row.id,
    diff: {
      titleChanged: params.title !== undefined,
      configChanged: params.config !== undefined,
      newVersion: row.version + 1,
      requestId: params.requestId,
    },
  });

  const updated = await loadSingleSavedReportRow(client, restaurant.id, row.id);
  const built = await buildSavedReportDto(client, restaurant, params.actor, updated!, shares);
  return built.dto;
}

export async function shareSavedReportInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    reportId: string;
    recipientMembershipId: string;
    requestId: string;
  },
): Promise<ReportShareItemDto> {
  const restaurant = await loadRestaurantWithEffectivePlan(client, params.restaurantId);
  if (!canAccessSavedAndSharedReports(restaurant.effectivePlanCode)) {
    throw new ReportsEngineError(
      403,
      "FORBIDDEN",
      "Le partage de rapports est réservé à la formule Premium (DEC-045).",
    );
  }
  if (!actorHasPermission(params.actor, "report:share")) {
    throw new ReportsEngineError(403, "FORBIDDEN", "Permission report:share requise.");
  }

  await reconcileReportLifecycleInTx(client, restaurant.id);
  const row = await loadSingleSavedReportRow(client, restaurant.id, params.reportId, true);
  if (!row) {
    throw new ReportsEngineError(404, "NOT_FOUND", "Rapport introuvable.");
  }

  const shares = (await loadSharesByReportIds(client, restaurant.id, [row.id])).get(row.id) ?? [];
  const { access } = await buildSavedReportDto(client, restaurant, params.actor, row, shares);
  if (!access.canRead) {
    throw new ReportsEngineError(404, "NOT_FOUND", "Rapport introuvable.");
  }
  if (!access.canShare) {
    throw new ReportsEngineError(
      403,
      "FORBIDDEN",
      "Seul le créateur actif habilité d'un rapport modifiable peut le partager (DEC-045).",
    );
  }

  const recRes = await client.query<{
    membership_id: string;
    user_id: string;
    status: "active" | "suspended" | "left";
    role_id: string;
    name: string;
    role_label: string;
  }>(
    `SELECT m.id AS membership_id,
            m.user_id,
            m.status,
            m.role_id,
            u.name,
            ro.label AS role_label
     FROM memberships m
     INNER JOIN auth_user u ON u.id = m.user_id
     INNER JOIN roles ro ON ro.id = m.role_id
     WHERE m.restaurant_id = $1 AND m.id = $2`,
    [restaurant.id, params.recipientMembershipId],
  );
  const rec = recRes.rows[0];
  if (!rec) {
    throw new ReportsEngineError(404, "NOT_FOUND", "Collaborateur destinataire introuvable.");
  }

  const recPermsRes = await client.query<{ permission_code: string }>(
    `SELECT permission_code FROM role_permissions WHERE role_id = $1`,
    [rec.role_id],
  );
  const recPerms = new Set(recPermsRes.rows.map((p) => p.permission_code));

  const eligibility = evaluateShareRecipientEligibility({
    recipientUserId: rec.user_id,
    creatorUserId: row.creator_user_id,
    recipientMembershipStatus: rec.status,
    recipientPermissions: recPerms,
  });

  if (!eligibility.eligible) {
    if (eligibility.reason === "cannot_share_with_creator") {
      throw new ReportsEngineError(
        400,
        "INVALID_INPUT",
        "Impossible de partager un rapport avec son propre créateur.",
      );
    }
    throw new ReportsEngineError(
      403,
      "FORBIDDEN",
      eligibility.reason === "recipient_inactive"
        ? "Le collaborateur destinataire n'est pas actif."
        : "Le collaborateur destinataire ne dispose pas de la permission report:read (DEC-045).",
    );
  }

  let shareId = "";
  let grantedAt: Date;
  try {
    const ins = await client.query<{ id: string; granted_at: Date }>(
      `INSERT INTO report_shares (restaurant_id, report_id, recipient_membership_id, granted_by_user_id)
       VALUES ($1, $2, $3, $4)
       RETURNING id, granted_at`,
      [restaurant.id, row.id, rec.membership_id, params.actor.userId],
    );
    shareId = ins.rows[0]!.id;
    grantedAt = ins.rows[0]!.granted_at;
  } catch (err) {
    if ((err as { code?: string }).code === "23505") {
      throw new ReportsEngineError(
        409,
        "CONFLICT",
        "Ce rapport est déjà partagé avec ce collaborateur.",
      );
    }
    throw err;
  }

  await recordAuditEventInTx(client, {
    restaurantId: restaurant.id,
    actorUserId: params.actor.userId,
    actorKind: params.actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "reports",
    action: "report_shared",
    objectKind: "report_share",
    objectId: shareId,
    diff: {
      reportId: row.id,
      recipientMembershipId: rec.membership_id,
      requestId: params.requestId,
    },
  });

  return {
    id: shareId,
    reportId: row.id,
    recipientMembershipId: rec.membership_id,
    recipientUserId: rec.user_id,
    recipientName: rec.name,
    recipientRoleLabel: rec.role_label,
    grantedByUserId: params.actor.userId,
    grantedAt: new Date(grantedAt).toISOString(),
    revokedAt: null,
  };
}

export async function revokeReportShareInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    reportId: string;
    shareId: string;
    requestId: string;
  },
): Promise<{ shareId: string; revokedAt: string }> {
  const restaurant = await loadRestaurantWithEffectivePlan(client, params.restaurantId);
  if (!canAccessSavedAndSharedReports(restaurant.effectivePlanCode)) {
    throw new ReportsEngineError(
      403,
      "FORBIDDEN",
      "La gestion des partages est réservée à la formule Premium.",
    );
  }

  await reconcileReportLifecycleInTx(client, restaurant.id);
  const row = await loadSingleSavedReportRow(client, restaurant.id, params.reportId, true);
  if (!row) {
    throw new ReportsEngineError(404, "NOT_FOUND", "Rapport introuvable.");
  }

  const shares = (await loadSharesByReportIds(client, restaurant.id, [row.id])).get(row.id) ?? [];
  const { access } = await buildSavedReportDto(client, restaurant, params.actor, row, shares);

  if (!access.canRevokeShare) {
    throw new ReportsEngineError(
      403,
      "FORBIDDEN",
      "Permission insuffisante pour révoquer ce partage.",
    );
  }

  const upd = await client.query<{ id: string; revoked_at: Date }>(
    `UPDATE report_shares
     SET revoked_at = now(),
         revoked_by_user_id = $4
     WHERE restaurant_id = $1
       AND report_id = $2
       AND id = $3
       AND revoked_at IS NULL
     RETURNING id, revoked_at`,
    [restaurant.id, row.id, params.shareId, params.actor.userId],
  );
  const revoked = upd.rows[0];
  if (!revoked) {
    throw new ReportsEngineError(404, "NOT_FOUND", "Partage actif introuvable.");
  }

  await recordAuditEventInTx(client, {
    restaurantId: restaurant.id,
    actorUserId: params.actor.userId,
    actorKind: params.actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "reports",
    action: "report_share_revoked",
    objectKind: "report_share",
    objectId: revoked.id,
    diff: {
      reportId: row.id,
      shareId: revoked.id,
      requestId: params.requestId,
    },
  });

  return {
    shareId: revoked.id,
    revokedAt: new Date(revoked.revoked_at).toISOString(),
  };
}

export async function copySavedReportInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    reportId: string;
    title?: string | undefined;
    requestId: string;
  },
): Promise<SavedReportItemDto> {
  const restaurant = await loadRestaurantWithEffectivePlan(client, params.restaurantId);
  if (!canAccessSavedAndSharedReports(restaurant.effectivePlanCode)) {
    throw new ReportsEngineError(
      403,
      "FORBIDDEN",
      "La copie de rapports historiques est réservée à la formule Premium (DEC-047).",
    );
  }

  await reconcileReportLifecycleInTx(client, restaurant.id);
  const row = await loadSingleSavedReportRow(client, restaurant.id, params.reportId, true);
  if (!row) {
    throw new ReportsEngineError(404, "NOT_FOUND", "Rapport introuvable.");
  }

  const shares = (await loadSharesByReportIds(client, restaurant.id, [row.id])).get(row.id) ?? [];
  const { access } = await buildSavedReportDto(client, restaurant, params.actor, row, shares);

  if (!access.canRead) {
    throw new ReportsEngineError(404, "NOT_FOUND", "Rapport introuvable.");
  }
  if (!access.canCopy) {
    throw new ReportsEngineError(
      403,
      "FORBIDDEN",
      "Seul le propriétaire autorisé peut copier un rapport historique d'un créateur parti (DEC-047 / REPORT-004).",
    );
  }

  const copyTitle = (params.title?.trim() || `${row.title} (copie)`).slice(0, 120);
  const ins = await client.query<{ id: string }>(
    `INSERT INTO saved_reports (
       restaurant_id, creator_user_id, title, config,
       visibility, historical_readonly, original_report_id
     )
     VALUES ($1, $2, $3, $4::jsonb, 'private', false, $5)
     RETURNING id`,
    [restaurant.id, params.actor.userId, copyTitle, JSON.stringify(row.config), row.id],
  );
  const copyId = ins.rows[0]!.id;

  await recordAuditEventInTx(client, {
    restaurantId: restaurant.id,
    actorUserId: params.actor.userId,
    actorKind: params.actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "reports",
    action: "report_copied",
    objectKind: "saved_report",
    objectId: copyId,
    diff: {
      originalReportId: row.id,
      title: copyTitle,
      requestId: params.requestId,
    },
  });

  const copiedRow = await loadSingleSavedReportRow(client, restaurant.id, copyId);
  const built = await buildSavedReportDto(client, restaurant, params.actor, copiedRow!, []);
  return built.dto;
}

/**
 * Export CSV UTF-8 neutralisé (distinct de `data:export` — DEC-081).
 * - `reportId === "live"` : export statistiques basiques autorisé sur Pro & Premium (bloqué Starter 403).
 * - `reportId === UUID` : export d'un rapport sauvegardé Premium autorisé.
 */
export async function exportReportCsvInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    reportId: string;
    delimiter: "," | ";";
    overrideConfig?: ReportConfigDto | undefined;
    requestId: string;
  },
): Promise<{ filename: string; csv: string; rowCount: number }> {
  const restaurant = await loadRestaurantWithEffectivePlan(client, params.restaurantId);

  if (!canAccessAdvancedReportsAndExport(restaurant.effectivePlanCode)) {
    throw new ReportsEngineError(
      403,
      "FORBIDDEN",
      "L'export analytique de rapports nécessite la formule Pro ou Premium (Starter bloqué).",
    );
  }
  if (!actorHasPermission(params.actor, "report:export")) {
    throw new ReportsEngineError(
      403,
      "FORBIDDEN",
      "Permission report:export requise (strictement distincte de data:export — DEC-081).",
    );
  }

  let reportTitle = "statistiques-activite";
  let config: ReportConfigDto = params.overrideConfig ?? {
    periodDays: 7,
    stateFilter: "all",
    groupBy: "day",
  };
  let auditObjectId: string | null = null;

  if (params.reportId !== "live") {
    if (!canAccessSavedAndSharedReports(restaurant.effectivePlanCode)) {
      throw new ReportsEngineError(
        403,
        "FORBIDDEN",
        "L'export d'un rapport sauvegardé est réservé à la formule Premium (utilisez reportId='live' en Pro).",
      );
    }
    await reconcileReportLifecycleInTx(client, restaurant.id);
    const row = await loadSingleSavedReportRow(client, restaurant.id, params.reportId);
    if (!row) {
      throw new ReportsEngineError(404, "NOT_FOUND", "Rapport introuvable.");
    }
    const shares = (await loadSharesByReportIds(client, restaurant.id, [row.id])).get(row.id) ?? [];
    const { dto, access } = await buildSavedReportDto(client, restaurant, params.actor, row, shares);
    if (!access.canRead) {
      throw new ReportsEngineError(404, "NOT_FOUND", "Rapport introuvable.");
    }
    if (!access.canExport) {
      throw new ReportsEngineError(403, "FORBIDDEN", "Export non autorisé pour ce rapport.");
    }
    reportTitle = dto.title;
    config = dto.config;
    auditObjectId = dto.id;
  }

  // Exporte les lignes de réservation filtrées (PII minimisée : référence, date, service, couverts, état, source, client neutralisé)
  const conditions: string[] = [`r.restaurant_id = $1`];
  const values: unknown[] = [restaurant.id];
  let idx = 2;

  if (config.dateFrom && config.dateTo) {
    conditions.push(`r.service_start >= ($${idx}::date)::timestamptz`);
    values.push(config.dateFrom);
    idx++;
    conditions.push(`r.service_start < (($${idx}::date + interval '1 day'))::timestamptz`);
    values.push(config.dateTo);
    idx++;
  } else {
    conditions.push(`r.service_start >= now() - ($${idx}::int * interval '1 day')`);
    values.push(config.periodDays);
    idx++;
  }
  if (config.serviceName) {
    conditions.push(`r.service_name = $${idx++}`);
    values.push(config.serviceName);
  }
  if (config.zoneId) {
    conditions.push(
      `EXISTS (
         SELECT 1
         FROM reservation_table_allocations rta
         INNER JOIN dining_tables dt ON dt.id = rta.table_id AND dt.restaurant_id = rta.restaurant_id
         WHERE rta.restaurant_id = r.restaurant_id
           AND rta.reservation_id = r.id
           AND dt.zone_id = $${idx++}
       )`,
    );
    values.push(config.zoneId);
  }
  if (config.stateFilter === "active") {
    conditions.push(`r.state IN ('pending', 'confirmed', 'checked_in', 'seated')`);
  } else if (config.stateFilter !== "all") {
    conditions.push(`r.state = $${idx++}`);
    values.push(config.stateFilter);
  }

  const rowsRes = await client.query<{
    public_reference: string;
    service_start: Date;
    service_name: string;
    party_size: number;
    state: string;
    source: string;
    customer_name: string;
  }>(
    `SELECT r.public_reference,
            r.service_start,
            r.service_name,
            r.party_size,
            r.state,
            r.source,
            c.name AS customer_name
     FROM reservations r
     INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
     WHERE ${conditions.join(" AND ")}
     ORDER BY r.service_start DESC
     LIMIT 2000`,
    values,
  );

  const headers = [
    "Rapport",
    "Reference",
    "Date_UTC",
    "Service",
    "Couverts",
    "Statut",
    "Source",
    "Client",
  ];
  const csvRows = rowsRes.rows.map((r) => [
    reportTitle,
    r.public_reference,
    new Date(r.service_start).toISOString(),
    r.service_name,
    r.party_size,
    r.state,
    r.source,
    r.customer_name,
  ]);

  const csv = serializeSafeCsv(headers, csvRows, {
    includeBom: true,
    delimiter: params.delimiter,
  });

  const slugName = reportTitle
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  const filename = `rapport-${slugName || "activite"}.csv`;

  await recordAuditEventInTx(client, {
    restaurantId: restaurant.id,
    actorUserId: params.actor.userId,
    actorKind: params.actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "reports",
    action: "report_exported_csv",
    objectKind: "saved_report",
    objectId: auditObjectId ?? "live",
    diff: {
      rowCount: rowsRes.rows.length,
      delimiter: params.delimiter,
      requestId: params.requestId,
    },
  });

  return { filename, csv, rowCount: rowsRes.rows.length };
}
