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
