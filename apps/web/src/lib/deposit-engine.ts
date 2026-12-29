import "server-only";
import { recordAuditEventNonBlockingInTx } from "@/lib/audit-engine";
import {
  computeRequiredDepositAmountXof,
  ensurePendingDepositForNewReservationInTx,
  hasDepositSchemaInTx,
  isDepositSimulatorAvailable,
  loadPublicDepositPolicyInTx,
  loadReservationDepositSummaryInTx,
  mapDepositRowToSummary,
  normalizeDepositCutoff,
  normalizeDepositMode,
  type DepositRowRecord,
} from "@/lib/deposit-policy-db";
import {
  decryptMerchantSecret,
  encryptMerchantSecret,
  maskMerchantIdentifier,
} from "@/lib/merchant-secret-crypto";
import {
  enqueueNotificationOutboxInTx,
  flushLiveEmailOutboxBestEffort,
} from "@/lib/notification-engine";
import {
  assertJekoSimulatorAllowed,
  getJekoPaymentGateway,
} from "@/lib/payment-provider";
import { actorHasPermission, hashToken, type TenantActor } from "@/lib/rbac";
import { transitionReservationInTransaction } from "@/lib/reservation-engine";
import type {
  DepositPaymentMethodDto,
  DepositSettingsData,
  DepositStateDto,
  PutDepositSettingsBody,
  ReservationDepositSummaryDto,
} from "@ros/contracts";
import {
  withReservationTokenLookup,
  withTenantTransaction,
  type Pool,
  type PoolClient,
} from "@ros/db";
import {
  buildNotificationEventKey,
  isPrivateTokenExpired,
  type ReservationState,
} from "@ros/domain";
import {
  JekoLiveGateway,
  JekoProductionBlockedError,
  parseLiveJekoWebhookPayload,
  type JekoGatewayPort,
} from "@ros/providers";

export class DepositEngineError extends Error {
  readonly status: number;
  readonly code:
    | "INVALID_INPUT"
    | "FORBIDDEN"
    | "NOT_FOUND"
    | "CONFLICT"
    | "LINK_EXPIRED"
    | "BUSINESS_RULE"
    | "PROVIDER_UNAVAILABLE";

  constructor(
    status: number,
    code: DepositEngineError["code"],
    message: string,
  ) {
    super(message);
    this.name = "DepositEngineError";
    this.status = status;
    this.code = code;
  }
}

export {
  computeRequiredDepositAmountXof,
  ensurePendingDepositForNewReservationInTx,
  hasDepositSchemaInTx,
  isDepositSimulatorAvailable,
  loadPublicDepositPolicyInTx,
  loadReservationDepositSummaryInTx,
};

type DepositRow = DepositRowRecord;
const mapDepositSummary = mapDepositRowToSummary;
const normalizeCutoff = normalizeDepositCutoff;
const normalizeMode = normalizeDepositMode;

function resolveAppBaseUrl(): string {
  return (
    process.env.APP_URL?.trim().replace(/\/+$/, "") ||
    process.env.BETTER_AUTH_URL?.trim().replace(/\/+$/, "") ||
    "http://localhost:3000"
  );
}

export function buildRestaurantDepositWebhookUrl(restaurantId: string): string {
  return `${resolveAppBaseUrl()}/api/v1/providers/jeko/deposits/${restaurantId}/webhook`;
}

