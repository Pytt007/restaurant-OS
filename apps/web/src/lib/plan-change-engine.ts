import "server-only";
import { randomBytes } from "node:crypto";
import type {
  AdminFinancialResolutionsListData,
  AdminFinancialRestaurantSummaryDto,
  DowngradeImpactedReservationDto,
  DowngradeMemberOptionDto,
  DowngradeOverviewData,
  DowngradeZoneOptionDto,
  FinancialResolutionActionKindDto,
  FinancialResolutionCaseTypeDto,
  FinancialResolutionDto,
  FinancialResolutionEventDto,
  FinancialResolutionProposalDto,
  FinancialResolutionStatusDto,
  PlanChangeRequestDto,
  ScheduleDowngradeResponseData,
  TenantFinancialResolutionsListData,
} from "@ros/contracts";
import type { PoolClient } from "@ros/db";
import {
  PLAN_ENTITLEMENTS_V42,
  evaluateDowngradePreconditions,
  isFinancialResolutionTransitionAllowed,
  reconcileDowngradeAtMaturity,
  type PlanCode,
} from "@ros/domain";
import { syncAndLoadRestaurantSubscriptionInTx } from "./subscription-engine";

export class PlanChangeEngineError extends Error {
  readonly status: number;
  readonly code: "INVALID_INPUT" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT" | "BUSINESS_RULE";
  readonly details?: Array<{ field: string; reason: string }> | undefined;

  constructor(
    status: number,
    code: PlanChangeEngineError["code"],
    message: string,
    details?: Array<{ field: string; reason: string }> | undefined,
  ) {
    super(message);
    this.name = "PlanChangeEngineError";
    this.status = status;
    this.code = code;
    this.details = details;
  }
}

interface PlanChangeRequestRow {
  id: string;
  restaurant_id: string;
  subscription_id: string;
  change_type: "upgrade" | "downgrade";
  from_plan_code: PlanCode;
  target_plan_code: PlanCode;
  target_plan_version_id: string;
  state: "scheduled" | "applied" | "applied_with_conflict" | "canceled" | "failed";
  effective_at: Date;
  selection_payload: { retainMemberIds?: string[]; retainZoneIds?: string[] } | null;
  reconciliation_summary: Record<string, unknown> | null;
  idempotency_key: string;
  request_hash: string;
  canceled_at: Date | null;
  applied_at: Date | null;
  version: number;
  created_at: Date;
}

interface FinancialResolutionRow {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_slug: string;
  subscription_id: string | null;
  subscription_state: string | null;
  current_plan_code: PlanCode | null;
  has_prepaid_future_cycle: boolean;
  case_reference: string;
  case_type: FinancialResolutionCaseTypeDto;
  status: FinancialResolutionStatusDto;
  related_cycles: string[] | null;
  justification: string;
  proposal: FinancialResolutionProposalDto | null;
  opened_by_kind: "saas_admin" | "system";
  proposed_at: Date | null;
  client_ack_at: Date | null;
  closed_reason: string | null;
  closed_at: Date | null;
  version: number;
  created_at: Date;
}

function generateCaseReference(prefix: "FIN" | "CNF", nowUtc: Date): string {
  const y = String(nowUtc.getUTCFullYear()).padStart(4, "0");
  const m = String(nowUtc.getUTCMonth() + 1).padStart(2, "0");
  const d = String(nowUtc.getUTCDate()).padStart(2, "0");
  const suffix = randomBytes(3).toString("hex").toUpperCase();
  return `${prefix}-${y}${m}${d}-${suffix}`;
}

