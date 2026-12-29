import "server-only";
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import {
  decryptMerchantSecret,
  encryptMerchantSecret,
} from "@/lib/merchant-secret-crypto";
import { actorHasPermission, type TenantActor } from "@/lib/rbac";
import { transitionReservationInTransaction } from "@/lib/reservation-engine";
import type {
  PosInboundWebhookPayload,
  PutPosSettingsBody,
  RecordStaffPosBillBody,
} from "@ros/contracts";
import { withTenantTransaction, type Pool, type PoolClient } from "@ros/db";
import { normalizeCustomerPhone } from "@ros/domain";

export class PosSpendEngineError extends Error {
  readonly status: number;
  readonly code:
    | "INVALID_INPUT"
    | "FORBIDDEN"
    | "NOT_FOUND"
    | "CONFLICT"
    | "BUSINESS_RULE"
    | "PROVIDER_UNAVAILABLE";

  constructor(
    status: number,
    code: PosSpendEngineError["code"],
    message: string,
  ) {
    super(message);
    this.name = "PosSpendEngineError";
    this.status = status;
    this.code = code;
  }
}

function resolveAppBaseUrl(): string {
  return (
    process.env.APP_URL?.trim().replace(/\/+$/, "") ||
    process.env.BETTER_AUTH_URL?.trim().replace(/\/+$/, "") ||
    "http://localhost:3000"
  );
}

export function buildRestaurantPosWebhookUrl(restaurantId: string): string {
  return `${resolveAppBaseUrl()}/api/v1/providers/pos/${restaurantId}/webhook`;
}

export async function hasPosTransactionsSchemaInTx(
  client: PoolClient,
): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT (
       to_regclass('public.pos_transactions') IS NOT NULL
       AND EXISTS (
         SELECT 1
         FROM pg_attribute
         WHERE attrelid = to_regclass('public.restaurants')
           AND attname = 'pos_webhook_secret_enc'
           AND NOT attisdropped
       )
     ) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

