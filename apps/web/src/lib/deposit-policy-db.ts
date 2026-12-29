import "server-only";
import { randomBytes } from "node:crypto";
import type {
  DepositModeDto,
  DepositPaymentMethodDto,
  DepositRefundCutoffHoursDto,
  DepositStateDto,
  PublicDepositPolicyDto,
  ReservationDepositSummaryDto,
} from "@ros/contracts";
import type { PoolClient } from "@ros/db";

export function isDepositSimulatorAvailable(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  const appEnv = env.APP_ENV?.trim() ?? "";
  const mode = env.PAYMENT_PROVIDER_MODE?.trim() ?? "";
  return (appEnv === "local" || appEnv === "test") && (mode === "" || mode === "jeko_simulator");
}

export function computeRequiredDepositAmountXof(
  policy:
    | Pick<PublicDepositPolicyDto, "enabled" | "minPartySize" | "mode" | "amountXof">
    | null
    | undefined,
  partySize: number,
): number {
  if (!policy || !policy.enabled) return 0;
  if (partySize < policy.minPartySize) return 0;
  const unit = Math.max(500, Math.round(policy.amountXof));
  return policy.mode === "per_guest" ? unit * Math.max(1, partySize) : unit;
}

export function normalizeDepositCutoff(raw: unknown): DepositRefundCutoffHoursDto {
  const n = Number(raw);
  if (n === 0 || n === 2 || n === 6 || n === 24 || n === 48) return n;
  return 24;
}

export function normalizeDepositMode(raw: unknown): DepositModeDto {
  return raw === "flat" ? "flat" : "per_guest";
}

function generateDepositReference(): string {
  const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  const bytes = randomBytes(8);
  let out = "DEP-";
  for (let i = 0; i < 8; i += 1) {
    out += alphabet[(bytes[i] ?? 0) % alphabet.length];
  }
  return out;
}

export async function hasDepositSchemaInTx(client: PoolClient): Promise<boolean> {
  const res = await client.query<{ ok: boolean }>(
    `SELECT (
       to_regclass('public.reservation_deposits') IS NOT NULL
       AND EXISTS (
         SELECT 1
         FROM pg_attribute
         WHERE attrelid = to_regclass('public.restaurants')
           AND attname = 'deposit_enabled'
           AND NOT attisdropped
       )
     ) AS ok`,
  );
  return Boolean(res.rows[0]?.ok);
}

export interface DepositRowRecord {
  id: string;
  deposit_reference: string;
  amount_xof: number;
  currency: "XOF";
  payment_method: DepositPaymentMethodDto;
  provider: "jeko_simulator" | "jeko" | "card_simulator" | "paystack" | "stripe";
  provider_ref: string | null;
  checkout_url: string | null;
  state: DepositStateDto;
  paid_at: Date | null;
  refunded_at: Date | null;
}

export function mapDepositRowToSummary(row: DepositRowRecord): ReservationDepositSummaryDto {
  return {
    id: row.id,
    depositReference: row.deposit_reference,
    amountXof: Number(row.amount_xof),
    currency: "XOF",
    paymentMethod: row.payment_method,
    provider: row.provider,
    state: row.state,
    checkoutUrl: row.checkout_url,
    paidAt: row.paid_at ? new Date(row.paid_at).toISOString() : null,
    refundedAt: row.refunded_at ? new Date(row.refunded_at).toISOString() : null,
  };
}