export function mapPlanChangeRowToDto(row: PlanChangeRequestRow): PlanChangeRequestDto {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    subscriptionId: row.subscription_id,
    changeType: row.change_type,
    fromPlanCode: row.from_plan_code,
    targetPlanCode: row.target_plan_code,
    state: row.state,
    effectiveAt: new Date(row.effective_at).toISOString(),
    retainMemberIds: Array.isArray(row.selection_payload?.retainMemberIds)
      ? row.selection_payload.retainMemberIds
      : [],
    retainZoneIds: Array.isArray(row.selection_payload?.retainZoneIds)
      ? row.selection_payload.retainZoneIds
      : [],
    reconciliationSummary: row.reconciliation_summary ?? {},
    canceledAt: row.canceled_at ? new Date(row.canceled_at).toISOString() : null,
    appliedAt: row.applied_at ? new Date(row.applied_at).toISOString() : null,
    version: Number(row.version),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

async function loadActiveMembersAndZonesForDowngrade(
  client: PoolClient,
  restaurantId: string,
  boundaryUtc: Date,
  nowUtc: Date,
): Promise<{
  activeMembers: DowngradeMemberOptionDto[];
  pendingInvitationsCount: number;
  activeZones: DowngradeZoneOptionDto[];
  futureActiveReservations: DowngradeImpactedReservationDto[];
}> {
  const membersRes = await client.query<{
    membership_id: string;
    user_id: string;
    name: string;
    email: string;
    role_code: "owner" | "manager" | "receptionist" | "custom";
    is_primary_owner: boolean;
  }>(
    `SELECT m.id AS membership_id, m.user_id, u.name, u.email, m.role_code,
            (r.primary_owner_user_id = m.user_id) AS is_primary_owner
     FROM memberships m
     INNER JOIN restaurants r ON r.id = m.restaurant_id
     INNER JOIN auth_user u ON u.id = m.user_id
     WHERE m.restaurant_id = $1 AND m.status = 'active'
     ORDER BY (r.primary_owner_user_id = m.user_id) DESC, m.created_at ASC`,
    [restaurantId],
  );

  const pendingInvRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM invitations
     WHERE restaurant_id = $1 AND status = 'pending' AND expires_at > $2::timestamptz`,
    [restaurantId, nowUtc.toISOString()],
  );

  const futureRes = await client.query<{
    reservation_id: string;
    reference: string;
    zone_id: string;
    zone_name: string;
    service_start: Date;
    party_size: number;
    status: string;
  }>(
    `SELECT DISTINCT ON (res.id, z.id)
            res.id AS reservation_id,
            res.public_reference AS reference,
            z.id AS zone_id,
            z.name AS zone_name,
            res.service_start,
            res.party_size,
            res.state AS status
     FROM reservations res
     INNER JOIN reservation_table_allocations rta
       ON rta.restaurant_id = res.restaurant_id
      AND rta.reservation_id = res.id
      AND rta.active = true
     INNER JOIN dining_tables dt
       ON dt.restaurant_id = rta.restaurant_id AND dt.id = rta.table_id
     INNER JOIN zones z
       ON z.restaurant_id = dt.restaurant_id AND z.id = dt.zone_id
     WHERE res.restaurant_id = $1
       AND res.service_start >= $2::timestamptz
       AND res.state IN ('pending', 'confirmed', 'checked_in', 'seated')
     ORDER BY res.id, z.id, res.service_start ASC`,
    [restaurantId, boundaryUtc.toISOString()],
  );

  const futureCountByZone = new Map<string, number>();
  for (const row of futureRes.rows) {
    futureCountByZone.set(row.zone_id, (futureCountByZone.get(row.zone_id) ?? 0) + 1);
  }

  const zonesRes = await client.query<{
    zone_id: string;
    name: string;
    active_tables_count: number;
  }>(
    `SELECT z.id AS zone_id, z.name,
            (SELECT count(*)::int
             FROM dining_tables dt
             WHERE dt.restaurant_id = z.restaurant_id AND dt.zone_id = z.id AND dt.is_active = true
            ) AS active_tables_count
     FROM zones z
     WHERE z.restaurant_id = $1 AND z.is_active = true
     ORDER BY z.sort_order ASC, z.created_at ASC`,
    [restaurantId],
  );

  return {
    activeMembers: membersRes.rows.map((m) => ({
      membershipId: m.membership_id,
      userId: m.user_id,
      name: m.name,
      email: m.email,
      roleCode: m.role_code,
      isPrimaryOwner: m.is_primary_owner,
    })),
    pendingInvitationsCount: Number(pendingInvRes.rows[0]?.cnt ?? 0),
    activeZones: zonesRes.rows.map((z) => ({
      zoneId: z.zone_id,
      name: z.name,
      activeTablesCount: Number(z.active_tables_count),
      futureActiveReservationsCount: futureCountByZone.get(z.zone_id) ?? 0,
    })),
    futureActiveReservations: futureRes.rows.map((r) => ({
      reservationId: r.reservation_id,
      reference: r.reference,
      zoneId: r.zone_id,
      zoneName: r.zone_name,
      serviceStart: new Date(r.service_start).toISOString(),
      partySize: Number(r.party_size),
      status: r.status,
    })),
  };
}

/**
 * Prévisualisation complète des changements de formule (upgrades & downgrades guidés).
 */
export async function loadDowngradeOverviewInTx(
  client: PoolClient,
  restaurantId: string,
  nowUtc = new Date(),
): Promise<DowngradeOverviewData> {
  const synced = await syncAndLoadRestaurantSubscriptionInTx(client, restaurantId, {
    nowUtc,
    lockRestaurant: false,
  });
  if (!synced) {
    throw new PlanChangeEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }
  if (!synced.subscription) {
    throw new PlanChangeEngineError(
      422,
      "BUSINESS_RULE",
      "Activez d'abord l'établissement avant de configurer un changement de formule.",
    );
  }

  const sub = synced.subscription;
  const effectiveAtIso = sub.currentCycle?.endsAt ?? sub.trialEndsAt ?? null;
  const boundaryUtc = effectiveAtIso ? new Date(effectiveAtIso) : nowUtc;

  const reqRes = await client.query<PlanChangeRequestRow>(
    `SELECT id, restaurant_id, subscription_id, change_type, from_plan_code, target_plan_code,
            target_plan_version_id, state, effective_at, selection_payload, reconciliation_summary,
            idempotency_key, request_hash, canceled_at, applied_at, version, created_at
     FROM plan_change_requests
     WHERE restaurant_id = $1 AND subscription_id = $2
     ORDER BY created_at DESC
     LIMIT 10`,
    [restaurantId, sub.id],
  );

  const recentRequests = reqRes.rows.map(mapPlanChangeRowToDto);
  const scheduledRequest = recentRequests.find((r) => r.state === "scheduled") ?? null;

  const assets = await loadActiveMembersAndZonesForDowngrade(
    client,
    restaurantId,
    boundaryUtc,
    nowUtc,
  );

  const eligibleDowngradeTargets: PlanCode[] =
    sub.currentPlanCode === "premium"
      ? ["pro", "starter"]
      : sub.currentPlanCode === "pro"
        ? ["starter"]
        : [];

  const eligibleUpgradeTargets: PlanCode[] =
    sub.currentPlanCode === "starter"
      ? ["pro", "premium"]
      : sub.currentPlanCode === "pro"
        ? ["premium"]
        : [];

  return {
    restaurantId,
    currentPlanCode: sub.currentPlanCode,
    subscriptionState: sub.state,
    hasPrepaidFutureCycle: sub.nextPrepaidCycle !== null,
    effectiveAt: effectiveAtIso,
    eligibleDowngradeTargets,
    eligibleUpgradeTargets,
    scheduledRequest,
    recentRequests,
    activeMembers: assets.activeMembers,
    pendingInvitationsCount: assets.pendingInvitationsCount,
    activeZones: assets.activeZones,
    futureActiveReservations: assets.futureActiveReservations,
  };
}

/**
 * Programme de façon atomique et idempotente une descente de formule pour la fin du cycle courant
 * (`DEC-021`, `DEC-027`, `DEC-029`, `DEC-035`, `DEC-049`, `PLAN-013`).
 */
export async function scheduleDowngradeInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actorUserId: string;
    targetPlanCode: PlanCode;
    retainMemberIds: string[];
    retainZoneIds: string[];
    idempotencyKey: string;
    requestHash: string;
    nowUtc?: Date | undefined;
  },
): Promise<{ httpStatus: 200 | 201; data: ScheduleDowngradeResponseData }> {
  const nowUtc = params.nowUtc ?? new Date();

  const synced = await syncAndLoadRestaurantSubscriptionInTx(client, params.restaurantId, {
    nowUtc,
    lockRestaurant: true,
  });
  if (!synced) {
    throw new PlanChangeEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  // Idempotence stricte avant toute mutation
  const existingIdemRes = await client.query<PlanChangeRequestRow>(
    `SELECT id, restaurant_id, subscription_id, change_type, from_plan_code, target_plan_code,
            target_plan_version_id, state, effective_at, selection_payload, reconciliation_summary,
            idempotency_key, request_hash, canceled_at, applied_at, version, created_at
     FROM plan_change_requests
     WHERE restaurant_id = $1 AND idempotency_key = $2
     LIMIT 1`,
    [params.restaurantId, params.idempotencyKey],
  );
  if (existingIdemRes.rows[0]) {
    const existing = existingIdemRes.rows[0];
    if (existing.request_hash !== params.requestHash) {
      throw new PlanChangeEngineError(
        409,
        "CONFLICT",
        "Clé d'idempotence déjà utilisée avec des paramètres de descente différents.",
      );
    }
    return {
      httpStatus: 200,
      data: {
        request: mapPlanChangeRowToDto(existing),
        idempotentReplay: true,
      },
    };
  }

  if (!synced.subscription) {
    throw new PlanChangeEngineError(
      422,
      "BUSINESS_RULE",
      "Activez d'abord l'établissement avant de programmer un changement de formule.",
    );
  }
  const sub = synced.subscription;

  const alreadyScheduled = await client.query<{ id: string }>(
    `SELECT id FROM plan_change_requests
     WHERE restaurant_id = $1 AND subscription_id = $2 AND state = 'scheduled'
     LIMIT 1`,
    [params.restaurantId, sub.id],
  );
  if (alreadyScheduled.rows[0]) {
    throw new PlanChangeEngineError(
      409,
      "CONFLICT",
      "Une descente de formule est déjà programmée pour cet abonnement. Annulez-la d'abord pour modifier vos choix.",
    );
  }

  const effectiveAtIso = sub.currentCycle?.endsAt ?? sub.trialEndsAt ?? null;
  const effectiveAtUtc = effectiveAtIso ? new Date(effectiveAtIso) : null;
  const assets = await loadActiveMembersAndZonesForDowngrade(
    client,
    params.restaurantId,
    effectiveAtUtc ?? nowUtc,
    nowUtc,
  );

  const precheck = evaluateDowngradePreconditions({
    subscriptionState: sub.state,
    currentPlanCode: sub.currentPlanCode,
    targetPlanCode: params.targetPlanCode,
    hasPrepaidFutureCycle: sub.nextPrepaidCycle !== null,
    effectiveAtUtc,
    activeMembers: assets.activeMembers.map((m) => ({
      membershipId: m.membershipId,
      userId: m.userId,
      isPrimaryOwner: m.isPrimaryOwner,
    })),
    activeZones: assets.activeZones.map((z) => ({
      zoneId: z.zoneId,
      name: z.name,
    })),
    retainMemberIds: params.retainMemberIds,
    retainZoneIds: params.retainZoneIds,
    futureActiveReservations: assets.futureActiveReservations.map((r) => ({
      reservationId: r.reservationId,
      reference: r.reference,
      zoneId: r.zoneId,
      serviceStartIso: r.serviceStart,
    })),
  });

  if (!precheck.allowed) {
    throw new PlanChangeEngineError(
      precheck.httpStatus,
      precheck.code,
      precheck.message,
      precheck.impactedReservationIds
        ? precheck.impactedReservationIds.map((id) => ({
            field: "retainZoneIds",
            reason: `Réservation future active non réaffectée (${id}).`,
          }))
        : undefined,
    );
  }

  const pvRes = await client.query<{ id: string }>(
    `SELECT id FROM plan_versions WHERE plan_code = $1 ORDER BY version DESC LIMIT 1`,
    [params.targetPlanCode],
  );
  const targetVersionId = pvRes.rows[0]?.id;
  if (!targetVersionId) {
    throw new PlanChangeEngineError(404, "NOT_FOUND", "Version de formule cible introuvable.");
  }

  const inserted = await client.query<PlanChangeRequestRow>(
    `INSERT INTO plan_change_requests (
       restaurant_id, subscription_id, change_type, from_plan_code, target_plan_code,
       target_plan_version_id, state, effective_at, selection_payload, reconciliation_summary,
       idempotency_key, request_hash, requested_by_user_id
     )
     VALUES ($1, $2, 'downgrade', $3, $4, $5, 'scheduled', $6::timestamptz, $7::jsonb, $8::jsonb, $9, $10, $11)
     RETURNING id, restaurant_id, subscription_id, change_type, from_plan_code, target_plan_code,
               target_plan_version_id, state, effective_at, selection_payload, reconciliation_summary,
               idempotency_key, request_hash, canceled_at, applied_at, version, created_at`,
    [
      params.restaurantId,
      sub.id,
      sub.currentPlanCode,
      params.targetPlanCode,
      targetVersionId,
      precheck.effectiveAtUtc.toISOString(),
      JSON.stringify({
        retainMemberIds: precheck.normalizedRetainMemberIds,
        retainZoneIds: precheck.normalizedRetainZoneIds,
      }),
      JSON.stringify({
        plannedMembersToSuspend: precheck.membersToSuspendAtMaturity.length,
        plannedZonesToDeactivate: precheck.zonesToDeactivateAtMaturity.length,
      }),
      params.idempotencyKey,
      params.requestHash,
      params.actorUserId,
    ],
  );
  const reqRow = inserted.rows[0]!;

  await client.query(
    `UPDATE subscriptions
     SET scheduled_plan_code = $3,
         scheduled_plan_version_id = $4,
         version = version + 1,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2`,
    [params.restaurantId, sub.id, params.targetPlanCode, targetVersionId],
  );

  await client.query(
    `INSERT INTO subscription_events (
       restaurant_id, subscription_id, actor_user_id, actor_kind,
       from_state, to_state, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, 'staff', $4, $4, 'downgrade_scheduled', $5::jsonb)`,
    [
      params.restaurantId,
      sub.id,
      params.actorUserId,
      sub.state,
      JSON.stringify({
        requestId: reqRow.id,
        fromPlanCode: sub.currentPlanCode,
        targetPlanCode: params.targetPlanCode,
        effectiveAt: precheck.effectiveAtUtc.toISOString(),
      }),
    ],
  );

  await client.query(
    `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
     VALUES ($1, $2, 'subscription_downgrade_scheduled', 'medium', 'success', $3::jsonb)`,
    [
      params.restaurantId,
      params.actorUserId,
      JSON.stringify({
        requestId: reqRow.id,
        fromPlanCode: sub.currentPlanCode,
        targetPlanCode: params.targetPlanCode,
      }),
    ],
  );

  return {
    httpStatus: 201,
    data: {
      request: mapPlanChangeRowToDto(reqRow),
      idempotentReplay: false,
    },
  };
}

/**
 * Annule une descente programmée avant son échéance.
 */
export async function cancelScheduledDowngradeInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actorUserId: string;
    reason?: string | undefined;
    nowUtc?: Date | undefined;
  },
): Promise<PlanChangeRequestDto> {
  const nowUtc = params.nowUtc ?? new Date();
  const synced = await syncAndLoadRestaurantSubscriptionInTx(client, params.restaurantId, {
    nowUtc,
    lockRestaurant: true,
  });
  if (!synced || !synced.subscription) {
    throw new PlanChangeEngineError(404, "NOT_FOUND", "Abonnement introuvable.");
  }
  const sub = synced.subscription;

  const reqRes = await client.query<PlanChangeRequestRow>(
    `SELECT id, restaurant_id, subscription_id, change_type, from_plan_code, target_plan_code,
            target_plan_version_id, state, effective_at, selection_payload, reconciliation_summary,
            idempotency_key, request_hash, canceled_at, applied_at, version, created_at
     FROM plan_change_requests
     WHERE restaurant_id = $1 AND subscription_id = $2 AND state = 'scheduled'
     FOR UPDATE`,
    [params.restaurantId, sub.id],
  );
  const scheduled = reqRes.rows[0];
  if (!scheduled) {
    throw new PlanChangeEngineError(
      404,
      "NOT_FOUND",
      "Aucune descente programmée en attente d'exécution pour cet abonnement.",
    );
  }

  const upd = await client.query<PlanChangeRequestRow>(
    `UPDATE plan_change_requests
     SET state = 'canceled',
         canceled_by_user_id = $3,
         canceled_at = $4::timestamptz,
         version = version + 1,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, restaurant_id, subscription_id, change_type, from_plan_code, target_plan_code,
               target_plan_version_id, state, effective_at, selection_payload, reconciliation_summary,
               idempotency_key, request_hash, canceled_at, applied_at, version, created_at`,
    [params.restaurantId, scheduled.id, params.actorUserId, nowUtc.toISOString()],
  );

  await client.query(
    `UPDATE subscriptions
     SET scheduled_plan_code = NULL,
         scheduled_plan_version_id = NULL,
         version = version + 1,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2`,
    [params.restaurantId, sub.id],
  );

  await client.query(
    `INSERT INTO subscription_events (
       restaurant_id, subscription_id, actor_user_id, actor_kind,
       from_state, to_state, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, 'staff', $4, $4, 'downgrade_canceled', $5::jsonb)`,
    [
      params.restaurantId,
      sub.id,
      params.actorUserId,
      sub.state,
      JSON.stringify({ requestId: scheduled.id, hasReason: Boolean(params.reason?.trim()) }),
    ],
  );

  return mapPlanChangeRowToDto(upd.rows[0]!);
}

/**
 * Réconciliation atomique exécutée par `syncAndLoadRestaurantSubscriptionInTx` lorsque l'échéance
 * d'une descente programmée est atteinte (`DEC-029`, `DEC-036`, `DEC-052`, `DEC-053`, `PLAN-014`).
 * - Ne supprime JAMAIS de membre, zone, table ni réservation.
 * - N'auto-remplace JAMAIS un membre retenu qui a quitté l'établissement avant l'échéance (`PLAN-014`).
 * - Ouvre automatiquement un dossier `downgrade_transition_conflict` si des réservations futures
 *   tardives résident dans une zone désactivée, sans les annuler ni restaurer gratuitement le plan supérieur.
 */
export async function applyDueScheduledDowngradeInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    subscriptionId: string;
    nowUtc: Date;
  },
): Promise<{ applied: boolean; state?: "applied" | "applied_with_conflict" }> {
  const reqRes = await client.query<PlanChangeRequestRow>(
    `SELECT id, restaurant_id, subscription_id, change_type, from_plan_code, target_plan_code,
            target_plan_version_id, state, effective_at, selection_payload, reconciliation_summary,
            idempotency_key, request_hash, canceled_at, applied_at, version, created_at
     FROM plan_change_requests
     WHERE restaurant_id = $1
       AND subscription_id = $2
       AND change_type = 'downgrade'
       AND state = 'scheduled'
     FOR UPDATE`,
    [params.restaurantId, params.subscriptionId],
  );
  const req = reqRes.rows[0];
  if (!req) {
    return { applied: false };
  }

  const assets = await loadActiveMembersAndZonesForDowngrade(
    client,
    params.restaurantId,
    params.nowUtc,
    params.nowUtc,
  );

  const recon = reconcileDowngradeAtMaturity({
    targetPlanCode: req.target_plan_code,
    currentActiveMembers: assets.activeMembers.map((m) => ({
      membershipId: m.membershipId,
      userId: m.userId,
      isPrimaryOwner: m.isPrimaryOwner,
    })),
    currentActiveZones: assets.activeZones.map((z) => ({
      zoneId: z.zoneId,
      name: z.name,
    })),
    requestedRetainMemberIds: Array.isArray(req.selection_payload?.retainMemberIds)
      ? req.selection_payload.retainMemberIds
      : [],
    requestedRetainZoneIds: Array.isArray(req.selection_payload?.retainZoneIds)
      ? req.selection_payload.retainZoneIds
      : [],
    futureActiveReservations: assets.futureActiveReservations.map((r) => ({
      reservationId: r.reservationId,
      reference: r.reference,
      zoneId: r.zoneId,
      serviceStartIso: r.serviceStart,
    })),
  });

  // 1. Suspension des membres excédentaires (jamais de DELETE — DEC-029, DEC-036, PLAN-014)
  if (recon.memberIdsToSuspend.length > 0) {
    await client.query(
      `UPDATE memberships
       SET status = 'suspended', updated_at = now()
       WHERE restaurant_id = $1 AND id = ANY($2::uuid[])`,
      [params.restaurantId, recon.memberIdsToSuspend],
    );
  }

  // 2. Révocation des invitations en attente si le plafond sièges cible risque d'être dépassé
  const targetMaxSeats = PLAN_ENTITLEMENTS_V42[req.target_plan_code].maxSeats;
  if (
    targetMaxSeats !== null &&
    recon.retainedMemberIds.length + assets.pendingInvitationsCount > targetMaxSeats
  ) {
    await client.query(
      `UPDATE invitations
       SET status = 'revoked', updated_at = now()
       WHERE restaurant_id = $1 AND status = 'pending'`,
      [params.restaurantId],
    );
  }

  // 3. Désactivation des zones excédentaires (jamais de DELETE — DEC-035, DEC-036)
  if (recon.zoneIdsToDeactivate.length > 0) {
    await client.query(
      `UPDATE zones
       SET is_active = false, updated_at = now()
       WHERE restaurant_id = $1 AND id = ANY($2::uuid[])`,
      [params.restaurantId, recon.zoneIdsToDeactivate],
    );
  }

  // 4. Si des réservations futures tardives subsistent dans une zone désactivée :
  //    aucune suppression ni annulation — ouverture d'un dossier traçable `downgrade_transition_conflict`
  let conflictResolutionId: string | null = null;
  if (recon.appliedState === "applied_with_conflict") {
    const caseRef = generateCaseReference("CNF", params.nowUtc);
    const insRes = await client.query<{ id: string }>(
      `INSERT INTO financial_resolutions (
         restaurant_id, subscription_id, case_reference, case_type, status,
         related_cycles, justification, opened_by_admin_id, opened_by_kind
       )
       VALUES ($1, $2, $3, 'downgrade_transition_conflict', 'open', '[]'::jsonb, $4, NULL, 'system')
       RETURNING id`,
      [
        params.restaurantId,
        params.subscriptionId,
        caseRef,
        `Descente vers ${req.target_plan_code} appliquée à l'échéance avec ${recon.conflictedFutureReservationIds.length} réservation(s) future(s) à réaffecter manuellement (aucune réservation supprimée ni annulée).`,
      ],
    );
    conflictResolutionId = insRes.rows[0]?.id ?? null;
    if (conflictResolutionId) {
      await client.query(
        `INSERT INTO financial_resolution_events (
           restaurant_id, resolution_id, actor_user_id, actor_kind,
           from_status, to_status, event_type, metadata_redacted
         )
         VALUES ($1, $2, NULL, 'system', NULL, 'open', 'downgrade_conflict_opened_automatically', $3::jsonb)`,
        [
          params.restaurantId,
          conflictResolutionId,
          JSON.stringify({
            planChangeRequestId: req.id,
            conflictedReservationsCount: recon.conflictedFutureReservationIds.length,
          }),
        ],
      );
    }
  }

  const summary = {
    retainedMemberIds: recon.retainedMemberIds,
    skippedDepartedRetainMemberIds: recon.skippedDepartedRetainMemberIds,
    suspendedMemberIds: recon.memberIdsToSuspend,
    retainedZoneIds: recon.retainedZoneIds,
    skippedInactiveRetainZoneIds: recon.skippedInactiveRetainZoneIds,
    deactivatedZoneIds: recon.zoneIdsToDeactivate,
    conflictedFutureReservationIds: recon.conflictedFutureReservationIds,
    conflictResolutionId,
  };

  await client.query(
    `UPDATE plan_change_requests
     SET state = $3,
         applied_at = $4::timestamptz,
         reconciliation_summary = $5::jsonb,
         version = version + 1,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2`,
    [
      params.restaurantId,
      req.id,
      recon.appliedState,
      params.nowUtc.toISOString(),
      JSON.stringify(summary),
    ],
  );

  await client.query(
    `INSERT INTO subscription_events (
       restaurant_id, subscription_id, actor_user_id, actor_kind,
       from_state, to_state, event_type, metadata_redacted
     )
     VALUES ($1, $2, NULL, 'system', $3, $4, 'downgrade_reconciled_at_maturity', $5::jsonb)`,
    [
      params.restaurantId,
      params.subscriptionId,
      req.from_plan_code,
      req.target_plan_code,
      JSON.stringify({
        requestId: req.id,
        appliedState: recon.appliedState,
        suspendedMembersCount: recon.memberIdsToSuspend.length,
        skippedDepartedCount: recon.skippedDepartedRetainMemberIds.length,
        deactivatedZonesCount: recon.zoneIdsToDeactivate.length,
        conflictedReservationsCount: recon.conflictedFutureReservationIds.length,
      }),
    ],
  );

  return { applied: true, state: recon.appliedState };
}

