import "server-only";
import {
  CRM_CUSTOMER_TAG_CODES,
  type CrmCustomerItemDto,
  type CrmCustomerTagDto,
  type CrmCustomersListData,
} from "@ros/contracts";
import type { PoolClient } from "@ros/db";
import {
  canAccessAdvancedReportsAndExport,
  maskEmailForDisplay,
  maskPhoneForDisplay,
  normalizeCrmEmail,
  normalizeCrmPhoneE164,
} from "@ros/domain";
import { recordAuditEventInTx } from "./audit-engine";
import { actorHasPermission, type TenantActor } from "./rbac";
import { syncAndLoadRestaurantSubscriptionInTx } from "./subscription-engine";

export class CrmEngineError extends Error {
  readonly status: number;
  readonly code: "INVALID_INPUT" | "FORBIDDEN" | "NOT_FOUND" | "CONFLICT";

  constructor(status: number, code: CrmEngineError["code"], message: string) {
    super(message);
    this.name = "CrmEngineError";
    this.status = status;
    this.code = code;
  }
}

function encodeCursor(createdAtIso: string, id: string): string {
  return Buffer.from(JSON.stringify({ createdAt: createdAtIso, id }), "utf8").toString("base64url");
}

function decodeCursor(cursor: string): { createdAt: string; id: string } | null {
  try {
    const parsed = JSON.parse(Buffer.from(cursor, "base64url").toString("utf8")) as {
      createdAt?: unknown;
      id?: unknown;
    };
    if (
      typeof parsed.createdAt === "string" &&
      typeof parsed.id === "string" &&
      !Number.isNaN(Date.parse(parsed.createdAt)) &&
      /^[0-9a-f-]{36}$/i.test(parsed.id)
    ) {
      return { createdAt: parsed.createdAt, id: parsed.id };
    }
    return null;
  } catch {
    return null;
  }
}

const ALLOWED_CRM_TAGS = new Set<string>(CRM_CUSTOMER_TAG_CODES);

function sanitizeTags(raw: readonly string[] | null | undefined): CrmCustomerTagDto[] {
  if (!Array.isArray(raw)) return [];
  const out: CrmCustomerTagDto[] = [];
  for (const item of raw) {
    const t = String(item).trim();
    if (ALLOWED_CRM_TAGS.has(t) && !out.includes(t as CrmCustomerTagDto)) {
      out.push(t as CrmCustomerTagDto);
    }
  }
  return out.slice(0, 10);
}

async function hasEnrichedCrmColumnsInTx(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_attribute
       WHERE attrelid = to_regclass('public.customers')
         AND attname = 'tags'
         AND NOT attisdropped
     ) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

