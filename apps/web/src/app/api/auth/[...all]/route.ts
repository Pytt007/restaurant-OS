import { createAuthForPool, resolveBaseUrl } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";

async function handleAuth(request: Request): Promise<Response> {
  return withAppPool(async (pool) => {
    const auth = createAuthForPool(pool, resolveBaseUrl(request));
    return auth.handler(request);
  });
}

export async function GET(request: Request) {
  return handleAuth(request);
}

export async function POST(request: Request) {
  return handleAuth(request);
}