export async function getDepositSettingsInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
): Promise<DepositSettingsData> {
  if (
    !actor.isPrimaryOwner &&
    !actorHasPermission(actor, "payment_method:manage") &&
    !actorHasPermission(actor, "billing:change") &&
    !actorHasPermission(actor, "schedule:write")
  ) {
    throw new DepositEngineError(403, "FORBIDDEN", "Droits insuffisants.");
  }

  const migrationReady = await hasDepositSchemaInTx(client);
  const simulatorMode = isDepositSimulatorAvailable();
  const webhookUrl = buildRestaurantDepositWebhookUrl(restaurantId);

  if (!migrationReady) {
    return {
      restaurantId,
      depositEnabled: false,
      depositMinPartySize: 6,
      depositMode: "per_guest",
      depositAmountXof: 5000,
      depositRefundCutoffHours: 24,
      jekoStoreIdMasked: null,
      jekoApiKeyIdMasked: null,
      hasJekoApiKey: false,
      hasJekoWebhookSecret: false,
      webhookUrl,
      simulatorMode,
      migrationReady: false,
    };
  }

  const res = await client.query<{
    deposit_enabled: boolean;
    deposit_min_party_size: number;
    deposit_mode: string;
    deposit_amount_xof: number;
    deposit_refund_cutoff_hours: number;
    deposit_jeko_store_id: string | null;
    deposit_jeko_api_key_id: string | null;
    deposit_jeko_api_key_enc: string | null;
    deposit_jeko_webhook_secret_enc: string | null;
  }>(
    `SELECT deposit_enabled, deposit_min_party_size, deposit_mode,
            deposit_amount_xof, deposit_refund_cutoff_hours,
            deposit_jeko_store_id, deposit_jeko_api_key_id,
            deposit_jeko_api_key_enc, deposit_jeko_webhook_secret_enc
     FROM restaurants
     WHERE id = $1
     LIMIT 1`,
    [restaurantId],
  );
  const row = res.rows[0];
  if (!row) {
    throw new DepositEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  return {
    restaurantId,
    depositEnabled: Boolean(row.deposit_enabled),
    depositMinPartySize: Number(row.deposit_min_party_size),
    depositMode: normalizeMode(row.deposit_mode),
    depositAmountXof: Number(row.deposit_amount_xof),
    depositRefundCutoffHours: normalizeCutoff(row.deposit_refund_cutoff_hours),
    jekoStoreIdMasked: maskMerchantIdentifier(row.deposit_jeko_store_id),
    jekoApiKeyIdMasked: maskMerchantIdentifier(row.deposit_jeko_api_key_id),
    hasJekoApiKey: Boolean(row.deposit_jeko_api_key_enc),
    hasJekoWebhookSecret: Boolean(row.deposit_jeko_webhook_secret_enc),
    webhookUrl,
    simulatorMode,
    migrationReady: true,
  };
}

export async function updateDepositSettingsInTx(
  client: PoolClient,
  restaurantId: string,
  actor: TenantActor,
  body: PutDepositSettingsBody,
): Promise<DepositSettingsData> {
  const wantsCredentialUpdate = Boolean(
    body.jekoStoreId !== undefined ||
      body.jekoApiKeyId !== undefined ||
      body.jekoApiKey !== undefined ||
      body.jekoWebhookSecret !== undefined,
  );

  if (
    wantsCredentialUpdate &&
    !actor.isPrimaryOwner &&
    !actorHasPermission(actor, "payment_method:manage") &&
    !actorHasPermission(actor, "integration_secret:manage")
  ) {
    throw new DepositEngineError(
      403,
      "FORBIDDEN",
      "Seul le propriétaire principal peut configurer les clés marchandes Jèko de l'établissement.",
    );
  }

  if (
    !actor.isPrimaryOwner &&
    !actorHasPermission(actor, "schedule:write") &&
    !actorHasPermission(actor, "payment_method:manage")
  ) {
    throw new DepositEngineError(
      403,
      "FORBIDDEN",
      "Droits insuffisants pour modifier la politique d'acompte.",
    );
  }

  const migrationReady = await hasDepositSchemaInTx(client);
  if (!migrationReady) {
    throw new DepositEngineError(
      422,
      "BUSINESS_RULE",
      "Appliquez la migration SQL 0020 sur PostgreSQL pour enregistrer la politique d'acompte.",
    );
  }

  const existingRes = await client.query<{
    deposit_jeko_store_id: string | null;
    deposit_jeko_api_key_id: string | null;
    deposit_jeko_api_key_enc: string | null;
    deposit_jeko_webhook_secret_enc: string | null;
  }>(
    `SELECT deposit_jeko_store_id, deposit_jeko_api_key_id,
            deposit_jeko_api_key_enc, deposit_jeko_webhook_secret_enc
     FROM restaurants
     WHERE id = $1
     FOR UPDATE`,
    [restaurantId],
  );
  const existing = existingRes.rows[0];
  if (!existing) {
    throw new DepositEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const nextStoreId =
    body.jekoStoreId === "__CLEAR__"
      ? null
      : body.jekoStoreId?.trim()
        ? body.jekoStoreId.trim()
        : existing.deposit_jeko_store_id;

  const nextApiKeyId =
    body.jekoApiKeyId === "__CLEAR__"
      ? null
      : body.jekoApiKeyId?.trim()
        ? body.jekoApiKeyId.trim()
        : existing.deposit_jeko_api_key_id;

  const nextApiKeyEnc =
    body.jekoApiKey === "__CLEAR__"
      ? null
      : body.jekoApiKey?.trim()
        ? encryptMerchantSecret(body.jekoApiKey.trim())
        : existing.deposit_jeko_api_key_enc;

  const nextWebhookSecretEnc =
    body.jekoWebhookSecret === "__CLEAR__"
      ? null
      : body.jekoWebhookSecret?.trim()
        ? encryptMerchantSecret(body.jekoWebhookSecret.trim())
        : existing.deposit_jeko_webhook_secret_enc;

  const simulatorMode = isDepositSimulatorAvailable();
  const hasCompleteKeys = Boolean(
    nextStoreId && nextApiKeyId && nextApiKeyEnc && nextWebhookSecretEnc,
  );

  if (body.depositEnabled && !hasCompleteKeys && !simulatorMode) {
    throw new DepositEngineError(
      422,
      "BUSINESS_RULE",
      "Renseignez vos 4 identifiants marchands Jèko (Store ID, API Key ID, API Key, Webhook Secret) avant d'activer l'acompte en ligne.",
    );
  }

  await client.query(
    `UPDATE restaurants
     SET deposit_enabled = $2,
         deposit_min_party_size = $3,
         deposit_mode = $4,
         deposit_amount_xof = $5,
         deposit_refund_cutoff_hours = $6,
         deposit_jeko_store_id = $7,
         deposit_jeko_api_key_id = $8,
         deposit_jeko_api_key_enc = $9,
         deposit_jeko_webhook_secret_enc = $10,
         updated_at = now()
     WHERE id = $1`,
    [
      restaurantId,
      body.depositEnabled,
      body.depositMinPartySize,
      body.depositMode,
      body.depositAmountXof,
      body.depositRefundCutoffHours,
      nextStoreId,
      nextApiKeyId,
      nextApiKeyEnc,
      nextWebhookSecretEnc,
    ],
  );

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId,
    actorUserId: actor.userId,
    actorKind: actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "sensitive_settings",
    action: "restaurant.deposit_settings.updated",
    objectKind: "restaurant",
    objectId: restaurantId,
    diff: {
      depositEnabled: body.depositEnabled,
      depositMinPartySize: body.depositMinPartySize,
      depositMode: body.depositMode,
      depositAmountXof: body.depositAmountXof,
      depositRefundCutoffHours: body.depositRefundCutoffHours,
      hasCompleteJekoKeys: hasCompleteKeys,
    },
  });

  return getDepositSettingsInTx(client, restaurantId, actor);
}

