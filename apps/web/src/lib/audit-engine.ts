import "server-only";
import type {
  AuditEventFamilyDto,
  AuditEventItemDto,
  PremiumAuditListData,
} from "@ros/contracts";
import type { PoolClient } from "@ros/db";
import {
  canAccessPremiumAuditLog,
  redactAuditDiff,
  type AuditActorKind,
  type AuditEventFamily,
} from "@ros/domain";
import { actorHasPermission, type TenantActor } from "./rbac";
import { syncAndLoadRestaurantSubscriptionInTx } from "./subscription-engine";

export class AuditEngineError extends Error {
  readonly status: number;
  readonly code: "INVALID_INPUT" | "FORBIDDEN" | "NOT_FOUND";

  constructor(status: number, code: AuditEngineError["code"], message: string) {
    super(message);
    this.name = "AuditEngineError";
    this.status = status;
    this.code = code;
  }
}

export interface RecordAuditEventInput {
  restaurantId: string | null;
  actorUserId: string | null;
  actorKind: AuditActorKind;
  eventFamily: AuditEventFamily;
  action: string;
  objectKind: string;
  objectId?: string | null;
  diff?: Record<string, unknown>;
}

/**
 * Enregistre un événement dans `audit_events` (APPEND-ONLY strict pour ros_app — DEC-041/051/073).
 * Tous les secrets/jetons sont systématiquement expurgés par `redactAuditDiff`.
 */
export async function recordAuditEventInTx(
  client: PoolClient,
  input: RecordAuditEventInput,
): Promise<string> {
  const safeDiff = redactAuditDiff(input.diff ?? {});
  const res = await client.query<{ id: string }>(
    `INSERT INTO audit_events (
       restaurant_id, actor_user_id, actor_kind, event_family,
       action, object_kind, object_id, diff_redacted
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)
     RETURNING id`,
    [
      input.restaurantId,
      input.actorUserId,
      input.actorKind,
      input.eventFamily,
      input.action.trim().slice(0, 100),
      input.objectKind.trim().slice(0, 60),
      input.objectId ? input.objectId.slice(0, 128) : null,
      JSON.stringify(safeDiff),
    ],
  );
  return res.rows[0]?.id ?? "";
}

/**
 * Enregistrement non-bloquant dans `audit_events` protégé par SAVEPOINT PostgreSQL :
 * garantit la complétude du journal de supervision Premium (familles `reservation`, `reassignment`,
 * `staff`, `permissions`, `sensitive_settings`, `reports`, `crm`, `saas_admin`) sans jamais
 * faire échouer la transaction métier appelante.
 */
export async function recordAuditEventNonBlockingInTx(
  client: PoolClient,
  input: RecordAuditEventInput,
): Promise<void> {
  await client.query("SAVEPOINT sp_l12_audit_hook");
  try {
    await recordAuditEventInTx(client, input);
    await client.query("RELEASE SAVEPOINT sp_l12_audit_hook");
  } catch {
    await client.query("ROLLBACK TO SAVEPOINT sp_l12_audit_hook").catch(() => undefined);
  }
}

function encodeAuditCursor(occurredAtIso: string, id: string): string {
  return Buffer.from(JSON.stringify({ occurredAt: occurredAtIso, id }), "utf8").toString(
    "base64url",
  );
}

