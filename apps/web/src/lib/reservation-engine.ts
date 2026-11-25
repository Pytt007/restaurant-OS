import "server-only";
import { createHash, randomBytes } from "node:crypto";
import { loadRestaurantAvailabilitySnapshot } from "@/lib/availability-db";
import {
  cancelPendingReservationRemindersInTx,
  enqueueReservationLifecycleNonBlockingInTx,
} from "@/lib/notification-engine";
import { generateOpaqueToken, hashToken } from "@/lib/rbac";
import { syncAndLoadRestaurantSubscriptionInTx } from "@/lib/subscription-engine";
import type { PoolClient } from "@ros/db";
import {
  AVAILABILITY_POLICY_V42,
  ACTIVE_OCCUPANCY_RESERVATION_STATES,
  addDaysToLocalDate,
  canSelfCancelReservation,
  computeMonthlyCycleKey,
  computePendingExpiresAt,
  computePrivateTokenExpiresAt,
  evaluateStarterQuota,
  evaluateTableAllocations,
  isPendingExpired,
  isReservationTransitionAllowed,
  isWidgetEnabledForPlan,
  normalizeCustomerEmail,
  normalizeCustomerPhone,
  resolveEffectiveServiceWindows,
  utcToLocalDateString,
  type ConfirmationMode,
  type EffectiveServiceWindow,
  type PendingTtlMinutes,
  type PlanCode,
  type ReservationSource,
  type ReservationState,
  type SelfCancelCutoffHours,
  type TableAllocationCandidate,
} from "@ros/domain";

export interface ReservationSummary {
  id: string;
  publicReference: string;
  restaurantId: string;
  customer: {
    id: string;
    name: string;
    phone: string | null;
    email: string | null;
  };
  partySize: number;
  serviceId: string | null;
  serviceName: string;
  startsAt: string;
  endsAt: string;
  durationMinutes: number;
  state: ReservationState;
  confirmationMode: ConfirmationMode;
  expiresAt: string | null;
  source: ReservationSource;
  notes: string | null;
  canceledAt: string | null;
  cancelReason: string | null;
  version: number;
  tableIds: string[];
  tableLabels: string[];
  createdAt: string;
}

export class ReservationEngineError extends Error {
  readonly status: number;
  readonly code:
    | "INVALID_INPUT"
    | "FORBIDDEN"
    | "NOT_FOUND"
    | "CONFLICT"
    | "LINK_EXPIRED"
    | "BUSINESS_RULE"
    | "OCCUPANCY_CONFLICT"
    | "STARTER_QUOTA_EXCEEDED";

  constructor(
    status: number,
    code: ReservationEngineError["code"],
    message: string,
  ) {
    super(message);
    this.name = "ReservationEngineError";
    this.status = status;
    this.code = code;
  }
}