// ============================================================================
// SUPER ADMINISTRATION FINANCIÈRE SAAS (DEC-028, DEC-049, DEC-058, DEC-059)
// ============================================================================

async function loadResolutionEventsMap(
  client: PoolClient,
  resolutionIds: string[],
): Promise<Map<string, FinancialResolutionEventDto[]>> {
  const map = new Map<string, FinancialResolutionEventDto[]>();
  if (resolutionIds.length === 0) return map;

  const evRes = await client.query<{
    id: string;
    resolution_id: string;
    actor_kind: "saas_admin" | "owner" | "system";
    from_status: string | null;
    to_status: string;
    event_type: string;
    metadata_redacted: Record<string, unknown> | null;
    occurred_at: Date;
  }>(
    `SELECT id, resolution_id, actor_kind, from_status, to_status,
            event_type, metadata_redacted, occurred_at
     FROM financial_resolution_events
     WHERE resolution_id = ANY($1::uuid[])
     ORDER BY occurred_at ASC`,
    [resolutionIds],
  );

  for (const row of evRes.rows) {
    const list = map.get(row.resolution_id) ?? [];
    list.push({
      id: row.id,
      actorKind: row.actor_kind,
      fromStatus: row.from_status,
      toStatus: row.to_status,
      eventType: row.event_type,
      metadataRedacted: row.metadata_redacted ?? {},
      occurredAt: new Date(row.occurred_at).toISOString(),
    });
    map.set(row.resolution_id, list);
  }
  return map;
}