export function verifyPosWebhookHmacSignature(
  rawBody: string,
  secret: string,
  signatureHeader: string | null,
): boolean {
  if (!signatureHeader || !secret.trim()) return false;
  const cleanHeader = signatureHeader.trim().replace(/^sha256=/i, "");
  const expected = createHmac("sha256", secret.trim())
    .update(rawBody, "utf8")
    .digest("hex");
  const a = Buffer.from(expected, "utf8");
  const b = Buffer.from(cleanHeader, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function getPosOverviewInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
) {
  if (
    !actor.isPrimaryOwner &&
    !actorHasPermission(actor, "customer:read") &&
    !actorHasPermission(actor, "dashboard:read")
  ) {
    throw new PosSpendEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }

  const migrationReady = await hasPosTransactionsSchemaInTx(client);
  const webhookUrl = buildRestaurantPosWebhookUrl(restaurantId);

  if (!migrationReady) {
    return {
      migrationReady: false,
      webhookUrl,
      posProviderLabel: null,
      hasWebhookSecret: false,
      recentBills: [] as Array<{
        id: string;
        amountXof: number;
        paymentChannel: string;
        source: string;
        tableLabel: string | null;
        externalTicketRef: string | null;
        guestName: string | null;
        closedAt: string;
      }>,
    };
  }

  const restRes = await client.query<{
    pos_provider_label: string | null;
    pos_webhook_secret_enc: string | null;
  }>(
    `SELECT pos_provider_label, pos_webhook_secret_enc FROM restaurants WHERE id = $1 LIMIT 1`,
    [restaurantId],
  );
  const rest = restRes.rows[0];

  const billsRes = await client.query<{
    id: string;
    amount_xof: number;
    payment_channel: string;
    source: string;
    table_label: string | null;
    external_ticket_ref: string | null;
    guest_name: string | null;
    closed_at: Date;
  }>(
    `SELECT p.id, p.amount_xof, p.payment_channel, p.source,
            p.table_label, p.external_ticket_ref,
            c.name AS guest_name, p.closed_at
     FROM pos_transactions p
     LEFT JOIN customers c ON c.id = p.customer_id AND c.restaurant_id = p.restaurant_id
     WHERE p.restaurant_id = $1
     ORDER BY p.closed_at DESC
     LIMIT 30`,
    [restaurantId],
  );

  return {
    migrationReady: true,
    webhookUrl,
    posProviderLabel: rest?.pos_provider_label ?? null,
    hasWebhookSecret: Boolean(rest?.pos_webhook_secret_enc),
    recentBills: billsRes.rows.map((b) => ({
      id: b.id,
      amountXof: Number(b.amount_xof),
      paymentChannel: b.payment_channel,
      source: b.source,
      tableLabel: b.table_label,
      externalTicketRef: b.external_ticket_ref,
      guestName: b.guest_name,
      closedAt: new Date(b.closed_at).toISOString(),
    })),
  };
}

export async function updatePosSettingsInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  body: PutPosSettingsBody,
): Promise<{
  webhookUrl: string;
  posProviderLabel: string | null;
  hasWebhookSecret: boolean;
  generatedPlainSecret: string | null;
}> {
  if (
    !actor.isPrimaryOwner &&
    !actorHasPermission(actor, "integration_secret:manage") &&
    !actorHasPermission(actor, "schedule:write")
  ) {
    throw new PosSpendEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }
  if (!(await hasPosTransactionsSchemaInTx(client))) {
    throw new PosSpendEngineError(409, "BUSINESS_RULE", "Migration SQL 0023 requise.");
  }

  const curRes = await client.query<{ pos_webhook_secret_enc: string | null }>(
    `SELECT pos_webhook_secret_enc FROM restaurants WHERE id = $1 FOR UPDATE`,
    [restaurantId],
  );
  const cur = curRes.rows[0];
  if (!cur) {
    throw new PosSpendEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  let generatedPlainSecret: string | null = null;
  let nextEnc = cur.pos_webhook_secret_enc;
  if (body.posWebhookSecret === "__CLEAR__") {
    nextEnc = null;
  } else if (body.posWebhookSecret === "__GENERATE__") {
    generatedPlainSecret = `pos_whsec_${randomBytes(20).toString("hex")}`;
    nextEnc = encryptMerchantSecret(generatedPlainSecret);
  } else if (body.posWebhookSecret && body.posWebhookSecret.trim().length > 0) {
    nextEnc = encryptMerchantSecret(body.posWebhookSecret.trim());
  }

  const cleanLabel = body.posProviderLabel?.trim() || null;
  await client.query(
    `UPDATE restaurants
     SET pos_provider_label = $2,
         pos_webhook_secret_enc = $3,
         updated_at = now()
     WHERE id = $1`,
    [restaurantId, cleanLabel, nextEnc],
  );

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId,
    actorUserId: actor.userId,
    actorKind: actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "sensitive_settings",
    action: "pos_webhook_settings_updated",
    objectKind: "restaurant",
    objectId: restaurantId,
    diff: {
      posProviderLabel: cleanLabel,
      hasWebhookSecret: Boolean(nextEnc),
    },
  });

  return {
    webhookUrl: buildRestaurantPosWebhookUrl(restaurantId),
    posProviderLabel: cleanLabel,
    hasWebhookSecret: Boolean(nextEnc),
    generatedPlainSecret,
  };
}

