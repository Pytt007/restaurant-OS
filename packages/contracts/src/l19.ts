import { z } from "zod";
import { googleReviewDelayHoursSchema } from "./l16";

/**
 * Contrats Zod & DTOs Lot 19 (Vague 6 — Parité 100 % EatNow Web) :
 * - B1. Filtre intelligent de satisfaction post-visite (1–5 ★ avant Google Maps)
 *       & Gestion des avis clients avec réponses assistées par IA
 * - B2. Dashboard consolidé Multi-établissements (Groupes, Chaînes & Hôtels)
 *       & Reconnaissance VIP inter-établissements
 */

// ==============================================================================
// B1 — FILTRE DE SATISFACTION 1–5 ★ & GESTION DES AVIS IA
// ==============================================================================

export const starRatingSchema = z.coerce.number().int().min(1).max(5);
export type StarRatingDto = z.infer<typeof starRatingSchema>;

export const reviewFilterMinStarsSchema = z.union([z.literal(4), z.literal(5)]);
export type ReviewFilterMinStarsDto = z.infer<typeof reviewFilterMinStarsSchema>;

export const guestFeedbackStatusSchema = z.enum([
  "new",
  "acknowledged",
  "replied",
  "resolved",
]);
export type GuestFeedbackStatusDto = z.infer<typeof guestFeedbackStatusSchema>;

export const submitPublicGuestReviewBodySchema = z.object({
  reservationReference: z.string().trim().max(32).nullable().optional(),
  guestName: z.string().trim().min(1, "Votre prénom ou nom est requis.").max(120),
  guestEmail: z
    .string()
    .trim()
    .email("Adresse e-mail invalide.")
    .max(254)
    .or(z.literal(""))
    .nullable()
    .optional(),
  rating: starRatingSchema,
  foodRating: starRatingSchema.nullable().optional(),
  serviceRating: starRatingSchema.nullable().optional(),
  ambianceRating: starRatingSchema.nullable().optional(),
  comment: z.string().trim().max(2000).nullable().optional(),
  locale: z.enum(["fr", "en"]).optional(),
});
export type SubmitPublicGuestReviewBody = z.infer<
  typeof submitPublicGuestReviewBodySchema
>;

export const putSmartReviewSettingsBodySchema = z.object({
  googleReviewEnabled: z.boolean(),
  googleReviewUrl: z
    .string()
    .trim()
    .max(500)
    .refine((v) => v === "" || /^https:\/\/\S+$/i.test(v), {
      message: "Le lien Google Maps doit commencer par https://",
    })
    .nullable()
    .optional(),
  googleReviewDelayHours: googleReviewDelayHoursSchema.default(2),
  reviewFilterEnabled: z.boolean().default(true),
  reviewFilterMinStars: reviewFilterMinStarsSchema.default(4),
});
export type PutSmartReviewSettingsBody = z.infer<
  typeof putSmartReviewSettingsBodySchema
>;

export const smartReviewSettingsDtoSchema = z.object({
  restaurantId: z.string().uuid(),
  restaurantSlug: z.string(),
  restaurantName: z.string(),
  googleReviewEnabled: z.boolean(),
  googleReviewUrl: z.string().nullable(),
  googleReviewDelayHours: googleReviewDelayHoursSchema,
  reviewFilterEnabled: z.boolean(),
  reviewFilterMinStars: reviewFilterMinStarsSchema,
  publicFeedbackUrl: z.string(),
  migrationReady: z.boolean(),
});
export type SmartReviewSettingsDto = z.infer<typeof smartReviewSettingsDtoSchema>;