function mapFinancialResolutionRow(
  row: FinancialResolutionRow,
  events: FinancialResolutionEventDto[],
): FinancialResolutionDto {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    restaurantName: row.restaurant_name,
    restaurantSlug: row.restaurant_slug,
    subscriptionId: row.subscription_id,
    subscriptionState: row.subscription_state,
    currentPlanCode: row.current_plan_code,
    hasPrepaidFutureCycle: Boolean(row.has_prepaid_future_cycle),
    caseReference: row.case_reference,
    caseType: row.case_type,
    status: row.status,
    relatedCycles: Array.isArray(row.related_cycles) ? row.related_cycles : [],
    justification: row.justification,
    proposal: row.proposal ?? null,
    openedByKind: row.opened_by_kind,
    proposedAt: row.proposed_at ? new Date(row.proposed_at).toISOString() : null,
    clientAckAt: row.client_ack_at ? new Date(row.client_ack_at).toISOString() : null,
    closedReason: row.closed_reason,
    closedAt: row.closed_at ? new Date(row.closed_at).toISOString() : null,
    version: Number(row.version),
    createdAt: new Date(row.created_at).toISOString(),
    events,
  };
}

/**
 * Liste console Super Administration Financière SaaS (strictement sous `withSaasAdminTransaction`).
 */
