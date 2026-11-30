import { z } from "zod";

const hhmmSchema = z
  .string()
  .regex(/^([01]\d|2[0-3]):([0-5]\d)$/, "Format horaire attendu HH:MM (ex. 19:00).");

const localDateSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, "Format de date attendu YYYY-MM-DD.");

export const allowedDurationSchema = z.union([
  z.literal(60),
  z.literal(90),
  z.literal(120),
  z.literal(150),
  z.literal(180),
]);

// --- 1. Services, horaires et exceptions (GET/PUT /restaurants/{rid}/schedules) ---

export const serviceScheduleInputSchema = z
  .object({
    id: z.string().uuid().optional(),
    weekday: z.number().int().min(0).max(6),
    serviceName: z.string().trim().min(2).max(80),
    localStart: hhmmSchema,
    localEnd: hhmmSchema,
    durationMinutes: allowedDurationSchema.default(90),
    slotStepMinutes: z.literal(15).default(15),
    isActive: z.boolean().default(true),
  })
  .refine((v) => v.localStart !== v.localEnd, {
    message: "L'heure de fin doit être différente de l'heure de début.",
    path: ["localEnd"],
  });

export const scheduleExceptionInputSchema = z
  .object({
    id: z.string().uuid().optional(),
    localDate: localDateSchema,
    serviceId: z.string().uuid().nullable().default(null),
    closed: z.boolean().default(true),
    overrideStart: hhmmSchema.nullable().default(null),
    overrideEnd: hhmmSchema.nullable().default(null),
    reason: z.string().trim().max(200).nullable().default(null),
  })
  .superRefine((v, ctx) => {
    if (v.closed) {
      if (v.overrideStart !== null || v.overrideEnd !== null) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["overrideStart"],
          message: "Une exception de fermeture ne doit pas contenir d'horaire dérogatoire.",
        });
      }
    } else {
      if (!v.overrideStart || !v.overrideEnd) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["overrideStart"],
          message: "Une exception d'ouverture dérogatoire exige overrideStart et overrideEnd.",
        });
      } else if (v.overrideStart === v.overrideEnd) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["overrideEnd"],
          message: "overrideEnd doit être différent de overrideStart.",
        });
      }
    }
  });

export const putSchedulesBodySchema = z.object({
  timezone: z.string().trim().min(1).max(64).optional(),
  confirmationMode: z.enum(["auto", "manual"]).optional(),
  pendingTtlMinutes: z.union([z.literal(15), z.literal(30), z.literal(60), z.literal(120)]).optional(),
  selfCancelCutoffHours: z.union([z.literal(0), z.literal(2), z.literal(6), z.literal(24)]).optional(),
  services: z.array(serviceScheduleInputSchema).max(56),
  exceptions: z.array(scheduleExceptionInputSchema).max(200).default([]),
});

// --- 2. Zones (GET/POST /zones, PATCH /zones/{zoneId}) ---

export const createZoneBodySchema = z.object({
  name: z.string().trim().min(2).max(80),
  sortOrder: z.number().int().min(0).max(1000).default(0),
  isActive: z.boolean().default(true),
});

export const updateZoneBodySchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    sortOrder: z.number().int().min(0).max(1000).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: "Au moins un champ à mettre à jour est requis.",
  });

// --- 3. Tables & Éditeur Plan de Salle 2D UX-02 (GET/POST /tables, PATCH/DELETE /tables/{tableId}, PUT /zones/{zoneId}/floor-layout) ---

const pgUuidSchema = z
  .string()
  .regex(
    /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    "Identifiant UUID invalide.",
  );

export const tableShapeSchema = z.enum(["square", "rectangle", "round"]);
export type TableShape = z.infer<typeof tableShapeSchema>;

export const floorElementKindSchema = z.enum([
  "wall",
  "partition",
  "door",
  "window",
  "counter",
  "bench",
  "plant",
  "lighting",
]);
export type FloorElementKind = z.infer<typeof floorElementKindSchema>;

export const floorPlan2dCoordsSchema = z.object({
  shape: tableShapeSchema.optional(),
  posX: z.number().min(0).max(5000).nullable().optional(),
  posY: z.number().min(0).max(5000).nullable().optional(),
  width: z.number().positive().max(2000).nullable().optional(),
  height: z.number().positive().max(2000).nullable().optional(),
  rotation: z.number().min(-360).max(360).nullable().optional(),
  isLocked: z.boolean().optional(),
});

export const zoneFloorElementInputSchema = z.object({
  id: pgUuidSchema.optional(),
  kind: floorElementKindSchema,
  label: z.string().trim().min(1, "Le libellé d'un élément de décor est requis.").max(80),
  posX: z.number().min(0).max(5000),
  posY: z.number().min(0).max(5000),
  width: z.number().min(8).max(3000),
  height: z.number().min(8).max(3000),
  rotation: z.number().min(-360).max(360).default(0),
  isLocked: z.boolean().default(false),
  zIndex: z.number().int().min(-100).max(1000).default(0),
});
export type ZoneFloorElementInput = z.infer<typeof zoneFloorElementInputSchema>;

