import { NextResponse, type NextRequest } from "next/server";
import { getValidatedServerEnv } from "@/lib/server-env";
import { healthResponseDataSchema } from "@ros/contracts";

export async function GET(request: NextRequest) {
  const requestId = request.headers.get("x-request-id") ?? crypto.randomUUID();
  let env;
  try {
    env = getValidatedServerEnv(process.env);
  } catch {
    return NextResponse.json(
      {
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "Configuration serveur invalide.",
        },
        meta: { requestId },
      },
      {
        status: 503,
        headers: {
          "X-Request-ID": requestId,
          "Cache-Control": "no-store, no-cache, must-revalidate",
          "Referrer-Policy": "no-referrer",
        },
      },
    );
  }

  const data = healthResponseDataSchema.parse({
    status: "ok",
    service: "restaurant-os-api",
    apiVersion: "v1",
    timestampUtc: new Date().toISOString(),
    pricingPublicEnabled: env.PRICING_PUBLIC_ENABLED,
    realPaymentsEnabled: env.REAL_PAYMENTS_ENABLED,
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