export async function loadPublicDepositPolicyInTx(
  client: PoolClient,
  restaurantId: string,
): Promise<PublicDepositPolicyDto | null> {
  const ready = await hasDepositSchemaInTx(client);
  if (!ready) return null;

  const hasCardColsRes = await client.query<{ ok: boolean }>(
    `SELECT EXISTS (
       SELECT 1
       FROM pg_attribute
       WHERE attrelid = to_regclass('public.restaurants')
         AND attname = 'card_payments_enabled'
         AND NOT attisdropped
     ) AS ok`,
  );
  const hasCardCols = Boolean(hasCardColsRes.rows[0]?.ok);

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
    card_payments_enabled?: boolean;
    card_hold_only_enabled?: boolean;
  }>(
    hasCardCols
      ? `SELECT deposit_enabled, deposit_min_party_size, deposit_mode,
                deposit_amount_xof, deposit_refund_cutoff_hours,
                deposit_jeko_store_id, deposit_jeko_api_key_id,
                deposit_jeko_api_key_enc, deposit_jeko_webhook_secret_enc,
                card_payments_enabled, card_hold_only_enabled
         FROM restaurants
         WHERE id = $1
         LIMIT 1`
      : `SELECT deposit_enabled, deposit_min_party_size, deposit_mode,
                deposit_amount_xof, deposit_refund_cutoff_hours,
                deposit_jeko_store_id, deposit_jeko_api_key_id,
                deposit_jeko_api_key_enc, deposit_jeko_webhook_secret_enc
         FROM restaurants
         WHERE id = $1
         LIMIT 1`,
    [restaurantId],
  );
  const row = res.rows[0];
  if (!row || !row.deposit_enabled) return null;

  const simulatorAvailable = isDepositSimulatorAvailable();
  const cardEnabled = Boolean(row.card_payments_enabled) || simulatorAvailable;
  const cardHoldOnly =
    row.card_hold_only_enabled !== undefined ? Boolean(row.card_hold_only_enabled) : true;
  const hasLiveKeys = Boolean(
    row.deposit_jeko_store_id &&
      row.deposit_jeko_api_key_id &&
      row.deposit_jeko_api_key_enc &&
      row.deposit_jeko_webhook_secret_enc,
  );

  if (!hasLiveKeys && !cardEnabled && !simulatorAvailable) {
    return null;
  }

  return {
    enabled: true,
    minPartySize: Number(row.deposit_min_party_size),
    mode: normalizeDepositMode(row.deposit_mode),
    amountXof: Number(row.deposit_amount_xof),
    refundCutoffHours: normalizeDepositCutoff(row.deposit_refund_cutoff_hours),
    simulatorAvailable,
    cardEnabled,
    cardHoldOnly,
  };
}

export async function loadReservationDepositSummaryInTx(
  client: PoolClient,
  restaurantId: string,
  reservationId: string,
): Promise<ReservationDepositSummaryDto | null> {
  const ready = await hasDepositSchemaInTx(client);
  if (!ready) return null;

  const res = await client.query<DepositRowRecord>(
    `SELECT id, deposit_reference, amount_xof, currency, payment_method,
            provider, provider_ref, checkout_url, state, paid_at, refunded_at
     FROM reservation_deposits
     WHERE restaurant_id = $1 AND reservation_id = $2
     LIMIT 1`,
    [restaurantId, reservationId],
  );
  return res.rows[0] ? mapDepositRowToSummary(res.rows[0]) : null;
}

export async function ensurePendingDepositForNewReservationInTx(
  client: PoolClient,
  params: {
    restaurantId: string;
    reservationId: string;
    amountXof: number;
  },
): Promise<ReservationDepositSummaryDto> {
  const depositRef = generateDepositReference();
  const provider: "jeko_simulator" | "jeko" = isDepositSimulatorAvailable()
    ? "jeko_simulator"
    : "jeko";

  const ins = await client.query<DepositRowRecord>(
    `INSERT INTO reservation_deposits (
       restaurant_id, reservation_id, deposit_reference,
       amount_xof, currency, payment_method, provider, state
     )
     VALUES ($1, $2, $3, $4, 'XOF', 'wave', $5, 'pending')
     ON CONFLICT (reservation_id) DO UPDATE
       SET updated_at = now()
     RETURNING id, deposit_reference, amount_xof, currency, payment_method,
               provider, provider_ref, checkout_url, state, paid_at, refunded_at`,
    [
      params.restaurantId,
      params.reservationId,
      depositRef,
      Math.round(params.amountXof),
      provider,
    ],
  );
  return mapDepositRowToSummary(ins.rows[0]!);
}
