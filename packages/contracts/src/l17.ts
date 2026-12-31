import { z } from "zod";
import { depositPaymentMethodSchema } from "./l16";

/**
 * Contrats Zod & DTOs Lot 17 (Vague 4) — Ouverts à toutes les formules (Starter, Pro, Premium) :
 * 1. Menu digital QR, Rupture 1-clic & Pré-commande liée aux réservations
 * 2. Événements, Brunchs & Billetterie Mobile Money Jèko avec Billet QR de check-in
 * 3. Mode Accueil & Salle « Live Service » sur tablette (plan 2D temps réel, walk-ins 2 s, check-in QR)
 */

// ==============================================================================
// 1. MENU DIGITAL QR & PRÉ-COMMANDE
// ==============================================================================

export const menuDietaryTagSchema = z.enum([
  "signature",
  "vegetarian",
  "vegan",
  "halal",
  "gluten_free",
  "spicy",
  "seafood",
  "popular",
]);
export type MenuDietaryTagDto = z.infer<typeof menuDietaryTagSchema>;

export const putDigitalMenuSettingsBodySchema = z.object({
  digitalMenuEnabled: z.boolean(),
  preorderEnabled: z.boolean(),
  menuHighlightNote: z.string().trim().max(300).nullable().optional(),
});
export type PutDigitalMenuSettingsBody = z.infer<typeof putDigitalMenuSettingsBodySchema>;

export const createMenuCategoryBodySchema = z.object({
  nameFr: z.string().trim().min(1, "Le nom de la catégorie est requis.").max(120),
  nameEn: z.string().trim().max(120).nullable().optional(),
  descriptionFr: z.string().trim().max(300).nullable().optional(),
  descriptionEn: z.string().trim().max(300).nullable().optional(),
  sortOrder: z.coerce.number().int().min(-100).max(999).default(0),
  isActive: z.boolean().default(true),
});
export type CreateMenuCategoryBody = z.infer<typeof createMenuCategoryBodySchema>;

export const patchMenuCategoryBodySchema = createMenuCategoryBodySchema.partial();
export type PatchMenuCategoryBody = z.infer<typeof patchMenuCategoryBodySchema>;

export const createMenuItemBodySchema = z.object({
  categoryId: z.string().uuid("Catégorie invalide."),
  nameFr: z.string().trim().min(1, "Le nom du plat ou de la boisson est requis.").max(140),
  nameEn: z.string().trim().max(140).nullable().optional(),
  descriptionFr: z.string().trim().max(400).nullable().optional(),
  descriptionEn: z.string().trim().max(400).nullable().optional(),
  priceXof: z.coerce.number().int().min(0).max(10_000_000),
  dietaryTags: z.array(menuDietaryTagSchema).max(8).default([]),
  isAvailable: z.boolean().default(true),
  isActive: z.boolean().default(true),
  sortOrder: z.coerce.number().int().min(-100).max(999).default(0),
});
export type CreateMenuItemBody = z.infer<typeof createMenuItemBodySchema>;

export const patchMenuItemBodySchema = createMenuItemBodySchema.partial();
export type PatchMenuItemBody = z.infer<typeof patchMenuItemBodySchema>;

export const menuItemDtoSchema = z.object({
  id: z.string().uuid(),
  categoryId: z.string().uuid(),
  nameFr: z.string(),
  nameEn: z.string().nullable(),
  descriptionFr: z.string().nullable(),
  descriptionEn: z.string().nullable(),
  priceXof: z.number().int().nonnegative(),
  dietaryTags: z.array(menuDietaryTagSchema),
  isAvailable: z.boolean(),
  isActive: z.boolean(),
  sortOrder: z.number().int(),
});
export type MenuItemDto = z.infer<typeof menuItemDtoSchema>;

export const menuCategoryDtoSchema = z.object({
  id: z.string().uuid(),
  nameFr: z.string(),
  nameEn: z.string().nullable(),
  descriptionFr: z.string().nullable(),
  descriptionEn: z.string().nullable(),
  sortOrder: z.number().int(),
  isActive: z.boolean(),
  items: z.array(menuItemDtoSchema),
});
export type MenuCategoryDto = z.infer<typeof menuCategoryDtoSchema>;