export async function recordStaffPosBillInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  body: RecordStaffPosBillBody,
): Promise<{
  billId: string;
  amountXof: number;
  customerId: string | null;
  reservationCompleted: boolean;
}> {
  if (
    !actor.isPrimaryOwner &&
    !actorHasPermission(actor, "reservation:complete") &&
    !actorHasPermission(actor, "customer:write")
  ) {
    throw new PosSpendEngineError(
      403,
      "FORBIDDEN",
      "Permission reservation:complete ou customer:write requise.",
    );
  }
  if (!(await hasPosTransactionsSchemaInTx(client))) {
    throw new PosSpendEngineError(409, "BUSINESS_RULE", "Migration SQL 0023 requise.");
  }

  let resolvedCustomerId: string | null = body.customerId ?? null;
  let resolvedTableLabel: string | null = body.tableLabel?.trim() || null;
  let currentResState: string | null = null;

  if (body.reservationId) {
    const rRes = await client.query<{
      customer_id: string;
      state: string;
    }>(
      `SELECT customer_id, state
       FROM reservations
       WHERE restaurant_id = $1 AND id = $2
       LIMIT 1`,
      [restaurantId, body.reservationId],
    );
    if (!rRes.rows[0]) {
      throw new PosSpendEngineError(404, "NOT_FOUND", "Réservation introuvable.");
    }
    resolvedCustomerId = resolvedCustomerId ?? rRes.rows[0].customer_id;
    currentResState = rRes.rows[0].state;

    if (!resolvedTableLabel) {
      const tRes = await client.query<{ label: string }>(
        `SELECT t.label
         FROM reservation_table_allocations a
         INNER JOIN dining_tables t ON t.id = a.table_id AND t.restaurant_id = a.restaurant_id
         WHERE a.restaurant_id = $1 AND a.reservation_id = $2
         ORDER BY a.active DESC, t.label ASC
         LIMIT 1`,
        [restaurantId, body.reservationId],
      );
      resolvedTableLabel = tRes.rows[0]?.label ?? null;
    }
  }

  const ins = await client.query<{ id: string }>(
    `INSERT INTO pos_transactions (
       restaurant_id, reservation_id, customer_id, external_ticket_ref,
       table_label, amount_xof, payment_channel, source, notes_redacted
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'staff_close', $8)
     ON CONFLICT (restaurant_id, external_ticket_ref)
       WHERE external_ticket_ref IS NOT NULL
       DO UPDATE SET amount_xof = EXCLUDED.amount_xof
     RETURNING id`,
    [
      restaurantId,
      body.reservationId ?? null,
      resolvedCustomerId,
      body.externalTicketRef?.trim() || null,
      resolvedTableLabel,
      body.amountXof,
      body.paymentChannel,
      body.notes?.trim() || null,
    ],
  );

  let reservationCompleted = false;
  if (
    body.completeReservation &&
    body.reservationId &&
    (currentResState === "seated" || currentResState === "checked_in")
  ) {
    try {
      if (currentResState === "checked_in") {
        await transitionReservationInTransaction(client, {
          restaurantId,
          reservationId: body.reservationId,
          targetState: "seated",
          actorUserId: actor.userId,
          actorKind: "staff",
          nowUtc: new Date(),
        });
      }
      await transitionReservationInTransaction(client, {
        restaurantId,
        reservationId: body.reservationId,
        targetState: "completed",
        actorUserId: actor.userId,
        actorKind: "staff",
        nowUtc: new Date(),
      });
      reservationCompleted = true;
    } catch {
      // L'addition est tout de même enregistrée
    }
  }

  return {
    billId: ins.rows[0]!.id,
    amountXof: body.amountXof,
    customerId: resolvedCustomerId,
    reservationCompleted,
  };
}

