import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { withAppPool } from "@/lib/db-request";
import {
  DepositEngineError,
  initiateGuestDepositCheckout,
} from "@/lib/deposit-engine";
import { extractPrivateReservationToken } from "@/lib/reservation-route-helpers";
import { initiateGuestDepositCheckoutBodySchema } from "@ros/contracts";

/**
 * POST /api/v1/public/reservations/{reference}/deposit/checkout
 * Lance une session Mobile Money (Wave, Orange Money, MTN, Moov, Djamo) sur le compte Jèko
 * du restaurant, authentifiée par le jeton privé de réservation du client.
 */
export async function POST(
  request: Request,
  context: { params: Promise<{ reference: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { reference } = await context.params;
    const parsedJson = await parseJsonBody(request, requestId);
    if (!parsedJson.ok) return parsedJson.response;

    const parsed = initiateGuestDepositCheckoutBodySchema.safeParse(parsedJson.body);
    if (!parsed.success) {
      return apiValidationError(parsed.error, requestId);
    }

    const rawToken = extractPrivateReservationToken(request, parsed.data.token);
    if (!rawToken) {
      return apiError(404, "NOT_FOUND", "Lien privé de réservation requis.", requestId);
    }

    return await withAppPool(async (pool) => {
      const outcome = await initiateGuestDepositCheckout(pool, {
        publicReference: reference,
        rawToken,
        paymentMethod: parsed.data.paymentMethod,
        ...(parsed.data.simulateInstantPay !== undefined
          ? { simulateInstantPay: parsed.data.simulateInstantPay }
          : {}),
      });
      return apiSuccess(outcome, requestId);
    });
  } catch (error) {
    if (error instanceof DepositEngineError) {
      return apiError(error.status, error.code, error.message, requestId);
    }
    logServerError(
      "POST /api/v1/public/reservations/[reference]/deposit/checkout failed",
      requestId,
      error,
    );
    return apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", requestId);
  }
}