export const staffDigitalMenuOverviewSchema = z.object({
  restaurant: z.object({
    id: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
    publicMenuUrl: z.string(),
    digitalMenuEnabled: z.boolean(),
    preorderEnabled: z.boolean(),
    menuHighlightNote: z.string().nullable(),
  }),
  tables: z.array(
    z.object({
      id: z.string().uuid(),
      label: z.string(),
      zoneName: z.string(),
    }),
  ),
  categories: z.array(menuCategoryDtoSchema),
  permissions: z.object({
    canWrite: z.boolean(),
  }),
  migrationReady: z.boolean(),
});
export type StaffDigitalMenuOverviewData = z.infer<typeof staffDigitalMenuOverviewSchema>;

export const publicDigitalMenuDataSchema = z.object({
  restaurant: z.object({
    name: z.string(),
    slug: z.string(),
    logoUrl: z.string().nullable(),
    publicDescription: z.string().nullable(),
    digitalMenuEnabled: z.boolean(),
    preorderEnabled: z.boolean(),
    menuHighlightNote: z.string().nullable(),
  }),
  categories: z.array(menuCategoryDtoSchema),
});
export type PublicDigitalMenuData = z.infer<typeof publicDigitalMenuDataSchema>;

// --- Pré-commande rattachée à une réservation ---

export const putGuestPreorderBodySchema = z.object({
  items: z
    .array(
      z.object({
        menuItemId: z.string().uuid(),
        quantity: z.coerce.number().int().min(1).max(50),
        guestNote: z.string().trim().max(200).nullable().optional(),
      }),
    )
    .max(30),
});
export type PutGuestPreorderBody = z.infer<typeof putGuestPreorderBodySchema>;

export const reservationPreorderLineDtoSchema = z.object({
  id: z.string().uuid(),
  menuItemId: z.string().uuid().nullable(),
  itemName: z.string(),
  unitPriceXof: z.number().int().nonnegative(),
  quantity: z.number().int().positive(),
  lineTotalXof: z.number().int().nonnegative(),
  guestNote: z.string().nullable(),
});
export type ReservationPreorderLineDto = z.infer<typeof reservationPreorderLineDtoSchema>;

export const reservationPreorderSummaryDtoSchema = z.object({
  enabled: z.boolean(),
  totalItemsCount: z.number().int().nonnegative(),
  estimatedTotalXof: z.number().int().nonnegative(),
  lines: z.array(reservationPreorderLineDtoSchema),
});
export type ReservationPreorderSummaryDto = z.infer<typeof reservationPreorderSummaryDtoSchema>;

// ==============================================================================
// 2. ÉVÉNEMENTS, BRUNCHS & BILLETTERIE MOBILE MONEY (JÈKO + QR CODE)
// ==============================================================================

export const restaurantEventCategorySchema = z.enum([
  "brunch",
  "live_music",
  "tasting_menu",
  "gala",
  "afterwork",
  "special",
]);
export type RestaurantEventCategoryDto = z.infer<typeof restaurantEventCategorySchema>;

export const eventTicketStateSchema = z.enum([
  "pending_payment",
  "valid",
  "checked_in",
  "canceled",
]);
export type EventTicketStateDto = z.infer<typeof eventTicketStateSchema>;

export const createRestaurantEventBodySchema = z.object({
  titleFr: z.string().trim().min(2, "Le titre de l'événement est requis.").max(160),
  titleEn: z.string().trim().max(160).nullable().optional(),
  descriptionFr: z.string().trim().max(800).nullable().optional(),
  descriptionEn: z.string().trim().max(800).nullable().optional(),
  category: restaurantEventCategorySchema.default("brunch"),
  startsAt: z.string().datetime({ offset: true, message: "Date/heure de début ISO-8601 requise." }),
  endsAt: z.string().datetime({ offset: true, message: "Date/heure de fin ISO-8601 requise." }),
  capacitySeats: z.coerce.number().int().min(1).max(2000),
  pricePerGuestXof: z.coerce.number().int().min(0).max(2_000_000).default(0),
  prepaymentRequired: z.boolean().default(true),
  dressCode: z.string().trim().max(120).nullable().optional(),
  isPublished: z.boolean().default(true),
});
export type CreateRestaurantEventBody = z.infer<typeof createRestaurantEventBodySchema>;

