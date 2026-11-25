import { handleStaffReservationTransition } from "@/lib/reservation-route-helpers";

export async function POST(
  request: Request,
  context: { params: Promise<{ restaurantId: string; reservationId: string }> },
) {
  return handleStaffReservationTransition(request, context.params, {
    permission: "reservation:reject",
    targetState: "rejected",
    allowReason: true,
    logLabel: "POST /api/v1/restaurants/[id]/reservations/[reservationId]/reject failed",
  });
}
