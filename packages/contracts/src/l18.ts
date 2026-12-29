import { z } from "zod";
import { depositPaymentMethodSchema } from "./l16";

/**
 * Contrats Zod & DTOs Lot 18 (Vague 5 — Parité EatNow Web & API : A1 à A5) :
 * - A1. Campagnes Marketing CRM multi-canal (Email Brevo, SMS, WhatsApp)
 * - A2. Canal SMS BYOK & Simulateur local + Quotas mensuels
 * - A3. Day-Pass, Beach Clubs, Piscines & Salons VIP (Minimum Spend + Pass QR)
 * - A4. Carte Bancaire Visa/Mastercard & Empreinte CB anti no-show (0 débité sauf no-show)
 * - A5. Dépenses CRM / Ticket moyen en FCFA & Connecteur Webhook Caisse (POS)
 */

// ==============================================================================
// A1 & A2 — CAMPAGNES MARKETING CRM & CANAL SMS BYOK
// ==============================================================================

export const campaignChannelSchema = z.enum(["email", "sms", "whatsapp"]);
export type CampaignChannelDto = z.infer<typeof campaignChannelSchema>;

export const campaignSegmentFilterSchema = z.enum([
  "all",
  "vip",
  "regular",
  "anniversary",
  "corporate",
  "inactive_60d",
]);
export type CampaignSegmentFilterDto = z.infer<typeof campaignSegmentFilterSchema>;

export const smsProviderModeSchema = z.enum(["simulator", "http_byok"]);
export type SmsProviderModeDto = z.infer<typeof smsProviderModeSchema>;

export const putSmsSettingsBodySchema = z.object({
  smsEnabled: z.boolean(),
  smsProvider: smsProviderModeSchema.default("simulator"),
  smsSenderId: z
    .string()
    .trim()
    .max(11, "Le Sender ID SMS est limité à 11 caractères alphanumériques.")
    .nullable()
    .optional(),
  smsApiUrl: z
    .string()
    .trim()
    .max(400)
    .refine((v) => v === "" || /^https?:\/\/\S+$/i.test(v), {
      message: "URL d'API SMS invalide (http:// ou https:// requis).",
    })
    .nullable()
    .optional(),
  /** Omis ou vide = conserver ; "__CLEAR__" = effacer. */
  smsApiKey: z.string().trim().max(400).nullable().optional(),
  smsMonthlyCap: z.coerce.number().int().min(20).max(50_000).default(300),
});
export type PutSmsSettingsBody = z.infer<typeof putSmsSettingsBodySchema>;

export const smsActiveTransportSchema = z.enum([
  "restaurant_byok",
  "platform_shared",
  "simulator",
]);
export type SmsActiveTransportDto = z.infer<typeof smsActiveTransportSchema>;

export const smsSettingsDataSchema = z.object({
  restaurantId: z.string().uuid(),
  smsEnabled: z.boolean(),
  smsProvider: smsProviderModeSchema,
  smsSenderId: z.string().nullable(),
  smsApiUrl: z.string().nullable(),
  hasSmsApiKey: z.boolean(),
  smsMonthlyCap: z.number().int(),
  usageThisMonth: z.object({
    monthKey: z.string(),
    outboundCount: z.number().int().nonnegative(),
  }),
  platformSmsAvailable: z.boolean().optional(),
  activeTransport: smsActiveTransportSchema.optional(),
  currentPlanCode: z.enum(["starter", "pro", "premium"]).optional(),
  platformSmsPlanCap: z.number().int().nonnegative().optional(),
  effectiveMonthlyCap: z.number().int().nonnegative().optional(),
  migrationReady: z.boolean(),
});
export type SmsSettingsData = z.infer<typeof smsSettingsDataSchema>;

export const createAndSendCampaignBodySchema = z.object({
  name: z.string().trim().min(2, "Le nom de la campagne est requis.").max(160),
  channel: campaignChannelSchema,
  segmentFilter: campaignSegmentFilterSchema.default("all"),
  subject: z.string().trim().max(180).nullable().optional(),
  bodyText: z
    .string()
    .trim()
    .min(5, "Le message de la campagne doit comporter au moins 5 caractères.")
    .max(1600),
  ctaUrl: z
    .string()
    .trim()
    .max(500)
    .refine((v) => v === "" || /^https?:\/\/\S+$/i.test(v), {
      message: "Le lien d'action doit commencer par https:// ou http://.",
    })
    .nullable()
    .optional(),
});
export type CreateAndSendCampaignBody = z.infer<typeof createAndSendCampaignBodySchema>;

export const crmCampaignItemDtoSchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  channel: campaignChannelSchema,
  segmentFilter: campaignSegmentFilterSchema,
  subject: z.string().nullable(),
  bodyText: z.string(),
  ctaUrl: z.string().nullable(),
  state: z.enum(["draft", "sending", "completed", "failed"]),
  targetedCount: z.number().int().nonnegative(),
  sentCount: z.number().int().nonnegative(),
  failedCount: z.number().int().nonnegative(),
  sentAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type CrmCampaignItemDto = z.infer<typeof crmCampaignItemDtoSchema>;

