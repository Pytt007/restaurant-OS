import { z } from "zod";

/**
 * Contrats REST /api/v1 du Lot 1 (L01) — 04_Contrats_API.md §C & §D
 */

export const organizationStatusSchema = z.enum(["active", "suspended", "closed"]);
export const restaurantStatusSchema = z.enum(["draft", "active", "suspended", "closed"]);
export const systemRoleCodeSchema = z.enum(["owner", "manager", "receptionist", "custom"]);
export const planCodeSchema = z.enum(["starter", "pro", "premium"]);

export const createOrganizationBodySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Le nom de l'organisation doit contenir au moins 2 caractères.")
    .max(120, "Le nom de l'organisation ne peut pas dépasser 120 caractères."),
});

export type CreateOrganizationBody = z.infer<typeof createOrganizationBodySchema>;

export const createRestaurantBodySchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Le nom du restaurant doit contenir au moins 2 caractères.")
    .max(120, "Le nom du restaurant ne peut pas dépasser 120 caractères."),
  slug: z
    .string()
    .trim()
    .min(3, "Le slug doit contenir au moins 3 caractères.")
    .max(64, "Le slug ne peut pas dépasser 64 caractères.")
    .optional(),
  timezone: z.string().trim().min(1).max(64).default("Africa/Abidjan"),
});

export type CreateRestaurantBody = z.infer<typeof createRestaurantBodySchema>;

export const updateRestaurantBodySchema = z
  .object({
    name: z.string().trim().min(2).max(120).optional(),
    timezone: z.string().trim().min(1).max(64).optional(),
  })
  .refine((val) => val.name !== undefined || val.timezone !== undefined, {
    message: "Au moins un champ modifiable (name ou timezone) doit être fourni.",
  });

export type UpdateRestaurantBody = z.infer<typeof updateRestaurantBodySchema>;

export const setActiveRestaurantBodySchema = z.object({
  restaurantId: z.string().uuid("Identifiant de restaurant invalide (UUID requis)."),
});

export type SetActiveRestaurantBody = z.infer<typeof setActiveRestaurantBodySchema>;

export const organizationSummarySchema = z.object({
  id: z.string().uuid(),
  name: z.string(),
  status: organizationStatusSchema,
  trialClaimedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
});

export const restaurantSummarySchema = z.object({
  id: z.string().uuid(),
  organizationId: z.string().uuid(),
  slug: z.string(),
  name: z.string(),
  timezone: z.string(),
  currentPlanCode: planCodeSchema.default("pro"),
  status: restaurantStatusSchema,
  activatedAt: z.string().datetime().nullable(),
  roleCode: systemRoleCodeSchema,
  roleId: z.string().uuid().optional(),
  isPrimaryOwner: z.boolean(),
  permissions: z.array(z.string()).default([]),
  hasPendingOwnershipTransfer: z.boolean().default(false),
  logoUrl: z.string().nullable().optional(),
});

export const meResponseDataSchema = z.object({
  user: z.object({
    id: z.string(),
    email: z.string().email(),
    name: z.string(),
    twoFactorEnabled: z.boolean(),
  }),
  isSaasAdmin: z.boolean().default(false),
  organizations: z.array(organizationSummarySchema),
  restaurants: z.array(restaurantSummarySchema),
  activeRestaurantId: z.string().uuid().nullable(),
});

export type MeResponseData = z.infer<typeof meResponseDataSchema>;