export const patchRestaurantEventBodySchema = createRestaurantEventBodySchema.partial();
export type PatchRestaurantEventBody = z.infer<typeof patchRestaurantEventBodySchema>;

export const restaurantEventDtoSchema = z.object({
  id: z.string().uuid(),
  slug: z.string(),
  titleFr: z.string(),
  titleEn: z.string().nullable(),
  descriptionFr: z.string().nullable(),
  descriptionEn: z.string().nullable(),
  category: restaurantEventCategorySchema,
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  capacitySeats: z.number().int().positive(),
  bookedSeats: z.number().int().nonnegative(),
  remainingSeats: z.number().int().nonnegative(),
  pricePerGuestXof: z.number().int().nonnegative(),
  prepaymentRequired: z.boolean(),
  dressCode: z.string().nullable(),
  isPublished: z.boolean(),
});
export type RestaurantEventDto = z.infer<typeof restaurantEventDtoSchema>;

export const eventTicketSummaryDtoSchema = z.object({
  ticketCode: z.string(),
  eventId: z.string().uuid(),
  eventTitleFr: z.string(),
  eventTitleEn: z.string().nullable(),
  eventCategory: restaurantEventCategorySchema,
  eventStartsAt: z.string().datetime(),
  eventEndsAt: z.string().datetime(),
  dressCode: z.string().nullable(),
  seatsCount: z.number().int().positive(),
  unitPriceXof: z.number().int().nonnegative(),
  totalAmountXof: z.number().int().nonnegative(),
  ticketState: eventTicketStateSchema,
  checkedInAt: z.string().datetime().nullable(),
});
export type EventTicketSummaryDto = z.infer<typeof eventTicketSummaryDtoSchema>;

const publicEventPhoneSchema = z
  .string()
  .trim()
  .transform((v) => v.replace(/[\s().-]+/g, ""))
  .refine((v) => /^\+[1-9][0-9]{6,15}$/.test(v), {
    message: "Numéro international requis (ex. +2250701020304 ou +33612345678).",
  });

export const createPublicEventBookingBodySchema = z.object({
  seatsCount: z.coerce.number().int().min(1).max(20),
  name: z.string().trim().min(1, "Votre nom est requis.").max(120),
  phone: publicEventPhoneSchema,
  email: z.string().trim().email("Adresse e-mail invalide.").max(254).nullable().optional(),
  notes: z.string().trim().max(400).nullable().optional(),
  paymentMethod: depositPaymentMethodSchema.default("wave"),
});
export type CreatePublicEventBookingBody = z.infer<typeof createPublicEventBookingBodySchema>;

export const staffEventAttendeeDtoSchema = z.object({
  bookingId: z.string().uuid(),
  eventId: z.string().uuid(),
  reservationId: z.string().uuid(),
  reservationReference: z.string(),
  ticketCode: z.string(),
  guestName: z.string(),
  guestPhone: z.string().nullable(),
  seatsCount: z.number().int().positive(),
  totalAmountXof: z.number().int().nonnegative(),
  ticketState: eventTicketStateSchema,
  depositState: z.string().nullable(),
  checkedInAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});
export type StaffEventAttendeeDto = z.infer<typeof staffEventAttendeeDtoSchema>;

// ==============================================================================
// 3. MODE ACCUEIL & SALLE « LIVE SERVICE » SUR TABLETTE
// ==============================================================================

export const createWalkInBodySchema = z.object({
  partySize: z.coerce.number().int().min(1).max(50),
  tableId: z.string().uuid().optional(),
  guestName: z.string().trim().max(120).optional(),
  guestPhone: z.string().trim().max(30).nullable().optional(),
  notes: z.string().trim().max(300).nullable().optional(),
  durationMinutes: z.coerce.number().int().min(30).max(360).default(90),
});
export type CreateWalkInBody = z.infer<typeof createWalkInBodySchema>;

