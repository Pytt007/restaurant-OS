import { z } from "zod";
import { PERMISSION_CATALOG } from "./permissions";

/**
 * Contrats REST /api/v1 du Lot 2 (L02) — 04_Contrats_API.md §E & §H
 */

const allPermissionCodes = PERMISSION_CATALOG.map((p) => p.code) as [string, ...string[]];

export const createInvitationBodySchema = z.object({
  recipient: z
    .string()
    .trim()
    .min(3, "Adresse e-mail ou numéro de téléphone requis.")
    .max(160),
  roleId: z.string().uuid("Identifiant de rôle invalide."),
});

export type CreateInvitationBody = z.infer<typeof createInvitationBodySchema>;

export const updateMemberRoleBodySchema = z.object({
  roleId: z.string().uuid("Identifiant de rôle invalide."),
});

export const createCustomRoleBodySchema = z.object({
  code: z
    .string()
    .trim()
    .toLowerCase()
    .regex(/^[a-z0-9][a-z0-9_-]{1,48}$/, "Code rôle invalide (minuscules, chiffres, - ou _)."),
  label: z.string().trim().min(2).max(80),
  permissions: z.array(z.enum(allPermissionCodes)).min(1, "Sélectionnez au moins une permission."),
});

export type CreateCustomRoleBody = z.infer<typeof createCustomRoleBodySchema>;

export const updateCustomRoleBodySchema = z
  .object({
    label: z.string().trim().min(2).max(80).optional(),
    permissions: z.array(z.enum(allPermissionCodes)).min(1).optional(),
  })
  .refine((v) => v.label !== undefined || v.permissions !== undefined, {
    message: "Fournissez un libellé ou une liste de permissions.",
  });

export const initiateOwnershipTransferBodySchema = z.object({
  toUserId: z.string().trim().min(1, "Bénéficiaire requis."),
  currentPassword: z.string().min(1, "Réauthentification par mot de passe obligatoire."),
  totpCode: z
    .string()
    .trim()
    .regex(/^\d{6}$/, "Code TOTP à 6 chiffres obligatoire."),
});

export type InitiateOwnershipTransferBody = z.infer<typeof initiateOwnershipTransferBodySchema>;

export const createOwnershipRecoveryCaseBodySchema = z.object({
  restaurantId: z.string().uuid(),
  targetNewOwnerUserId: z.string().trim().min(1),
  justification: z.string().trim().min(10, "Justification documentée requise (min 10 caractères).").max(2000),
  evidenceSummaryRedacted: z
    .string()
    .trim()
    .min(10, "Résumé expurgé des preuves de légitimité requis.")
    .max(2000),
});

export type CreateOwnershipRecoveryCaseBody = z.infer<typeof createOwnershipRecoveryCaseBodySchema>;