function canonicalStringify(value: unknown): string {
  if (value === null || typeof value !== "object") {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalStringify(v)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${canonicalStringify(v)}`).join(",")}}`;
}

export function hashRequestPayload(payload: unknown): string {
  return createHash("sha256").update(canonicalStringify(payload), "utf8").digest("hex");
}

export function readRequiredIdempotencyKey(request: Request): string | null {
  const raw = request.headers.get("idempotency-key")?.trim();
  if (!raw || raw.length < 4 || raw.length > 128) return null;
  return raw;
}

function generatePublicReference(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  let out = "ROS-";
  for (let i = 0; i < 8; i += 1) {
    out += alphabet[(bytes[i] ?? 0) % alphabet.length];
  }
  return out;
}

interface LockedRestaurantRow {
  id: string;
  name: string;
  slug: string;
  timezone: string;
  current_plan_code: PlanCode;
  confirmation_mode: ConfirmationMode;
  pending_ttl_minutes: PendingTtlMinutes;
  self_cancel_cutoff_hours: SelfCancelCutoffHours;
  quota_cycle_anchor_day: number;
}

async function lockRestaurant(
  client: PoolClient,
  restaurantId: string,
): Promise<LockedRestaurantRow | null> {
  const res = await client.query<LockedRestaurantRow>(
    `SELECT id, name, slug, timezone, current_plan_code,
            confirmation_mode, pending_ttl_minutes, self_cancel_cutoff_hours, quota_cycle_anchor_day
     FROM restaurants
     WHERE id = $1
     FOR UPDATE`,
    [restaurantId],
  );
  return res.rows[0] ?? null;
}

/**
 * Nettoyage transactionnel inline des réservations `pending` expirées (RES-007, RES-008, DEC-030).
 * Appelé sous verrou `restaurants FOR UPDATE` afin qu'un cron retardé ne bloque jamais une table ni le quota.
 */
export async function cleanupExpiredPendingReservationsInTx(
  client: PoolClient,
  restaurantId: string,
  nowUtc: Date,
): Promise<number> {
  const expiredRes = await client.query<{
    id: string;
    expires_at: Date;
  }>(
    `SELECT id, expires_at
     FROM reservations
     WHERE restaurant_id = $1
       AND state = 'pending'
       AND expires_at <= $2::timestamptz
     ORDER BY id ASC
     FOR UPDATE`,
    [restaurantId, nowUtc.toISOString()],
  );

  for (const row of expiredRes.rows) {
    await client.query(
      `UPDATE reservations
       SET state = 'expired', version = version + 1, updated_at = now()
       WHERE id = $1 AND restaurant_id = $2`,
      [row.id, restaurantId],
    );

    await client.query(
      `UPDATE reservation_table_allocations
       SET active = false, updated_at = now()
       WHERE restaurant_id = $1 AND reservation_id = $2 AND active = true`,
      [restaurantId, row.id],
    );

    await client.query(
      `INSERT INTO reservation_events (
         restaurant_id, reservation_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
       )
       VALUES ($1, $2, NULL, 'system', 'pending', 'expired', 'pending_expired_inline', $3::jsonb)`,
      [restaurantId, row.id, JSON.stringify({ expiredAt: row.expires_at.toISOString() })],
    );

    // Libère la réserve provisoire Starter si une ligne 'reserve' ou 'grace_provisional' (+1) existe (QUOTA-002, QUOTA-004)
    const reserveRow = await client.query<{ cycle_key: string; subscription_cycle_id: string | null }>(
      `SELECT cycle_key, subscription_cycle_id
       FROM quota_ledger
       WHERE restaurant_id = $1 AND reservation_id = $2 AND entry_kind IN ('reserve', 'grace_provisional')
       LIMIT 1`,
      [restaurantId, row.id],
    );
    if (reserveRow.rows[0]) {
      await client.query(
        `INSERT INTO quota_ledger (
           restaurant_id, reservation_id, cycle_key, subscription_cycle_id, entry_kind, units, idempotency_key
         )
         VALUES ($1, $2, $3, $4, 'release', -1, $5)
         ON CONFLICT (restaurant_id, idempotency_key) DO NOTHING`,
        [
          restaurantId,
          row.id,
          reserveRow.rows[0].cycle_key,
          reserveRow.rows[0].subscription_cycle_id,
          `release:expired:${row.id}`,
        ],
      );
    }

    // NOTIF-006 : stoppe immédiatement tout rappel planifié pour une réservation expirée (non-bloquant)
    await client.query("SAVEPOINT sp_l10_expire_cancel");
    try {
      await cancelPendingReservationRemindersInTx(client, restaurantId, row.id, "reservation_expired");
      await client.query("RELEASE SAVEPOINT sp_l10_expire_cancel");
    } catch {
      await client.query("ROLLBACK TO SAVEPOINT sp_l10_expire_cancel").catch(() => undefined);
    }
  }

  return expiredRes.rows.length;
}

/**
 * Résout la fenêtre de service effective contenant `startsAtUtc`, en gérant les services
 * traversant minuit (vérifie le jour local courant ET la veille locale J-1).
 */
function resolveMatchingServiceWindow(params: {
  startsAtUtc: Date;
  timeZone: string;
  nowUtc: Date;
  schedules: Parameters<typeof resolveEffectiveServiceWindows>[2];
  exceptions: Parameters<typeof resolveEffectiveServiceWindows>[3];
}): EffectiveServiceWindow {
  const { startsAtUtc, timeZone, nowUtc, schedules, exceptions } = params;

  const minNoticeMs = nowUtc.getTime() + AVAILABILITY_POLICY_V42.minNoticeMinutes * 60 * 1000;
  const maxHorizonMs =
    nowUtc.getTime() + AVAILABILITY_POLICY_V42.bookingHorizonDays * 24 * 60 * 60 * 1000;

  if (startsAtUtc.getTime() < minNoticeMs) {
    throw new ReservationEngineError(
      422,
      "BUSINESS_RULE",
      `Réservation trop proche : un préavis minimal de ${AVAILABILITY_POLICY_V42.minNoticeMinutes} minutes est requis (DEC-062).`,
    );
  }
  if (startsAtUtc.getTime() > maxHorizonMs) {
    throw new ReservationEngineError(
      422,
      "BUSINESS_RULE",
      `Date au-delà de l'horizon maximal de ${AVAILABILITY_POLICY_V42.bookingHorizonDays} jours (DEC-062).`,
    );
  }

  const localDate = utcToLocalDateString(startsAtUtc, timeZone);
  const prevLocalDate = addDaysToLocalDate(localDate, -1);

  // Cherche dans les fenêtres de la veille (services traversant minuit) puis du jour courant
  const candidateWindows = [
    ...resolveEffectiveServiceWindows(prevLocalDate, timeZone, schedules, exceptions),
    ...resolveEffectiveServiceWindows(localDate, timeZone, schedules, exceptions),
  ];

  const startMs = startsAtUtc.getTime();
  for (const win of candidateWindows) {
    const winStartMs = win.windowStartUtc.getTime();
    const winEndMs = win.windowEndUtc.getTime();
    const durationMs = win.durationMinutes * 60 * 1000;
    const stepMs = win.slotStepMinutes * 60 * 1000;

    if (startMs < winStartMs || startMs >= winEndMs) continue;
    if ((startMs - winStartMs) % stepMs !== 0) {
      throw new ReservationEngineError(
        422,
        "BUSINESS_RULE",
        `L'horaire doit être aligné sur un pas de ${win.slotStepMinutes} minutes (DEC-062).`,
      );
    }
    if (startMs + durationMs > winEndMs) {
      throw new ReservationEngineError(
        422,
        "BUSINESS_RULE",
        "La durée complète du service dépasse l'heure de fermeture (RES-003).",
      );
    }
    return win;
  }

  throw new ReservationEngineError(
    422,
    "BUSINESS_RULE",
    "Aucun service actif ouvert sur cet horaire (ou établissement fermé par exception).",
  );
}

async function resolveOrCreateCustomerInTx(
  client: PoolClient,
  restaurantId: string,
  input: { name: string; phone?: string | undefined; email?: string | undefined; notes?: string | undefined },
): Promise<{ id: string; name: string; phone: string | null; email: string | null }> {
  const phoneE164 = normalizeCustomerPhone(input.phone);
  const emailNorm = normalizeCustomerEmail(input.email);
  const cleanName = input.name.trim();

  // Déduplication prudente uniquement sur téléphone E.164 ou e-mail exact dans le même restaurant
  let existing: { id: string; name: string; phone_e164: string | null; email_normalized: string | null } | undefined;

  if (phoneE164) {
    const res = await client.query<{
      id: string;
      name: string;
      phone_e164: string | null;
      email_normalized: string | null;
    }>(
      `SELECT id, name, phone_e164, email_normalized
       FROM customers
       WHERE restaurant_id = $1 AND phone_e164 = $2
       LIMIT 1`,
      [restaurantId, phoneE164],
    );
    existing = res.rows[0];
  }

  if (!existing && emailNorm) {
    const res = await client.query<{
      id: string;
      name: string;
      phone_e164: string | null;
      email_normalized: string | null;
    }>(
      `SELECT id, name, phone_e164, email_normalized
       FROM customers
       WHERE restaurant_id = $1 AND email_normalized = $2
       LIMIT 1`,
      [restaurantId, emailNorm],
    );
    existing = res.rows[0];
  }

  if (existing) {
    const nextPhone = existing.phone_e164 ?? phoneE164;
    const nextEmail = existing.email_normalized ?? emailNorm;
    if (nextPhone !== existing.phone_e164 || nextEmail !== existing.email_normalized) {
      await client.query(
        `UPDATE customers
         SET phone_e164 = $3, email_normalized = $4, updated_at = now()
         WHERE id = $1 AND restaurant_id = $2`,
        [existing.id, restaurantId, nextPhone, nextEmail],
      );
    }
    return {
      id: existing.id,
      name: existing.name,
      phone: nextPhone,
      email: nextEmail,
    };
  }

  const ins = await client.query<{
    id: string;
    name: string;
    phone_e164: string | null;
    email_normalized: string | null;
  }>(
    `INSERT INTO customers (restaurant_id, name, phone_e164, email_normalized, notes_redacted)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, name, phone_e164, email_normalized`,
    [restaurantId, cleanName, phoneE164, emailNorm, input.notes?.trim() || null],
  );
  const c = ins.rows[0]!;
  return { id: c.id, name: c.name, phone: c.phone_e164, email: c.email_normalized };
}

async function lockAndCheckTablesFreeInTx(
  client: PoolClient,
  restaurantId: string,
  tableIds: readonly string[],
  startsAtUtc: Date,
  endsAtUtc: Date,
): Promise<void> {
  const sortedIds = Array.from(new Set(tableIds)).sort();
  // Verrouillage déterministe des tables (anti-deadlock)
  const locked = await client.query<{ id: string }>(
    `SELECT t.id
     FROM dining_tables t
     INNER JOIN zones z ON z.id = t.zone_id AND z.restaurant_id = t.restaurant_id
     WHERE t.restaurant_id = $1
       AND t.id = ANY($2::uuid[])
       AND t.is_active = true
       AND z.is_active = true
     ORDER BY t.id ASC
     FOR UPDATE OF t`,
    [restaurantId, sortedIds],
  );
  if (locked.rows.length !== sortedIds.length) {
    throw new ReservationEngineError(
      409,
      "OCCUPANCY_CONFLICT",
      "Une ou plusieurs tables sélectionnées ne sont plus actives.",
    );
  }

  // Vérifie qu'aucun bloc manuel d'occupation ne chevauche [startsAt, endsAt)
  const manualConflict = await client.query<{ id: string }>(
    `SELECT id
     FROM occupancy_blocks
     WHERE restaurant_id = $1
       AND table_id = ANY($2::uuid[])
       AND active = true
       AND period && tstzrange($3::timestamptz, $4::timestamptz, '[)')
     LIMIT 1`,
    [restaurantId, sortedIds, startsAtUtc.toISOString(), endsAtUtc.toISOString()],
  );
  if ((manualConflict.rowCount ?? 0) > 0) {
    throw new ReservationEngineError(
      409,
      "OCCUPANCY_CONFLICT",
      "Au moins une table est bloquée par une occupation manuelle sur ce créneau.",
    );
  }
}

export async function loadReservationSummaryInTx(
  client: PoolClient,
  restaurantId: string,
  reservationId: string,
): Promise<ReservationSummary | null> {
  const res = await client.query<{
    id: string;
    public_reference: string;
    restaurant_id: string;
    customer_id: string;
    customer_name: string;
    customer_phone: string | null;
    customer_email: string | null;
    party_size: number;
    service_id: string | null;
    service_name: string;
    service_start: Date;
    service_end: Date;
    duration_minutes: number;
    state: ReservationState;
    confirmation_mode: ConfirmationMode;
    expires_at: Date | null;
    source: ReservationSource;
    notes_redacted: string | null;
    canceled_at: Date | null;
    cancel_reason: string | null;
    version: number;
    created_at: Date;
  }>(
    `SELECT r.id, r.public_reference, r.restaurant_id,
            c.id AS customer_id, c.name AS customer_name, c.phone_e164 AS customer_phone,
            c.email_normalized AS customer_email,
            r.party_size, r.service_id, r.service_name, r.service_start, r.service_end,
            r.duration_minutes, r.state, r.confirmation_mode, r.expires_at, r.source,
            r.notes_redacted, r.canceled_at, r.cancel_reason, r.version, r.created_at
     FROM reservations r
     INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
     WHERE r.id = $1 AND r.restaurant_id = $2
     LIMIT 1`,
    [reservationId, restaurantId],
  );
  const row = res.rows[0];
  if (!row) return null;

  const allocs = await client.query<{ table_id: string; label: string }>(
    `SELECT a.table_id, t.label
     FROM reservation_table_allocations a
     INNER JOIN dining_tables t ON t.id = a.table_id AND t.restaurant_id = a.restaurant_id
     WHERE a.restaurant_id = $1 AND a.reservation_id = $2 AND a.active = true
     ORDER BY t.label ASC`,
    [restaurantId, reservationId],
  );

  return {
    id: row.id,
    publicReference: row.public_reference,
    restaurantId: row.restaurant_id,
    customer: {
      id: row.customer_id,
      name: row.customer_name,
      phone: row.customer_phone,
      email: row.customer_email,
    },
    partySize: Number(row.party_size),
    serviceId: row.service_id,
    serviceName: row.service_name,
    startsAt: new Date(row.service_start).toISOString(),
    endsAt: new Date(row.service_end).toISOString(),
    durationMinutes: Number(row.duration_minutes),
    state: row.state,
    confirmationMode: row.confirmation_mode,
    expiresAt: row.expires_at ? new Date(row.expires_at).toISOString() : null,
    source: row.source,
    notes: row.notes_redacted,
    canceledAt: row.canceled_at ? new Date(row.canceled_at).toISOString() : null,
    cancelReason: row.cancel_reason,
    version: Number(row.version),
    tableIds: allocs.rows.map((a) => a.table_id),
    tableLabels: allocs.rows.map((a) => a.label),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export interface CreateReservationResult {
  idempotentReplay: boolean;
  httpStatus: number;
  data: {
    reservation: ReservationSummary;
    /** Jeton privé remis UNIQUEMENT à la création initiale (jamais stocké en clair en base). */
    privateToken?: string;
    privateLink?: string;
  };
}

/**
 * Création transactionnelle atomique d'une réservation (publique ou staff) :
 *   1. Verrou canonique `restaurants FOR UPDATE`
 *   2. Contrôle idempotence (rejeu sûr ou 409 si payload différent)
 *   3. Nettoyage inline des `pending` expirés (`RES-008`)
 *   4. Contrôle atomique du quota Starter (`QUOTA-001`)
 *   5. Revalidation complète des horaires/exceptions/minuit/tables/combinaisons (`RES-001..003`)
 *   6. Allocation atomique sous contrainte PostgreSQL GiST `EXCLUDE` (0 allocation partielle)
 *   7. Écriture atomique `reservations` + `allocations` + `quota_ledger` + `events` + `access_token` (SHA-256)
 */
export async function createReservationInTransaction(
  client: PoolClient,
  params: {
    restaurantId: string;
    actorUserId: string | null;
    actorKind: "staff" | "guest";
    actorScope: string;
    idempotencyKey: string;
    requestHash: string;
    startsAtUtc: Date;
    partySize: number;
    source: ReservationSource;
    customer: {
      name: string;
      phone?: string | undefined;
      email?: string | undefined;
      notes?: string | undefined;
    };
    preferredZoneId?: string | undefined;
    preferredTableId?: string | undefined; // Autorisé uniquement pour source='staff'
    nowUtc?: Date;
  },
): Promise<CreateReservationResult> {
  const nowUtc = params.nowUtc ?? new Date();
  const restaurant = await lockRestaurant(client, params.restaurantId);
  if (!restaurant) {
    throw new ReservationEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  // 1. Contrôle idempotence avant toute mutation
  const existingIdem = await client.query<{
    request_hash: string;
    response_status: number;
    response_body: { reservation: ReservationSummary };
  }>(
    `SELECT request_hash, response_status, response_body
     FROM idempotency_keys
     WHERE restaurant_id = $1
       AND actor_scope = $2
       AND operation = 'reservation:create'
       AND idempotency_key = $3
     LIMIT 1`,
    [params.restaurantId, params.actorScope, params.idempotencyKey],
  );
  if (existingIdem.rows[0]) {
    if (existingIdem.rows[0].request_hash !== params.requestHash) {
      throw new ReservationEngineError(
        409,
        "CONFLICT",
        "Clé d'idempotence déjà utilisée avec un payload différent.",
      );
    }
    return {
      idempotentReplay: true,
      httpStatus: existingIdem.rows[0].response_status,
      data: existingIdem.rows[0].response_body,
    };
  }

  // 2. Nettoyage inline des réservations pending échues avant contrôle quota & capacité (RES-008)
  await cleanupExpiredPendingReservationsInTx(client, params.restaurantId, nowUtc);

  // 2b. Synchronisation inline de l'abonnement à l'horloge serveur (L07 : trial, active, grace, restricted, DEC-052)
  const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, params.restaurantId, {
    nowUtc,
    lockRestaurant: false,
  });
  const effectivePlanCode: PlanCode = syncedSub?.effectivePlanCode ?? restaurant.current_plan_code;

  if (syncedSub && !syncedSub.access.canCreateNewReservations) {
    throw new ReservationEngineError(
      422,
      "BUSINESS_RULE",
      "L'abonnement est en mode restreint : les nouvelles réservations sont temporairement bloquées, mais les réservations existantes restent entièrement gérables (DEC-006, DEC-017).",
    );
  }

  if (params.source === "widget" && !isWidgetEnabledForPlan(effectivePlanCode)) {
    throw new ReservationEngineError(
      403,
      "FORBIDDEN",
      "Le widget intégrable est réservé aux formules Pro et Premium (DEC-009).",
    );
  }

  // 3. Contrôle atomique du quota Starter (DEC-001, DEC-011, DEC-019, QUOTA-001, QUOTA-004)
  const cycleKey = syncedSub
    ? syncedSub.access.quotaCycleKey
    : computeMonthlyCycleKey(nowUtc, Number(restaurant.quota_cycle_anchor_day));
  const isGraceProvisional = syncedSub?.access.quotaMode === "grace_provisional_next_cycle";
  const subscriptionCycleId = syncedSub?.subscription?.currentCycle?.id ?? null;

  const ledgerRes = await client.query<{ total_units: number }>(
    `SELECT COALESCE(SUM(units), 0)::int AS total_units
     FROM quota_ledger
     WHERE restaurant_id = $1 AND cycle_key = $2`,
    [params.restaurantId, cycleKey],
  );
  const quotaEval = evaluateStarterQuota(
    effectivePlanCode,
    ledgerRes.rows[0]?.total_units ?? 0,
  );
  if (!quotaEval.canCreateReservation) {
    throw new ReservationEngineError(
      422,
      "STARTER_QUOTA_EXCEEDED",
      `Quota mensuel Starter atteint (${quotaEval.usedUnits}/${quotaEval.maxPerCycle} réservations sur le cycle ${cycleKey}).`,
    );
  }

  // 4. Chargement frais dans la transaction verrouillée et validation service/minuit/horaires
  const localDate = utcToLocalDateString(params.startsAtUtc, restaurant.timezone);
  const snapshot = await loadRestaurantAvailabilitySnapshot(client, params.restaurantId, localDate);
  if (!snapshot) {
    throw new ReservationEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const matchedWindow = resolveMatchingServiceWindow({
    startsAtUtc: params.startsAtUtc,
    timeZone: restaurant.timezone,
    nowUtc,
    schedules: snapshot.schedules,
    exceptions: snapshot.exceptions,
  });

  const serviceStart = params.startsAtUtc;
  const serviceEnd = new Date(
    serviceStart.getTime() + matchedWindow.durationMinutes * 60 * 1000,
  );

  // 5. Attribution automatique (ou table demandée côté staff uniquement)
  let chosenAllocation: TableAllocationCandidate | null = null;
  if (params.preferredTableId && params.actorKind === "staff") {
    const targetTable = snapshot.tables.find((t) => t.id === params.preferredTableId);
    if (!targetTable || !targetTable.isActive || !targetTable.zoneIsActive) {
      throw new ReservationEngineError(422, "BUSINESS_RULE", "Table demandée inactive ou introuvable.");
    }
    if (params.partySize < targetTable.minCapacity || params.partySize > targetTable.maxCapacity) {
      throw new ReservationEngineError(
        422,
        "BUSINESS_RULE",
        `La table ${targetTable.label} accepte entre ${targetTable.minCapacity} et ${targetTable.maxCapacity} couverts.`,
      );
    }
    const evalSingle = evaluateTableAllocations({
      partySize: params.partySize,
      slotStartUtc: serviceStart,
      slotEndUtc: serviceEnd,
      tables: [targetTable],
      combinations: [],
      activeBlocks: snapshot.activeBlocks,
    });
    chosenAllocation = evalSingle.best;
  } else {
    const evalAll = evaluateTableAllocations({
      partySize: params.partySize,
      slotStartUtc: serviceStart,
      slotEndUtc: serviceEnd,
      tables: snapshot.tables,
      combinations: snapshot.combinations,
      activeBlocks: snapshot.activeBlocks,
      preferredZoneId: params.preferredZoneId,
    });
    chosenAllocation = evalAll.best;
  }

  if (!chosenAllocation) {
    throw new ReservationEngineError(
      409,
      "OCCUPANCY_CONFLICT",
      "Aucune table ou combinaison autorisée disponible pour ce nombre de couverts sur cet intervalle.",
    );
  }

  // 6. Verrouillage déterministe des tables cibles + garde anti-chevauchement blocs manuels
  await lockAndCheckTablesFreeInTx(
    client,
    params.restaurantId,
    chosenAllocation.tableIds,
    serviceStart,
    serviceEnd,
  );

  // 7. Résolution/création prudente du client
  const customer = await resolveOrCreateCustomerInTx(client, params.restaurantId, params.customer);

  // 8. Création de la réservation selon mode auto / manual (DEC-012, DEC-002, DEC-030)
  const initialState: ReservationState =
    restaurant.confirmation_mode === "manual" ? "pending" : "confirmed";
  const pendingExpiresAt =
    initialState === "pending"
      ? computePendingExpiresAt(nowUtc, restaurant.pending_ttl_minutes, serviceStart)
      : null;

  const publicReference = generatePublicReference();
  const insertRes = await client.query<{ id: string }>(
    `INSERT INTO reservations (
       restaurant_id, public_reference, customer_id, party_size,
       service_id, service_name, service_start, service_end, duration_minutes,
       state, confirmation_mode, expires_at, source, notes_redacted, version
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7::timestamptz, $8::timestamptz, $9, $10, $11, $12::timestamptz, $13, $14, 1)
     RETURNING id`,
    [
      params.restaurantId,
      publicReference,
      customer.id,
      params.partySize,
      matchedWindow.serviceId,
      matchedWindow.serviceName,
      serviceStart.toISOString(),
      serviceEnd.toISOString(),
      matchedWindow.durationMinutes,
      initialState,
      restaurant.confirmation_mode,
      pendingExpiresAt ? pendingExpiresAt.toISOString() : null,
      params.source,
      params.customer.notes?.trim() || null,
    ],
  );
  const reservationId = insertRes.rows[0]!.id;

  // 9. Insertion atomique des allocations de tables sous contrainte GiST EXCLUDE (0 allocation partielle)
  try {
    for (const tableId of chosenAllocation.tableIds) {
      await client.query(
        `INSERT INTO reservation_table_allocations (
           restaurant_id, reservation_id, table_id, occupancy_period, active
         )
         VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), true)`,
        [
          params.restaurantId,
          reservationId,
          tableId,
          serviceStart.toISOString(),
          serviceEnd.toISOString(),
        ],
      );
    }
  } catch (err) {
    if ((err as { code?: string })?.code === "23P01") {
      throw new ReservationEngineError(
        409,
        "OCCUPANCY_CONFLICT",
        "Conflit d'occupation détecté en base sur au moins une table.",
      );
    }
    throw err;
  }

  // 10. Comptabilisation ledger quota Starter (DEC-001, DEC-005, DEC-011, DEC-019, QUOTA-004)
  if (effectivePlanCode === "starter") {
    const entryKind = isGraceProvisional
      ? "grace_provisional"
      : initialState === "pending"
        ? "reserve"
        : "consume";
    await client.query(
      `INSERT INTO quota_ledger (
         restaurant_id, reservation_id, cycle_key, subscription_cycle_id, entry_kind, units, idempotency_key
       )
       VALUES ($1, $2, $3, $4, $5, 1, $6)`,
      [
        params.restaurantId,
        reservationId,
        cycleKey,
        subscriptionCycleId,
        entryKind,
        `create:${reservationId}`,
      ],
    );
  }

  // 11. Journalisation événementielle append-only
  await client.query(
    `INSERT INTO reservation_events (
       restaurant_id, reservation_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, $4, NULL, $5, $6, $7::jsonb)`,
    [
      params.restaurantId,
      reservationId,
      params.actorUserId,
      params.actorKind,
      initialState,
      initialState === "pending" ? "reservation_created_pending" : "reservation_created_confirmed",
      JSON.stringify({
        source: params.source,
        allocationKind: chosenAllocation.kind,
        tableCount: chosenAllocation.tableIds.length,
      }),
    ],
  );

  // 12. Génération du jeton privé cryptographique (hash SHA-256 uniquement en base — DEC-069)
  const { rawToken, tokenHash } = generateOpaqueToken();
  const tokenExpiresAt = computePrivateTokenExpiresAt(serviceStart);
  await client.query(
    `INSERT INTO reservation_access_tokens (
       restaurant_id, reservation_id, token_hash, generation, expires_at
     )
     VALUES ($1, $2, $3, 1, $4::timestamptz)`,
    [params.restaurantId, reservationId, tokenHash, tokenExpiresAt.toISOString()],
  );

  const summary = (await loadReservationSummaryInTx(client, params.restaurantId, reservationId))!;

  // Enqueue outbox transactionnel non-bloquant + rappel unique (DEC-033, DEC-079, DEC-087, NOTIF-007)
  await enqueueReservationLifecycleNonBlockingInTx(client, {
    restaurantId: params.restaurantId,
    restaurantName: restaurant.name,
    timezone: restaurant.timezone,
    reservationId,
    publicReference,
    reservationState: initialState,
    source: params.source,
    serviceStartUtc: serviceStart,
    partySize: params.partySize,
    expiresAtUtc: pendingExpiresAt,
    customerEmail: customer.email,
    eventType: initialState === "pending" ? "reservation_pending" : "reservation_confirmed",
    nowUtc,
  });

  // Stockage idempotence SANS le jeton brut (jamais de secret en clair en base)
  await client.query(
    `INSERT INTO idempotency_keys (
       restaurant_id, actor_scope, operation, idempotency_key, request_hash, response_status, response_body
     )
     VALUES ($1, $2, 'reservation:create', $3, $4, 201, $5::jsonb)
     ON CONFLICT (restaurant_id, actor_scope, operation, idempotency_key) DO NOTHING`,
    [
      params.restaurantId,
      params.actorScope,
      params.idempotencyKey,
      params.requestHash,
      JSON.stringify({ reservation: summary }),
    ],
  );

  return {
    idempotentReplay: false,
    httpStatus: 201,
    data: {
      reservation: summary,
      privateToken: rawToken,
      privateLink: `/reservations/${publicReference}#token=${rawToken}`,
    },
  };
}

/**
 * Exécute une transition contrôlée de la machine à états (confirm, reject, cancel,
 * check_in, seat, complete, no_show) avec verrouillage optimiste `expectedVersion`.
 */
export async function transitionReservationInTransaction(
  client: PoolClient,
  params: {
    restaurantId: string;
    reservationId: string;
    targetState: ReservationState;
    actorUserId: string | null;
    actorKind: "staff" | "guest";
    expectedVersion?: number | undefined;
    reason?: string | undefined;
    seatTableId?: string | undefined;
    nowUtc?: Date;
  },
): Promise<ReservationSummary> {
  const nowUtc = params.nowUtc ?? new Date();
  const restaurant = await lockRestaurant(client, params.restaurantId);
  if (!restaurant) {
    throw new ReservationEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  // Nettoyage inline avant toute transition (garantit RES-007 à l'instant exact expires_at)
  await cleanupExpiredPendingReservationsInTx(client, params.restaurantId, nowUtc);

  const resRow = await client.query<{
    id: string;
    state: ReservationState;
    version: number;
    service_start: Date;
    service_end: Date;
    expires_at: Date | null;
    party_size: number;
  }>(
    `SELECT id, state, version, service_start, service_end, expires_at, party_size
     FROM reservations
     WHERE id = $1 AND restaurant_id = $2
     FOR UPDATE`,
    [params.reservationId, params.restaurantId],
  );
  const current = resRow.rows[0];
  if (!current) {
    throw new ReservationEngineError(404, "NOT_FOUND", "Réservation introuvable.");
  }

  // Si confirmation demandée sur une pending déjà expirée -> refus strict (RES-007)
  if (
    params.targetState === "confirmed" &&
    current.state === "expired"
  ) {
    throw new ReservationEngineError(
      422,
      "BUSINESS_RULE",
      "Cette demande pending a expiré et ne peut plus être confirmée (RES-007).",
    );
  }

  if (
    params.expectedVersion !== undefined &&
    Number(current.version) !== params.expectedVersion
  ) {
    throw new ReservationEngineError(
      409,
      "CONFLICT",
      `Conflit de version optimiste (attendue ${params.expectedVersion}, actuelle ${current.version}).`,
    );
  }

  if (
    current.state === "pending" &&
    current.expires_at &&
    isPendingExpired(nowUtc, new Date(current.expires_at))
  ) {
    throw new ReservationEngineError(
      422,
      "BUSINESS_RULE",
      "Le délai pending est expiré (RES-007).",
    );
  }

  if (!isReservationTransitionAllowed(current.state, params.targetState)) {
    throw new ReservationEngineError(
      422,
      "BUSINESS_RULE",
      `Transition interdite de « ${current.state} » vers « ${params.targetState} » (05_Machines_a_etats.md §1).`,
    );
  }

  // Annulation autonome client : contrôle strict du seuil 0/2/6/24h inclusif (RES-004, RES-005)
  if (params.actorKind === "guest" && params.targetState === "canceled") {
    const allowed = canSelfCancelReservation(
      nowUtc,
      new Date(current.service_start),
      restaurant.self_cancel_cutoff_hours,
    );
    if (!allowed) {
      throw new ReservationEngineError(
        422,
        "BUSINESS_RULE",
        `Délai d'annulation autonome dépassé (seuil ${restaurant.self_cancel_cutoff_hours}h avant le début — DEC-008, RES-005).`,
      );
    }
  }

  // Optionnel sur `seat` : réaffectation de table validée atomiquement si tableId spécifiée
  if (params.targetState === "seated" && params.seatTableId) {
    await swapReservationTablesInTx(client, {
      restaurantId: params.restaurantId,
      reservationId: current.id,
      timeZone: restaurant.timezone,
      partySize: Number(current.party_size),
      serviceStart: new Date(current.service_start),
      serviceEnd: new Date(current.service_end),
      targetTableId: params.seatTableId,
    });
  }

  const isCancel = params.targetState === "canceled";
  await client.query(
    `UPDATE reservations
     SET state = $3,
         version = version + 1,
         canceled_at = CASE WHEN $4::boolean THEN now() ELSE canceled_at END,
         cancel_reason = COALESCE($5, cancel_reason),
         updated_at = now()
     WHERE id = $1 AND restaurant_id = $2`,
    [
      current.id,
      params.restaurantId,
      params.targetState,
      isCancel,
      params.reason?.trim() || null,
    ],
  );

  // Libère les allocations actives si l'état cible ne conserve plus d'occupation
  if (!ACTIVE_OCCUPANCY_RESERVATION_STATES.has(params.targetState)) {
    await client.query(
      `UPDATE reservation_table_allocations
       SET active = false, updated_at = now()
       WHERE restaurant_id = $1 AND reservation_id = $2 AND active = true`,
      [params.restaurantId, current.id],
    );
  }

  // Ledger Starter (DEC-001, DEC-005, QUOTA-002, QUOTA-003, QUOTA-004)
  if (current.state === "pending" && params.targetState === "confirmed") {
    const reserveRow = await client.query<{ cycle_key: string; subscription_cycle_id: string | null }>(
      `SELECT cycle_key, subscription_cycle_id FROM quota_ledger
       WHERE restaurant_id = $1 AND reservation_id = $2 AND entry_kind IN ('reserve', 'grace_provisional')
       LIMIT 1`,
      [params.restaurantId, current.id],
    );
    if (reserveRow.rows[0]) {
      // Conversion provisoire -> consommé avec units=0 (zéro double comptage)
      await client.query(
        `INSERT INTO quota_ledger (
           restaurant_id, reservation_id, cycle_key, subscription_cycle_id, entry_kind, units, idempotency_key
         )
         VALUES ($1, $2, $3, $4, 'consume', 0, $5)
         ON CONFLICT (restaurant_id, idempotency_key) DO NOTHING`,
        [
          params.restaurantId,
          current.id,
          reserveRow.rows[0].cycle_key,
          reserveRow.rows[0].subscription_cycle_id,
          `confirm:${current.id}`,
        ],
      );
    }
  } else if (current.state === "pending" && params.targetState === "rejected") {
    // Refus pending : libère la réserve provisoire Starter (QUOTA-002, QUOTA-004)
    const reserveRow = await client.query<{ cycle_key: string; subscription_cycle_id: string | null }>(
      `SELECT cycle_key, subscription_cycle_id FROM quota_ledger
       WHERE restaurant_id = $1 AND reservation_id = $2 AND entry_kind IN ('reserve', 'grace_provisional')
       LIMIT 1`,
      [params.restaurantId, current.id],
    );
    if (reserveRow.rows[0]) {
      await client.query(
        `INSERT INTO quota_ledger (
           restaurant_id, reservation_id, cycle_key, subscription_cycle_id, entry_kind, units, idempotency_key
         )
         VALUES ($1, $2, $3, $4, 'release', -1, $5)
         ON CONFLICT (restaurant_id, idempotency_key) DO NOTHING`,
        [
          params.restaurantId,
          current.id,
          reserveRow.rows[0].cycle_key,
          reserveRow.rows[0].subscription_cycle_id,
          `release:rejected:${current.id}`,
        ],
      );
    }
  }
  // Note explicite DEC-001 / QUOTA-003 : sur `canceled`, aucune ligne `release` n'est créée -> l'unité Starter reste consommée.

  await client.query(
    `INSERT INTO reservation_events (
       restaurant_id, reservation_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8::jsonb)`,
    [
      params.restaurantId,
      current.id,
      params.actorUserId,
      params.actorKind,
      current.state,
      params.targetState,
      `reservation_${params.targetState}`,
      JSON.stringify({ hasReason: Boolean(params.reason?.trim()) }),
    ],
  );

  const updatedSummary = (await loadReservationSummaryInTx(client, params.restaurantId, current.id))!;

  // Enqueue outbox transactionnel non-bloquant (annulation/refus stoppe tout rappel — NOTIF-006, NOTIF-007)
  const mappedEventType =
    params.targetState === "confirmed"
      ? "reservation_confirmed"
      : params.targetState === "rejected"
        ? "reservation_rejected"
        : params.targetState === "canceled"
          ? "reservation_canceled"
          : params.targetState === "expired"
            ? "reservation_expired"
            : null;
  if (mappedEventType) {
    await enqueueReservationLifecycleNonBlockingInTx(client, {
      restaurantId: params.restaurantId,
      restaurantName: restaurant.name,
      timezone: restaurant.timezone,
      reservationId: updatedSummary.id,
      publicReference: updatedSummary.publicReference,
      reservationState: updatedSummary.state,
      source: updatedSummary.source,
      serviceStartUtc: new Date(updatedSummary.startsAt),
      partySize: updatedSummary.partySize,
      expiresAtUtc: updatedSummary.expiresAt ? new Date(updatedSummary.expiresAt) : null,
      customerEmail: updatedSummary.customer.email,
      eventType: mappedEventType,
      versionDiscriminator: `v${updatedSummary.version}`,
      nowUtc,
    });
  }

  return updatedSummary;
}

/**
 * Échange atomique des allocations de tables d'une réservation sous SAVEPOINT PostgreSQL (RES-009) :
 * l'ancien hold n'est libéré définitivement qu'après succès de la nouvelle allocation ;
 * en cas d'échec ou de collision GiST, `ROLLBACK TO SAVEPOINT` restaure intégralement l'ancien hold.
 */
async function swapReservationTablesInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    reservationId: string;
    timeZone: string;
    partySize: number;
    serviceStart: Date;
    serviceEnd: Date;
    destinationZoneId?: string | undefined;
    targetTableId?: string | undefined;
  },
): Promise<string[]> {
  const localDate = utcToLocalDateString(params.serviceStart, params.timeZone);
  const snapshot = await loadRestaurantAvailabilitySnapshot(client, params.restaurantId, localDate);
  if (!snapshot) {
    throw new ReservationEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  // Exclut uniquement les propres allocations actives de CETTE réservation pour calculer la dispo
  const ownAllocs = await client.query<{ table_id: string; starts_at: Date; ends_at: Date }>(
    `SELECT table_id, lower(occupancy_period) AS starts_at, upper(occupancy_period) AS ends_at
     FROM reservation_table_allocations
     WHERE restaurant_id = $1 AND reservation_id = $2 AND active = true`,
    [params.restaurantId, params.reservationId],
  );
  const otherBlocks = snapshot.activeBlocks.filter(
    (b) =>
      !ownAllocs.rows.some(
        (o) =>
          o.table_id === b.tableId &&
          new Date(o.starts_at).getTime() === b.startsAtUtc.getTime() &&
          new Date(o.ends_at).getTime() === b.endsAtUtc.getTime(),
      ),
  );

  let chosen: TableAllocationCandidate | null = null;
  if (params.targetTableId) {
    const targetTable = snapshot.tables.find((t) => t.id === params.targetTableId);
    if (!targetTable || !targetTable.isActive || !targetTable.zoneIsActive) {
      throw new ReservationEngineError(422, "BUSINESS_RULE", "Table cible inactive ou introuvable.");
    }
    if (params.destinationZoneId && targetTable.zoneId !== params.destinationZoneId) {
      throw new ReservationEngineError(
        422,
        "BUSINESS_RULE",
        "La table cible n'appartient pas à la zone demandée.",
      );
    }
    if (params.partySize < targetTable.minCapacity || params.partySize > targetTable.maxCapacity) {
      throw new ReservationEngineError(
        422,
        "BUSINESS_RULE",
        `Capacité insuffisante sur ${targetTable.label} (${targetTable.minCapacity}-${targetTable.maxCapacity} places).`,
      );
    }
    chosen = evaluateTableAllocations({
      partySize: params.partySize,
      slotStartUtc: params.serviceStart,
      slotEndUtc: params.serviceEnd,
      tables: [targetTable],
      combinations: [],
      activeBlocks: otherBlocks,
    }).best;
  } else {
    chosen = evaluateTableAllocations({
      partySize: params.partySize,
      slotStartUtc: params.serviceStart,
      slotEndUtc: params.serviceEnd,
      tables: snapshot.tables,
      combinations: snapshot.combinations,
      activeBlocks: otherBlocks,
      preferredZoneId: params.destinationZoneId,
    }).best;
  }

  if (!chosen) {
    throw new ReservationEngineError(
      409,
      "OCCUPANCY_CONFLICT",
      "Aucune table/combinaison libre pour la réaffectation demandée.",
    );
  }

  await lockAndCheckTablesFreeInTx(
    client,
    params.restaurantId,
    chosen.tableIds,
    params.serviceStart,
    params.serviceEnd,
  );

  // SAVEPOINT : préserve l'ancien hold si la nouvelle insertion GiST échoue (RES-009)
  await client.query("SAVEPOINT sp_swap_alloc");
  try {
    await client.query(
      `UPDATE reservation_table_allocations
       SET active = false, updated_at = now()
       WHERE restaurant_id = $1 AND reservation_id = $2 AND active = true`,
      [params.restaurantId, params.reservationId],
    );

    for (const tid of chosen.tableIds) {
      await client.query(
        `INSERT INTO reservation_table_allocations (
           restaurant_id, reservation_id, table_id, occupancy_period, active
         )
         VALUES ($1, $2, $3, tstzrange($4::timestamptz, $5::timestamptz, '[)'), true)`,
        [
          params.restaurantId,
          params.reservationId,
          tid,
          params.serviceStart.toISOString(),
          params.serviceEnd.toISOString(),
        ],
      );
    }
    await client.query("RELEASE SAVEPOINT sp_swap_alloc");
  } catch (err) {
    await client.query("ROLLBACK TO SAVEPOINT sp_swap_alloc");
    if ((err as { code?: string })?.code === "23P01") {
      throw new ReservationEngineError(
        409,
        "OCCUPANCY_CONFLICT",
        "Conflit d'occupation détecté lors de la réaffectation ; l'allocation précédente a été préservée.",
      );
    }
    throw err;
  }

  return chosen.tableIds;
}

/**
 * Modification (`PATCH`) ou réaffectation (`POST /reassign`) d'une réservation avec `expectedVersion`
 * et préservation de l'ancien hold en cas d'échec (RES-009).
 */
export async function updateOrReassignReservationInTransaction(
  client: PoolClient,
  params: {
    restaurantId: string;
    reservationId: string;
    actorUserId: string;
    expectedVersion: number;
    startsAtUtc?: Date | undefined;
    partySize?: number | undefined;
    destinationZoneId?: string | undefined;
    targetTableId?: string | undefined;
    notes?: string | null | undefined;
    eventType: "reservation_updated" | "reservation_reassigned";
    nowUtc?: Date;
  },
): Promise<ReservationSummary> {
  const nowUtc = params.nowUtc ?? new Date();
  const restaurant = await lockRestaurant(client, params.restaurantId);
  if (!restaurant) {
    throw new ReservationEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  await cleanupExpiredPendingReservationsInTx(client, params.restaurantId, nowUtc);

  const resRow = await client.query<{
    id: string;
    state: ReservationState;
    version: number;
    party_size: number;
    service_id: string | null;
    service_name: string;
    service_start: Date;
    service_end: Date;
    duration_minutes: number;
    notes_redacted: string | null;
  }>(
    `SELECT id, state, version, party_size, service_id, service_name,
            service_start, service_end, duration_minutes, notes_redacted
     FROM reservations
     WHERE id = $1 AND restaurant_id = $2
     FOR UPDATE`,
    [params.reservationId, params.restaurantId],
  );
  const current = resRow.rows[0];
  if (!current) {
    throw new ReservationEngineError(404, "NOT_FOUND", "Réservation introuvable.");
  }
  if (Number(current.version) !== params.expectedVersion) {
    throw new ReservationEngineError(
      409,
      "CONFLICT",
      `Conflit de version optimiste (attendue ${params.expectedVersion}, actuelle ${current.version}).`,
    );
  }
  if (!ACTIVE_OCCUPANCY_RESERVATION_STATES.has(current.state)) {
    throw new ReservationEngineError(
      422,
      "BUSINESS_RULE",
      `Impossible de modifier une réservation en état « ${current.state} ».`,
    );
  }

  let nextStart = new Date(current.service_start);
  let nextEnd = new Date(current.service_end);
  let nextDuration = Number(current.duration_minutes);
  let nextServiceId = current.service_id;
  let nextServiceName = current.service_name;

  if (params.startsAtUtc && params.startsAtUtc.getTime() !== nextStart.getTime()) {
    const localDate = utcToLocalDateString(params.startsAtUtc, restaurant.timezone);
    const snapshot = await loadRestaurantAvailabilitySnapshot(client, params.restaurantId, localDate);
    if (!snapshot) {
      throw new ReservationEngineError(404, "NOT_FOUND", "Établissement introuvable.");
    }
    const win = resolveMatchingServiceWindow({
      startsAtUtc: params.startsAtUtc,
      timeZone: restaurant.timezone,
      nowUtc,
      schedules: snapshot.schedules,
      exceptions: snapshot.exceptions,
    });
    nextStart = params.startsAtUtc;
    nextDuration = win.durationMinutes;
    nextEnd = new Date(nextStart.getTime() + nextDuration * 60 * 1000);
    nextServiceId = win.serviceId;
    nextServiceName = win.serviceName;
  }

  const nextPartySize = params.partySize ?? Number(current.party_size);
  const needsRealloc =
    nextStart.getTime() !== new Date(current.service_start).getTime() ||
    nextPartySize !== Number(current.party_size) ||
    Boolean(params.destinationZoneId) ||
    Boolean(params.targetTableId);

  if (needsRealloc) {
    await swapReservationTablesInTx(client, {
      restaurantId: params.restaurantId,
      reservationId: current.id,
      timeZone: restaurant.timezone,
      partySize: nextPartySize,
      serviceStart: nextStart,
      serviceEnd: nextEnd,
      destinationZoneId: params.destinationZoneId,
      targetTableId: params.targetTableId,
    });
  }

  const nextNotes = params.notes !== undefined ? params.notes : current.notes_redacted;

  await client.query(
    `UPDATE reservations
     SET party_size = $3,
         service_id = $4,
         service_name = $5,
         service_start = $6::timestamptz,
         service_end = $7::timestamptz,
         duration_minutes = $8,
         notes_redacted = $9,
         version = version + 1,
         updated_at = now()
     WHERE id = $1 AND restaurant_id = $2`,
    [
      current.id,
      params.restaurantId,
      nextPartySize,
      nextServiceId,
      nextServiceName,
      nextStart.toISOString(),
      nextEnd.toISOString(),
      nextDuration,
      nextNotes,
    ],
  );

  // Aligne l'expiration du lien privé actif si l'heure de début a changé (DEC-069)
  if (nextStart.getTime() !== new Date(current.service_start).getTime()) {
    await client.query(
      `UPDATE reservation_access_tokens
       SET expires_at = $3::timestamptz
       WHERE restaurant_id = $1 AND reservation_id = $2 AND revoked_at IS NULL`,
      [params.restaurantId, current.id, computePrivateTokenExpiresAt(nextStart).toISOString()],
    );
  }

  await client.query(
    `INSERT INTO reservation_events (
       restaurant_id, reservation_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, 'staff', $4, $4, $5, $6::jsonb)`,
    [
      params.restaurantId,
      current.id,
      params.actorUserId,
      current.state,
      params.eventType,
      JSON.stringify({ partySize: nextPartySize, reallocated: needsRealloc }),
    ],
  );

  const updatedSummary = (await loadReservationSummaryInTx(client, params.restaurantId, current.id))!;

  // Enqueue outbox transactionnel non-bloquant lors d'une modification (DEC-079, NOTIF-007)
  await enqueueReservationLifecycleNonBlockingInTx(client, {
    restaurantId: params.restaurantId,
    restaurantName: restaurant.name,
    timezone: restaurant.timezone,
    reservationId: updatedSummary.id,
    publicReference: updatedSummary.publicReference,
    reservationState: updatedSummary.state,
    source: updatedSummary.source,
    serviceStartUtc: new Date(updatedSummary.startsAt),
    partySize: updatedSummary.partySize,
    expiresAtUtc: updatedSummary.expiresAt ? new Date(updatedSummary.expiresAt) : null,
    customerEmail: updatedSummary.customer.email,
    eventType: "reservation_modified",
    versionDiscriminator: `v${updatedSummary.version}`,
    nowUtc,
  });

  return updatedSummary;
}

/**
 * Réémission atomique du lien privé après double vérification staff (DEC-038, DEC-042, DEC-044, DEC-068,
 * SEC-007, SEC-008, SEC-009) :
 * - Exige canal d'origine accessible ET vérifié ET preuve complémentaire non publique vérifiée
 * - Révoque atomiquement la génération `g` et émet la génération `g+1` (jamais 2 jetons actifs)
 */
export async function reissuePrivateLinkInTransaction(
  client: PoolClient,
  params: {
    restaurantId: string;
    reservationId: string;
    actorUserId: string;
    expectedVersion: number;
    idempotencyKey: string;
    requestHash: string;
    channel: "phone" | "email";
    originalChannelAccessible: boolean;
    channelVerified: boolean;
    secondaryProofVerified: boolean;
    secondaryProofSummary: string;
  },
): Promise<{
  idempotentReplay: boolean;
  data: {
    reservationId: string;
    publicReference: string;
    generation: number;
    expiresAt: string;
    version: number;
    privateToken?: string;
    privateLink?: string;
  };
}> {
  const restaurant = await lockRestaurant(client, params.restaurantId);
  if (!restaurant) {
    throw new ReservationEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const existingIdem = await client.query<{
    request_hash: string;
    response_body: {
      reservationId: string;
      publicReference: string;
      generation: number;
      expiresAt: string;
      version: number;
    };
  }>(
    `SELECT request_hash, response_body
     FROM idempotency_keys
     WHERE restaurant_id = $1
       AND actor_scope = $2
       AND operation = 'reservation:reissue-link'
       AND idempotency_key = $3
     LIMIT 1`,
    [params.restaurantId, params.actorUserId, params.idempotencyKey],
  );
  if (existingIdem.rows[0]) {
    if (existingIdem.rows[0].request_hash !== params.requestHash) {
      throw new ReservationEngineError(
        409,
        "CONFLICT",
        "Clé d'idempotence déjà utilisée avec un payload différent.",
      );
    }
    return { idempotentReplay: true, data: existingIdem.rows[0].response_body };
  }

  const resRow = await client.query<{
    id: string;
    public_reference: string;
    service_start: Date;
    version: number;
    phone_e164: string | null;
    email_normalized: string | null;
  }>(
    `SELECT r.id, r.public_reference, r.service_start, r.version,
            c.phone_e164, c.email_normalized
     FROM reservations r
     INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
     WHERE r.id = $1 AND r.restaurant_id = $2
     FOR UPDATE OF r`,
    [params.reservationId, params.restaurantId],
  );
  const target = resRow.rows[0];
  if (!target) {
    throw new ReservationEngineError(404, "NOT_FOUND", "Réservation introuvable.");
  }
  if (Number(target.version) !== params.expectedVersion) {
    throw new ReservationEngineError(
      409,
      "CONFLICT",
      `Conflit de version concurrente lors de la réémission (attendue ${params.expectedVersion}, actuelle ${target.version}).`,
    );
  }

  const registeredChannelValue =
    params.channel === "phone" ? target.phone_e164 : target.email_normalized;
  const contactDigest = hashToken(registeredChannelValue ?? `missing:${params.channel}`);

  // DEC-044 & DEC-068 : canal enregistré existant & accessible + contrôle canal + preuve secondaire obligatoires
  if (
    !registeredChannelValue ||
    !params.originalChannelAccessible ||
    !params.channelVerified ||
    !params.secondaryProofVerified
  ) {
    await client.query(
      `INSERT INTO recovery_requests (
         restaurant_id, reservation_id, initiator, contact_channel, contact_digest,
         authorized_staff_id, outcome, metadata_redacted
       )
       VALUES ($1, $2, 'staff', $3, $4, $5, 'denied', $6::jsonb)`,
      [
        params.restaurantId,
        target.id,
        params.channel,
        contactDigest,
        params.actorUserId,
        JSON.stringify({
          hasRegisteredChannel: Boolean(registeredChannelValue),
          originalChannelAccessible: params.originalChannelAccessible,
          channelVerified: params.channelVerified,
          secondaryProofVerified: params.secondaryProofVerified,
        }),
      ],
    );
    throw new ReservationEngineError(
      403,
      "FORBIDDEN",
      "Réémission refusée : le canal enregistré doit être accessible et doublement vérifié avec une preuve non publique (DEC-044, DEC-068, SEC-007).",
    );
  }

  // Révocation atomique de l'ancien jeton puis création génération g+1 (SEC-008, SEC-009)
  await client.query(
    `UPDATE reservation_access_tokens
     SET revoked_at = now()
     WHERE restaurant_id = $1 AND reservation_id = $2 AND revoked_at IS NULL`,
    [params.restaurantId, target.id],
  );

  const genRes = await client.query<{ max_gen: number }>(
    `SELECT COALESCE(MAX(generation), 0)::int AS max_gen
     FROM reservation_access_tokens
     WHERE restaurant_id = $1 AND reservation_id = $2`,
    [params.restaurantId, target.id],
  );
  const nextGeneration = (genRes.rows[0]?.max_gen ?? 0) + 1;
  const { rawToken, tokenHash } = generateOpaqueToken();
  const expiresAt = computePrivateTokenExpiresAt(new Date(target.service_start));

  await client.query(
    `INSERT INTO reservation_access_tokens (
       restaurant_id, reservation_id, token_hash, generation, expires_at
     )
     VALUES ($1, $2, $3, $4, $5::timestamptz)`,
    [params.restaurantId, target.id, tokenHash, nextGeneration, expiresAt.toISOString()],
  );

  const verRes = await client.query<{ version: number }>(
    `UPDATE reservations
     SET version = version + 1, updated_at = now()
     WHERE id = $1 AND restaurant_id = $2
     RETURNING version`,
    [target.id, params.restaurantId],
  );
  const nextVersion = Number(verRes.rows[0]!.version);

  await client.query(
    `INSERT INTO recovery_requests (
       restaurant_id, reservation_id, initiator, contact_channel, contact_digest,
       authorized_staff_id, channel_verified_at, secondary_verified_at,
       outcome, token_generation, metadata_redacted
     )
     VALUES ($1, $2, 'staff', $3, $4, $5, now(), now(), 'approved_reissued', $6, $7::jsonb)`,
    [
      params.restaurantId,
      target.id,
      params.channel,
      contactDigest,
      params.actorUserId,
      nextGeneration,
      JSON.stringify({ proofType: params.secondaryProofSummary.slice(0, 80) }),
    ],
  );

  await client.query(
    `INSERT INTO reservation_events (
       restaurant_id, reservation_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
     )
     SELECT restaurant_id, id, $3, 'staff', state, state, 'private_link_reissued', $4::jsonb
     FROM reservations
     WHERE id = $1 AND restaurant_id = $2`,
    [
      target.id,
      params.restaurantId,
      params.actorUserId,
      JSON.stringify({ generation: nextGeneration }),
    ],
  );

  const safeResponse = {
    reservationId: target.id,
    publicReference: target.public_reference,
    generation: nextGeneration,
    expiresAt: expiresAt.toISOString(),
    version: nextVersion,
  };

  await client.query(
    `INSERT INTO idempotency_keys (
       restaurant_id, actor_scope, operation, idempotency_key, request_hash, response_status, response_body
     )
     VALUES ($1, $2, 'reservation:reissue-link', $3, $4, 200, $5::jsonb)
     ON CONFLICT (restaurant_id, actor_scope, operation, idempotency_key) DO NOTHING`,
    [
      params.restaurantId,
      params.actorUserId,
      params.idempotencyKey,
      params.requestHash,
      JSON.stringify(safeResponse),
    ],
  );

  return {
    idempotentReplay: false,
    data: {
      ...safeResponse,
      privateToken: rawToken,
      privateLink: `/reservations/${target.public_reference}#token=${rawToken}`,
    },
  };
}