function buildRestaurantJekoGateway(params: {
  storeId: string | null;
  apiKeyId: string | null;
  apiKeyEnc: string | null;
  webhookSecretEnc: string | null;
  paymentMethod?: DepositPaymentMethodDto;
}): { gateway: JekoGatewayPort; amountMultiplier: number } {
  if (
    params.storeId &&
    params.apiKeyId &&
    params.apiKeyEnc &&
    params.webhookSecretEnc &&
    !isDepositSimulatorAvailable()
  ) {
    const apiBaseUrl = process.env.JEKO_API_BASE_URL?.trim() ?? "";
    if (!apiBaseUrl) {
      throw new DepositEngineError(
        503,
        "PROVIDER_UNAVAILABLE",
        "JEKO_API_BASE_URL non configuré sur le serveur.",
      );
    }
    const mult = process.env.JEKO_AMOUNT_MULTIPLIER?.trim()
      ? Number.parseInt(process.env.JEKO_AMOUNT_MULTIPLIER.trim(), 10)
      : 100;
    const live = new JekoLiveGateway({
      apiKey: decryptMerchantSecret(params.apiKeyEnc),
      apiKeyId: params.apiKeyId,
      apiBaseUrl,
      storeId: params.storeId,
      webhookSecret: decryptMerchantSecret(params.webhookSecretEnc),
      appBaseUrl: resolveAppBaseUrl(),
      defaultPaymentMethod: params.paymentMethod ?? "wave",
      amountMultiplier: mult,
    });
    return { gateway: live, amountMultiplier: mult };
  }

  assertJekoSimulatorAllowed(process.env);
  return { gateway: getJekoPaymentGateway(), amountMultiplier: 1 };
}

async function finalizeVerifiedDepositPaymentInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    reservationId: string;
    depositId: string;
    paymentMethod?: DepositPaymentMethodDto | undefined;
    webhookEventId?: string | null | undefined;
    actorUserId: string | null;
    actorKind: "staff" | "guest";
    nowUtc: Date;
  },
): Promise<{
  deposit: ReservationDepositSummaryDto;
  reservationState: ReservationState;
}> {
  const updDep = await client.query<DepositRow>(
    `UPDATE reservation_deposits
     SET state = 'paid',
         payment_method = COALESCE($3, payment_method),
         last_webhook_event_id = COALESCE($4, last_webhook_event_id),
         paid_at = COALESCE(paid_at, $5::timestamptz),
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, deposit_reference, amount_xof, currency, payment_method,
               provider, provider_ref, checkout_url, state, paid_at, refunded_at`,
    [
      params.restaurantId,
      params.depositId,
      params.paymentMethod ?? null,
      params.webhookEventId ?? null,
      params.nowUtc.toISOString(),
    ],
  );
  const deposit = mapDepositSummary(updDep.rows[0]!);

  const resRow = await client.query<{
    id: string;
    public_reference: string;
    state: ReservationState;
    service_start: Date;
    party_size: number;
    customer_name: string;
    customer_email: string | null;
    restaurant_name: string;
    timezone: string;
  }>(
    `SELECT r.id, r.public_reference, r.state, r.service_start, r.party_size,
            c.name AS customer_name, c.email_normalized AS customer_email,
            rest.name AS restaurant_name, rest.timezone
     FROM reservations r
     INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
     INNER JOIN restaurants rest ON rest.id = r.restaurant_id
     WHERE r.id = $1 AND r.restaurant_id = $2
     LIMIT 1`,
    [params.reservationId, params.restaurantId],
  );
  const rInfo = resRow.rows[0]!;
  let finalResState = rInfo.state;

  // Si la réservation est en attente de l'acompte (`pending`), on la confirme automatiquement !
  if (rInfo.state === "pending") {
    try {
      const transitioned = await transitionReservationInTransaction(client, {
        restaurantId: params.restaurantId,
        reservationId: params.reservationId,
        targetState: "confirmed",
        actorUserId: params.actorUserId,
        actorKind: params.actorKind,
        nowUtc: params.nowUtc,
      });
      finalResState = transitioned.state;
    } catch {
      // Si déjà expirée, l'acompte reste tracé `paid` pour suivi / remboursement staff
    }
  }

  // Enqueue reçu d'acompte Mobile Money (protégé par SAVEPOINT)
  if (rInfo.customer_email) {
    await client.query("SAVEPOINT sp_deposit_paid_email");
    try {
      const eventKey = buildNotificationEventKey({
        eventType: "deposit_paid",
        entityId: deposit.id,
      });
      await enqueueNotificationOutboxInTx(client, {
        restaurantId: params.restaurantId,
        eventKey,
        eventType: "deposit_paid",
        entityType: "reservation_deposit",
        entityId: deposit.id,
        channel: "email",
        recipientAddress: rInfo.customer_email,
        dueAtUtc: params.nowUtc,
        stopAfterAtUtc: null,
        payload: {
          restaurantName: rInfo.restaurant_name,
          reference: rInfo.public_reference,
          customerName: rInfo.customer_name,
          serviceStartIso: new Date(rInfo.service_start).toISOString(),
          timezone: rInfo.timezone,
          partySize: Number(rInfo.party_size),
          depositAmountXof: deposit.amountXof,
          depositReference: deposit.depositReference,
          depositPaymentMethod: deposit.paymentMethod,
          hasSecurePrivateLink: true,
        },
      });
      await client.query("RELEASE SAVEPOINT sp_deposit_paid_email");
    } catch {
      await client.query("ROLLBACK TO SAVEPOINT sp_deposit_paid_email").catch(() => undefined);
    }
  }

  // Vague 4 : si la réservation correspond à un billet d'événement en attente de paiement, le valide automatiquement
  await client.query("SAVEPOINT sp_sync_event_ticket_paid");
  try {
    const hasEventBookings = await client.query<{ ok: boolean }>(
      `SELECT (to_regclass('public.event_bookings') IS NOT NULL) AS ok`,
    );
    if (hasEventBookings.rows[0]?.ok) {
      await client.query(
        `UPDATE event_bookings
         SET ticket_state = 'valid',
             updated_at = now()
         WHERE restaurant_id = $1
           AND reservation_id = $2
           AND ticket_state = 'pending_payment'`,
        [params.restaurantId, params.reservationId],
      );
    }
    await client.query("RELEASE SAVEPOINT sp_sync_event_ticket_paid");
  } catch {
    await client.query("ROLLBACK TO SAVEPOINT sp_sync_event_ticket_paid").catch(() => undefined);
  }

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId: params.restaurantId,
    actorUserId: params.actorUserId,
    actorKind: params.actorKind === "staff" ? "staff" : "guest",
    eventFamily: "reservation",
    action: "reservation_deposit_paid",
    objectKind: "reservation_deposit",
    objectId: deposit.id,
    diff: {
      depositReference: deposit.depositReference,
      amountXof: deposit.amountXof,
      paymentMethod: deposit.paymentMethod,
      reservationState: finalResState,
    },
  });

  return { deposit, reservationState: finalResState };
}

