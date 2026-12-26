import "server-only";
import { createHash, randomBytes } from "node:crypto";
import {
  assertJekoSimulatorAllowed,
  getActiveJekoGateway,
} from "@/lib/payment-provider";
import { JekoLiveGateway, JekoLocalSimulator, parseLiveJekoWebhookPayload } from "@ros/providers";
import { syncAndLoadRestaurantSubscriptionInTx } from "@/lib/subscription-engine";
import {
  jekoWebhookPayloadSchema,
  type BillingDocumentDto,
  type CreateRenewalOrderResponseData,
  type OrderDetailData,
  type OrderDto,
  type OrderEventDto,
  type OrderPurposeDto,
  type OrderStateDto,
  type OrdersListData,
  type PaymentAttemptDto,
  type PaymentAttemptStatusDto,
  type WebhookProcessResponseData,
} from "@ros/contracts";
import {
  withPaymentWebhookLookup,
  withTenantTransaction,
  withWebhookIngestTransaction,
  type Pool,
  type PoolClient,
} from "@ros/db";
import {
  BILLING_POLICY_V42,
  computeAnchoredMonthlyBoundaryUtc,
  computeOrderExpiresAtUtc,
  evaluateRenewalOrderEligibility,
  evaluateUpgradeOrderEligibility,
  formatUtcCycleKey,
  isOrderTransitionAllowed,
  reconcileWebhookWithProviderStatus,
  type PlanCode,
} from "@ros/domain";

export class BillingEngineError extends Error {
  readonly status: number;
  readonly code:
    | "INVALID_INPUT"
    | "AUTH_REQUIRED"
    | "FORBIDDEN"
    | "NOT_FOUND"
    | "CONFLICT"
    | "BUSINESS_RULE"
    | "PROVIDER_UNAVAILABLE";

  constructor(
    status: number,
    code: BillingEngineError["code"],
    message: string,
  ) {
    super(message);
    this.name = "BillingEngineError";
    this.status = status;
    this.code = code;
  }
}

interface OrderRow {
  id: string;
  restaurant_id: string;
  subscription_id: string;
  cycle_id: string | null;
  plan_version_id: string;
  plan_code: PlanCode;
  order_reference: string;
  idempotency_key: string;
  request_hash: string;
  purpose: OrderPurposeDto;
  state: OrderStateDto;
  amount_minor: number;
  currency: "XOF";
  period_starts_at: Date;
  period_ends_at: Date;
  target_cycle_key: string;
  is_prepaid_future_target: boolean;
  financial_resolution_id?: string | null;
  client_acknowledged_at: Date;
  expires_at: Date;
  verified_paid_at: Date | null;
  version: number;
  created_at: Date;
}

interface PaymentAttemptRow {
  id: string;
  restaurant_id: string;
  order_id: string;
  provider: "jeko_simulator" | "jeko";
  provider_ref: string;
  requested_amount_minor: number;
  currency: "XOF";
  provider_status: PaymentAttemptStatusDto;
  checkout_url: string;
  merchant_id: string;
  verified_amount_minor: number | null;
  verified_at: Date | null;
  incident_reason: string | null;
  version: number;
  created_at: Date;
}

interface BillingDocumentRow {
  id: string;
  restaurant_id: string;
  order_id: string;
  cycle_id: string | null;
  document_reference: string;
  document_type: "subscription_receipt_pending_fne" | "fne_invoice";
  amount_minor: number;
  currency: "XOF";
  fne_reference: string | null;
  status: "pending_fne_verification" | "issued" | "failed";
  legal_metadata_snapshot: Record<string, unknown>;
  issued_at: Date | null;
  created_at: Date;
}

function sha256Hex(raw: string): string {
  return createHash("sha256").update(raw, "utf8").digest("hex");
}

function generateReference(prefix: "ORD" | "DOC", nowUtc: Date): string {
  const y = String(nowUtc.getUTCFullYear()).padStart(4, "0");
  const m = String(nowUtc.getUTCMonth() + 1).padStart(2, "0");
  const d = String(nowUtc.getUTCDate()).padStart(2, "0");
  const suffix = randomBytes(4).toString("hex").toUpperCase();
  return `${prefix}-${y}${m}${d}-${suffix}`;
}