export const campaignAudiencePreviewDtoSchema = z.object({
  segment: campaignSegmentFilterSchema,
  totalCustomers: z.number().int().nonnegative(),
  reachableEmail: z.number().int().nonnegative(),
  reachablePhone: z.number().int().nonnegative(),
});
export type CampaignAudiencePreviewDto = z.infer<typeof campaignAudiencePreviewDtoSchema>;

// ==============================================================================
// A3 — DAY-PASS, BEACH CLUBS, PISCINES & SALONS VIP (MINIMUM SPEND + QR PASS)
// ==============================================================================

export const dayPassOfferKindSchema = z.enum([
  "sunbed",
  "daybed",
  "cabana",
  "vip_lounge",
  "pool_pass",
]);
export type DayPassOfferKindDto = z.infer<typeof dayPassOfferKindSchema>;

export const dayPassStateSchema = z.enum([
  "pending_payment",
  "valid",
  "checked_in",
  "canceled",
]);
export type DayPassStateDto = z.infer<typeof dayPassStateSchema>;

export const createDayPassOfferBodySchema = z.object({
  titleFr: z.string().trim().min(2, "Le nom de l'espace ou du Day-Pass est requis.").max(160),
  titleEn: z.string().trim().max(160).nullable().optional(),
  descriptionFr: z.string().trim().max(600).nullable().optional(),
  descriptionEn: z.string().trim().max(600).nullable().optional(),
  kind: dayPassOfferKindSchema.default("daybed"),
  dailyUnits: z.coerce.number().int().min(1).max(500).default(5),
  maxGuestsPerUnit: z.coerce.number().int().min(1).max(50).default(2),
  passPriceXof: z.coerce.number().int().min(0).max(5_000_000).default(0),
  minimumSpendXof: z.coerce.number().int().min(0).max(10_000_000).default(0),
  checkInTime: z.string().regex(/^\d{2}:\d{2}$/, "Format HH:MM requis.").default("10:00"),
  checkOutTime: z.string().regex(/^\d{2}:\d{2}$/, "Format HH:MM requis.").default("18:00"),
  prepaymentRequired: z.boolean().default(true),
  isActive: z.boolean().default(true),
  sortOrder: z.coerce.number().int().min(-100).max(999).default(0),
});
export type CreateDayPassOfferBody = z.infer<typeof createDayPassOfferBodySchema>;

export const patchDayPassOfferBodySchema = createDayPassOfferBodySchema.partial();
export type PatchDayPassOfferBody = z.infer<typeof patchDayPassOfferBodySchema>;

export const dayPassOfferDtoSchema = z.object({
  id: z.string().uuid(),
  titleFr: z.string(),
  titleEn: z.string().nullable(),
  descriptionFr: z.string().nullable(),
  descriptionEn: z.string().nullable(),
  kind: dayPassOfferKindSchema,
  dailyUnits: z.number().int().positive(),
  bookedUnitsOnDate: z.number().int().nonnegative(),
  remainingUnitsOnDate: z.number().int().nonnegative(),
  maxGuestsPerUnit: z.number().int().positive(),
  passPriceXof: z.number().int().nonnegative(),
  minimumSpendXof: z.number().int().nonnegative(),
  unitGuaranteeXof: z.number().int().nonnegative(),
  checkInTime: z.string(),
  checkOutTime: z.string(),
  prepaymentRequired: z.boolean(),
  isActive: z.boolean(),
  sortOrder: z.number().int(),
});
export type DayPassOfferDto = z.infer<typeof dayPassOfferDtoSchema>;

const dayPassPhoneSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s().-]+/g, ""))
  .refine((v) => /^\+[1-9][0-9]{6,15}$/.test(v), {
    message: "Numéro international requis (ex. +2250701020304 ou +33612345678).",
  });

export const createPublicDayPassBookingBodySchema = z.object({
  bookingDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, "Date AAAA-MM-JJ requise."),
  unitsCount: z.coerce.number().int().min(1).max(20).default(1),
  guestsCount: z.coerce.number().int().min(1).max(100),
  name: z.string().trim().min(1, "Votre nom est requis.").max(120),
  phone: dayPassPhoneSchema,
  email: z.string().trim().email("Adresse e-mail invalide.").max(254).nullable().optional(),
  notes: z.string().trim().max(400).nullable().optional(),
  paymentMethod: depositPaymentMethodSchema.default("wave"),
});
export type CreatePublicDayPassBookingBody = z.infer<
  typeof createPublicDayPassBookingBodySchema
>;

