import { z } from "zod";

/**
 * Contrats Zod & DTOs Lot 16 (Vague 1) :
 * - Liste d'attente intelligente (Waitlist publique / widget & console staff)
 * - Relance automatique d'avis Google post-visite
 */

export const waitlistStateSchema = z.enum([
  "waiting",
  "notified",
  "converted",
  "canceled",
  "expired",
]);
export type WaitlistStateDto = z.infer<typeof waitlistStateSchema>;

export const waitlistSourceSchema = z.enum(["public", "widget", "staff"]);
export type WaitlistSourceDto = z.infer<typeof waitlistSourceSchema>;

const waitlistPhoneSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s().-]+/g, ""))
  .refine((v) => /^\+[1-9][0-9]{6,15}$/.test(v), {
    message:
      "Numéro de téléphone international requis (ex. +2250701020304 ou +33612345678).",
  });

export const createPublicWaitlistBodySchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Format de date AAAA-MM-JJ requis."),
    partySize: z.coerce.number().int().min(1).max(50),
    preferredServiceName: z.string().trim().max(80).nullable().optional(),
    preferredTimeLabel: z.string().trim().max(40).nullable().optional(),
    name: z.string().trim().min(1, "Votre nom est requis.").max(120),
    phone: waitlistPhoneSchema.nullable().optional(),
    email: z.string().trim().email("Adresse e-mail invalide.").max(254).nullable().optional(),
    notes: z.string().trim().max(400).nullable().optional(),
    source: z.enum(["public", "widget"]).default("public"),
  })
  .refine((v) => Boolean(v.phone || v.email), {
    message: "Indiquez au moins un téléphone ou un e-mail afin d'être prévenu(e) dès qu'une table se libère.",
    path: ["phone"],
  });

export type CreatePublicWaitlistBody = z.infer<typeof createPublicWaitlistBodySchema>;

export const createStaffWaitlistBodySchema = z
  .object({
    date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Format de date AAAA-MM-JJ requis."),
    partySize: z.coerce.number().int().min(1).max(50),
    preferredServiceName: z.string().trim().max(80).nullable().optional(),
    preferredTimeLabel: z.string().trim().max(40).nullable().optional(),
    name: z.string().trim().min(1, "Nom du client requis.").max(120),
    phone: waitlistPhoneSchema.nullable().optional(),
    email: z.string().trim().email("Adresse e-mail invalide.").max(254).nullable().optional(),
    notes: z.string().trim().max(400).nullable().optional(),
  })
  .refine((v) => Boolean(v.phone || v.email), {
    message: "Indiquez au moins un téléphone (+225…) ou une adresse e-mail.",
    path: ["phone"],
  });

export type CreateStaffWaitlistBody = z.infer<typeof createStaffWaitlistBodySchema>;