export function mapOrderRowToDto(row: OrderRow): OrderDto {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    subscriptionId: row.subscription_id,
    cycleId: row.cycle_id,
    planVersionId: row.plan_version_id,
    planCode: row.plan_code,
    orderReference: row.order_reference,
    purpose: row.purpose,
    state: row.state,
    amountMinor: Number(row.amount_minor),
    currency: row.currency,
    periodStartsAt: new Date(row.period_starts_at).toISOString(),
    periodEndsAt: new Date(row.period_ends_at).toISOString(),
    targetCycleKey: row.target_cycle_key,
    isPrepaidFutureTarget: row.is_prepaid_future_target,
    clientAcknowledgedAt: new Date(row.client_acknowledged_at).toISOString(),
    expiresAt: new Date(row.expires_at).toISOString(),
    verifiedPaidAt: row.verified_paid_at ? new Date(row.verified_paid_at).toISOString() : null,
    version: Number(row.version),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export function mapAttemptRowToDto(row: PaymentAttemptRow): PaymentAttemptDto {
  return {
    id: row.id,
    orderId: row.order_id,
    provider: row.provider,
    providerRef: row.provider_ref,
    requestedAmountMinor: Number(row.requested_amount_minor),
    currency: row.currency,
    providerStatus: row.provider_status,
    checkoutUrl: row.checkout_url,
    merchantId: row.merchant_id,
    verifiedAmountMinor:
      row.verified_amount_minor !== null ? Number(row.verified_amount_minor) : null,
    verifiedAt: row.verified_at ? new Date(row.verified_at).toISOString() : null,
    incidentReason: row.incident_reason,
    version: Number(row.version),
    createdAt: new Date(row.created_at).toISOString(),
  };
}

export function mapDocumentRowToDto(row: BillingDocumentRow): BillingDocumentDto {
  return {
    id: row.id,
    orderId: row.order_id,
    cycleId: row.cycle_id,
    documentReference: row.document_reference,
    documentType: row.document_type,
    amountMinor: Number(row.amount_minor),
    currency: row.currency,
    fneReference: row.fne_reference,
    status: row.status,
    legalMetadataSnapshot: row.legal_metadata_snapshot ?? {},
    issuedAt: row.issued_at ? new Date(row.issued_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
  };
}

/**
 * Expiration inline déterministe des commandes `created`/`pending` échues (`expires_at <= nowUtc`).
 * Ne jamais dépendre uniquement d'un cron (08_Paiement §4).
 */
export async function expireStalePendingOrdersInTx(
  client: PoolClient,
  restaurantId: string,
  nowUtc: Date,
): Promise<number> {
  const expiredRes = await client.query<{ id: string; state: OrderStateDto }>(
    `SELECT id, state
     FROM orders
     WHERE restaurant_id = $1
       AND state IN ('created', 'pending')
       AND expires_at <= $2::timestamptz
     ORDER BY id ASC
     FOR UPDATE`,
    [restaurantId, nowUtc.toISOString()],
  );

  for (const row of expiredRes.rows) {
    await client.query(
      `UPDATE orders
       SET state = 'expired', version = version + 1, updated_at = now()
       WHERE restaurant_id = $1 AND id = $2`,
      [restaurantId, row.id],
    );
    await client.query(
      `UPDATE payment_attempts
       SET provider_status = 'expired', version = version + 1, updated_at = now()
       WHERE restaurant_id = $1 AND order_id = $2 AND provider_status IN ('created', 'pending')`,
      [restaurantId, row.id],
    );
    await client.query(
      `INSERT INTO order_events (
         restaurant_id, order_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
       )
       VALUES ($1, $2, NULL, 'system', $3, 'expired', 'order_expired_inline', $4::jsonb)`,
      [restaurantId, row.id, row.state, JSON.stringify({ expiredAt: nowUtc.toISOString() })],
    );
  }

  return expiredRes.rows.length;
}

/**
 * Crée atomiquement une commande de renouvellement / régularisation L08 et sa tentative simulateur Jèko.
 * - Verrou canonique : `restaurants FOR UPDATE -> subscriptions FOR UPDATE`.
 * - Idempotence stricte (`Idempotency-Key` : même payload -> rejeu 200, payload différent -> 409).
 * - Refuse tout tarif non approuvé (DEC-076), tout 2e prépaiement (DEC-048 / PLAN-010)
 *   et tout retard multi-cycles relevant d'une régularisation admin (DEC-028 / PAY-005).
 */
export async function createRenewalOrderInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actorUserId: string;
    idempotencyKey: string;
    requestHash: string;
    requestedPlanCode?: PlanCode | undefined;
    nowUtc?: Date | undefined;
  },
): Promise<{ httpStatus: 200 | 201; data: CreateRenewalOrderResponseData }> {
  const nowUtc = params.nowUtc ?? new Date();
  const gateway = getActiveJekoGateway();

  // 1. Verrou canonique + synchronisation horloge abonnement
  const synced = await syncAndLoadRestaurantSubscriptionInTx(client, params.restaurantId, {
    nowUtc,
    lockRestaurant: true,
  });
  if (!synced) {
    throw new BillingEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  // 2. Contrôle idempotence avant toute création (04_Contrats_API §A)
  const existingOrderRes = await client.query<OrderRow>(
    `SELECT id, restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
            order_reference, idempotency_key, request_hash, purpose, state,
            amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
            is_prepaid_future_target, client_acknowledged_at, expires_at, verified_paid_at,
            version, created_at
     FROM orders
     WHERE restaurant_id = $1 AND idempotency_key = $2
     LIMIT 1`,
    [params.restaurantId, params.idempotencyKey],
  );
  if (existingOrderRes.rows[0]) {
    const existing = existingOrderRes.rows[0];
    if (existing.request_hash !== params.requestHash) {
      throw new BillingEngineError(
        409,
        "CONFLICT",
        "Clé d'idempotence déjà utilisée avec un payload différent.",
      );
    }
    const existingAttemptRes = await client.query<PaymentAttemptRow>(
      `SELECT id, restaurant_id, order_id, provider, provider_ref, requested_amount_minor,
              currency, provider_status, checkout_url, merchant_id, verified_amount_minor,
              verified_at, incident_reason, version, created_at
       FROM payment_attempts
       WHERE restaurant_id = $1 AND order_id = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [params.restaurantId, existing.id],
    );
    const attempt = existingAttemptRes.rows[0];
    if (!attempt) {
      throw new BillingEngineError(409, "CONFLICT", "Tentative de paiement introuvable pour cette commande.");
    }
    return {
      httpStatus: 200,
      data: {
        order: mapOrderRowToDto(existing),
        attempt: mapAttemptRowToDto(attempt),
        checkoutUrl: attempt.checkout_url,
        simulatorMode: true,
        idempotentReplay: true,
      },
    };
  }

  if (!synced.subscription) {
    throw new BillingEngineError(
      422,
      "BUSINESS_RULE",
      "Activez d'abord l'établissement avant de créer une commande d'abonnement.",
    );
  }

  // 3. Expiration inline des commandes pending échues avant contrôle d'ouverture
  await expireStalePendingOrdersInTx(client, params.restaurantId, nowUtc);

  const openRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM orders
     WHERE restaurant_id = $1
       AND subscription_id = $2
       AND state IN ('created', 'pending', 'under_review')`,
    [params.restaurantId, synced.subscription.id],
  );
  const hasOpenOrder = (openRes.rows[0]?.cnt ?? 0) > 0;

  const targetPlanCode: PlanCode =
    params.requestedPlanCode ??
    synced.subscription.scheduledPlanCode ??
    synced.subscription.currentPlanCode;

  // 4. Lecture de la dernière version contractuelle du plan (source de vérité prix serveur — DEC-076)
  const pvRes = await client.query<{
    id: string;
    plan_code: PlanCode;
    version: number;
    price_amount: number | null;
    currency: "XOF";
    price_approved: boolean;
  }>(
    `SELECT id, plan_code, version, price_amount, currency, price_approved
     FROM plan_versions
     WHERE plan_code = $1
     ORDER BY version DESC
     LIMIT 1`,
    [targetPlanCode],
  );
  const pv = pvRes.rows[0];
  if (!pv) {
    throw new BillingEngineError(404, "NOT_FOUND", "Version de formule introuvable dans le catalogue.");
  }

  const eligibility = evaluateRenewalOrderEligibility({
    subscriptionState: synced.subscription.state,
    billingAnchorDay: synced.subscription.billingAnchorDay,
    currentPlanCode: synced.subscription.currentPlanCode,
    scheduledPlanCode: synced.subscription.scheduledPlanCode,
    targetPlanCode,
    priceApproved: pv.price_approved,
    priceAmountMinor: pv.price_amount !== null ? Number(pv.price_amount) : null,
    hasPrepaidFutureCycle: synced.subscription.nextPrepaidCycle !== null,
    hasOpenOrder,
    currentCycle: synced.subscription.currentCycle
      ? {
          startsAtUtc: new Date(synced.subscription.currentCycle.startsAt),
          endsAtUtc: new Date(synced.subscription.currentCycle.endsAt),
          paidState: synced.subscription.currentCycle.paidState,
        }
      : null,
    nowUtc,
  });

  if (!eligibility.eligible) {
    throw new BillingEngineError(eligibility.httpStatus, eligibility.code, eligibility.message);
  }

  const orderReference = generateReference("ORD", nowUtc);
  const expiresAtUtc = computeOrderExpiresAtUtc(nowUtc);
  const priceSnapshot = {
    planCode: pv.plan_code,
    planVersionId: pv.id,
    version: Number(pv.version),
    amountMinor: eligibility.amountMinor,
    currency: eligibility.currency,
    priceApproved: pv.price_approved,
    provider: gateway.providerId,
    unitConventionNote: "server_approved_minor_unit_simulator_only",
  };

  let insertedOrder: OrderRow;
  try {
    const orderIns = await client.query<OrderRow>(
      `INSERT INTO orders (
         restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
         order_reference, idempotency_key, request_hash, purpose, state,
         amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
         is_prepaid_future_target, price_snapshot, client_acknowledged_at, expires_at,
         created_by_user_id, version
       )
       VALUES (
         $1, $2, NULL, $3, $4,
         $5, $6, $7, $8, 'created',
         $9, 'XOF', $10::timestamptz, $11::timestamptz, $12,
         $13, $14::jsonb, $15::timestamptz, $16::timestamptz,
         $17, 1
       )
       RETURNING id, restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
                 order_reference, idempotency_key, request_hash, purpose, state,
                 amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
                 is_prepaid_future_target, client_acknowledged_at, expires_at, verified_paid_at,
                 version, created_at`,
      [
        params.restaurantId,
        synced.subscription.id,
        pv.id,
        targetPlanCode,
        orderReference,
        params.idempotencyKey,
        params.requestHash,
        eligibility.purpose,
        eligibility.amountMinor,
        eligibility.periodStartsAtUtc.toISOString(),
        eligibility.periodEndsAtUtc.toISOString(),
        eligibility.targetCycleKey,
        eligibility.isPrepaidFutureTarget,
        JSON.stringify(priceSnapshot),
        nowUtc.toISOString(),
        expiresAtUtc.toISOString(),
        params.actorUserId,
      ],
    );
    insertedOrder = orderIns.rows[0]!;
  } catch (err) {
    if ((err as { code?: string })?.code === "23505") {
      throw new BillingEngineError(
        409,
        "CONFLICT",
        "Une commande concurrente ou identique existe déjà pour cet abonnement.",
      );
    }
    throw err;
  }

  // Initialisation auprès du fournisseur Jèko actif (simulateur local ou live fail-closed)
  const initResp = await gateway.initiateCheckout({
    idempotencyKey: `attempt:${insertedOrder.id}`,
    orderId: insertedOrder.id,
    orderReference: insertedOrder.order_reference,
    amountMinor: eligibility.amountMinor,
    currency: "XOF",
  });

  const updOrder = await client.query<OrderRow>(
    `UPDATE orders
     SET state = 'pending', version = version + 1, updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
               order_reference, idempotency_key, request_hash, purpose, state,
               amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
               is_prepaid_future_target, client_acknowledged_at, expires_at, verified_paid_at,
               version, created_at`,
    [params.restaurantId, insertedOrder.id],
  );
  const pendingOrder = updOrder.rows[0]!;

  const attemptIns = await client.query<PaymentAttemptRow>(
    `INSERT INTO payment_attempts (
       restaurant_id, order_id, provider, provider_ref, provider_order_reference, idempotency_key,
       requested_amount_minor, currency, provider_status, checkout_url, merchant_id, version
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'XOF', 'pending', $8, $9, 1)
     RETURNING id, restaurant_id, order_id, provider, provider_ref, requested_amount_minor,
               currency, provider_status, checkout_url, merchant_id, verified_amount_minor,
               verified_at, incident_reason, version, created_at`,
    [
      params.restaurantId,
      pendingOrder.id,
      gateway.providerId,
      initResp.providerRef,
      pendingOrder.order_reference,
      `attempt:${pendingOrder.id}`,
      eligibility.amountMinor,
      initResp.checkoutUrl,
      gateway.merchantId,
    ],
  );
  const attempt = attemptIns.rows[0]!;

  await client.query(
    `INSERT INTO order_events (
       restaurant_id, order_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, 'staff', 'created', 'pending', 'order_initiated_simulator', $4::jsonb)`,
    [
      params.restaurantId,
      pendingOrder.id,
      params.actorUserId,
      JSON.stringify({
        purpose: pendingOrder.purpose,
        amountMinor: eligibility.amountMinor,
        currency: "XOF",
        provider: gateway.providerId,
      }),
    ],
  );

  await client.query(
    `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
     VALUES ($1, $2, 'billing_order_created', 'medium', 'success', $3::jsonb)`,
    [
      params.restaurantId,
      params.actorUserId,
      JSON.stringify({
        orderId: pendingOrder.id,
        orderReference: pendingOrder.order_reference,
        purpose: pendingOrder.purpose,
        simulatorMode: true,
      }),
    ],
  );

  return {
    httpStatus: 201,
    data: {
      order: mapOrderRowToDto(pendingOrder),
      attempt: mapAttemptRowToDto(attempt),
      checkoutUrl: attempt.checkout_url,
      simulatorMode: true,
      idempotentReplay: false,
    },
  };
}

/**
 * Crée atomiquement une commande d'upgrade immédiat sans prorata (Lot 9 : PLAN-011, PLAN-012,
 * DEC-007, DEC-020, DEC-049, DEC-059, DEC-076).
 * L'upgrade n'est JAMAIS activé à la création ni au retour navigateur : uniquement après webhook vérifié.
 */
export async function createUpgradeOrderInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actorUserId: string;
    targetPlanCode: PlanCode;
    idempotencyKey: string;
    requestHash: string;
    nowUtc?: Date | undefined;
  },
): Promise<{ httpStatus: 200 | 201; data: CreateRenewalOrderResponseData }> {
  const nowUtc = params.nowUtc ?? new Date();
  const gateway = getActiveJekoGateway();

  const synced = await syncAndLoadRestaurantSubscriptionInTx(client, params.restaurantId, {
    nowUtc,
    lockRestaurant: true,
  });
  if (!synced) {
    throw new BillingEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  // Contrôle d'idempotence avant toute création
  const existingOrderRes = await client.query<OrderRow>(
    `SELECT id, restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
            order_reference, idempotency_key, request_hash, purpose, state,
            amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
            is_prepaid_future_target, financial_resolution_id, client_acknowledged_at,
            expires_at, verified_paid_at, version, created_at
     FROM orders
     WHERE restaurant_id = $1 AND idempotency_key = $2
     LIMIT 1`,
    [params.restaurantId, params.idempotencyKey],
  );
  if (existingOrderRes.rows[0]) {
    const existing = existingOrderRes.rows[0];
    if (existing.request_hash !== params.requestHash) {
      throw new BillingEngineError(
        409,
        "CONFLICT",
        "Clé d'idempotence déjà utilisée avec un payload différent.",
      );
    }
    const existingAttemptRes = await client.query<PaymentAttemptRow>(
      `SELECT id, restaurant_id, order_id, provider, provider_ref, requested_amount_minor,
              currency, provider_status, checkout_url, merchant_id, verified_amount_minor,
              verified_at, incident_reason, version, created_at
       FROM payment_attempts
       WHERE restaurant_id = $1 AND order_id = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [params.restaurantId, existing.id],
    );
    const attempt = existingAttemptRes.rows[0];
    if (!attempt) {
      throw new BillingEngineError(409, "CONFLICT", "Tentative de paiement introuvable.");
    }
    return {
      httpStatus: 200,
      data: {
        order: mapOrderRowToDto(existing),
        attempt: mapAttemptRowToDto(attempt),
        checkoutUrl: attempt.checkout_url,
        simulatorMode: true,
        idempotentReplay: true,
      },
    };
  }

  if (!synced.subscription) {
    throw new BillingEngineError(
      422,
      "BUSINESS_RULE",
      "Activez d'abord l'établissement avant d'initier une montée en gamme.",
    );
  }

  await expireStalePendingOrdersInTx(client, params.restaurantId, nowUtc);

  const openRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM orders
     WHERE restaurant_id = $1
       AND subscription_id = $2
       AND state IN ('created', 'pending', 'under_review')`,
    [params.restaurantId, synced.subscription.id],
  );
  const hasOpenOrder = (openRes.rows[0]?.cnt ?? 0) > 0;

  const pvRes = await client.query<{
    id: string;
    plan_code: PlanCode;
    version: number;
    price_amount: number | null;
    currency: "XOF";
    price_approved: boolean;
  }>(
    `SELECT id, plan_code, version, price_amount, currency, price_approved
     FROM plan_versions
     WHERE plan_code = $1
     ORDER BY version DESC
     LIMIT 1`,
    [params.targetPlanCode],
  );
  const pv = pvRes.rows[0];
  if (!pv) {
    throw new BillingEngineError(404, "NOT_FOUND", "Version de formule cible introuvable.");
  }

  const eligibility = evaluateUpgradeOrderEligibility({
    subscriptionState: synced.subscription.state,
    currentPlanCode: synced.subscription.currentPlanCode,
    targetPlanCode: params.targetPlanCode,
    priceApproved: pv.price_approved,
    priceAmountMinor: pv.price_amount !== null ? Number(pv.price_amount) : null,
    hasPrepaidFutureCycle: synced.subscription.nextPrepaidCycle !== null,
    hasOpenOrder,
    nowUtc,
  });

  if (!eligibility.eligible) {
    throw new BillingEngineError(eligibility.httpStatus, eligibility.code, eligibility.message);
  }

  const orderReference = generateReference("ORD", nowUtc);
  const expiresAtUtc = computeOrderExpiresAtUtc(nowUtc);
  const priceSnapshot = {
    planCode: pv.plan_code,
    planVersionId: pv.id,
    version: Number(pv.version),
    amountMinor: eligibility.amountMinor,
    currency: eligibility.currency,
    priceApproved: pv.price_approved,
    provider: gateway.providerId,
    upgradeNoProrata: true,
    fromPlanCode: synced.subscription.currentPlanCode,
  };

  let insertedOrder: OrderRow;
  try {
    const orderIns = await client.query<OrderRow>(
      `INSERT INTO orders (
         restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
         order_reference, idempotency_key, request_hash, purpose, state,
         amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
         is_prepaid_future_target, price_snapshot, client_acknowledged_at, expires_at,
         created_by_user_id, version
       )
       VALUES (
         $1, $2, NULL, $3, $4,
         $5, $6, $7, 'upgrade', 'created',
         $8, 'XOF', $9::timestamptz, $10::timestamptz, $11,
         false, $12::jsonb, $13::timestamptz, $14::timestamptz,
         $15, 1
       )
       RETURNING id, restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
                 order_reference, idempotency_key, request_hash, purpose, state,
                 amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
                 is_prepaid_future_target, financial_resolution_id, client_acknowledged_at,
                 expires_at, verified_paid_at, version, created_at`,
      [
        params.restaurantId,
        synced.subscription.id,
        pv.id,
        params.targetPlanCode,
        orderReference,
        params.idempotencyKey,
        params.requestHash,
        eligibility.amountMinor,
        eligibility.periodStartsAtUtc.toISOString(),
        eligibility.periodEndsAtUtc.toISOString(),
        eligibility.targetCycleKey,
        JSON.stringify(priceSnapshot),
        nowUtc.toISOString(),
        expiresAtUtc.toISOString(),
        params.actorUserId,
      ],
    );
    insertedOrder = orderIns.rows[0]!;
  } catch (err) {
    if ((err as { code?: string })?.code === "23505") {
      throw new BillingEngineError(
        409,
        "CONFLICT",
        "Une commande concurrente ou identique existe déjà pour cet abonnement.",
      );
    }
    throw err;
  }

  const initResp = await gateway.initiateCheckout({
    idempotencyKey: `attempt:${insertedOrder.id}`,
    orderId: insertedOrder.id,
    orderReference: insertedOrder.order_reference,
    amountMinor: eligibility.amountMinor,
    currency: "XOF",
  });

  const updOrder = await client.query<OrderRow>(
    `UPDATE orders
     SET state = 'pending', version = version + 1, updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
               order_reference, idempotency_key, request_hash, purpose, state,
               amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
               is_prepaid_future_target, financial_resolution_id, client_acknowledged_at,
               expires_at, verified_paid_at, version, created_at`,
    [params.restaurantId, insertedOrder.id],
  );
  const pendingOrder = updOrder.rows[0]!;

  const attemptIns = await client.query<PaymentAttemptRow>(
    `INSERT INTO payment_attempts (
       restaurant_id, order_id, provider, provider_ref, provider_order_reference, idempotency_key,
       requested_amount_minor, currency, provider_status, checkout_url, merchant_id, version
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'XOF', 'pending', $8, $9, 1)
     RETURNING id, restaurant_id, order_id, provider, provider_ref, requested_amount_minor,
               currency, provider_status, checkout_url, merchant_id, verified_amount_minor,
               verified_at, incident_reason, version, created_at`,
    [
      params.restaurantId,
      pendingOrder.id,
      gateway.providerId,
      initResp.providerRef,
      pendingOrder.order_reference,
      `attempt:${pendingOrder.id}`,
      eligibility.amountMinor,
      initResp.checkoutUrl,
      gateway.merchantId,
    ],
  );
  const attempt = attemptIns.rows[0]!;

  await client.query(
    `INSERT INTO order_events (
       restaurant_id, order_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, 'staff', 'created', 'pending', 'upgrade_order_initiated_simulator', $4::jsonb)`,
    [
      params.restaurantId,
      pendingOrder.id,
      params.actorUserId,
      JSON.stringify({
        fromPlanCode: synced.subscription.currentPlanCode,
        targetPlanCode: params.targetPlanCode,
        amountMinor: eligibility.amountMinor,
        noProrata: true,
      }),
    ],
  );

  await client.query(
    `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
     VALUES ($1, $2, 'billing_upgrade_order_created', 'medium', 'success', $3::jsonb)`,
    [
      params.restaurantId,
      params.actorUserId,
      JSON.stringify({
        orderId: pendingOrder.id,
        orderReference: pendingOrder.order_reference,
        fromPlanCode: synced.subscription.currentPlanCode,
        targetPlanCode: params.targetPlanCode,
      }),
    ],
  );

  return {
    httpStatus: 201,
    data: {
      order: mapOrderRowToDto(pendingOrder),
      attempt: mapAttemptRowToDto(attempt),
      checkoutUrl: attempt.checkout_url,
      simulatorMode: true,
      idempotentReplay: false,
    },
  };
}

/**
 * Crée une commande de reprise (`purpose = 'admin_regularization'`) strictement adossée à un dossier
 * `financial_resolutions` à l'état `owner_acknowledged` (`DEC-028`, `DEC-058`, `DEC-059`, `DEC-076`).
 * Le cycle ne démarre JAMAIS sans paiement vérifié par webhook fournisseur.
 */
export async function createAdminRegularizationOrderInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actorUserId: string;
    financialResolutionId: string;
    idempotencyKey: string;
    requestHash: string;
    nowUtc?: Date | undefined;
  },
): Promise<{ httpStatus: 200 | 201; data: CreateRenewalOrderResponseData }> {
  const nowUtc = params.nowUtc ?? new Date();
  const gateway = getActiveJekoGateway();

  const synced = await syncAndLoadRestaurantSubscriptionInTx(client, params.restaurantId, {
    nowUtc,
    lockRestaurant: true,
  });
  if (!synced) {
    throw new BillingEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const existingOrderRes = await client.query<OrderRow>(
    `SELECT id, restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
            order_reference, idempotency_key, request_hash, purpose, state,
            amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
            is_prepaid_future_target, financial_resolution_id, client_acknowledged_at,
            expires_at, verified_paid_at, version, created_at
     FROM orders
     WHERE restaurant_id = $1 AND idempotency_key = $2
     LIMIT 1`,
    [params.restaurantId, params.idempotencyKey],
  );
  if (existingOrderRes.rows[0]) {
    const existing = existingOrderRes.rows[0];
    if (existing.request_hash !== params.requestHash) {
      throw new BillingEngineError(
        409,
        "CONFLICT",
        "Clé d'idempotence déjà utilisée avec un payload différent.",
      );
    }
    const existingAttemptRes = await client.query<PaymentAttemptRow>(
      `SELECT id, restaurant_id, order_id, provider, provider_ref, requested_amount_minor,
              currency, provider_status, checkout_url, merchant_id, verified_amount_minor,
              verified_at, incident_reason, version, created_at
       FROM payment_attempts
       WHERE restaurant_id = $1 AND order_id = $2
       ORDER BY created_at DESC
       LIMIT 1`,
      [params.restaurantId, existing.id],
    );
    const attempt = existingAttemptRes.rows[0];
    if (!attempt) {
      throw new BillingEngineError(409, "CONFLICT", "Tentative de paiement introuvable.");
    }
    return {
      httpStatus: 200,
      data: {
        order: mapOrderRowToDto(existing),
        attempt: mapAttemptRowToDto(attempt),
        checkoutUrl: attempt.checkout_url,
        simulatorMode: true,
        idempotentReplay: true,
      },
    };
  }

  if (!synced.subscription) {
    throw new BillingEngineError(422, "BUSINESS_RULE", "Aucun abonnement actif ou restreint trouvé.");
  }

  await expireStalePendingOrdersInTx(client, params.restaurantId, nowUtc);

  const openRes = await client.query<{ cnt: number }>(
    `SELECT count(*)::int AS cnt
     FROM orders
     WHERE restaurant_id = $1
       AND subscription_id = $2
       AND state IN ('created', 'pending', 'under_review')`,
    [params.restaurantId, synced.subscription.id],
  );
  if ((openRes.rows[0]?.cnt ?? 0) > 0) {
    throw new BillingEngineError(
      409,
      "CONFLICT",
      "Une commande de paiement est déjà ouverte ou en attente de vérification.",
    );
  }

  const frRes = await client.query<{
    id: string;
    status: string;
    proposal: { actionKind?: string; targetPlanCode?: PlanCode } | null;
  }>(
    `SELECT id, status, proposal
     FROM financial_resolutions
     WHERE restaurant_id = $1 AND id = $2
     FOR UPDATE`,
    [params.restaurantId, params.financialResolutionId],
  );
  const fr = frRes.rows[0];
  if (!fr) {
    throw new BillingEngineError(404, "NOT_FOUND", "Dossier de résolution financière introuvable.");
  }
  if (fr.status !== "owner_acknowledged") {
    throw new BillingEngineError(
      422,
      "BUSINESS_RULE",
      "Le dossier financier doit être formellement approuvé par le propriétaire (owner_acknowledged) avant d'initier le paiement (DEC-059).",
    );
  }
  if (fr.proposal?.actionKind !== "allow_fresh_restart_order" || !fr.proposal.targetPlanCode) {
    throw new BillingEngineError(
      422,
      "BUSINESS_RULE",
      "Ce dossier financier n'autorise pas la création d'une commande de reprise.",
    );
  }

  const targetPlanCode = fr.proposal.targetPlanCode;
  const pvRes = await client.query<{
    id: string;
    plan_code: PlanCode;
    version: number;
    price_amount: number | null;
    currency: "XOF";
    price_approved: boolean;
  }>(
    `SELECT id, plan_code, version, price_amount, currency, price_approved
     FROM plan_versions
     WHERE plan_code = $1
     ORDER BY version DESC
     LIMIT 1`,
    [targetPlanCode],
  );
  const pv = pvRes.rows[0];
  if (!pv || !pv.price_approved || pv.price_amount === null || Number(pv.price_amount) <= 0) {
    throw new BillingEngineError(
      422,
      "BUSINESS_RULE",
      "Aucun tarif commercial approuvé n'est publié pour cette formule (DEC-076). Commande de régularisation bloquée côté serveur.",
    );
  }

  const amountMinor = Number(pv.price_amount);
  const anchorDay = nowUtc.getUTCDate();
  const periodStartsAtUtc = nowUtc;
  const periodEndsAtUtc = computeAnchoredMonthlyBoundaryUtc(periodStartsAtUtc, anchorDay, 1);
  const targetCycleKey = formatUtcCycleKey(periodStartsAtUtc);
  const orderReference = generateReference("ORD", nowUtc);
  const expiresAtUtc = computeOrderExpiresAtUtc(nowUtc);

  const priceSnapshot = {
    planCode: pv.plan_code,
    planVersionId: pv.id,
    version: Number(pv.version),
    amountMinor,
    currency: "XOF",
    priceApproved: true,
    provider: gateway.providerId,
    financialResolutionId: fr.id,
    noRetroactiveBilling: true,
  };

  let insertedOrder: OrderRow;
  try {
    const orderIns = await client.query<OrderRow>(
      `INSERT INTO orders (
         restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
         order_reference, idempotency_key, request_hash, purpose, state,
         amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
         is_prepaid_future_target, financial_resolution_id, price_snapshot,
         client_acknowledged_at, expires_at, created_by_user_id, version
       )
       VALUES (
         $1, $2, NULL, $3, $4,
         $5, $6, $7, 'admin_regularization', 'created',
         $8, 'XOF', $9::timestamptz, $10::timestamptz, $11,
         false, $12, $13::jsonb,
         $14::timestamptz, $15::timestamptz, $16, 1
       )
       RETURNING id, restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
                 order_reference, idempotency_key, request_hash, purpose, state,
                 amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
                 is_prepaid_future_target, financial_resolution_id, client_acknowledged_at,
                 expires_at, verified_paid_at, version, created_at`,
      [
        params.restaurantId,
        synced.subscription.id,
        pv.id,
        targetPlanCode,
        orderReference,
        params.idempotencyKey,
        params.requestHash,
        amountMinor,
        periodStartsAtUtc.toISOString(),
        periodEndsAtUtc.toISOString(),
        targetCycleKey,
        fr.id,
        JSON.stringify(priceSnapshot),
        nowUtc.toISOString(),
        expiresAtUtc.toISOString(),
        params.actorUserId,
      ],
    );
    insertedOrder = orderIns.rows[0]!;
  } catch (err) {
    if ((err as { code?: string })?.code === "23505") {
      throw new BillingEngineError(
        409,
        "CONFLICT",
        "Une commande concurrente ou identique existe déjà pour cet abonnement.",
      );
    }
    throw err;
  }

  const initResp = await gateway.initiateCheckout({
    idempotencyKey: `attempt:${insertedOrder.id}`,
    orderId: insertedOrder.id,
    orderReference: insertedOrder.order_reference,
    amountMinor,
    currency: "XOF",
  });

  const updOrder = await client.query<OrderRow>(
    `UPDATE orders
     SET state = 'pending', version = version + 1, updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
               order_reference, idempotency_key, request_hash, purpose, state,
               amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
               is_prepaid_future_target, financial_resolution_id, client_acknowledged_at,
               expires_at, verified_paid_at, version, created_at`,
    [params.restaurantId, insertedOrder.id],
  );
  const pendingOrder = updOrder.rows[0]!;

  const attemptIns = await client.query<PaymentAttemptRow>(
    `INSERT INTO payment_attempts (
       restaurant_id, order_id, provider, provider_ref, provider_order_reference, idempotency_key,
       requested_amount_minor, currency, provider_status, checkout_url, merchant_id, version
     )
     VALUES ($1, $2, $3, $4, $5, $6, $7, 'XOF', 'pending', $8, $9, 1)
     RETURNING id, restaurant_id, order_id, provider, provider_ref, requested_amount_minor,
               currency, provider_status, checkout_url, merchant_id, verified_amount_minor,
               verified_at, incident_reason, version, created_at`,
    [
      params.restaurantId,
      pendingOrder.id,
      gateway.providerId,
      initResp.providerRef,
      pendingOrder.order_reference,
      `attempt:${pendingOrder.id}`,
      amountMinor,
      initResp.checkoutUrl,
      gateway.merchantId,
    ],
  );
  const attempt = attemptIns.rows[0]!;

  await client.query(
    `INSERT INTO order_events (
       restaurant_id, order_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, 'staff', 'created', 'pending', 'admin_regularization_order_initiated', $4::jsonb)`,
    [
      params.restaurantId,
      pendingOrder.id,
      params.actorUserId,
      JSON.stringify({ financialResolutionId: fr.id, targetPlanCode, amountMinor }),
    ],
  );

  await client.query(
    `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
     VALUES ($1, $2, 'billing_admin_regularization_order_created', 'high', 'success', $3::jsonb)`,
    [
      params.restaurantId,
      params.actorUserId,
      JSON.stringify({ orderId: pendingOrder.id, financialResolutionId: fr.id }),
    ],
  );

  return {
    httpStatus: 201,
    data: {
      order: mapOrderRowToDto(pendingOrder),
      attempt: mapAttemptRowToDto(attempt),
      checkoutUrl: attempt.checkout_url,
      simulatorMode: true,
      idempotentReplay: false,
    },
  };
}

/**
 * Liste les commandes, tentatives et documents de facturation d'un restaurant (propriétaire `billing:change`).
 */
export async function listOrdersAndBillingInTx(
  client: PoolClient,
  restaurantId: string,
  nowUtc = new Date(),
): Promise<OrdersListData> {
  await expireStalePendingOrdersInTx(client, restaurantId, nowUtc);

  const ordersRes = await client.query<OrderRow>(
    `SELECT id, restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
            order_reference, idempotency_key, request_hash, purpose, state,
            amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
            is_prepaid_future_target, client_acknowledged_at, expires_at, verified_paid_at,
            version, created_at
     FROM orders
     WHERE restaurant_id = $1
     ORDER BY created_at DESC
     LIMIT 50`,
    [restaurantId],
  );

  const attemptsRes = await client.query<PaymentAttemptRow>(
    `SELECT id, restaurant_id, order_id, provider, provider_ref, requested_amount_minor,
            currency, provider_status, checkout_url, merchant_id, verified_amount_minor,
            verified_at, incident_reason, version, created_at
     FROM payment_attempts
     WHERE restaurant_id = $1
     ORDER BY created_at DESC
     LIMIT 100`,
    [restaurantId],
  );

  const docsRes = await client.query<BillingDocumentRow>(
    `SELECT id, restaurant_id, order_id, cycle_id, document_reference, document_type,
            amount_minor, currency, fne_reference, status, legal_metadata_snapshot,
            issued_at, created_at
     FROM billing_documents
     WHERE restaurant_id = $1
     ORDER BY created_at DESC
     LIMIT 50`,
    [restaurantId],
  );

  const attemptsByOrderId: Record<string, PaymentAttemptDto[]> = {};
  for (const row of attemptsRes.rows) {
    const list = attemptsByOrderId[row.order_id] ?? [];
    list.push(mapAttemptRowToDto(row));
    attemptsByOrderId[row.order_id] = list;
  }

  return {
    restaurantId,
    simulatorMode: true,
    orders: ordersRes.rows.map(mapOrderRowToDto),
    attemptsByOrderId,
    billingDocuments: docsRes.rows.map(mapDocumentRowToDto),
  };
}

/**
 * Charge le détail complet d'une commande (avec réconciliation lecture-seule côté serveur si `reconcile = true`,
 * garantissant PAY-004 : un retour navigateur ne marque JAMAIS `paid` tant que le provider reste `pending`).
 */
export async function loadOrderDetailInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    orderId: string;
    reconcile?: boolean | undefined;
    nowUtc?: Date | undefined;
  },
): Promise<OrderDetailData | null> {
  const nowUtc = params.nowUtc ?? new Date();
  await expireStalePendingOrdersInTx(client, params.restaurantId, nowUtc);

  const orderRes = await client.query<OrderRow>(
    `SELECT id, restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
            order_reference, idempotency_key, request_hash, purpose, state,
            amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
            is_prepaid_future_target, client_acknowledged_at, expires_at, verified_paid_at,
            version, created_at
     FROM orders
     WHERE restaurant_id = $1 AND id = $2
     LIMIT 1`,
    [params.restaurantId, params.orderId],
  );
  const order = orderRes.rows[0];
  if (!order) return null;

  const attemptsRes = await client.query<PaymentAttemptRow>(
    `SELECT id, restaurant_id, order_id, provider, provider_ref, requested_amount_minor,
            currency, provider_status, checkout_url, merchant_id, verified_amount_minor,
            verified_at, incident_reason, version, created_at
     FROM payment_attempts
     WHERE restaurant_id = $1 AND order_id = $2
     ORDER BY created_at DESC`,
    [params.restaurantId, params.orderId],
  );

  let reconciledWithProvider = false;
  if (params.reconcile && order.state === "pending" && attemptsRes.rows[0]) {
    const gateway = getActiveJekoGateway();
    // Lecture serveur auprès du fournisseur (PAY-004 : si toujours pending, AUCUNE activation)
    await gateway.fetchTransactionStatus(attemptsRes.rows[0].provider_ref);
    reconciledWithProvider = true;
  }

  const eventsRes = await client.query<{
    id: string;
    actor_kind: "staff" | "provider_webhook" | "system";
    from_state: string | null;
    to_state: string;
    event_type: string;
    metadata_redacted: Record<string, unknown>;
    occurred_at: Date;
  }>(
    `SELECT id, actor_kind, from_state, to_state, event_type, metadata_redacted, occurred_at
     FROM order_events
     WHERE restaurant_id = $1 AND order_id = $2
     ORDER BY occurred_at ASC`,
    [params.restaurantId, params.orderId],
  );

  const docRes = await client.query<BillingDocumentRow>(
    `SELECT id, restaurant_id, order_id, cycle_id, document_reference, document_type,
            amount_minor, currency, fne_reference, status, legal_metadata_snapshot,
            issued_at, created_at
     FROM billing_documents
     WHERE restaurant_id = $1 AND order_id = $2
     LIMIT 1`,
    [params.restaurantId, params.orderId],
  );

  const events: OrderEventDto[] = eventsRes.rows.map((ev) => ({
    id: ev.id,
    actorKind: ev.actor_kind,
    fromState: ev.from_state,
    toState: ev.to_state,
    eventType: ev.event_type,
    metadataRedacted: ev.metadata_redacted ?? {},
    occurredAt: new Date(ev.occurred_at).toISOString(),
  }));

  return {
    order: mapOrderRowToDto(order),
    attempts: attemptsRes.rows.map(mapAttemptRowToDto),
    events,
    billingDocument: docRes.rows[0] ? mapDocumentRowToDto(docRes.rows[0]) : null,
    reconciledWithProvider,
  };
}

