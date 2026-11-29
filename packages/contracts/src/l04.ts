import { z } from "zod";

const e164PhoneSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s().-]+/g, ""))
  .refine((v) => /^\+[1-9][0-9]{6,15}$/.test(v), {
    message:
      "Numéro de téléphone international requis (ex. +2250701020304 ou +33612345678). Pour un numéro local ivoirien (07…), ajoutez l'indicatif +225.",
  });

export const confirmationModeSchema = z.enum(["auto", "manual"]);
export const pendingTtlMinutesSchema = z.union([
  z.literal(15),
  z.literal(30),
  z.literal(60),
  z.literal(120),
]);
export const selfCancelCutoffHoursSchema = z.union([
  z.literal(0),
  z.literal(2),
  z.literal(6),
  z.literal(24),
]);

const customerContactBase = z.object({
  name: z.string().trim().min(1).max(120),
  phone: e164PhoneSchema.optional(),
  email: z.string().trim().email().max(254).optional(),
  notes: z.string().trim().max(500).optional(),
});

// --- 1. Création publique sans compte client (POST /public/restaurants/{slug}/reservations) ---
export const createPublicReservationBodySchema = customerContactBase
  .extend({
    startsAt: z.string().datetime({ offset: true }),
    partySize: z.number().int().min(1).max(200),
    source: z.enum(["public", "widget"]).default("public"),
    preferredZoneId: z.string().uuid().optional(),
  })
  .refine((v) => Boolean(v.phone || v.email), {
    message: "Un téléphone E.164 ou une adresse e-mail est requis pour gérer la réservation.",
    path: ["phone"],
  });

// --- 2. Création staff (POST /restaurants/{rid}/reservations) ---
export const createStaffReservationBodySchema = customerContactBase
  .extend({
    startsAt: z.string().datetime({ offset: true }),
    partySize: z.number().int().min(1).max(200),
    source: z.literal("staff").default("staff"),
    preferredZoneId: z.string().uuid().optional(),
    preferredTableId: z.string().uuid().optional(),
  })
  .refine((v) => Boolean(v.phone || v.email), {
    message: "Un téléphone E.164 ou une adresse e-mail est requis.",
    path: ["phone"],
  });

// --- 3. Modification staff (PATCH /restaurants/{rid}/reservations/{id}) ---
// Note sécurité/intégrité : le report d'horaire passe exclusivement par POST /reschedule.
export const updateReservationBodySchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    partySize: z.number().int().min(1).max(200).optional(),
    preferredZoneId: z.string().uuid().optional(),
    preferredTableId: z.string().uuid().optional(),
    notes: z.string().trim().max(500).nullable().optional(),
  })
  .refine(
    (v) =>
      v.partySize !== undefined ||
      v.preferredZoneId !== undefined ||
      v.preferredTableId !== undefined ||
      v.notes !== undefined,
    { message: "Au moins un champ à modifier est requis." },
  );

// --- 3b. Replanification atomique (POST /restaurants/{rid}/reservations/{id}/reschedule) ---
export const rescheduleReservationBodySchema = z.object({
  expectedVersion: z.number().int().min(1),
  startsAt: z.string().datetime({ offset: true }),
  partySize: z.number().int().min(1).max(200).optional(),
  preferredZoneId: z.string().uuid().optional(),
  preferredTableId: z.string().uuid().optional(),
  reason: z.string().trim().max(250).optional(),
});

// --- 4. Transitions staff avec expectedVersion obligatoire ---
export const versionedActionBodySchema = z.object({
  expectedVersion: z.number().int().min(1),
});

export const rejectOrCancelReservationBodySchema = z.object({
  expectedVersion: z.number().int().min(1),
  reason: z.string().trim().max(250).optional(),
});

export const seatReservationBodySchema = z.object({
  expectedVersion: z.number().int().min(1),
  tableId: z.string().uuid().optional(),
});

export const reassignReservationBodySchema = z
  .object({
    expectedVersion: z.number().int().min(1),
    destinationZoneId: z.string().uuid().optional(),
    tableId: z.string().uuid().optional(),
  })
  .refine((v) => Boolean(v.destinationZoneId || v.tableId), {
    message: "destinationZoneId ou tableId est requis pour la réaffectation.",
  });

// --- 5. Annulation publique par lien privé ---
export const publicCancelReservationBodySchema = z.object({
  token: z.string().trim().min(16).max(256).optional(),
  reason: z.string().trim().max(250).optional(),
});

// --- 6. Récupération de lien privé (demande publique & réémission staff double preuve) ---
export const publicRecoveryRequestBodySchema = z.object({
  restaurantSlug: z.string().trim().min(2).max(80),
  channel: z.enum(["phone", "email"]),
  contactValue: z.string().trim().min(3).max(254),
});

export const reissueReservationLinkBodySchema = z.object({
  expectedVersion: z.number().int().min(1),
  channel: z.enum(["phone", "email"]),
  originalChannelAccessible: z.boolean(),
  channelVerified: z.boolean(),
  secondaryProofVerified: z.boolean(),
  secondaryProofSummary: z.string().trim().min(3).max(200),
});

export type CreatePublicReservationBody = z.infer<typeof createPublicReservationBodySchema>;
export type CreateStaffReservationBody = z.infer<typeof createStaffReservationBodySchema>;
export type UpdateReservationBody = z.infer<typeof updateReservationBodySchema>;
export type RescheduleReservationBody = z.infer<typeof rescheduleReservationBodySchema>;
export type ReassignReservationBody = z.infer<typeof reassignReservationBodySchema>;
export type ReissueReservationLinkBody = z.infer<typeof reissueReservationLinkBodySchema>;