export async function listAdminFinancialResolutionsInTx(
  client: PoolClient,
): Promise<AdminFinancialResolutionsListData> {
  const resRows = await client.query<FinancialResolutionRow>(
    `SELECT fr.id, fr.restaurant_id, r.name AS restaurant_name, r.slug AS restaurant_slug,
            fr.subscription_id, s.state AS subscription_state, s.current_plan_code,
            (s.next_prepaid_cycle_id IS NOT NULL) AS has_prepaid_future_cycle,
            fr.case_reference, fr.case_type, fr.status, fr.related_cycles,
            fr.justification, fr.proposal, fr.opened_by_kind, fr.proposed_at,
            fr.client_ack_at, fr.closed_reason, fr.closed_at, fr.version, fr.created_at
     FROM financial_resolutions fr
     INNER JOIN restaurants r ON r.id = fr.restaurant_id
     LEFT JOIN subscriptions s ON s.id = fr.subscription_id AND s.restaurant_id = fr.restaurant_id
     ORDER BY fr.created_at DESC
     LIMIT 100`,
  );

  const eventsMap = await loadResolutionEventsMap(
    client,
    resRows.rows.map((r) => r.id),
  );

  const restRows = await client.query<{
    restaurant_id: string;
    restaurant_name: string;
    restaurant_slug: string;
    subscription_id: string | null;
    subscription_state: string | null;
    current_plan_code: PlanCode;
    scheduled_plan_code: PlanCode | null;
    has_prepaid_future_cycle: boolean;
    under_review_orders_count: number;
    open_resolutions_count: number;
  }>(
    `SELECT r.id AS restaurant_id,
            r.name AS restaurant_name,
            r.slug AS restaurant_slug,
            s.id AS subscription_id,
            s.state AS subscription_state,
            COALESCE(s.current_plan_code, r.current_plan_code) AS current_plan_code,
            s.scheduled_plan_code,
            (s.next_prepaid_cycle_id IS NOT NULL) AS has_prepaid_future_cycle,
            (SELECT count(*)::int FROM orders o WHERE o.restaurant_id = r.id AND o.state = 'under_review') AS under_review_orders_count,
            (SELECT count(*)::int FROM financial_resolutions fr WHERE fr.restaurant_id = r.id AND fr.status IN ('open', 'proposed', 'owner_acknowledged')) AS open_resolutions_count
     FROM restaurants r
     LEFT JOIN subscriptions s ON s.restaurant_id = r.id
     ORDER BY r.created_at DESC
     LIMIT 100`,
  );

  const restaurants: AdminFinancialRestaurantSummaryDto[] = restRows.rows.map((r) => ({
    restaurantId: r.restaurant_id,
    restaurantName: r.restaurant_name,
    restaurantSlug: r.restaurant_slug,
    subscriptionId: r.subscription_id,
    subscriptionState: r.subscription_state,
    currentPlanCode: r.current_plan_code,
    scheduledPlanCode: r.scheduled_plan_code,
    hasPrepaidFutureCycle: Boolean(r.has_prepaid_future_cycle),
    underReviewOrdersCount: Number(r.under_review_orders_count),
    openResolutionsCount: Number(r.open_resolutions_count),
  }));

  return {
    resolutions: resRows.rows.map((row) =>
      mapFinancialResolutionRow(row, eventsMap.get(row.id) ?? []),
    ),
    restaurants,
    securityNotice:
      "Garde-fou V4.2 : aucun administrateur ne peut marquer un paiement ou un cycle comme payé sans preuve webhook vérifiée (DEC-028, DEC-049, DEC-058, DEC-059).",
  };
}