/**
 * Annule proprement une commande encore ouverte (`created` ou `pending`).
 */
export async function cancelOpenOrderInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    orderId: string;
    actorUserId: string;
    reason?: string | undefined;
    nowUtc?: Date | undefined;
  },
): Promise<OrderDto> {
  const nowUtc = params.nowUtc ?? new Date();
  await expireStalePendingOrdersInTx(client, params.restaurantId, nowUtc);

  const res = await client.query<OrderRow>(
    `SELECT id, restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
            order_reference, idempotency_key, request_hash, purpose, state,
            amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
            is_prepaid_future_target, client_acknowledged_at, expires_at, verified_paid_at,
            version, created_at
     FROM orders
     WHERE restaurant_id = $1 AND id = $2
     FOR UPDATE`,
    [params.restaurantId, params.orderId],
  );
  const order = res.rows[0];
  if (!order) {
    throw new BillingEngineError(404, "NOT_FOUND", "Commande introuvable.");
  }

  if (!isOrderTransitionAllowed(order.state, "canceled")) {
    throw new BillingEngineError(
      422,
      "BUSINESS_RULE",
      `Impossible d'annuler une commande dans l'état '${order.state}'.`,
    );
  }

  const upd = await client.query<OrderRow>(
    `UPDATE orders
     SET state = 'canceled', version = version + 1, updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
               order_reference, idempotency_key, request_hash, purpose, state,
               amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
               is_prepaid_future_target, client_acknowledged_at, expires_at, verified_paid_at,
               version, created_at`,
    [params.restaurantId, params.orderId],
  );

  await client.query(
    `UPDATE payment_attempts
     SET provider_status = 'failed', incident_reason = 'canceled_by_owner', version = version + 1, updated_at = now()
     WHERE restaurant_id = $1 AND order_id = $2 AND provider_status IN ('created', 'pending')`,
    [params.restaurantId, params.orderId],
  );

  await client.query(
    `INSERT INTO order_events (
       restaurant_id, order_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, 'staff', $4, 'canceled', 'order_canceled_by_owner', $5::jsonb)`,
    [
      params.restaurantId,
      params.orderId,
      params.actorUserId,
      order.state,
      JSON.stringify({ hasReason: Boolean(params.reason?.trim()) }),
    ],
  );

  return mapOrderRowToDto(upd.rows[0]!);
}