export const dayPassTicketSummaryDtoSchema = z.object({
  passCode: z.string(),
  offerId: z.string().uuid(),
  offerTitleFr: z.string(),
  offerTitleEn: z.string().nullable(),
  offerKind: dayPassOfferKindSchema,
  bookingDate: z.string(),
  checkInTime: z.string(),
  checkOutTime: z.string(),
  unitsCount: z.number().int().positive(),
  guestsCount: z.number().int().positive(),
  unitPassPriceXof: z.number().int().nonnegative(),
  unitMinimumSpendXof: z.number().int().nonnegative(),
  totalGuaranteeXof: z.number().int().nonnegative(),
  passState: dayPassStateSchema,
  checkedInAt: z.string().datetime().nullable(),
});
export type DayPassTicketSummaryDto = z.infer<typeof dayPassTicketSummaryDtoSchema>;

// ==============================================================================
// A4 — CARTE BANCAIRE VISA / MASTERCARD & EMPREINTE CB ANTI NO-SHOW
// ==============================================================================

export const cardProviderModeSchema = z.enum([
  "simulator",
  "paystack_byok",
  "stripe_byok",
]);
export type CardProviderModeDto = z.infer<typeof cardProviderModeSchema>;

export const putCardGuaranteeSettingsBodySchema = z.object({
  cardPaymentsEnabled: z.boolean(),
  cardHoldOnlyEnabled: z.boolean().default(true),
  cardProvider: cardProviderModeSchema.default("simulator"),
  cardApiBaseUrl: z
    .string()
    .trim()
    .max(400)
    .refine((v) => v === "" || /^https?:\/\/\S+$/i.test(v), {
      message: "URL d'API Carte Bancaire invalide.",
    })
    .nullable()
    .optional(),
  cardPublicKey: z.string().trim().max(240).nullable().optional(),
  /** Omis ou vide = conserver ; "__CLEAR__" = effacer. */
  cardSecretKey: z.string().trim().max(400).nullable().optional(),
  cardWebhookSecret: z.string().trim().max(400).nullable().optional(),
});
export type PutCardGuaranteeSettingsBody = z.infer<
  typeof putCardGuaranteeSettingsBodySchema
>;

export const cardGuaranteeSettingsDataSchema = z.object({
  restaurantId: z.string().uuid(),
  cardPaymentsEnabled: z.boolean(),
  cardHoldOnlyEnabled: z.boolean(),
  cardProvider: cardProviderModeSchema,
  cardApiBaseUrl: z.string().nullable(),
  cardPublicKeyMasked: z.string().nullable(),
  hasCardSecretKey: z.boolean(),
  hasCardWebhookSecret: z.boolean(),
  migrationReady: z.boolean(),
});
export type CardGuaranteeSettingsData = z.infer<typeof cardGuaranteeSettingsDataSchema>;

// ==============================================================================
// A5 — TICKET MOYEN / DÉPENSES CRM & CONNECTEUR WEBHOOK CAISSE (POS)
// ==============================================================================

export const posPaymentChannelSchema = z.enum([
  "cash",
  "mobile_money",
  "card",
  "mixed",
]);
export type PosPaymentChannelDto = z.infer<typeof posPaymentChannelSchema>;

export const recordStaffPosBillBodySchema = z.object({
  reservationId: z.string().uuid().optional(),
  customerId: z.string().uuid().optional(),
  amountXof: z.coerce.number().int().min(0).max(100_000_000),
  paymentChannel: posPaymentChannelSchema.default("mixed"),
  tableLabel: z.string().trim().max(40).nullable().optional(),
  externalTicketRef: z.string().trim().max(160).nullable().optional(),
  notes: z.string().trim().max(250).nullable().optional(),
  completeReservation: z.boolean().default(false),
});
export type RecordStaffPosBillBody = z.infer<typeof recordStaffPosBillBodySchema>;

export const putPosSettingsBodySchema = z.object({
  posProviderLabel: z.string().trim().max(120).nullable().optional(),
  /** Omis ou vide = conserver ; "__CLEAR__" = effacer ; "__GENERATE__" = générer un nouveau secret HMAC. */
  posWebhookSecret: z.string().trim().max(300).nullable().optional(),
});
export type PutPosSettingsBody = z.infer<typeof putPosSettingsBodySchema>;

export const posInboundWebhookPayloadSchema = z.object({
  ticketRef: z.string().trim().min(1).max(160),
  amountXof: z.coerce.number().int().min(0).max(100_000_000),
  paymentChannel: posPaymentChannelSchema.default("mixed"),
  reservationReference: z.string().trim().max(32).nullable().optional(),
  tableLabel: z.string().trim().max(40).nullable().optional(),
  customerPhone: z.string().trim().max(32).nullable().optional(),
  closedAt: z.string().datetime().optional(),
});
export type PosInboundWebhookPayload = z.infer<typeof posInboundWebhookPayloadSchema>;