async function hasPosSpendTableInTx(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT (to_regclass('public.pos_transactions') IS NOT NULL) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

function mapCustomerRow(
  row: {
    id: string;
    name: string;
    phone_e164: string | null;
    email_normalized: string | null;
    notes_redacted: string | null;
    tags?: string[] | null;
    dietary_notes?: string | null;
    last_visit_at: Date | null;
    completed_visits_count: number;
    total_reservations_count: number;
    no_show_count: number;
    total_spend_xof?: number | null;
    average_ticket_xof?: number | null;
    created_at: Date;
    updated_at: Date;
  },
  canSeeRawContact: boolean,
): CrmCustomerItemDto {
  return {
    id: row.id,
    name: row.name,
    phoneMasked: maskPhoneForDisplay(row.phone_e164),
    emailMasked: maskEmailForDisplay(row.email_normalized),
    phoneE164: canSeeRawContact ? row.phone_e164 : null,
    emailNormalized: canSeeRawContact ? row.email_normalized : null,
    notesRedacted: row.notes_redacted,
    tags: sanitizeTags(row.tags),
    dietaryNotes: row.dietary_notes ?? null,
    lastVisitAt: row.last_visit_at ? new Date(row.last_visit_at).toISOString() : null,
    completedVisitsCount: Number(row.completed_visits_count ?? 0),
    totalReservationsCount: Number(row.total_reservations_count ?? 0),
    noShowCount: Number(row.no_show_count ?? 0),
    totalSpendXof: Number(row.total_spend_xof ?? 0),
    averageTicketXof: Number(row.average_ticket_xof ?? 0),
    createdAt: new Date(row.created_at).toISOString(),
    updatedAt: new Date(row.updated_at).toISOString(),
  };
}

export async function listCrmCustomersInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    search?: string | undefined;
    period: "all" | "30d" | "90d" | "365d";
    tag?: "all" | CrmCustomerTagDto | undefined;
    cursor?: string | undefined;
    limit: number;
  },
): Promise<CrmCustomersListData> {
  if (!actorHasPermission(params.actor, "customer:read")) {
    throw new CrmEngineError(403, "FORBIDDEN", "Permission customer:read requise.");
  }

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
    throw new CrmEngineError(404, "NOT_FOUND", "Restaurant introuvable.");
  }

  const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, params.restaurantId, {
    lockRestaurant: false,
  });
  const effectivePlanCode = syncedSub?.effectivePlanCode ?? restaurant.current_plan_code;
  const canWrite = actorHasPermission(params.actor, "customer:write");
  const canExportReports =
    actorHasPermission(params.actor, "report:export") &&
    canAccessAdvancedReportsAndExport(effectivePlanCode);

  const hasEnriched = await hasEnrichedCrmColumnsInTx(client);
  const conditions: string[] = [`c.restaurant_id = $1`];
  const values: unknown[] = [params.restaurantId];
  let idx = 2;

  if (params.search && params.search.trim().length > 0) {
    const q = `%${params.search.trim()}%`;
    conditions.push(
      hasEnriched
        ? `(c.name ILIKE $${idx} OR COALESCE(c.phone_e164, '') ILIKE $${idx} OR COALESCE(c.email_normalized, '') ILIKE $${idx} OR COALESCE(c.dietary_notes, '') ILIKE $${idx})`
        : `(c.name ILIKE $${idx} OR COALESCE(c.phone_e164, '') ILIKE $${idx} OR COALESCE(c.email_normalized, '') ILIKE $${idx})`,
    );
    values.push(q);
    idx++;
  }

  if (params.tag && params.tag !== "all") {
    if (hasEnriched) {
      conditions.push(`$${idx}::text = ANY(c.tags)`);
      values.push(params.tag);
      idx++;
    } else {
      conditions.push(`false`);
    }
  }

  if (params.period !== "all") {
    const days = params.period === "30d" ? 30 : params.period === "90d" ? 90 : 365;
    conditions.push(
      `COALESCE(stats.last_visit_at, c.created_at) >= now() - ($${idx}::int * interval '1 day')`,
    );
    values.push(days);
    idx++;
  }

  if (params.cursor) {
    const decoded = decodeCursor(params.cursor);
    if (!decoded) {
      throw new CrmEngineError(400, "INVALID_INPUT", "Curseur de pagination invalide.");
    }
    conditions.push(
      `(c.created_at < $${idx}::timestamptz OR (c.created_at = $${idx}::timestamptz AND c.id < $${idx + 1}::uuid))`,
    );
    values.push(decoded.createdAt, decoded.id);
    idx += 2;
  }

  const fetchLimit = Math.min(Math.max(params.limit, 1), 100) + 1;
  values.push(fetchLimit);

  const hasPosSpend = await hasPosSpendTableInTx(client);
  const enrichedSelect = hasEnriched
    ? `c.tags, c.dietary_notes,`
    : `'{}'::text[] AS tags, NULL::text AS dietary_notes,`;
  const posSelect = hasPosSpend
    ? `COALESCE(pos_stats.total_spend_xof, 0)::int AS total_spend_xof,
       COALESCE(pos_stats.average_ticket_xof, 0)::int AS average_ticket_xof,`
    : `0::int AS total_spend_xof, 0::int AS average_ticket_xof,`;
  const posJoin = hasPosSpend
    ? `LEFT JOIN (
         SELECT customer_id,
                COALESCE(SUM(amount_xof), 0)::int AS total_spend_xof,
                COALESCE(ROUND(AVG(amount_xof)), 0)::int AS average_ticket_xof
         FROM pos_transactions
         WHERE restaurant_id = $1 AND customer_id IS NOT NULL
         GROUP BY customer_id
       ) pos_stats ON pos_stats.customer_id = c.id`
    : ``;

  const listRes = await client.query<{
    id: string;
    name: string;
    phone_e164: string | null;
    email_normalized: string | null;
    notes_redacted: string | null;
    tags: string[] | null;
    dietary_notes: string | null;
    last_visit_at: Date | null;
    completed_visits_count: number;
    total_reservations_count: number;
    no_show_count: number;
    total_spend_xof: number;
    average_ticket_xof: number;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT c.id,
            c.name,
            c.phone_e164,
            c.email_normalized,
            c.notes_redacted,
            ${enrichedSelect}
            stats.last_visit_at,
            COALESCE(stats.completed_visits_count, 0)::int AS completed_visits_count,
            COALESCE(stats.total_reservations_count, 0)::int AS total_reservations_count,
            COALESCE(stats.no_show_count, 0)::int AS no_show_count,
            ${posSelect}
            c.created_at,
            c.updated_at
     FROM customers c
     LEFT JOIN (
       SELECT customer_id,
              max(service_start) AS last_visit_at,
              count(*) FILTER (WHERE state IN ('checked_in', 'seated', 'completed'))::int AS completed_visits_count,
              count(*)::int AS total_reservations_count,
              count(*) FILTER (WHERE state = 'no_show')::int AS no_show_count
       FROM reservations
       WHERE restaurant_id = $1
       GROUP BY customer_id
     ) stats ON stats.customer_id = c.id
     ${posJoin}
     WHERE ${conditions.join(" AND ")}
     ORDER BY c.created_at DESC, c.id DESC
     LIMIT $${idx}`,
    values,
  );

  const hasMore = listRes.rows.length > params.limit;
  const pageRows = hasMore ? listRes.rows.slice(0, params.limit) : listRes.rows;
  const lastRow = pageRows[pageRows.length - 1];
  const nextCursor =
    hasMore && lastRow
      ? encodeCursor(new Date(lastRow.created_at).toISOString(), lastRow.id)
      : null;

  const kpiRes = await client.query<{
    unique_customers: number;
    visits_this_month: number;
    recurring_customers: number;
  }>(
    `SELECT
       (SELECT count(*)::int FROM customers WHERE restaurant_id = $1) AS unique_customers,
       (SELECT count(*)::int FROM reservations
        WHERE restaurant_id = $1
          AND service_start >= date_trunc('month', now())
          AND state IN ('confirmed', 'checked_in', 'seated', 'completed')) AS visits_this_month,
       (SELECT count(*)::int FROM (
          SELECT customer_id
          FROM reservations
          WHERE restaurant_id = $1
            AND state NOT IN ('rejected', 'expired', 'canceled')
          GROUP BY customer_id
          HAVING count(*) >= 2
        ) rec) AS recurring_customers`,
    [params.restaurantId],
  );
  const kpi = kpiRes.rows[0];

  return {
    restaurant: {
      id: restaurant.id,
      name: restaurant.name,
      timezone: restaurant.timezone,
      planCode: effectivePlanCode,
    },
    kpis: {
      uniqueCustomers: kpi?.unique_customers ?? 0,
      visitsThisMonth: kpi?.visits_this_month ?? 0,
      recurringCustomers: kpi?.recurring_customers ?? 0,
    },
    permissions: {
      canWrite,
      canExportReports,
    },
    customers: pageRows.map((row) => mapCustomerRow(row, canWrite)),
    pagination: {
      nextCursor,
      limit: params.limit,
    },
  };
}

export async function getCrmCustomerInTx(
  client: PoolClient,
  params: { restaurantId: string; actor: TenantActor; customerId: string },
): Promise<{
  customer: CrmCustomerItemDto;
  recentReservations: Array<{
    id: string;
    publicReference: string;
    serviceName: string;
    serviceStart: string;
    partySize: number;
    state: string;
    source: string;
  }>;
}> {
  if (!actorHasPermission(params.actor, "customer:read")) {
    throw new CrmEngineError(403, "FORBIDDEN", "Permission customer:read requise.");
  }
  const canWrite = actorHasPermission(params.actor, "customer:write");

  const hasEnriched = await hasEnrichedCrmColumnsInTx(client);
  const hasPosSpend = await hasPosSpendTableInTx(client);
  const enrichedSelect = hasEnriched
    ? `c.tags, c.dietary_notes,`
    : `'{}'::text[] AS tags, NULL::text AS dietary_notes,`;
  const posDetailSelect = hasPosSpend
    ? `COALESCE((SELECT SUM(amount_xof)::int FROM pos_transactions WHERE restaurant_id = $1 AND customer_id = $2), 0) AS total_spend_xof,
       COALESCE((SELECT ROUND(AVG(amount_xof))::int FROM pos_transactions WHERE restaurant_id = $1 AND customer_id = $2), 0) AS average_ticket_xof,`
    : `0::int AS total_spend_xof, 0::int AS average_ticket_xof,`;

  const res = await client.query<{
    id: string;
    name: string;
    phone_e164: string | null;
    email_normalized: string | null;
    notes_redacted: string | null;
    tags: string[] | null;
    dietary_notes: string | null;
    last_visit_at: Date | null;
    completed_visits_count: number;
    total_reservations_count: number;
    no_show_count: number;
    total_spend_xof: number;
    average_ticket_xof: number;
    created_at: Date;
    updated_at: Date;
  }>(
    `SELECT c.id,
            c.name,
            c.phone_e164,
            c.email_normalized,
            c.notes_redacted,
            ${enrichedSelect}
            stats.last_visit_at,
            COALESCE(stats.completed_visits_count, 0)::int AS completed_visits_count,
            COALESCE(stats.total_reservations_count, 0)::int AS total_reservations_count,
            COALESCE(stats.no_show_count, 0)::int AS no_show_count,
            ${posDetailSelect}
            c.created_at,
            c.updated_at
     FROM customers c
     LEFT JOIN (
       SELECT customer_id,
              max(service_start) AS last_visit_at,
              count(*) FILTER (WHERE state IN ('checked_in', 'seated', 'completed'))::int AS completed_visits_count,
              count(*)::int AS total_reservations_count,
              count(*) FILTER (WHERE state = 'no_show')::int AS no_show_count
       FROM reservations
       WHERE restaurant_id = $1 AND customer_id = $2
       GROUP BY customer_id
     ) stats ON stats.customer_id = c.id
     WHERE c.restaurant_id = $1 AND c.id = $2`,
    [params.restaurantId, params.customerId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new CrmEngineError(404, "NOT_FOUND", "Fiche client introuvable.");
  }

  const histRes = await client.query<{
    id: string;
    public_reference: string;
    service_name: string;
    service_start: Date;
    party_size: number;
    state: string;
    source: string;
  }>(
    `SELECT id, public_reference, service_name, service_start, party_size, state, source
     FROM reservations
     WHERE restaurant_id = $1 AND customer_id = $2
     ORDER BY service_start DESC
     LIMIT 25`,
    [params.restaurantId, params.customerId],
  );

  return {
    customer: mapCustomerRow(row, canWrite),
    recentReservations: histRes.rows.map((r) => ({
      id: r.id,
      publicReference: r.public_reference,
      serviceName: r.service_name,
      serviceStart: new Date(r.service_start).toISOString(),
      partySize: r.party_size,
      state: r.state,
      source: r.source,
    })),
  };
}

export async function createCrmCustomerInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    name: string;
    phoneE164?: string | null | undefined;
    email?: string | null | undefined;
    notesRedacted?: string | null | undefined;
    tags?: readonly CrmCustomerTagDto[] | undefined;
    dietaryNotes?: string | null | undefined;
    requestId: string;
  },
): Promise<CrmCustomerItemDto> {
  if (!actorHasPermission(params.actor, "customer:write")) {
    throw new CrmEngineError(403, "FORBIDDEN", "Permission customer:write requise.");
  }

  const phone = normalizeCrmPhoneE164(params.phoneE164);
  const email = normalizeCrmEmail(params.email);

  if (params.phoneE164 && !phone) {
    throw new CrmEngineError(400, "INVALID_INPUT", "Numéro de téléphone E.164 invalide.");
  }
  if (params.email && !email) {
    throw new CrmEngineError(400, "INVALID_INPUT", "Adresse e-mail invalide.");
  }
  if (!phone && !email) {
    throw new CrmEngineError(
      400,
      "INVALID_INPUT",
      "Au moins un téléphone E.164 ou un e-mail est requis (zéro fusion automatique sur le nom seul).",
    );
  }

  // Déduplication prudente (03_Dictionnaire §C) : refus explicite en cas de coordonnée exacte déjà utilisée
  if (phone) {
    const dupPhone = await client.query<{ id: string }>(
      `SELECT id FROM customers WHERE restaurant_id = $1 AND phone_e164 = $2 LIMIT 1`,
      [params.restaurantId, phone],
    );
    if ((dupPhone.rowCount ?? 0) > 0) {
      throw new CrmEngineError(
        409,
        "CONFLICT",
        "Une fiche client existe déjà avec ce numéro de téléphone dans cet établissement (aucune fusion automatique).",
      );
    }
  }
  if (email) {
    const dupEmail = await client.query<{ id: string }>(
      `SELECT id FROM customers WHERE restaurant_id = $1 AND email_normalized = $2 LIMIT 1`,
      [params.restaurantId, email],
    );
    if ((dupEmail.rowCount ?? 0) > 0) {
      throw new CrmEngineError(
        409,
        "CONFLICT",
        "Une fiche client existe déjà avec cette adresse e-mail dans cet établissement (aucune fusion automatique).",
      );
    }
  }

  const hasEnriched = await hasEnrichedCrmColumnsInTx(client);
  const safeDietary = params.dietaryNotes?.trim() ? params.dietaryNotes.trim() : null;
  let safeTags = sanitizeTags(params.tags);
  if (safeDietary && !safeTags.includes("allergies")) {
    safeTags = sanitizeTags([...safeTags, "allergies"]);
  }

  const ins = await client.query<{
    id: string;
    name: string;
    phone_e164: string | null;
    email_normalized: string | null;
    notes_redacted: string | null;
    tags?: string[] | null;
    dietary_notes?: string | null;
    created_at: Date;
    updated_at: Date;
  }>(
    hasEnriched
      ? `INSERT INTO customers (restaurant_id, name, phone_e164, email_normalized, notes_redacted, tags, dietary_notes)
         VALUES ($1, $2, $3, $4, $5, $6::text[], $7)
         RETURNING id, name, phone_e164, email_normalized, notes_redacted, tags, dietary_notes, created_at, updated_at`
      : `INSERT INTO customers (restaurant_id, name, phone_e164, email_normalized, notes_redacted)
         VALUES ($1, $2, $3, $4, $5)
         RETURNING id, name, phone_e164, email_normalized, notes_redacted, created_at, updated_at`,
    hasEnriched
      ? [
          params.restaurantId,
          params.name.trim(),
          phone,
          email,
          params.notesRedacted ? params.notesRedacted.trim() : null,
          safeTags,
          safeDietary,
        ]
      : [
          params.restaurantId,
          params.name.trim(),
          phone,
          email,
          params.notesRedacted ? params.notesRedacted.trim() : null,
        ],
  );
  const created = ins.rows[0]!;

  await recordAuditEventInTx(client, {
    restaurantId: params.restaurantId,
    actorUserId: params.actor.userId,
    actorKind: params.actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "crm",
    action: "customer_created",
    objectKind: "customer",
    objectId: created.id,
    diff: {
      hasPhone: Boolean(phone),
      hasEmail: Boolean(email),
      hasNotes: Boolean(created.notes_redacted),
      requestId: params.requestId,
    },
  });

  return mapCustomerRow(
    {
      ...created,
      last_visit_at: null,
      completed_visits_count: 0,
      total_reservations_count: 0,
      no_show_count: 0,
    },
    true,
  );
}

export async function updateCrmCustomerInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    customerId: string;
    name?: string | undefined;
    phoneE164?: string | null | undefined;
    email?: string | null | undefined;
    notesRedacted?: string | null | undefined;
    tags?: readonly CrmCustomerTagDto[] | undefined;
    dietaryNotes?: string | null | undefined;
    requestId: string;
  },
): Promise<CrmCustomerItemDto> {
  if (!actorHasPermission(params.actor, "customer:write")) {
    throw new CrmEngineError(403, "FORBIDDEN", "Permission customer:write requise.");
  }

  const hasEnriched = await hasEnrichedCrmColumnsInTx(client);
  const existingRes = await client.query<{
    id: string;
    name: string;
    phone_e164: string | null;
    email_normalized: string | null;
    notes_redacted: string | null;
    tags?: string[] | null;
    dietary_notes?: string | null;
  }>(
    hasEnriched
      ? `SELECT id, name, phone_e164, email_normalized, notes_redacted, tags, dietary_notes
         FROM customers
         WHERE restaurant_id = $1 AND id = $2
         FOR UPDATE`
      : `SELECT id, name, phone_e164, email_normalized, notes_redacted
         FROM customers
         WHERE restaurant_id = $1 AND id = $2
         FOR UPDATE`,
    [params.restaurantId, params.customerId],
  );
  const existing = existingRes.rows[0];
  if (!existing) {
    throw new CrmEngineError(404, "NOT_FOUND", "Fiche client introuvable.");
  }

  const nextName = params.name !== undefined ? params.name.trim() : existing.name;
  const nextPhone =
    params.phoneE164 !== undefined
      ? normalizeCrmPhoneE164(params.phoneE164)
      : existing.phone_e164;
  const nextEmail =
    params.email !== undefined ? normalizeCrmEmail(params.email) : existing.email_normalized;
  const nextNotes =
    params.notesRedacted !== undefined
      ? params.notesRedacted
        ? params.notesRedacted.trim()
        : null
      : existing.notes_redacted;

  if (params.phoneE164 && !nextPhone) {
    throw new CrmEngineError(400, "INVALID_INPUT", "Numéro de téléphone E.164 invalide.");
  }
  if (params.email && !nextEmail) {
    throw new CrmEngineError(400, "INVALID_INPUT", "Adresse e-mail invalide.");
  }

  if (nextPhone && nextPhone !== existing.phone_e164) {
    const dup = await client.query<{ id: string }>(
      `SELECT id FROM customers WHERE restaurant_id = $1 AND phone_e164 = $2 AND id <> $3 LIMIT 1`,
      [params.restaurantId, nextPhone, params.customerId],
    );
    if ((dup.rowCount ?? 0) > 0) {
      throw new CrmEngineError(
        409,
        "CONFLICT",
        "Ce numéro de téléphone est déjà associé à un autre client (aucune fusion automatique).",
      );
    }
  }
  if (nextEmail && nextEmail !== existing.email_normalized) {
    const dup = await client.query<{ id: string }>(
      `SELECT id FROM customers WHERE restaurant_id = $1 AND email_normalized = $2 AND id <> $3 LIMIT 1`,
      [params.restaurantId, nextEmail, params.customerId],
    );
    if ((dup.rowCount ?? 0) > 0) {
      throw new CrmEngineError(
        409,
        "CONFLICT",
        "Cette adresse e-mail est déjà associée à un autre client (aucune fusion automatique).",
      );
    }
  }

  const nextDietary =
    params.dietaryNotes !== undefined
      ? params.dietaryNotes?.trim()
        ? params.dietaryNotes.trim()
        : null
      : (existing.dietary_notes ?? null);
  let nextTags =
    params.tags !== undefined ? sanitizeTags(params.tags) : sanitizeTags(existing.tags);
  if (params.dietaryNotes !== undefined && nextDietary && !nextTags.includes("allergies")) {
    nextTags = sanitizeTags([...nextTags, "allergies"]);
  }

  if (hasEnriched) {
    await client.query(
      `UPDATE customers
       SET name = $3,
           phone_e164 = $4,
           email_normalized = $5,
           notes_redacted = $6,
           tags = $7::text[],
           dietary_notes = $8,
           updated_at = now()
       WHERE restaurant_id = $1 AND id = $2`,
      [
        params.restaurantId,
        params.customerId,
        nextName,
        nextPhone,
        nextEmail,
        nextNotes,
        nextTags,
        nextDietary,
      ],
    );
  } else {
    await client.query(
      `UPDATE customers
       SET name = $3,
           phone_e164 = $4,
           email_normalized = $5,
           notes_redacted = $6,
           updated_at = now()
       WHERE restaurant_id = $1 AND id = $2`,
      [params.restaurantId, params.customerId, nextName, nextPhone, nextEmail, nextNotes],
    );
  }

  await recordAuditEventInTx(client, {
    restaurantId: params.restaurantId,
    actorUserId: params.actor.userId,
    actorKind: params.actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "crm",
    action: "customer_updated",
    objectKind: "customer",
    objectId: params.customerId,
    diff: {
      updatedFields: [
        ...(params.name !== undefined ? ["name"] : []),
        ...(params.phoneE164 !== undefined ? ["phone"] : []),
        ...(params.email !== undefined ? ["email"] : []),
        ...(params.notesRedacted !== undefined ? ["notes"] : []),
      ],
      requestId: params.requestId,
    },
  });

  const refreshed = await getCrmCustomerInTx(client, {
    restaurantId: params.restaurantId,
    actor: params.actor,
    customerId: params.customerId,
  });
  return refreshed.customer;
}