export const zoneFloorTableLayoutInputSchema = z
  .object({
    id: pgUuidSchema.optional(),
    label: z.string().trim().min(1, "Le nom de chaque table est obligatoire.").max(40),
    minCapacity: z.number().int().min(1).max(100).default(1),
    maxCapacity: z.number().int().min(1).max(100),
    isActive: z.boolean().default(true),
    shape: tableShapeSchema.default("rectangle"),
    posX: z.number().min(0).max(5000),
    posY: z.number().min(0).max(5000),
    width: z.number().min(24).max(2000).default(96),
    height: z.number().min(24).max(2000).default(96),
    rotation: z.number().min(-360).max(360).default(0),
    isLocked: z.boolean().default(false),
  })
  .refine((v) => v.maxCapacity >= v.minCapacity, {
    message: "La capacité maximale doit être supérieure ou égale à la capacité minimale.",
    path: ["maxCapacity"],
  });
export type ZoneFloorTableLayoutInput = z.infer<typeof zoneFloorTableLayoutInputSchema>;

export const saveZoneFloorLayoutBodySchema = z.object({
  expectedLayoutVersion: z.number().int().min(1).optional(),
  planWidth: z.number().int().min(400).max(5000).optional(),
  planHeight: z.number().int().min(300).max(5000).optional(),
  tables: z.array(zoneFloorTableLayoutInputSchema).max(200),
  elements: z.array(zoneFloorElementInputSchema).max(300).default([]),
  deletedTableIds: z.array(pgUuidSchema).max(200).default([]),
});
export type SaveZoneFloorLayoutBody = z.infer<typeof saveZoneFloorLayoutBodySchema>;

export const createTableBodySchema = floorPlan2dCoordsSchema
  .extend({
    zoneId: pgUuidSchema,
    label: z.string().trim().min(1).max(40),
    minCapacity: z.number().int().min(1).max(100).default(1),
    maxCapacity: z.number().int().min(1).max(100),
    isActive: z.boolean().default(true),
  })
  .refine((v) => v.maxCapacity >= v.minCapacity, {
    message: "La capacité maximale doit être supérieure ou égale à la capacité minimale.",
    path: ["maxCapacity"],
  });

export const updateTableBodySchema = floorPlan2dCoordsSchema
  .extend({
    zoneId: pgUuidSchema.optional(),
    label: z.string().trim().min(1).max(40).optional(),
    minCapacity: z.number().int().min(1).max(100).optional(),
    maxCapacity: z.number().int().min(1).max(100).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: "Au moins un champ à mettre à jour est requis.",
  })
  .refine(
    (v) =>
      v.minCapacity === undefined ||
      v.maxCapacity === undefined ||
      v.maxCapacity >= v.minCapacity,
    {
      message: "La capacité maximale doit être supérieure ou égale à la capacité minimale.",
      path: ["maxCapacity"],
    },
  );

// --- 4. Combinaisons explicites de tables ---

export const createTableCombinationBodySchema = z
  .object({
    name: z.string().trim().min(2).max(80),
    tableIds: z.array(z.string().uuid()).min(2).max(12),
    minCapacity: z.number().int().min(2).max(200),
    totalCapacity: z.number().int().min(2).max(200),
    isActive: z.boolean().default(true),
  })
  .refine((v) => v.totalCapacity >= v.minCapacity, {
    message: "La capacité totale doit être supérieure ou égale à la capacité minimale.",
    path: ["totalCapacity"],
  });

export const updateTableCombinationBodySchema = z
  .object({
    name: z.string().trim().min(2).max(80).optional(),
    tableIds: z.array(z.string().uuid()).min(2).max(12).optional(),
    minCapacity: z.number().int().min(2).max(200).optional(),
    totalCapacity: z.number().int().min(2).max(200).optional(),
    isActive: z.boolean().optional(),
  })
  .refine((v) => Object.keys(v).length > 0, {
    message: "Au moins un champ à mettre à jour est requis.",
  });

// --- 5. Blocs d'occupation manuels [début, fin) ---

export const createOccupancyBlockBodySchema = z
  .object({
    tableId: z.string().uuid(),
    startsAt: z.string().datetime({ offset: true }),
    endsAt: z.string().datetime({ offset: true }),
    reason: z.string().trim().min(2).max(200),
  })
  .refine((v) => new Date(v.endsAt).getTime() > new Date(v.startsAt).getTime(), {
    message: "L'heure de fin doit être strictement postérieure à l'heure de début ([début, fin)).",
    path: ["endsAt"],
  });

// --- 6. Requête de calcul des disponibilités (staff & public lecture seule) ---

export const availabilityQuerySchema = z.object({
  date: localDateSchema,
  partySize: z.coerce.number().int().min(1).max(200),
  serviceId: z.string().uuid().optional(),
  zoneId: z.string().uuid().optional(),
  excludeReservationId: z.string().uuid().optional(),
});

export type PutSchedulesBody = z.infer<typeof putSchedulesBodySchema>;
export type CreateZoneBody = z.infer<typeof createZoneBodySchema>;
export type UpdateZoneBody = z.infer<typeof updateZoneBodySchema>;
export type CreateTableBody = z.infer<typeof createTableBodySchema>;
export type UpdateTableBody = z.infer<typeof updateTableBodySchema>;
export type CreateTableCombinationBody = z.infer<typeof createTableCombinationBodySchema>;
export type UpdateTableCombinationBody = z.infer<typeof updateTableCombinationBodySchema>;
export type CreateOccupancyBlockBody = z.infer<typeof createOccupancyBlockBodySchema>;
export type AvailabilityQuery = z.infer<typeof availabilityQuerySchema>;