/**
 * Liste les dossiers financiers d'un restaurant pour son propriétaire (`billing:change`).
 */
export async function listTenantFinancialResolutionsInTx(
  client: PoolClient,
  restaurantId: string,
): Promise<TenantFinancialResolutionsListData> {
  const resRows = await client.query<FinancialResolutionRow>(
    `SELECT fr.id, fr.restaurant_id, r.name AS restaurant_name, r.slug AS restaurant_slug,
            fr.subscription_id, s.state AS subscription_state, s.current_plan_code,
            (s.next_prepaid_cycle_id IS NOT NULL) AS has_prepaid_future_cycle,
            fr.case_reference, fr.case_type, fr.status, fr.related_cycles,
            fr.justification, fr.proposal, fr.opened_by_kind, fr.proposed_at,
            fr.client_ack_at, fr.closed_reason, fr.closed_at, fr.version, fr.created_at
     FROM financial_resolutions fr
     INNER JOIN restaurants r ON r.id = fr.restaurant_id
     LEFT JOIN subscriptions s ON s.id = fr.subscription_id AND s.restaurant_id = fr.restaurant_id
     WHERE fr.restaurant_id = $1
     ORDER BY fr.created_at DESC
     LIMIT 30`,
    [restaurantId],
  );

  const eventsMap = await loadResolutionEventsMap(
    client,
    resRows.rows.map((r) => r.id),
  );

  return {
    restaurantId,
    resolutions: resRows.rows.map((row) =>
      mapFinancialResolutionRow(row, eventsMap.get(row.id) ?? []),
    ),
  };
}

/**
 * Ouverture d'un dossier de résolution financière par un Super Admin SaaS actif.
 */