export const quickCheckInCodeBodySchema = z.object({
  code: z
    .string()
    .trim()
    .min(4, "Saisissez un code réservation (ROS-…) ou billet (EVT-…).")
    .max(40),
  seatImmediately: z.boolean().default(false),
});
export type QuickCheckInCodeBody = z.infer<typeof quickCheckInCodeBodySchema>;

export const liveFloorTableItemSchema = z.object({
  id: z.string().uuid(),
  zoneId: z.string().uuid(),
  zoneName: z.string(),
  label: z.string(),
  minCapacity: z.number().int().positive(),
  maxCapacity: z.number().int().positive(),
  shape: z.enum(["rect", "round", "square", "booth"]),
  posX: z.number(),
  posY: z.number(),
  width: z.number(),
  height: z.number(),
  liveStatus: z.enum(["free", "upcoming", "checked_in", "seated", "blocked"]),
  elapsedSeatedMinutes: z.number().int().nonnegative().nullable(),
  activeReservationId: z.string().uuid().nullable(),
  blockReason: z.string().nullable(),
  nextReservationAt: z.string().datetime().nullable().optional(),
  nextReservationPartySize: z.number().int().positive().nullable().optional(),
});
export type LiveFloorTableItemDto = z.infer<typeof liveFloorTableItemSchema>;

export const liveServiceReservationCardSchema = z.object({
  id: z.string().uuid(),
  publicReference: z.string(),
  version: z.number().int().positive(),
  state: z.string(),
  source: z.string(),
  partySize: z.number().int().positive(),
  serviceName: z.string(),
  startsAt: z.string().datetime(),
  endsAt: z.string().datetime(),
  guestName: z.string(),
  guestPhone: z.string().nullable(),
  crmTags: z.array(z.string()),
  dietaryNotes: z.string().nullable(),
  notes: z.string().nullable(),
  tableIds: z.array(z.string().uuid()),
  tableLabels: z.array(z.string()),
  depositState: z.string().nullable(),
  depositAmountXof: z.number().int().nullable(),
  preorderItemsCount: z.number().int().nonnegative(),
  preorderSummary: z.string().nullable(),
  eventTicketCode: z.string().nullable(),
  eventTitle: z.string().nullable(),
  eventTicketState: eventTicketStateSchema.nullable(),
});
export type LiveServiceReservationCardDto = z.infer<typeof liveServiceReservationCardSchema>;

export const setOnlineBookingPauseBodySchema = z.object({
  mode: z.enum(["pause_30m", "pause_60m", "pause_end_of_day", "resume"]),
  reason: z.string().trim().max(160).optional(),
});
export type SetOnlineBookingPauseBody = z.infer<typeof setOnlineBookingPauseBodySchema>;

export const onlineBookingPauseStatusSchema = z.object({
  active: z.boolean(),
  pausedUntil: z.string().datetime().nullable(),
  reason: z.string().nullable(),
});
export type OnlineBookingPauseStatusDto = z.infer<typeof onlineBookingPauseStatusSchema>;

export const liveServiceSnapshotSchema = z.object({
  restaurant: z.object({
    id: z.string().uuid(),
    name: z.string(),
    slug: z.string(),
    timezone: z.string(),
  }),
  localDate: z.string(),
  nowIso: z.string().datetime(),
  onlineBookingPause: onlineBookingPauseStatusSchema.optional(),
  kpis: z.object({
    seatedGuests: z.number().int().nonnegative(),
    seatedTables: z.number().int().nonnegative(),
    freeTables: z.number().int().nonnegative(),
    upcomingArrivals: z.number().int().nonnegative(),
    vipOrAllergyAlerts: z.number().int().nonnegative(),
    waitingListCount: z.number().int().nonnegative(),
  }),
  zones: z.array(
    z.object({
      id: z.string().uuid(),
      name: z.string(),
      planWidth: z.number(),
      planHeight: z.number(),
    }),
  ),
  tables: z.array(liveFloorTableItemSchema),
  reservations: z.array(liveServiceReservationCardSchema),
  permissions: z.object({
    canSeatAndCheckIn: z.boolean(),
    canCreateWalkIn: z.boolean(),
    canManageOnlinePause: z.boolean().optional(),
  }),
});
export type LiveServiceSnapshotData = z.infer<typeof liveServiceSnapshotSchema>;
