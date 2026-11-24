import { NextResponse, type NextRequest } from "next/server";
import { healthResponseDataSchema } from "@ros/contracts";

export async function GET(request: NextRequest) {
  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID();

  const data = healthResponseDataSchema.parse({
    status: "ok",
    service: "restaurant-os-api",
    apiVersion: "v1",
    timestampUtc: new Date().toISOString(),
    pricingPublicEnabled: process.env.PRICING_PUBLIC_ENABLED === "true",
    realPaymentsEnabled: process.env.REAL_PAYMENTS_ENABLED === "true",
  });

  return NextResponse.json(
    {
      data,
      meta: { requestId },
    },
    {
      status: 200,
      headers: {
        "X-Request-ID": requestId,
        "Cache-Control": "no-store, no-cache, must-revalidate",
        "Referrer-Policy": "no-referrer",
      },
    },
  );
}