export async function openFinancialResolutionInTx(
  client: PoolClient,
  params: {
    adminUserId: string;
    restaurantId: string;
    caseType: FinancialResolutionCaseTypeDto;
    justification: string;
    relatedCycles: string[];
    nowUtc?: Date | undefined;
  },
): Promise<FinancialResolutionDto> {
  const nowUtc = params.nowUtc ?? new Date();
  const restRes = await client.query<{
    id: string;
    name: string;
    slug: string;
    subscription_id: string | null;
    subscription_state: string | null;
    current_plan_code: PlanCode | null;
    has_prepaid_future_cycle: boolean;
  }>(
    `SELECT r.id, r.name, r.slug, s.id AS subscription_id, s.state AS subscription_state,
            s.current_plan_code, (s.next_prepaid_cycle_id IS NOT NULL) AS has_prepaid_future_cycle
     FROM restaurants r
     LEFT JOIN subscriptions s ON s.restaurant_id = r.id
     WHERE r.id = $1
     LIMIT 1`,
    [params.restaurantId],
  );
  const rest = restRes.rows[0];
  if (!rest) {
    throw new PlanChangeEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const caseReference = generateCaseReference("FIN", nowUtc);
  const ins = await client.query<{ id: string; created_at: Date }>(
    `INSERT INTO financial_resolutions (
       restaurant_id, subscription_id, case_reference, case_type, status,
       related_cycles, justification, opened_by_admin_id, opened_by_kind
     )
     VALUES ($1, $2, $3, $4, 'open', $5::jsonb, $6, $7, 'saas_admin')
     RETURNING id, created_at`,
    [
      rest.id,
      rest.subscription_id,
      caseReference,
      params.caseType,
      JSON.stringify(params.relatedCycles),
      params.justification,
      params.adminUserId,
    ],
  );
  const id = ins.rows[0]!.id;

  const evIns = await client.query<{ id: string; occurred_at: Date }>(
    `INSERT INTO financial_resolution_events (
       restaurant_id, resolution_id, actor_user_id, actor_kind,
       from_status, to_status, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, 'saas_admin', NULL, 'open', 'resolution_opened', $4::jsonb)
     RETURNING id, occurred_at`,
    [
      rest.id,
      id,
      params.adminUserId,
      JSON.stringify({ caseType: params.caseType, relatedCyclesCount: params.relatedCycles.length }),
    ],
  );

  await client.query(
    `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
     VALUES ($1, $2, 'financial_resolution_opened', 'high', 'success', $3::jsonb)`,
    [rest.id, params.adminUserId, JSON.stringify({ resolutionId: id, caseReference, caseType: params.caseType })],
  );

  return {
    id,
    restaurantId: rest.id,
    restaurantName: rest.name,
    restaurantSlug: rest.slug,
    subscriptionId: rest.subscription_id,
    subscriptionState: rest.subscription_state,
    currentPlanCode: rest.current_plan_code,
    hasPrepaidFutureCycle: Boolean(rest.has_prepaid_future_cycle),
    caseReference,
    caseType: params.caseType,
    status: "open",
    relatedCycles: params.relatedCycles,
    justification: params.justification,
    proposal: null,
    openedByKind: "saas_admin",
    proposedAt: null,
    clientAckAt: null,
    closedReason: null,
    closedAt: null,
    version: 1,
    createdAt: new Date(ins.rows[0]!.created_at).toISOString(),
    events: [
      {
        id: evIns.rows[0]!.id,
        actorKind: "saas_admin",
        fromStatus: null,
        toStatus: "open",
        eventType: "resolution_opened",
        metadataRedacted: {
          caseType: params.caseType,
          relatedCyclesCount: params.relatedCycles.length,
        },
        occurredAt: new Date(evIns.rows[0]!.occurred_at).toISOString(),
      },
    ],
  };
}

/**
 * Proposition documentée par le Super Admin SaaS (`open -> proposed`).
 * N'active JAMAIS d'abonnement ni ne marque payé : exige ensuite l'accord explicite du propriétaire (`DEC-059`).
 */
export async function proposeFinancialResolutionInTx(
  client: PoolClient,
  params: {
    adminUserId: string;
    resolutionId: string;
    actionKind: FinancialResolutionActionKindDto;
    targetPlanCode: PlanCode;
    summary: string;
    nowUtc?: Date | undefined;
  },
): Promise<FinancialResolutionDto> {
  const nowUtc = params.nowUtc ?? new Date();
  const curRes = await client.query<{
    id: string;
    restaurant_id: string;
    status: FinancialResolutionStatusDto;
  }>(
    `SELECT id, restaurant_id, status
     FROM financial_resolutions
     WHERE id = $1
     FOR UPDATE`,
    [params.resolutionId],
  );
  const cur = curRes.rows[0];
  if (!cur) {
    throw new PlanChangeEngineError(404, "NOT_FOUND", "Dossier de résolution financière introuvable.");
  }

  if (!isFinancialResolutionTransitionAllowed(cur.status, "proposed")) {
    throw new PlanChangeEngineError(
      422,
      "BUSINESS_RULE",
      `Impossible d'émettre une proposition depuis l'état '${cur.status}'.`,
    );
  }

  const proposal: FinancialResolutionProposalDto = {
    actionKind: params.actionKind,
    targetPlanCode: params.targetPlanCode,
    summary: params.summary,
    noRetroactiveBillingConfirmed: true,
    noAutoRefundOrProrataConfirmed: true,
    requiresVerifiedWebhookPayment: params.actionKind === "allow_fresh_restart_order",
  };

  await client.query(
    `UPDATE financial_resolutions
     SET status = 'proposed',
         proposal = $2::jsonb,
         proposed_by_admin_id = $3,
         proposed_at = $4::timestamptz,
         version = version + 1,
         updated_at = now()
     WHERE id = $1`,
    [cur.id, JSON.stringify(proposal), params.adminUserId, nowUtc.toISOString()],
  );

  await client.query(
    `INSERT INTO financial_resolution_events (
       restaurant_id, resolution_id, actor_user_id, actor_kind,
       from_status, to_status, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, 'saas_admin', $4, 'proposed', 'resolution_proposed', $5::jsonb)`,
    [
      cur.restaurant_id,
      cur.id,
      params.adminUserId,
      cur.status,
      JSON.stringify({
        actionKind: params.actionKind,
        targetPlanCode: params.targetPlanCode,
        requiresVerifiedWebhookPayment: proposal.requiresVerifiedWebhookPayment,
      }),
    ],
  );

  await client.query(
    `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
     VALUES ($1, $2, 'financial_resolution_proposed', 'high', 'success', $3::jsonb)`,
    [
      cur.restaurant_id,
      params.adminUserId,
      JSON.stringify({ resolutionId: cur.id, actionKind: params.actionKind }),
    ],
  );

  const reloaded = await listAdminFinancialResolutionsInTx(client);
  return reloaded.resolutions.find((r) => r.id === cur.id)!;
}

/**
 * Accord explicite du propriétaire du restaurant sur la proposition SaaS (`proposed -> owner_acknowledged`, DEC-059).
 */
export async function acknowledgeFinancialResolutionByOwnerInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    resolutionId: string;
    ownerUserId: string;
    nowUtc?: Date | undefined;
  },
): Promise<FinancialResolutionDto> {
  const nowUtc = params.nowUtc ?? new Date();
  const curRes = await client.query<{
    id: string;
    restaurant_id: string;
    status: FinancialResolutionStatusDto;
  }>(
    `SELECT id, restaurant_id, status
     FROM financial_resolutions
     WHERE restaurant_id = $1 AND id = $2
     FOR UPDATE`,
    [params.restaurantId, params.resolutionId],
  );
  const cur = curRes.rows[0];
  if (!cur) {
    throw new PlanChangeEngineError(404, "NOT_FOUND", "Dossier de résolution financière introuvable.");
  }

  if (!isFinancialResolutionTransitionAllowed(cur.status, "owner_acknowledged")) {
    throw new PlanChangeEngineError(
      422,
      "BUSINESS_RULE",
      `Seul un dossier à l'état 'proposed' peut recevoir l'accord du propriétaire (état actuel : '${cur.status}').`,
    );
  }

  await client.query(
    `UPDATE financial_resolutions
     SET status = 'owner_acknowledged',
         client_ack_by_user_id = $3,
         client_ack_at = $4::timestamptz,
         version = version + 1,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2`,
    [params.restaurantId, cur.id, params.ownerUserId, nowUtc.toISOString()],
  );

  await client.query(
    `INSERT INTO financial_resolution_events (
       restaurant_id, resolution_id, actor_user_id, actor_kind,
       from_status, to_status, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, 'owner', 'proposed', 'owner_acknowledged', 'resolution_owner_acknowledged', $4::jsonb)`,
    [
      params.restaurantId,
      cur.id,
      params.ownerUserId,
      JSON.stringify({ acknowledgedAt: nowUtc.toISOString() }),
    ],
  );

  await client.query(
    `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
     VALUES ($1, $2, 'financial_resolution_owner_acknowledged', 'high', 'success', $3::jsonb)`,
    [params.restaurantId, params.ownerUserId, JSON.stringify({ resolutionId: cur.id })],
  );

  const list = await listTenantFinancialResolutionsInTx(client, params.restaurantId);
  return list.resolutions.find((r) => r.id === cur.id)!;
}

