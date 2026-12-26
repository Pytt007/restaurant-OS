import { z } from "zod";
import { subscriptionPlanCodeSchema, type SubscriptionPlanCodeDto } from "./l07";

export const orderPurposeSchema = z.enum([
  "renewal",
  "trial_conversion",
  "grace_regularization",
  "late_regularization",
  "upgrade",
  "admin_regularization",
]);

export const orderStateSchema = z.enum([
  "created",
  "pending",
  "verified_paid",
  "failed",
  "expired",
  "canceled",
  "under_review",
]);

export const paymentAttemptStatusSchema = z.enum([
  "created",
  "pending",
  "verified_paid",
  "failed",
  "expired",
  "under_review",
]);

export const billingDocumentStatusSchema = z.enum([
  "pending_fne_verification",
  "issued",
  "failed",
]);

export type OrderPurposeDto = z.infer<typeof orderPurposeSchema>;
export type OrderStateDto = z.infer<typeof orderStateSchema>;
export type PaymentAttemptStatusDto = z.infer<typeof paymentAttemptStatusSchema>;
export type BillingDocumentStatusDto = z.infer<typeof billingDocumentStatusSchema>;

export const createRenewalOrderBodySchema = z.object({
  planCode: subscriptionPlanCodeSchema.optional(),
  clientAcknowledged: z.literal(true, {
    errorMap: () => ({
      message:
        "L'acceptation explicite du montant, de la devise XOF et de la période est requise (08_Paiement §2.4).",
    }),
  }),
});

export const cancelOrderBodySchema = z.object({
  reason: z.string().trim().max(240).optional(),
});

export const jekoWebhookPayloadSchema = z.object({
  eventId: z.string().trim().min(3).max(160),
  eventType: z.enum([
    "payment.succeeded",
    "payment.failed",
    "payment.expired",
    "payment.pending",
  ]),
  providerRef: z.string().trim().min(4).max(128),
  orderReference: z.string().trim().min(4).max(64),
  merchantId: z.string().trim().min(2).max(80),
  amountMinor: z.number().int().nonnegative(),
  currency: z.string().trim().min(3).max(10),
  occurredAt: z.string().datetime().optional(),
  /** Champs strictement réservés au simulateur local en env non-production (`jeko_simulator`). */
  simulatorProviderStatus: z
    .enum(["pending", "verified_paid", "failed", "expired", "uncertain"])
    .optional(),
  simulatorProviderAmountMinor: z.number().int().nonnegative().optional(),
  simulatorProviderCurrency: z.string().trim().min(3).max(10).optional(),
});

export type CreateRenewalOrderBody = z.infer<typeof createRenewalOrderBodySchema>;
export type JekoWebhookPayload = z.infer<typeof jekoWebhookPayloadSchema>;

export interface OrderDto {
  id: string;
  restaurantId: string;
  subscriptionId: string;
  cycleId: string | null;
  planVersionId: string;
  planCode: SubscriptionPlanCodeDto;
  orderReference: string;
  purpose: OrderPurposeDto;
  state: OrderStateDto;
  amountMinor: number;
  currency: "XOF";
  periodStartsAt: string;
  periodEndsAt: string;
  targetCycleKey: string;
  isPrepaidFutureTarget: boolean;
  clientAcknowledgedAt: string;
  expiresAt: string;
  verifiedPaidAt: string | null;
  version: number;
  createdAt: string;
}

export interface PaymentAttemptDto {
  id: string;
  orderId: string;
  provider: "jeko_simulator" | "jeko";
  providerRef: string;
  requestedAmountMinor: number;
  currency: "XOF";
  providerStatus: PaymentAttemptStatusDto;
  checkoutUrl: string;
  merchantId: string;
  verifiedAmountMinor: number | null;
  verifiedAt: string | null;
  incidentReason: string | null;
  version: number;
  createdAt: string;
}

export interface OrderEventDto {
  id: string;
  actorKind: "staff" | "provider_webhook" | "system";
  fromState: string | null;
  toState: string;
  eventType: string;
  metadataRedacted: Record<string, unknown>;
  occurredAt: string;
}

export interface BillingDocumentDto {
  id: string;
  orderId: string;
  cycleId: string | null;
  documentReference: string;
  documentType: "subscription_receipt_pending_fne" | "fne_invoice";
  amountMinor: number;
  currency: "XOF";
  fneReference: string | null;
  status: BillingDocumentStatusDto;
  legalMetadataSnapshot: Record<string, unknown>;
  issuedAt: string | null;
  createdAt: string;
}

export interface CreateRenewalOrderResponseData {
  order: OrderDto;
  attempt: PaymentAttemptDto;
  checkoutUrl: string;
  simulatorMode: true;
  idempotentReplay: boolean;
}

export interface OrdersListData {
  restaurantId: string;
  simulatorMode: true;
  orders: OrderDto[];
  attemptsByOrderId: Record<string, PaymentAttemptDto[]>;
  billingDocuments: BillingDocumentDto[];
}

export interface OrderDetailData {
  order: OrderDto;
  attempts: PaymentAttemptDto[];
  events: OrderEventDto[];
  billingDocument: BillingDocumentDto | null;
  reconciledWithProvider: boolean;
}

export interface WebhookProcessResponseData {
  processed: boolean;
  status:
    | "processed"
    | "duplicate_ignored"
    | "ignored_out_of_order"
    | "under_review_mismatch"
    | "pending";
  orderId?: string;
  orderState?: OrderStateDto;
  cycleId?: string | null;
  billingDocumentId?: string | null;
}