/**
 * Traitement sécurisé du webhook fournisseur Jèko (`POST /api/v1/providers/jeko/webhook`).
 * - Vérifie HMAC-SHA256 sur le CORPS BRUT exact avant tout parsing (`PAY-001`).
 * - Anti-replay par horodatage optionnel + contrainte `UNIQUE(provider, external_event_id)` (`PAY-003`).
 * - Vérifie côté serveur via `fetchTransactionStatus(providerRef)` + cohérence marchand/référence/devise/montant (`PAY-002`).
 * - Ignore les événements hors ordre sans jamais altérer un état terminal.
 * - Impute le cycle d'abonnement + crée le reçu interne `pending_fne_verification` dans une UNIQUE transaction atomique.
 */
export async function processJekoWebhook(params: {
  pool: Pool;
  rawBody: string;
  signatureHeader: string | null;
  eventHeader?: string | null;
  timestampHeader: string | null;
  nowUtc?: Date | undefined;
}): Promise<{ httpStatus: number; data?: WebhookProcessResponseData; error?: { code: BillingEngineError["code"]; message: string } }> {
  const nowUtc = params.nowUtc ?? new Date();
  const gateway = getActiveJekoGateway();
  const payloadDigest = sha256Hex(params.rawBody);

  // 1. Authentification HMAC sur le CORPS BRUT exact (PAY-001)
  const signatureValid =
    typeof params.signatureHeader === "string" &&
    gateway.verifyWebhookSignature(params.rawBody, params.signatureHeader);

  if (!signatureValid) {
    const rejectedEventId = `invalid-sig:${payloadDigest.slice(0, 32)}:${randomBytes(4).toString("hex")}`;
    await withWebhookIngestTransaction(params.pool, async (client) => {
      await client.query(
        `INSERT INTO payment_events (
           restaurant_id, payment_attempt_id, provider, external_event_id,
           event_type, signature_valid, payload_digest, process_status, metadata_redacted
         )
         VALUES (NULL, NULL, $1, $2, 'signature_rejected', false, $3, 'rejected_signature', $4::jsonb)
         ON CONFLICT (provider, external_event_id) DO NOTHING`,
        [
          gateway.providerId,
          rejectedEventId,
          payloadDigest,
          JSON.stringify({ reason: "invalid_hmac_signature" }),
        ],
      );
    });
    return {
      httpStatus: 401,
      error: {
        code: "AUTH_REQUIRED",
        message: "Signature HMAC webhook invalide ou absente (PAY-001).",
      },
    };
  }

  // 2. Fenêtre anti-replay si en-tête d'horodatage fourni
  if (params.timestampHeader) {
    const parsedTs = Number(params.timestampHeader);
    if (!Number.isFinite(parsedTs)) {
      return {
        httpStatus: 400,
        error: { code: "INVALID_INPUT", message: "En-tête d'horodatage webhook invalide." },
      };
    }
    const tsMs = parsedTs > 1e12 ? parsedTs : parsedTs * 1000;
    const skewSeconds = Math.abs(nowUtc.getTime() - tsMs) / 1000;
    if (skewSeconds > BILLING_POLICY_V42.webhookMaxSkewSeconds) {
      return {
        httpStatus: 400,
        error: {
          code: "INVALID_INPUT",
          message: "Horodatage webhook hors fenêtre anti-rejeu autorisée.",
        },
      };
    }
  }

  // 3. Parsing et validation stricte du schéma
  let rawJson: unknown;
  try {
    rawJson = JSON.parse(params.rawBody);
  } catch {
    return {
      httpStatus: 400,
      error: { code: "INVALID_INPUT", message: "Corps JSON webhook invalide." },
    };
  }

  let payload: {
    eventId: string;
    eventType: "payment.succeeded" | "payment.failed" | "payment.expired" | "payment.pending";
    providerRef: string;
    orderReference: string;
    merchantId: string;
    amountMinor: number;
    currency: string;
    occurredAt?: string | undefined;
    simulatorProviderStatus?: "pending" | "verified_paid" | "failed" | "expired" | "uncertain" | undefined;
    simulatorProviderAmountMinor?: number | undefined;
    simulatorProviderCurrency?: string | undefined;
  };

  if (gateway instanceof JekoLiveGateway) {
    const liveParsed = parseLiveJekoWebhookPayload(rawJson, params.eventHeader, {
      merchantId: gateway.merchantId,
      amountMultiplier: gateway.amountMultiplier,
    });
    if (!liveParsed) {
      const invalidEventId = `invalid-schema:${payloadDigest.slice(0, 32)}:${randomBytes(4).toString("hex")}`;
      await withWebhookIngestTransaction(params.pool, async (client) => {
        await client.query(
          `INSERT INTO payment_events (
             restaurant_id, payment_attempt_id, provider, external_event_id,
             event_type, signature_valid, payload_digest, process_status, metadata_redacted
           )
           VALUES (NULL, NULL, $1, $2, 'schema_rejected', true, $3, 'rejected_invalid', $4::jsonb)
           ON CONFLICT (provider, external_event_id) DO NOTHING`,
          [
            gateway.providerId,
            invalidEventId,
            payloadDigest,
            JSON.stringify({ reason: "invalid_live_jeko_payload" }),
          ],
        );
      });
      return {
        httpStatus: 400,
        error: { code: "INVALID_INPUT", message: "Charge utile webhook Jèko invalide." },
      };
    }
    payload = {
      eventId: liveParsed.eventId,
      eventType: liveParsed.eventType,
      providerRef: liveParsed.lookupRef,
      orderReference: liveParsed.orderReference,
      merchantId: liveParsed.merchantId,
      amountMinor: liveParsed.amountMinor,
      currency: liveParsed.currency,
      occurredAt: liveParsed.occurredAt,
    };
  } else {
    const parsed = jekoWebhookPayloadSchema.safeParse(rawJson);
    if (!parsed.success) {
      const invalidEventId = `invalid-schema:${payloadDigest.slice(0, 32)}:${randomBytes(4).toString("hex")}`;
      await withWebhookIngestTransaction(params.pool, async (client) => {
        await client.query(
          `INSERT INTO payment_events (
             restaurant_id, payment_attempt_id, provider, external_event_id,
             event_type, signature_valid, payload_digest, process_status, metadata_redacted
           )
           VALUES (NULL, NULL, $1, $2, 'schema_rejected', true, $3, 'rejected_invalid', $4::jsonb)
           ON CONFLICT (provider, external_event_id) DO NOTHING`,
          [
            gateway.providerId,
            invalidEventId,
            payloadDigest,
            JSON.stringify({ issueCount: parsed.error.issues.length }),
          ],
        );
      });
      return {
        httpStatus: 400,
        error: { code: "INVALID_INPUT", message: "Charge utile webhook non conforme au contrat." },
      };
    }
    payload = parsed.data;
  }

  // 4. Résolution cloisonnée RLS du tenant propriétaire de la référence fournisseur
  const lookup = await withPaymentWebhookLookup(params.pool, payload.providerRef, async (client) => {
    const res = await client.query<{
      id: string;
      restaurant_id: string;
      order_id: string;
      requested_amount_minor: number;
    }>(
      `SELECT id, restaurant_id, order_id, requested_amount_minor
       FROM payment_attempts
       WHERE provider = $1 AND (provider_ref = $2 OR provider_order_reference = $2)
       LIMIT 1`,
      [gateway.providerId, payload.providerRef],
    );
    return res.rows[0] ?? null;
  });

  if (!lookup) {
    await withWebhookIngestTransaction(params.pool, async (client) => {
      await client.query(
        `INSERT INTO payment_events (
           restaurant_id, payment_attempt_id, provider, external_event_id,
           event_type, signature_valid, payload_digest, process_status, metadata_redacted
         )
         VALUES (NULL, NULL, $1, $2, $3, true, $4, 'unknown_reference', $5::jsonb)
         ON CONFLICT (provider, external_event_id) DO NOTHING`,
        [
          gateway.providerId,
          payload.eventId,
          payload.eventType,
          payloadDigest,
          JSON.stringify({ providerRefPresent: true }),
        ],
      );
    });
    return {
      httpStatus: 404,
      error: { code: "NOT_FOUND", message: "Référence de paiement inconnue." },
    };
  }

  // En mode simulateur local STRICTEMENT confiné (APP_ENV in ['local', 'test']), applique la directive de test
  if (gateway instanceof JekoLocalSimulator && payload.simulatorProviderStatus !== undefined) {
    assertJekoSimulatorAllowed(process.env);
    gateway.setSimulatedOutcome(payload.providerRef, {
      status: payload.simulatorProviderStatus,
      verifiedAmountMinor:
        payload.simulatorProviderAmountMinor ?? Number(lookup.requested_amount_minor),
      currency: (payload.simulatorProviderCurrency ?? "XOF") as "XOF",
      orderId: lookup.order_id,
    });
  }

  // 5. Transaction atomique verrouillée dans l'ordre canonique : restaurant -> subscription -> order -> attempt
  const outcome = await withTenantTransaction<WebhookProcessResponseData>(
    params.pool,
    lookup.restaurant_id,
    async (client) => {
      const synced = await syncAndLoadRestaurantSubscriptionInTx(client, lookup.restaurant_id, {
        nowUtc,
        lockRestaurant: true,
      });
      if (!synced || !synced.subscription) {
        throw new BillingEngineError(404, "NOT_FOUND", "Abonnement introuvable pour ce restaurant.");
      }

      const orderRes = await client.query<OrderRow>(
        `SELECT id, restaurant_id, subscription_id, cycle_id, plan_version_id, plan_code,
                order_reference, idempotency_key, request_hash, purpose, state,
                amount_minor, currency, period_starts_at, period_ends_at, target_cycle_key,
                is_prepaid_future_target, financial_resolution_id, client_acknowledged_at,
                expires_at, verified_paid_at, version, created_at
         FROM orders
         WHERE restaurant_id = $1 AND id = $2
         FOR UPDATE`,
        [lookup.restaurant_id, lookup.order_id],
      );
      const order = orderRes.rows[0];
      if (!order) {
        throw new BillingEngineError(404, "NOT_FOUND", "Commande introuvable.");
      }

      const attemptRes = await client.query<PaymentAttemptRow>(
        `SELECT id, restaurant_id, order_id, provider, provider_ref, requested_amount_minor,
                currency, provider_status, checkout_url, merchant_id, verified_amount_minor,
                verified_at, incident_reason, version, created_at
         FROM payment_attempts
         WHERE restaurant_id = $1 AND id = $2
         FOR UPDATE`,
        [lookup.restaurant_id, lookup.id],
      );
      const attempt = attemptRes.rows[0];
      if (!attempt) {
        throw new BillingEngineError(404, "NOT_FOUND", "Tentative de paiement introuvable.");
      }

      // Déduplication atomique par contrainte UNIQUE(provider, external_event_id) — PAY-003
      const eventInsert = await client.query<{ id: string }>(
        `INSERT INTO payment_events (
           restaurant_id, payment_attempt_id, provider, external_event_id,
           event_type, signature_valid, payload_digest, process_status, metadata_redacted
         )
         VALUES ($1, $2, $3, $4, $5, true, $6, 'processed', $7::jsonb)
         ON CONFLICT (provider, external_event_id) DO NOTHING
         RETURNING id`,
        [
          lookup.restaurant_id,
          attempt.id,
          gateway.providerId,
          payload.eventId,
          payload.eventType,
          payloadDigest,
          JSON.stringify({ orderReference: payload.orderReference, eventType: payload.eventType }),
        ],
      );

      if (!eventInsert.rows[0]) {
        return {
          processed: false,
          status: "duplicate_ignored",
          orderId: order.id,
          orderState: order.state,
          cycleId: order.cycle_id,
        };
      }

      // Vérification serveur auprès du fournisseur (source de vérité — 05_Machines_a_etats §5, 08_Paiement §2.7)
      const providerCheck = await gateway.fetchTransactionStatus(attempt.provider_ref);
      const decision = reconcileWebhookWithProviderStatus({
        currentOrderState: order.state,
        expectedAmountMinor: Number(order.amount_minor),
        expectedCurrency: order.currency,
        expectedMerchantId: attempt.merchant_id,
        expectedOrderReference: order.order_reference,
        webhookEventType: payload.eventType,
        webhookAmountMinor: payload.amountMinor,
        webhookCurrency: payload.currency,
        webhookMerchantId: payload.merchantId,
        webhookOrderReference: payload.orderReference,
        providerVerifiedStatus: providerCheck.status,
        providerVerifiedAmountMinor: providerCheck.verifiedAmountMinor,
        providerVerifiedCurrency:
          payload.simulatorProviderCurrency ?? providerCheck.currency,
      });

      if (decision.decision === "ignored_out_of_order") {
        await client.query(
          `INSERT INTO order_events (
             restaurant_id, order_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
           )
           VALUES ($1, $2, NULL, 'provider_webhook', $3, $3, 'webhook_ignored_out_of_order', $4::jsonb)`,
          [
            lookup.restaurant_id,
            order.id,
            order.state,
            JSON.stringify({ externalEventId: payload.eventId, reason: decision.reason }),
          ],
        );
        return {
          processed: false,
          status: "ignored_out_of_order",
          orderId: order.id,
          orderState: order.state,
          cycleId: order.cycle_id,
        };
      }

      if (decision.decision === "under_review_mismatch") {
        await client.query(
          `UPDATE orders
           SET state = 'under_review', version = version + 1, updated_at = now()
           WHERE restaurant_id = $1 AND id = $2`,
          [lookup.restaurant_id, order.id],
        );
        await client.query(
          `UPDATE payment_attempts
           SET provider_status = 'under_review',
               verified_amount_minor = $3,
               provider_payload_digest = $4,
               incident_reason = $5,
               version = version + 1,
               updated_at = now()
           WHERE restaurant_id = $1 AND id = $2`,
          [
            lookup.restaurant_id,
            attempt.id,
            providerCheck.verifiedAmountMinor,
            payloadDigest,
            decision.reason,
          ],
        );
        await client.query(
          `INSERT INTO order_events (
             restaurant_id, order_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
           )
           VALUES ($1, $2, NULL, 'provider_webhook', $3, 'under_review', 'payment_reconciliation_mismatch', $4::jsonb)`,
          [
            lookup.restaurant_id,
            order.id,
            order.state,
            JSON.stringify({ externalEventId: payload.eventId, reason: decision.reason }),
          ],
        );
        await client.query(
          `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
           VALUES ($1, NULL, 'payment_reconciliation_mismatch', 'high', 'denied', $2::jsonb)`,
          [
            lookup.restaurant_id,
            JSON.stringify({ orderId: order.id, reason: decision.reason }),
          ],
        );
        return {
          processed: true,
          status: "under_review_mismatch",
          orderId: order.id,
          orderState: "under_review",
          cycleId: null,
        };
      }

      if (decision.decision === "mark_failed" || decision.decision === "mark_expired") {
        const targetState: OrderStateDto =
          decision.decision === "mark_failed" ? "failed" : "expired";
        await client.query(
          `UPDATE orders
           SET state = $3, version = version + 1, updated_at = now()
           WHERE restaurant_id = $1 AND id = $2`,
          [lookup.restaurant_id, order.id, targetState],
        );
        await client.query(
          `UPDATE payment_attempts
           SET provider_status = $3,
               provider_payload_digest = $4,
               incident_reason = $5,
               version = version + 1,
               updated_at = now()
           WHERE restaurant_id = $1 AND id = $2`,
          [lookup.restaurant_id, attempt.id, targetState, payloadDigest, decision.reason],
        );
        await client.query(
          `INSERT INTO order_events (
             restaurant_id, order_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
           )
           VALUES ($1, $2, NULL, 'provider_webhook', $3, $4, $5, $6::jsonb)`,
          [
            lookup.restaurant_id,
            order.id,
            order.state,
            targetState,
            targetState === "failed" ? "payment_failed_confirmed" : "payment_expired_confirmed",
            JSON.stringify({ externalEventId: payload.eventId }),
          ],
        );
        return {
          processed: true,
          status: "processed",
          orderId: order.id,
          orderState: targetState,
          cycleId: null,
        };
      }

      if (decision.decision === "keep_pending") {
        return {
          processed: true,
          status: "pending",
          orderId: order.id,
          orderState: order.state,
          cycleId: order.cycle_id,
        };
      }

      // === IMPUTATION ATOMIQUE UNIQUE `verified_paid` (cycle + abonnement + document FNE pending) ===
      if (order.cycle_id !== null) {
        return {
          processed: false,
          status: "duplicate_ignored",
          orderId: order.id,
          orderState: order.state,
          cycleId: order.cycle_id,
        };
      }

      // Vérifie l'invariant DEC-048 avant d'insérer un cycle futur prépayé
      if (order.is_prepaid_future_target && synced.subscription.nextPrepaidCycle !== null) {
        throw new BillingEngineError(
          409,
          "CONFLICT",
          "Un cycle futur prépayé existe déjà pour cet abonnement (DEC-048).",
        );
      }

      const cycleIns = await client.query<{ id: string }>(
        `INSERT INTO subscription_cycles (
           restaurant_id, subscription_id, plan_version_id, plan_code,
           cycle_key, starts_at, ends_at, paid_state, paid_at, is_prepaid_future
         )
         VALUES ($1, $2, $3, $4, $5, $6::timestamptz, $7::timestamptz, $8, $9::timestamptz, $10)
         RETURNING id`,
        [
          lookup.restaurant_id,
          order.subscription_id,
          order.plan_version_id,
          order.plan_code,
          order.target_cycle_key,
          new Date(order.period_starts_at).toISOString(),
          new Date(order.period_ends_at).toISOString(),
          order.is_prepaid_future_target ? "prepaid_future" : "paid",
          nowUtc.toISOString(),
          order.is_prepaid_future_target,
        ],
      );
      const newCycleId = cycleIns.rows[0]!.id;

      const prevSubState = synced.subscription.state;
      if (order.is_prepaid_future_target) {
        // Renouvellement anticipé PLAN-009 / DEC-026 : ne raccourcit jamais le cycle actif courant
        await client.query(
          `UPDATE subscriptions
           SET next_prepaid_cycle_id = $3,
               version = version + 1,
               updated_at = now()
           WHERE restaurant_id = $1 AND id = $2`,
          [lookup.restaurant_id, order.subscription_id, newCycleId],
        );
      } else {
        const nextAnchorDay =
          order.purpose === "trial_conversion" ||
          order.purpose === "upgrade" ||
          order.purpose === "admin_regularization"
            ? new Date(order.period_starts_at).getUTCDate()
            : synced.subscription.billingAnchorDay;

        await client.query(
          `UPDATE subscriptions
           SET state = 'active',
               payment_status = 'paid',
               current_plan_code = $3,
               current_plan_version_id = $4,
               scheduled_plan_code = NULL,
               scheduled_plan_version_id = NULL,
               billing_anchor_day = $5,
               current_cycle_id = $6,
               version = version + 1,
               updated_at = now()
           WHERE restaurant_id = $1 AND id = $2`,
          [
            lookup.restaurant_id,
            order.subscription_id,
            order.plan_code,
            order.plan_version_id,
            nextAnchorDay,
            newCycleId,
          ],
        );

        await client.query(
          `UPDATE restaurants
           SET current_plan_code = $2,
               quota_cycle_anchor_day = $3,
               updated_at = now()
           WHERE id = $1`,
          [lookup.restaurant_id, order.plan_code, nextAnchorDay],
        );

        // Si un upgrade immédiat est confirmé payé, annule proprement toute descente programmée antérieure
        if (order.purpose === "upgrade") {
          await client.query(
            `UPDATE plan_change_requests
             SET state = 'canceled',
                 canceled_at = $3::timestamptz,
                 reconciliation_summary = reconciliation_summary || '{"canceledByVerifiedUpgrade":true}'::jsonb,
                 version = version + 1,
                 updated_at = now()
             WHERE restaurant_id = $1 AND subscription_id = $2 AND state = 'scheduled'`,
            [lookup.restaurant_id, order.subscription_id, nowUtc.toISOString()],
          );
        }

        // Si une régularisation admin approuvée est confirmée payée par webhook, clôt le dossier financier automatiquement
        if (order.purpose === "admin_regularization" && order.financial_resolution_id) {
          const frUpd = await client.query<{ id: string }>(
            `UPDATE financial_resolutions
             SET status = 'closed_resolved',
                 closed_reason = 'Nouveau cycle activé après paiement vérifié par webhook fournisseur (sans facturation rétroactive).',
                 closed_at = $3::timestamptz,
                 version = version + 1,
                 updated_at = now()
             WHERE restaurant_id = $1
               AND id = $2
               AND status = 'owner_acknowledged'
             RETURNING id`,
            [lookup.restaurant_id, order.financial_resolution_id, nowUtc.toISOString()],
          );
          if (frUpd.rows[0]) {
            await client.query(
              `INSERT INTO financial_resolution_events (
                 restaurant_id, resolution_id, actor_user_id, actor_kind,
                 from_status, to_status, event_type, metadata_redacted
               )
               VALUES ($1, $2, NULL, 'system', 'owner_acknowledged', 'closed_resolved', 'resolution_closed_on_verified_payment', $3::jsonb)`,
              [
                lookup.restaurant_id,
                order.financial_resolution_id,
                JSON.stringify({ orderId: order.id, cycleId: newCycleId }),
              ],
            );
          }
        }
      }

      await client.query(
        `UPDATE orders
         SET state = 'verified_paid',
             cycle_id = $3,
             verified_paid_at = $4::timestamptz,
             version = version + 1,
             updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [lookup.restaurant_id, order.id, newCycleId, nowUtc.toISOString()],
      );

      await client.query(
        `UPDATE payment_attempts
         SET provider_status = 'verified_paid',
             verified_amount_minor = $3,
             verified_at = $4::timestamptz,
             provider_payload_digest = $5,
             version = version + 1,
             updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [
          lookup.restaurant_id,
          attempt.id,
          providerCheck.verifiedAmountMinor,
          nowUtc.toISOString(),
          payloadDigest,
        ],
      );

      // Registre de facturation interne (08_Paiement §3 — AUCUNE facture FNE fictive !)
      const docRef = generateReference("DOC", nowUtc);
      const docIns = await client.query<{ id: string }>(
        `INSERT INTO billing_documents (
           restaurant_id, order_id, cycle_id, document_reference, document_type,
           amount_minor, currency, fne_reference, status, legal_metadata_snapshot, issued_at
         )
         VALUES ($1, $2, $3, $4, 'subscription_receipt_pending_fne', $5, 'XOF', NULL, 'pending_fne_verification', $6::jsonb, NULL)
         ON CONFLICT (restaurant_id, order_id) DO NOTHING
         RETURNING id`,
        [
          lookup.restaurant_id,
          order.id,
          newCycleId,
          docRef,
          Number(order.amount_minor),
          JSON.stringify({
            orderReference: order.order_reference,
            planCode: order.plan_code,
            periodStartsAt: new Date(order.period_starts_at).toISOString(),
            periodEndsAt: new Date(order.period_ends_at).toISOString(),
            notAFiscalFneInvoice: true,
            pendingLegalChecks: [
              "Immatriculation et régime fiscal de l'exploitant (DEC-077)",
              "Inscription et intégration FNE DGI Côte d'Ivoire (08_Paiement §3)",
              "Mentions légales de facturation validées par conseil fiscal",
            ],
          }),
        ],
      );

      await client.query(
        `INSERT INTO subscription_events (
           restaurant_id, subscription_id, actor_user_id, actor_kind,
           from_state, to_state, event_type, metadata_redacted
         )
         VALUES ($1, $2, NULL, 'system', $3, $4, $5, $6::jsonb)`,
        [
          lookup.restaurant_id,
          order.subscription_id,
          prevSubState,
          order.is_prepaid_future_target ? prevSubState : "active",
          order.is_prepaid_future_target
            ? "prepaid_future_cycle_paid"
            : "subscription_cycle_verified_paid",
          JSON.stringify({
            orderId: order.id,
            orderReference: order.order_reference,
            cycleId: newCycleId,
            cycleKey: order.target_cycle_key,
          }),
        ],
      );

      await client.query(
        `INSERT INTO order_events (
           restaurant_id, order_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
         )
         VALUES ($1, $2, NULL, 'provider_webhook', $3, 'verified_paid', 'payment_verified_and_cycle_credited', $4::jsonb)`,
        [
          lookup.restaurant_id,
          order.id,
          order.state,
          JSON.stringify({
            externalEventId: payload.eventId,
            cycleId: newCycleId,
            billingDocumentId: docIns.rows[0]?.id ?? null,
          }),
        ],
      );

      await client.query(
        `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
         VALUES ($1, NULL, 'payment_verified_paid', 'medium', 'success', $2::jsonb)`,
        [
          lookup.restaurant_id,
          JSON.stringify({ orderId: order.id, cycleId: newCycleId, provider: gateway.providerId }),
        ],
      );

      return {
        processed: true,
        status: "processed",
        orderId: order.id,
        orderState: "verified_paid",
        cycleId: newCycleId,
        billingDocumentId: docIns.rows[0]?.id ?? null,
      };
    },
  );

  return { httpStatus: 200, data: outcome };
}