/**
 * Clôture traçable d'un dossier par le Super Admin SaaS (`closed_resolved` ou `closed_rejected`).
 * - Exige l'accord explicite du propriétaire (`owner_acknowledged`) avant toute clôture `closed_resolved` (`DEC-059`).
 * - Pour `allow_fresh_restart_order`, interdit de clôturer `closed_resolved` manuellement sans paiement vérifié :
 *   seule la confirmation webhook d'une commande `admin_regularization` clôt ce type de dossier comme résolu.
 */
export async function closeFinancialResolutionInTx(
  client: PoolClient,
  params: {
    adminUserId: string;
    resolutionId: string;
    outcome: "closed_resolved" | "closed_rejected";
    reason: string;
    nowUtc?: Date | undefined;
  },
): Promise<FinancialResolutionDto> {
  const nowUtc = params.nowUtc ?? new Date();
  const curRes = await client.query<{
    id: string;
    restaurant_id: string;
    status: FinancialResolutionStatusDto;
    proposal: FinancialResolutionProposalDto | null;
  }>(
    `SELECT id, restaurant_id, status, proposal
     FROM financial_resolutions
     WHERE id = $1
     FOR UPDATE`,
    [params.resolutionId],
  );
  const cur = curRes.rows[0];
  if (!cur) {
    throw new PlanChangeEngineError(404, "NOT_FOUND", "Dossier de résolution financière introuvable.");
  }

  if (!isFinancialResolutionTransitionAllowed(cur.status, params.outcome)) {
    throw new PlanChangeEngineError(
      422,
      "BUSINESS_RULE",
      params.outcome === "closed_resolved"
        ? "L'accord explicite du propriétaire (owner_acknowledged) est obligatoire avant de clôturer un dossier comme résolu (DEC-059)."
        : `Transition '${cur.status}' -> '${params.outcome}' non autorisée.`,
    );
  }

  if (
    params.outcome === "closed_resolved" &&
    cur.proposal?.actionKind === "allow_fresh_restart_order"
  ) {
    const paidRes = await client.query<{ id: string }>(
      `SELECT id FROM orders
       WHERE restaurant_id = $1
         AND financial_resolution_id = $2
         AND state = 'verified_paid'
       LIMIT 1`,
      [cur.restaurant_id, cur.id],
    );
    if (!paidRes.rows[0]) {
      throw new PlanChangeEngineError(
        422,
        "BUSINESS_RULE",
        "Un dossier de reprise par paiement ne peut être clôturé comme résolu qu'après paiement vérifié par webhook fournisseur (aucune activation manuelle sans preuve de paiement).",
      );
    }
  }

  await client.query(
    `UPDATE financial_resolutions
     SET status = $2,
         closed_by_admin_id = $3,
         closed_reason = $4,
         closed_at = $5::timestamptz,
         version = version + 1,
         updated_at = now()
     WHERE id = $1`,
    [cur.id, params.outcome, params.adminUserId, params.reason, nowUtc.toISOString()],
  );

  await client.query(
    `INSERT INTO financial_resolution_events (
       restaurant_id, resolution_id, actor_user_id, actor_kind,
       from_status, to_status, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, 'saas_admin', $4, $5, $6, $7::jsonb)`,
    [
      cur.restaurant_id,
      cur.id,
      params.adminUserId,
      cur.status,
      params.outcome,
      params.outcome === "closed_resolved" ? "resolution_closed_resolved" : "resolution_closed_rejected",
      JSON.stringify({ reasonLength: params.reason.length }),
    ],
  );

  await client.query(
    `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
     VALUES ($1, $2, 'financial_resolution_closed', 'high', 'success', $3::jsonb)`,
    [
      cur.restaurant_id,
      params.adminUserId,
      JSON.stringify({ resolutionId: cur.id, outcome: params.outcome }),
    ],
  );

  const reloaded = await listAdminFinancialResolutionsInTx(client);
  return reloaded.resolutions.find((r) => r.id === cur.id)!;
}