export const guestFeedbackReviewItemDtoSchema = z.object({
  id: z.string().uuid(),
  reservationId: z.string().uuid().nullable(),
  reservationReference: z.string().nullable(),
  customerId: z.string().uuid().nullable(),
  guestName: z.string(),
  hasGuestEmail: z.boolean(),
  rating: z.number().int().min(1).max(5),
  foodRating: z.number().int().min(1).max(5).nullable(),
  serviceRating: z.number().int().min(1).max(5).nullable(),
  ambianceRating: z.number().int().min(1).max(5).nullable(),
  comment: z.string().nullable(),
  redirectedToGoogle: z.boolean(),
  status: guestFeedbackStatusSchema,
  aiDraftReply: z.string().nullable(),
  staffReply: z.string().nullable(),
  repliedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type GuestFeedbackReviewItemDto = z.infer<
  typeof guestFeedbackReviewItemDtoSchema
>;

export const staffReviewActionBodySchema = z.discriminatedUnion("action", [
  z.object({
    action: z.literal("generate_ai_reply"),
    locale: z.enum(["fr", "en"]).default("fr"),
  }),
  z.object({
    action: z.literal("send_reply"),
    replyText: z.string().trim().min(3, "La réponse est requise.").max(2500),
    sendEmailToGuest: z.boolean().default(true),
    markResolved: z.boolean().default(true),
  }),
  z.object({
    action: z.literal("update_status"),
    status: guestFeedbackStatusSchema,
  }),
]);
export type StaffReviewActionBody = z.infer<typeof staffReviewActionBodySchema>;

// ==============================================================================
// B2 — DASHBOARD CONSOLIDÉ MULTI-ÉTABLISSEMENTS (GROUPES & HÔTELS)
// ==============================================================================

export const groupOverviewPeriodSchema = z.enum(["today", "7d", "30d", "90d"]);
export type GroupOverviewPeriodDto = z.infer<typeof groupOverviewPeriodSchema>;

export const groupVenueMetricsDtoSchema = z.object({
  restaurantId: z.string().uuid(),
  organizationId: z.string().uuid(),
  slug: z.string(),
  name: z.string(),
  timezone: z.string(),
  planCode: z.enum(["starter", "pro", "premium"]),
  status: z.enum(["draft", "active", "suspended", "closed"]),
  roleCode: z.string(),
  todayBookings: z.number().int().nonnegative(),
  todayCovers: z.number().int().nonnegative(),
  periodBookings: z.number().int().nonnegative(),
  periodCovers: z.number().int().nonnegative(),
  noShowCount: z.number().int().nonnegative(),
  noShowRatePct: z.number().nonnegative(),
  posRevenueXof: z.number().int().nonnegative(),
  depositsCollectedXof: z.number().int().nonnegative(),
  averageTicketXof: z.number().int().nonnegative(),
  crmCustomersCount: z.number().int().nonnegative(),
  averageRating: z.number().min(0).max(5).nullable(),
  reviewsCount: z.number().int().nonnegative(),
  privateAlertsOpenCount: z.number().int().nonnegative(),
});
export type GroupVenueMetricsDto = z.infer<typeof groupVenueMetricsDtoSchema>;

export const crossVenueVipGuestDtoSchema = z.object({
  identityKey: z.string(),
  displayName: z.string(),
  contactMasked: z.string(),
  venuesCount: z.number().int().min(2),
  venueNames: z.array(z.string()),
  totalVisitsAcrossGroup: z.number().int().nonnegative(),
  totalSpendAcrossGroupXof: z.number().int().nonnegative(),
  isVipTagged: z.boolean(),
});
export type CrossVenueVipGuestDto = z.infer<typeof crossVenueVipGuestDtoSchema>;

export const groupConsolidatedOverviewDtoSchema = z.object({
  period: groupOverviewPeriodSchema,
  generatedAt: z.string().datetime(),
  totals: z.object({
    venuesCount: z.number().int().nonnegative(),
    todayBookings: z.number().int().nonnegative(),
    todayCovers: z.number().int().nonnegative(),
    periodBookings: z.number().int().nonnegative(),
    periodCovers: z.number().int().nonnegative(),
    noShowCount: z.number().int().nonnegative(),
    noShowRatePct: z.number().nonnegative(),
    posRevenueXof: z.number().int().nonnegative(),
    depositsCollectedXof: z.number().int().nonnegative(),
    crmCustomersCount: z.number().int().nonnegative(),
    averageRating: z.number().min(0).max(5).nullable(),
    reviewsCount: z.number().int().nonnegative(),
    privateAlertsOpenCount: z.number().int().nonnegative(),
  }),
  venues: z.array(groupVenueMetricsDtoSchema),
  crossVenueGuests: z.array(crossVenueVipGuestDtoSchema),
});
export type GroupConsolidatedOverviewDto = z.infer<
  typeof groupConsolidatedOverviewDtoSchema
>;
