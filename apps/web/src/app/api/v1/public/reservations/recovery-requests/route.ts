import {
  apiSuccess,
  apiValidationError,
  getRequestId,
  parseJsonBody,
} from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import { hashToken } from "@/lib/rbac";
import { mapReservationEngineError } from "@/lib/reservation-route-helpers";
import { publicRecoveryRequestBodySchema } from "@ros/contracts";
import { withPublicSlugLookup, withTenantTransaction } from "@ros/db";
import { normalizeCustomerEmail, normalizeCustomerPhone } from "@ros/domain";

/**
 * POST /api/v1/public/reservations/recovery-requests (04_Contrats_API.md §B, DEC-038, DEC-044, SEC-007)
 * - Accusé de réception strictement générique : ne révèle JAMAIS l'existence ou non d'une réservation
 * - Aucun lien émis ici : la réémission exige l'action d'un staff habilité après double vérification
 */
export async function POST(request: Request) {
  const requestId = getRequestId(request);
  try {
    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = publicRecoveryRequestBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    const genericAck = {
      accepted: true,
      message:
        "Si une réservation correspond à ces informations, l'établissement pourra vérifier votre demande selon sa procédure de sécurité.",
    };

    const slug = parsed.data.restaurantSlug.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]{1,78}[a-z0-9]$/.test(slug)) {
      return apiSuccess(genericAck, requestId, 202);
    }

    let normalizedContact: string | null = null;
    try {
      normalizedContact =
        parsed.data.channel === "phone"
          ? normalizeCustomerPhone(parsed.data.contactValue)
          : normalizeCustomerEmail(parsed.data.contactValue);
    } catch {
      return apiSuccess(genericAck, requestId, 202);
    }
    if (!normalizedContact) {
      return apiSuccess(genericAck, requestId, 202);
    }

    const contactDigest = hashToken(normalizedContact);

    await withAppPool(async (pool) => {
      const rest = await withPublicSlugLookup(pool, slug, async (client) => {
        const r = await client.query<{ id: string }>(
          `SELECT id FROM restaurants WHERE slug = $1 AND status = 'active' LIMIT 1`,
          [slug],
        );
        return r.rows[0] ?? null;
      });
      if (!rest) return;

      await withTenantTransaction(pool, rest.id, async (client) => {
        const resMatch = await client.query<{ id: string }>(
          `SELECT r.id
           FROM reservations r
           INNER JOIN customers c ON c.id = r.customer_id AND c.restaurant_id = r.restaurant_id
           WHERE r.restaurant_id = $1
             AND r.state IN ('pending', 'confirmed')
             AND (
               ($2 = 'phone' AND c.phone_e164 = $3)
               OR ($2 = 'email' AND c.email_normalized = $3)
             )
           ORDER BY r.service_start ASC
           LIMIT 1`,
          [rest.id, parsed.data.channel, normalizedContact],
        );
        const matchedReservationId = resMatch.rows[0]?.id ?? null;

        await client.query(
          `INSERT INTO recovery_requests (
             restaurant_id, reservation_id, initiator, contact_channel, contact_digest, outcome, metadata_redacted
           )
           VALUES ($1, $2, 'guest', $3, $4, $5, $6::jsonb)`,
          [
            rest.id,
            matchedReservationId,
            parsed.data.channel,
            contactDigest,
            matchedReservationId ? "requested" : "unmatched",
            JSON.stringify({ requestId }),
          ],
        );
      });
    });

    return apiSuccess(genericAck, requestId, 202);
  } catch (error) {
    return mapReservationEngineError(
      error,
      requestId,
      "POST /api/v1/public/reservations/recovery-requests failed",
    );
  }
}