export async function initiateGuestDepositCheckout(
  pool: Pool,
  params: {
    publicReference: string;
    rawToken: string;
    paymentMethod: DepositPaymentMethodDto;
    simulateInstantPay?: boolean;
  },
): Promise<{
  deposit: ReservationDepositSummaryDto;
  checkoutUrl: string | null;
  reservationState: ReservationState;
  simulatedPaid: boolean;
}> {
  const normalizedRef = params.publicReference.trim().toUpperCase();
  if (!params.rawToken || !/^ROS-[A-Z0-9]{6,12}$/.test(normalizedRef)) {
    throw new DepositEngineError(404, "NOT_FOUND", "Lien de réservation introuvable.");
  }

  const tokenHash = hashToken(params.rawToken);
  const nowUtc = new Date();

  const tokenRow = await withReservationTokenLookup(pool, tokenHash, async (client) => {
    const res = await client.query<{
      restaurant_id: string;
      reservation_id: string;
      expires_at: Date;
      revoked_at: Date | null;
    }>(
      `SELECT restaurant_id, reservation_id, expires_at, revoked_at
       FROM reservation_access_tokens
       WHERE token_hash = $1
       LIMIT 1`,
      [tokenHash],
    );
    return res.rows[0] ?? null;
  });

  if (!tokenRow) {
    throw new DepositEngineError(404, "NOT_FOUND", "Lien de réservation introuvable.");
  }
  if (tokenRow.revoked_at || isPrivateTokenExpired(nowUtc, new Date(tokenRow.expires_at))) {
    throw new DepositEngineError(410, "LINK_EXPIRED", "Ce lien privé de réservation est expiré.");
  }

  // 1. Charge le contexte acompte + clés Jèko du restaurant
  const prep = await withTenantTransaction(
    pool,
    tokenRow.restaurant_id,
    async (client) => {
      const ready = await hasDepositSchemaInTx(client);
      if (!ready) {
        throw new DepositEngineError(422, "BUSINESS_RULE", "Migration SQL 0020 requise.");
      }

      const rRes = await client.query<{
        public_reference: string;
        state: ReservationState;
        deposit_jeko_store_id: string | null;
        deposit_jeko_api_key_id: string | null;
        deposit_jeko_api_key_enc: string | null;
        deposit_jeko_webhook_secret_enc: string | null;
      }>(
        `SELECT r.public_reference, r.state,
                rest.deposit_jeko_store_id, rest.deposit_jeko_api_key_id,
                rest.deposit_jeko_api_key_enc, rest.deposit_jeko_webhook_secret_enc
         FROM reservations r
         INNER JOIN restaurants rest ON rest.id = r.restaurant_id
         WHERE r.id = $1 AND r.restaurant_id = $2
         LIMIT 1`,
        [tokenRow.reservation_id, tokenRow.restaurant_id],
      );
      const rRow = rRes.rows[0];
      if (!rRow || rRow.public_reference !== normalizedRef) {
        throw new DepositEngineError(404, "NOT_FOUND", "Réservation introuvable.");
      }

      const dRes = await client.query<DepositRow>(
        `SELECT id, deposit_reference, amount_xof, currency, payment_method,
                provider, provider_ref, checkout_url, state, paid_at, refunded_at
         FROM reservation_deposits
         WHERE restaurant_id = $1 AND reservation_id = $2
         LIMIT 1`,
        [tokenRow.restaurant_id, tokenRow.reservation_id],
      );
      const dep = dRes.rows[0];
      if (!dep) {
        throw new DepositEngineError(
          404,
          "NOT_FOUND",
          "Aucun acompte n'est requis pour cette réservation.",
        );
      }

      return { rRow, dep };
    },
    { readOnly: true },
  );

  if (prep.dep.state === "paid" || prep.dep.state === "waived") {
    return {
      deposit: mapDepositSummary(prep.dep),
      checkoutUrl: null,
      reservationState: prep.rRow.state,
      simulatedPaid: false,
    };
  }

  let gatewayBundle: { gateway: JekoGatewayPort; amountMultiplier: number };
  try {
    gatewayBundle = buildRestaurantJekoGateway({
      storeId: prep.rRow.deposit_jeko_store_id,
      apiKeyId: prep.rRow.deposit_jeko_api_key_id,
      apiKeyEnc: prep.rRow.deposit_jeko_api_key_enc,
      webhookSecretEnc: prep.rRow.deposit_jeko_webhook_secret_enc,
      paymentMethod: params.paymentMethod,
    });
  } catch (err) {
    if (err instanceof JekoProductionBlockedError) {
      throw new DepositEngineError(503, "PROVIDER_UNAVAILABLE", err.message);
    }
    throw err;
  }

  const appBase = resolveAppBaseUrl();
  const returnBase = `${appBase}/reservations/${encodeURIComponent(normalizedRef)}`;
  let initRes;
  try {
    initRes = await gatewayBundle.gateway.initiateCheckout({
      idempotencyKey: `dep:${prep.dep.id}:${params.paymentMethod}`,
      orderId: prep.dep.id,
      orderReference: prep.dep.deposit_reference,
      amountMinor: Number(prep.dep.amount_xof),
      currency: "XOF",
      paymentMethod: params.paymentMethod,
      successUrl: `${returnBase}?deposit=return`,
      errorUrl: `${returnBase}?deposit=error`,
    });
  } catch (err) {
    if (err instanceof JekoProductionBlockedError) {
      throw new DepositEngineError(503, "PROVIDER_UNAVAILABLE", err.message);
    }
    throw err;
  }

  // En mode simulateur local/test uniquement : option 1-clic de simulation de succès Mobile Money
  if (params.simulateInstantPay) {
    assertJekoSimulatorAllowed(process.env);
    const sim = getJekoPaymentGateway();
    sim.setSimulatedOutcome(initRes.providerRef, {
      status: "verified_paid",
      verifiedAmountMinor: Number(prep.dep.amount_xof),
      currency: "XOF",
      orderId: prep.dep.id,
    });

    const paidOutcome = await withTenantTransaction(pool, tokenRow.restaurant_id, async (client) => {
      await client.query(
        `UPDATE reservation_deposits
         SET provider = 'jeko_simulator',
             provider_ref = $3,
             payment_method = $4,
             checkout_url = $5,
             updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [
          tokenRow.restaurant_id,
          prep.dep.id,
          initRes.providerRef,
          params.paymentMethod,
          initRes.checkoutUrl,
        ],
      );
      return finalizeVerifiedDepositPaymentInTx(client, {
        restaurantId: tokenRow.restaurant_id,
        reservationId: tokenRow.reservation_id,
        depositId: prep.dep.id,
        paymentMethod: params.paymentMethod,
        webhookEventId: `sim:${initRes.providerRef}`,
        actorUserId: null,
        actorKind: "guest",
        nowUtc,
      });
    });

    await flushLiveEmailOutboxBestEffort(pool, tokenRow.restaurant_id);
    return {
      deposit: paidOutcome.deposit,
      checkoutUrl: null,
      reservationState: paidOutcome.reservationState,
      simulatedPaid: true,
    };
  }

  const saved = await withTenantTransaction(pool, tokenRow.restaurant_id, async (client) => {
    const upd = await client.query<DepositRow>(
      `UPDATE reservation_deposits
       SET provider = $3,
           provider_ref = $4,
           payment_method = $5,
           checkout_url = $6,
           state = 'pending',
           updated_at = now()
       WHERE restaurant_id = $1 AND id = $2
       RETURNING id, deposit_reference, amount_xof, currency, payment_method,
                 provider, provider_ref, checkout_url, state, paid_at, refunded_at`,
      [
        tokenRow.restaurant_id,
        prep.dep.id,
        gatewayBundle.gateway.providerId,
        initRes.providerRef,
        params.paymentMethod,
        initRes.checkoutUrl,
      ],
    );
    return mapDepositSummary(upd.rows[0]!);
  });

  return {
    deposit: saved,
    checkoutUrl: initRes.checkoutUrl,
    reservationState: prep.rRow.state,
    simulatedPaid: false,
  };
}

export async function processRestaurantDepositJekoWebhook(params: {
  pool: Pool;
  restaurantId: string;
  rawBody: string;
  signatureHeader: string | null;
  eventHeader: string | null;
}): Promise<{
  acknowledged: true;
  depositReference: string | null;
  state: string;
}> {
  if (!params.signatureHeader) {
    throw new DepositEngineError(401, "FORBIDDEN", "Signature webhook Jèko manquante.");
  }

  const keys = await withTenantTransaction(
    params.pool,
    params.restaurantId,
    async (client) => {
      const ready = await hasDepositSchemaInTx(client);
      if (!ready) {
        throw new DepositEngineError(422, "BUSINESS_RULE", "Migration SQL 0020 requise.");
      }
      const res = await client.query<{
        deposit_jeko_store_id: string | null;
        deposit_jeko_api_key_id: string | null;
        deposit_jeko_api_key_enc: string | null;
        deposit_jeko_webhook_secret_enc: string | null;
      }>(
        `SELECT deposit_jeko_store_id, deposit_jeko_api_key_id,
                deposit_jeko_api_key_enc, deposit_jeko_webhook_secret_enc
         FROM restaurants
         WHERE id = $1
         LIMIT 1`,
        [params.restaurantId],
      );
      return res.rows[0] ?? null;
    },
    { readOnly: true },
  );

  if (!keys) {
    throw new DepositEngineError(404, "NOT_FOUND", "Établissement introuvable.");
  }

  const { gateway, amountMultiplier } = buildRestaurantJekoGateway({
    storeId: keys.deposit_jeko_store_id,
    apiKeyId: keys.deposit_jeko_api_key_id,
    apiKeyEnc: keys.deposit_jeko_api_key_enc,
    webhookSecretEnc: keys.deposit_jeko_webhook_secret_enc,
  });

  if (!gateway.verifyWebhookSignature(params.rawBody, params.signatureHeader)) {
    throw new DepositEngineError(401, "FORBIDDEN", "Signature HMAC webhook Jèko invalide.");
  }

  let rawJson: unknown;
  try {
    rawJson = JSON.parse(params.rawBody);
  } catch {
    throw new DepositEngineError(400, "INVALID_INPUT", "JSON webhook invalide.");
  }

  const parsedLive = parseLiveJekoWebhookPayload(rawJson, params.eventHeader, {
    merchantId: gateway.merchantId,
    amountMultiplier,
  });
  if (!parsedLive) {
    throw new DepositEngineError(400, "INVALID_INPUT", "Charge utile webhook Jèko non reconnue.");
  }

  // Réconciliation serveur obligatoire (zéro confiance aveugle dans le corps webhook — PAY-002)
  const verified = await gateway.fetchTransactionStatus(parsedLive.lookupRef);
  const nowUtc = new Date();

  const outcome = await withTenantTransaction(params.pool, params.restaurantId, async (client) => {
    const depRes = await client.query<
      DepositRow & { reservation_id: string; last_webhook_event_id: string | null }
    >(
      `SELECT id, reservation_id, deposit_reference, amount_xof, currency,
              payment_method, provider, provider_ref, checkout_url, state,
              last_webhook_event_id, paid_at, refunded_at
       FROM reservation_deposits
       WHERE restaurant_id = $1
         AND (deposit_reference = $2 OR provider_ref = $3)
       LIMIT 1
       FOR UPDATE`,
      [params.restaurantId, parsedLive.orderReference, parsedLive.lookupRef],
    );
    const dep = depRes.rows[0];
    if (!dep) {
      return { depositReference: null, state: "ignored_unknown_ref" };
    }

    if (dep.state === "paid" || dep.last_webhook_event_id === parsedLive.eventId) {
      return { depositReference: dep.deposit_reference, state: dep.state };
    }

    if (
      verified.status === "verified_paid" &&
      verified.currency === "XOF" &&
      verified.verifiedAmountMinor >= Number(dep.amount_xof)
    ) {
      const finalized = await finalizeVerifiedDepositPaymentInTx(client, {
        restaurantId: params.restaurantId,
        reservationId: dep.reservation_id,
        depositId: dep.id,
        webhookEventId: parsedLive.eventId,
        actorUserId: null,
        actorKind: "guest",
        nowUtc,
      });
      return {
        depositReference: finalized.deposit.depositReference,
        state: finalized.deposit.state,
      };
    }

    if (verified.status === "failed" || verified.status === "expired") {
      await client.query(
        `UPDATE reservation_deposits
         SET state = $3,
             last_webhook_event_id = $4,
             updated_at = now()
         WHERE restaurant_id = $1 AND id = $2`,
        [params.restaurantId, dep.id, verified.status, parsedLive.eventId],
      );
      return { depositReference: dep.deposit_reference, state: verified.status };
    }

    return { depositReference: dep.deposit_reference, state: dep.state };
  });

  if (outcome.state === "paid") {
    await flushLiveEmailOutboxBestEffort(params.pool, params.restaurantId);
  }

  return {
    acknowledged: true,
    depositReference: outcome.depositReference,
    state: outcome.state,
  };
}

export async function staffManageReservationDepositInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    actor: TenantActor;
    reservationId: string;
    action: "mark_paid" | "waive" | "mark_refunded";
    paymentMethod?: DepositPaymentMethodDto | undefined;
    notes?: string | null | undefined;
  },
): Promise<ReservationDepositSummaryDto> {
  if (
    !params.actor.isPrimaryOwner &&
    !actorHasPermission(params.actor, "reservation:confirm") &&
    !actorHasPermission(params.actor, "payment_method:manage")
  ) {
    throw new DepositEngineError(403, "FORBIDDEN", "Permission reservation:confirm requise.");
  }

  const ready = await hasDepositSchemaInTx(client);
  if (!ready) {
    throw new DepositEngineError(422, "BUSINESS_RULE", "Migration SQL 0020 requise.");
  }

  const depRes = await client.query<DepositRow>(
    `SELECT id, deposit_reference, amount_xof, currency, payment_method,
            provider, provider_ref, checkout_url, state, paid_at, refunded_at
     FROM reservation_deposits
     WHERE restaurant_id = $1 AND reservation_id = $2
     LIMIT 1
     FOR UPDATE`,
    [params.restaurantId, params.reservationId],
  );
  const dep = depRes.rows[0];
  if (!dep) {
    throw new DepositEngineError(404, "NOT_FOUND", "Aucun acompte enregistré sur cette réservation.");
  }

  const nowUtc = new Date();
  if (params.action === "mark_paid") {
    const res = await finalizeVerifiedDepositPaymentInTx(client, {
      restaurantId: params.restaurantId,
      reservationId: params.reservationId,
      depositId: dep.id,
      paymentMethod: params.paymentMethod,
      actorUserId: params.actor.userId,
      actorKind: "staff",
      nowUtc,
    });
    return res.deposit;
  }

  const nextState: DepositStateDto = params.action === "waive" ? "waived" : "refunded";
  const upd = await client.query<DepositRow>(
    `UPDATE reservation_deposits
     SET state = $3,
         refunded_at = CASE WHEN $3 = 'refunded' THEN $4::timestamptz ELSE refunded_at END,
         notes_redacted = COALESCE($5, notes_redacted),
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING id, deposit_reference, amount_xof, currency, payment_method,
               provider, provider_ref, checkout_url, state, paid_at, refunded_at`,
    [
      params.restaurantId,
      dep.id,
      nextState,
      nowUtc.toISOString(),
      params.notes?.trim() || null,
    ],
  );

  if (params.action === "waive") {
    try {
      await transitionReservationInTransaction(client, {
        restaurantId: params.restaurantId,
        reservationId: params.reservationId,
        targetState: "confirmed",
        actorUserId: params.actor.userId,
        actorKind: "staff",
        nowUtc,
      });
    } catch {
      // Ignore si déjà confirmée ou état incompatible
    }
  }

  await client.query("SAVEPOINT sp_sync_event_ticket_staff");
  try {
    const hasEventBookings = await client.query<{ ok: boolean }>(
      `SELECT (to_regclass('public.event_bookings') IS NOT NULL) AS ok`,
    );
    if (hasEventBookings.rows[0]?.ok) {
      if (params.action === "waive") {
        await client.query(
          `UPDATE event_bookings
           SET ticket_state = 'valid',
               updated_at = now()
           WHERE restaurant_id = $1
             AND reservation_id = $2
             AND ticket_state = 'pending_payment'`,
          [params.restaurantId, params.reservationId],
        );
      } else if (params.action === "mark_refunded") {
        await client.query(
          `UPDATE event_bookings
           SET ticket_state = 'canceled',
               updated_at = now()
           WHERE restaurant_id = $1
             AND reservation_id = $2
             AND ticket_state <> 'checked_in'`,
          [params.restaurantId, params.reservationId],
        );
      }
    }
    await client.query("RELEASE SAVEPOINT sp_sync_event_ticket_staff");
  } catch {
    await client.query("ROLLBACK TO SAVEPOINT sp_sync_event_ticket_staff").catch(() => undefined);
  }

  await recordAuditEventNonBlockingInTx(client, {
    restaurantId: params.restaurantId,
    actorUserId: params.actor.userId,
    actorKind: params.actor.isPrimaryOwner ? "owner" : "staff",
    eventFamily: "reservation",
    action: `reservation_deposit_${nextState}`,
    objectKind: "reservation_deposit",
    objectId: dep.id,
    diff: { depositReference: dep.deposit_reference, state: nextState },
  });

  return mapDepositSummary(upd.rows[0]!);
}