export const waitlistListQuerySchema = z.object({
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .optional(),
  state: z.union([z.literal("all"), waitlistStateSchema]).default("all"),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const convertWaitlistBodySchema = z.object({
  startsAt: z.string().datetime({ offset: true, message: "Créneau ISO-8601 requis." }),
  preferredTableId: z.string().uuid().optional(),
});

export const waitlistEntrySchema = z.object({
  id: z.string().uuid(),
  publicReference: z.string(),
  requestedDate: z.string(),
  preferredServiceName: z.string().nullable(),
  preferredTimeLabel: z.string().nullable(),
  partySize: z.number().int().positive(),
  guestName: z.string(),
  guestPhoneE164: z.string().nullable(),
  guestEmail: z.string().nullable(),
  notesRedacted: z.string().nullable(),
  locale: z.enum(["fr", "en"]),
  source: waitlistSourceSchema,
  state: waitlistStateSchema,
  convertedReservationId: z.string().uuid().nullable(),
  notifiedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});

export type WaitlistEntryDto = z.infer<typeof waitlistEntrySchema>;

export const waitlistOverviewDataSchema = z.object({
  restaurant: z.object({
    id: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
    timezone: z.string(),
  }),
  kpis: z.object({
    waitingCount: z.number().int().nonnegative(),
    notifiedCount: z.number().int().nonnegative(),
    convertedCount: z.number().int().nonnegative(),
  }),
  permissions: z.object({
    canWrite: z.boolean(),
  }),
  entries: z.array(waitlistEntrySchema),
});

export type WaitlistOverviewData = z.infer<typeof waitlistOverviewDataSchema>;

// --- Relance automatique d'avis Google post-visite ---

export const googleReviewDelayHoursSchema = z.union([
  z.literal(0),
  z.literal(1),
  z.literal(2),
  z.literal(4),
  z.literal(24),
]);
export type GoogleReviewDelayHoursDto = z.infer<typeof googleReviewDelayHoursSchema>;

export const putEngagementSettingsBodySchema = z.object({
  googleReviewEnabled: z.boolean(),
  googleReviewUrl: z
    .string()
    .trim()
    .max(500)
    .refine((v) => v === "" || /^https:\/\/\S+$/i.test(v), {
      message: "Le lien d'avis Google doit commencer par https:// (ex. https://g.page/r/.../review).",
    })
    .nullable()
    .optional(),
  googleReviewDelayHours: googleReviewDelayHoursSchema.default(2),
});

export type PutEngagementSettingsBody = z.infer<typeof putEngagementSettingsBodySchema>;

export const engagementSettingsDataSchema = z.object({
  restaurantId: z.string().uuid(),
  googleReviewEnabled: z.boolean(),
  googleReviewUrl: z.string().nullable(),
  googleReviewDelayHours: googleReviewDelayHoursSchema,
  migrationReady: z.boolean(),
});

export type EngagementSettingsData = z.infer<typeof engagementSettingsDataSchema>;

// ==============================================================================
// VAGUE 2 — ACOMPTE ANTI NO-SHOW MOBILE MONEY (JÈKO : WAVE, ORANGE, MTN, MOOV, DJAMO)
// ==============================================================================

export const depositPaymentMethodSchema = z.enum([
  "wave",
  "orange",
  "mtn",
  "moov",
  "djamo",
  "card",
]);
export type DepositPaymentMethodDto = z.infer<typeof depositPaymentMethodSchema>;

export const depositModeSchema = z.enum(["per_guest", "flat"]);
export type DepositModeDto = z.infer<typeof depositModeSchema>;

export const depositRefundCutoffHoursSchema = z.union([
  z.literal(0),
  z.literal(2),
  z.literal(6),
  z.literal(24),
  z.literal(48),
]);
export type DepositRefundCutoffHoursDto = z.infer<typeof depositRefundCutoffHoursSchema>;

export const depositStateSchema = z.enum([
  "pending",
  "authorized_hold",
  "paid",
  "failed",
  "expired",
  "refunded",
  "waived",
]);
export type DepositStateDto = z.infer<typeof depositStateSchema>;

export const publicDepositPolicySchema = z.object({
  enabled: z.boolean(),
  minPartySize: z.number().int().min(1).max(50),
  mode: depositModeSchema,
  amountXof: z.number().int().min(500).max(500000),
  refundCutoffHours: depositRefundCutoffHoursSchema,
  simulatorAvailable: z.boolean().optional(),
  cardEnabled: z.boolean().optional(),
  cardHoldOnly: z.boolean().optional(),
});
export type PublicDepositPolicyDto = z.infer<typeof publicDepositPolicySchema>;

export const reservationDepositSummarySchema = z.object({
  id: z.string().uuid(),
  depositReference: z.string(),
  amountXof: z.number().int().positive(),
  currency: z.literal("XOF"),
  paymentMethod: depositPaymentMethodSchema,
  provider: z.enum([
    "jeko_simulator",
    "jeko",
    "card_simulator",
    "paystack",
    "stripe",
  ]),
  state: depositStateSchema,
  checkoutUrl: z.string().nullable(),
  paidAt: z.string().datetime().nullable(),
  refundedAt: z.string().datetime().nullable(),
});
export type ReservationDepositSummaryDto = z.infer<typeof reservationDepositSummarySchema>;

export const putDepositSettingsBodySchema = z.object({
  depositEnabled: z.boolean(),
  depositMinPartySize: z.coerce.number().int().min(1).max(50).default(6),
  depositMode: depositModeSchema.default("per_guest"),
  depositAmountXof: z.coerce.number().int().min(500).max(500000).default(5000),
  depositRefundCutoffHours: depositRefundCutoffHoursSchema.default(24),
  jekoStoreId: z.string().trim().max(120).nullable().optional(),
  jekoApiKeyId: z.string().trim().max(120).nullable().optional(),
  /** Omis ou vide = conserver la clé chiffrée existante ; "__CLEAR__" = effacer. */
  jekoApiKey: z.string().trim().max(300).nullable().optional(),
  /** Omis ou vide = conserver le secret webhook existant ; "__CLEAR__" = effacer. */
  jekoWebhookSecret: z.string().trim().max(300).nullable().optional(),
});
export type PutDepositSettingsBody = z.infer<typeof putDepositSettingsBodySchema>;

export const depositSettingsDataSchema = z.object({
  restaurantId: z.string().uuid(),
  depositEnabled: z.boolean(),
  depositMinPartySize: z.number().int(),
  depositMode: depositModeSchema,
  depositAmountXof: z.number().int(),
  depositRefundCutoffHours: depositRefundCutoffHoursSchema,
  jekoStoreIdMasked: z.string().nullable(),
  jekoApiKeyIdMasked: z.string().nullable(),
  hasJekoApiKey: z.boolean(),
  hasJekoWebhookSecret: z.boolean(),
  webhookUrl: z.string(),
  simulatorMode: z.boolean(),
  migrationReady: z.boolean(),
});
export type DepositSettingsData = z.infer<typeof depositSettingsDataSchema>;

export const initiateGuestDepositCheckoutBodySchema = z.object({
  token: z.string().trim().min(16).max(256).optional(),
  paymentMethod: depositPaymentMethodSchema.default("wave"),
  simulateInstantPay: z.boolean().optional(),
});
export type InitiateGuestDepositCheckoutBody = z.infer<
  typeof initiateGuestDepositCheckoutBodySchema
>;

export const staffManageDepositBodySchema = z.object({
  action: z.enum(["mark_paid", "capture_hold", "release_hold", "waive", "mark_refunded"]),
  paymentMethod: depositPaymentMethodSchema.optional(),
  notes: z.string().trim().max(300).nullable().optional(),
});
export type StaffManageDepositBody = z.infer<typeof staffManageDepositBodySchema>;

// ==============================================================================
// VAGUE 3 — WHATSAPP OFFICIEL (META CLOUD API) & AGENT IA CONCIERGE 24H/24
// ==============================================================================

export const putWhatsAppAiSettingsBodySchema = z.object({
  whatsappNotificationsEnabled: z.boolean(),
  whatsappAiAgentEnabled: z.boolean(),
  whatsappPhoneNumberId: z.string().trim().max(120).nullable().optional(),
  whatsappDisplayPhone: z.string().trim().max(40).nullable().optional(),
  /** Omis ou vide = conserver ; "__CLEAR__" = effacer. */
  whatsappAccessToken: z.string().trim().max(600).nullable().optional(),
  whatsappAppSecret: z.string().trim().max(300).nullable().optional(),
  whatsappVerifyToken: z.string().trim().max(200).nullable().optional(),
  whatsappAiCustomInstructions: z.string().trim().max(1200).nullable().optional(),
  whatsappMonthlyMsgCap: z.coerce.number().int().min(50).max(50000).default(500),
});
export type PutWhatsAppAiSettingsBody = z.infer<typeof putWhatsAppAiSettingsBodySchema>;

export const whatsAppAiSettingsDataSchema = z.object({
  restaurantId: z.string().uuid(),
  whatsappNotificationsEnabled: z.boolean(),
  whatsappAiAgentEnabled: z.boolean(),
  whatsappPhoneNumberIdMasked: z.string().nullable(),
  whatsappDisplayPhone: z.string().nullable(),
  hasAccessToken: z.boolean(),
  hasAppSecret: z.boolean(),
  hasVerifyToken: z.boolean(),
  whatsappAiCustomInstructions: z.string().nullable(),
  whatsappMonthlyMsgCap: z.number().int(),
  usageThisMonth: z.object({
    monthKey: z.string(),
    outboundNotificationsCount: z.number().int().nonnegative(),
    aiRepliesCount: z.number().int().nonnegative(),
    totalUsed: z.number().int().nonnegative(),
  }),
  webhookUrl: z.string(),
  geminiActive: z.boolean(),
  platformWhatsAppAvailable: z.boolean().optional(),
  platformWhatsAppDisplayPhone: z.string().nullable().optional(),
  currentPlanCode: z.enum(["starter", "pro", "premium"]).optional(),
  platformWhatsAppPlanCap: z.number().int().nonnegative().optional(),
  effectiveMonthlyCap: z.number().int().nonnegative().optional(),
  migrationReady: z.boolean(),
});
export type WhatsAppAiSettingsData = z.infer<typeof whatsAppAiSettingsDataSchema>;

export const whatsAppConversationSummarySchema = z.object({
  id: z.string().uuid(),
  guestPhoneE164: z.string(),
  guestName: z.string().nullable(),
  locale: z.enum(["fr", "en"]),
  channelSource: z.enum(["whatsapp", "sandbox"]),
  aiPausedByStaff: z.boolean(),
  lastMessageAt: z.string().datetime(),
  lastMessagePreview: z.string().nullable(),
});
export type WhatsAppConversationSummaryDto = z.infer<
  typeof whatsAppConversationSummarySchema
>;

export const whatsAppMessageItemSchema = z.object({
  id: z.string().uuid(),
  conversationId: z.string().uuid(),
  direction: z.enum(["inbound", "outbound"]),
  senderKind: z.enum(["guest", "ai_agent", "staff", "system_notification"]),
  bodyText: z.string(),
  deliveryState: z.enum([
    "received",
    "queued",
    "sent",
    "delivered",
    "failed",
    "simulated",
  ]),
  linkedReservationId: z.string().uuid().nullable(),
  createdAt: z.string().datetime(),
});
export type WhatsAppMessageItemDto = z.infer<typeof whatsAppMessageItemSchema>;

export const simulateWhatsAppAiChatBodySchema = z.object({
  message: z.string().trim().min(1, "Message requis.").max(1000),
  guestName: z.string().trim().max(120).nullable().optional(),
  guestPhone: z.string().trim().max(30).optional(),
  resetConversation: z.boolean().optional(),
});
export type SimulateWhatsAppAiChatBody = z.infer<typeof simulateWhatsAppAiChatBodySchema>;

export const staffWhatsAppConversationActionBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("toggle_ai_pause"),
    paused: z.boolean(),
  }),
  z.object({
    action: z.literal("send_staff_reply"),
    message: z.string().trim().min(1).max(2000),
  }),
]);
export type StaffWhatsAppConversationActionBody = z.infer<
  typeof staffWhatsAppConversationActionBodySchema
>;