function decodeAuditCursor(cursor: string): { occurredAt: string; id: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
      occurredAt?: unknown;
      id?: unknown;
    };
    if (
      typeof parsed.occurredAt === "string" &&
      typeof parsed.id === "string" &&
      !Number.isNaN(Date.parse(parsed.occurredAt)) &&
      /^[0-9a-f-]{36}$/i.test(parsed.id)
    ) {
      return { occurredAt: parsed.occurredAt, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

export async function listPremiumAuditEventsInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    family: "all" | AuditEventFamilyDto;
    actorUserId?: string | undefined;
    dateFrom?: string | undefined;
    dateTo?: string | undefined;
    cursor?: string | undefined;
    limit: number;
  },
): Promise<PremiumAuditListData> {
  const restRes = await client.query<{
    id: string;
    name: string;
    timezone: string;
    current_plan_code: "starter" | "pro" | "premium";
  }>(`SELECT id, name, timezone, current_plan_code FROM restaurants WHERE id = $1`, [
    params.restaurantId,
  ]);
  const restaurant = restRes.rows[0];
  if (!restaurant) {
    throw new AuditEngineError(404, "NOT_FOUND", "Restaurant introuvable.");
  }

  const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, params.restaurantId, {
    lockRestaurant: false,
  });
  const effectivePlanCode = syncedSub?.effectivePlanCode ?? restaurant.current_plan_code;

  if (!canAccessPremiumAuditLog(effectivePlanCode)) {
    throw new AuditEngineError(
      403,
      "FORBIDDEN",
      "Le journal d'audit détaillé est strictement réservé à la formule Premium (DEC-041).",
    );
  }

  if (!actorHasPermission(params.actor, "audit:read")) {
    throw new AuditEngineError(403, "FORBIDDEN", "Permission audit:read requise.");
  }

  const conditions: string[] = [`ae.restaurant_id = $1`];
  const values: unknown[] = [params.restaurantId];
  let idx = 2;

  if (params.family !== "all") {
    conditions.push(`ae.event_family = $${idx++}`);
    values.push(params.family);
  }
  if (params.actorUserId) {
    conditions.push(`ae.actor_user_id = $${idx++}`);
    values.push(params.actorUserId);
  }
  if (params.dateFrom) {
    conditions.push(`ae.occurred_at >= ($${idx++}::date)::timestamptz`);
    values.push(params.dateFrom);
  }
  if (params.dateTo) {
    conditions.push(`ae.occurred_at < (($${idx++}::date + interval '1 day'))::timestamptz`);
    values.push(params.dateTo);
  }
  if (params.cursor) {
    const decoded = decodeAuditCursor(params.cursor);
    if (!decoded) {
      throw new AuditEngineError(400, "INVALID_INPUT", "Curseur de pagination invalide.");
    }
    conditions.push(
      `(ae.occurred_at < $${idx}::timestamptz OR (ae.occurred_at = $${idx}::timestamptz AND ae.id < $${idx + 1}::uuid))`,
    );
    values.push(decoded.occurredAt, decoded.id);
    idx += 2;
  }

  const fetchLimit = Math.min(Math.max(params.limit, 1), 100) + 1;
  values.push(fetchLimit);

  const rowsRes = await client.query<{
    id: string;
    restaurant_id: string | null;
    actor_user_id: string | null;
    actor_name: string | null;
    actor_kind: AuditEventItemDto["actorKind"];
    event_family: AuditEventFamilyDto;
    action: string;
    object_kind: string;
    object_id: string | null;
    diff_redacted: Record<string, unknown>;
    occurred_at: Date;
  }>(
    `SELECT ae.id,
            ae.restaurant_id,
            ae.actor_user_id,
            u.name AS actor_name,
            ae.actor_kind,
            ae.event_family,
            ae.action,
            ae.object_kind,
            ae.object_id,
            ae.diff_redacted,
            ae.occurred_at
     FROM audit_events ae
     LEFT JOIN auth_user u ON u.id = ae.actor_user_id
     WHERE ${conditions.join(" AND ")}
     ORDER BY ae.occurred_at DESC, ae.id DESC
     LIMIT $${idx}`,
    values,
  );

  const hasMore = rowsRes.rows.length > params.limit;
  const pageRows = hasMore ? rowsRes.rows.slice(0, params.limit) : rowsRes.rows;

  const events: AuditEventItemDto[] = pageRows.map((row) => ({
    id: row.id,
    restaurantId: row.restaurant_id,
    actorUserId: row.actor_user_id,
    actorName:
      row.actor_name ??
      (row.actor_kind === "system"
        ? "Système"
        : row.actor_kind === "guest"
          ? "Client"
          : "Utilisateur"),
    actorKind: row.actor_kind,
    eventFamily: row.event_family,
    action: row.action,
    objectKind: row.object_kind,
    objectId: row.object_id,
    diffRedacted: row.diff_redacted ?? {},
    occurredAt: new Date(row.occurred_at).toISOString(),
  }));

  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeAuditCursor(new Date(lastRow.occurred_at).toISOString(), lastRow.id)
      : null;

  const kpiRes = await client.query<{
    actions_today: number;
    reservation_actions: number;
    reassignment_actions: number;
    permission_actions: number;
  }>(
    `SELECT
       count(*) FILTER (WHERE occurred_at >= date_trunc('day', now()))::int AS actions_today,
       count(*) FILTER (WHERE event_family = 'reservation')::int AS reservation_actions,
       count(*) FILTER (WHERE event_family = 'reassignment')::int AS reassignment_actions,
       count(*) FILTER (WHERE event_family = 'permissions')::int AS permission_actions
     FROM audit_events
     WHERE restaurant_id = $1`,
    [params.restaurantId],
  );
  const kpi = kpiRes.rows[0];

  const actorsRes = await client.query<{ user_id: string; name: string }>(
    `SELECT DISTINCT u.id AS user_id, u.name
     FROM memberships m
     INNER JOIN auth_user u ON u.id = m.user_id
     WHERE m.restaurant_id = $1
     ORDER BY u.name ASC`,
    [params.restaurantId],
  );

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      timezone: restaurant.timezone,
      planCode: effectivePlanCode,
    },
    kpis: {
      actionsToday: kpi?.actions_today ?? 0,
      reservationActions: kpi?.reservation_actions ?? 0,
      reassignmentActions: kpi?.reassignment_actions ?? 0,
      permissionActions: kpi?.permission_actions ?? 0,
    },
    events,
    actors: actorsRes.rows.map((r) => ({ userId: r.user_id, name: r.name })),
    pagination: {
      nextCursor,
      limit: params.limit,
    },
  };
}
