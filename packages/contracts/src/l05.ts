import { z } from "zod";

/**
 * Contrats Zod Lot 5 (L05) — Site public, profil public restaurant et configuration widget.
 */

export const putWidgetSettingsBodySchema = z.object({
  widgetAllowedOrigins: z.array(z.string().trim().min(8).max(200)).max(20),
  publicDescription: z.string().trim().max(400).nullable().optional(),
});

export type PutWidgetSettingsBody = z.infer<typeof putWidgetSettingsBodySchema>;