export async function processInboundPosWebhook(params: {
  pool: Pool;
  restaurantId: string;
  rawBody: string;
  signatureHeader: string | null;
  payload: PosInboundWebhookPayload;
}): Promise<{
  acknowledged: true;
  billId: string;
  matchedCustomerId: string | null;
  matchedReservationId: string | null;
}> {
  return withTenantTransaction(params.pool, params.restaurantId, async (client) => {
    if (!(await hasPosTransactionsSchemaInTx(client))) {
      throw new PosSpendEngineError(409, "BUSINESS_RULE", "Migration SQL 0023 requise.");
    }

    const secRes = await client.query<{ pos_webhook_secret_enc: string | null }>(
      `SELECT pos_webhook_secret_enc FROM restaurants WHERE id = $1 LIMIT 1`,
      [params.restaurantId],
    );
    const secEnc = secRes.rows[0]?.pos_webhook_secret_enc;
    if (!secEnc) {
      throw new PosSpendEngineError(
        401,
        "FORBIDDEN",
        "Webhook POS non configuré sur cet établissement.",
      );
    }

    const plainSecret = decryptMerchantSecret(secEnc);
    if (!verifyPosWebhookHmacSignature(params.rawBody, plainSecret, params.signatureHeader)) {
      throw new PosSpendEngineError(401, "FORBIDDEN", "Signature HMAC X-Pos-Signature invalide.");
    }

    let matchedReservationId: string | null = null;
    let matchedCustomerId: string | null = null;

    // 1. Rapprochement par référence ROS-...
    if (params.payload.reservationReference?.trim()) {
      const refRes = await client.query<{ id: string; customer_id: string }>(
        `SELECT id, customer_id
         FROM reservations
         WHERE restaurant_id = $1 AND public_reference = $2
         LIMIT 1`,
        [params.restaurantId, params.payload.reservationReference.trim().toUpperCase()],
      );
      if (refRes.rows[0]) {
        matchedReservationId = refRes.rows[0].id;
        matchedCustomerId = refRes.rows[0].customer_id;
      }
    }

    // 2. Rapprochement par numéro de table actuellement occupée en salle
    if (!matchedReservationId && params.payload.tableLabel?.trim()) {
      const tblRes = await client.query<{ id: string; customer_id: string }>(
        `SELECT r.id, r.customer_id
         FROM reservation_table_allocations a
         INNER JOIN dining_tables t ON t.id = a.table_id AND t.restaurant_id = a.restaurant_id
         INNER JOIN reservations r ON r.id = a.reservation_id AND r.restaurant_id = a.restaurant_id
         WHERE a.restaurant_id = $1
           AND lower(t.label) = lower($2)
           AND r.state IN ('seated', 'checked_in', 'completed')
         ORDER BY a.active DESC, r.service_start DESC
         LIMIT 1`,
        [params.restaurantId, params.payload.tableLabel.trim()],
      );
      if (tblRes.rows[0]) {
        matchedReservationId = tblRes.rows[0].id;
        matchedCustomerId = tblRes.rows[0].customer_id;
      }
    }

    // 3. Rapprochement par téléphone client
    if (!matchedCustomerId && params.payload.customerPhone?.trim()) {
      const normPhone = normalizeCustomerPhone(params.payload.customerPhone.trim());
      if (normPhone) {
        const cRes = await client.query<{ id: string }>(
          `SELECT id FROM customers WHERE restaurant_id = $1 AND phone_e164 = $2 LIMIT 1`,
          [params.restaurantId, normPhone],
        );
        matchedCustomerId = cRes.rows[0]?.id ?? null;
      }
    }

    const closedIso = params.payload.closedAt ?? new Date().toISOString();
    const ins = await client.query<{ id: string }>(
      `INSERT INTO pos_transactions (
         restaurant_id, reservation_id, customer_id, external_ticket_ref,
         table_label, amount_xof, payment_channel, source, closed_at
       )
       VALUES ($1, $2, $3, $4, $5, $6, $7, 'pos_webhook', $8::timestamptz)
       ON CONFLICT (restaurant_id, external_ticket_ref)
         WHERE external_ticket_ref IS NOT NULL
         DO UPDATE SET
           amount_xof = EXCLUDED.amount_xof,
           reservation_id = COALESCE(pos_transactions.reservation_id, EXCLUDED.reservation_id),
           customer_id = COALESCE(pos_transactions.customer_id, EXCLUDED.customer_id)
       RETURNING id`,
      [
        params.restaurantId,
        matchedReservationId,
        matchedCustomerId,
        params.payload.ticketRef.trim(),
        params.payload.tableLabel?.trim() || null,
        params.payload.amountXof,
        params.payload.paymentChannel,
        closedIso,
      ],
    );

    return {
      acknowledged: true,
      billId: ins.rows[0]!.id,
      matchedCustomerId,
      matchedReservationId,
    };
  });
}
