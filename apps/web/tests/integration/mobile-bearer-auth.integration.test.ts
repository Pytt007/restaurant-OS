import { randomUUID } from "node:crypto";
import { createPgPool } from "@ros/db";
import { applySqlMigrations } from "@ros/db/migrate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { GET as meGet } from "../../src/app/api/v1/me/route";
import { POST as createRestaurantPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { POST as orgsPost } from "../../src/app/api/v1/organizations/route";
import { GET as dashboardGet } from "../../src/app/api/v1/restaurants/[restaurantId]/dashboard/route";

const TEST_MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const TEST_APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

function makeBearerRequest(
  pathname: string,
  options: { method?: string; body?: unknown; bearerToken?: string } = {},
): Request {
  const headers = new Headers({
    "cf-connecting-ip": "196.47.128.45",
    "x-request-id": `req-${randomUUID()}`,
  });
  if (options.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  if (options.bearerToken) {
    headers.set("authorization", `Bearer ${options.bearerToken}`);
  }
  return new Request(`http://localhost:3000${pathname}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : null,
  });
}

describe("Mobile Bearer Auth (Better Auth bearer plugin + PostgreSQL 16)", () => {
  const migratorPool = createPgPool(TEST_MIGRATOR_URL, 2);
  const runId = randomUUID().slice(0, 8);
  const email = `mobile.staff.${runId}@synthetic.test`;
  const password = "MobileBearerPassword#2026";
  const createdUserIds: string[] = [];

  beforeAll(async () => {
    process.env.DATABASE_URL_APP = TEST_APP_URL;
    process.env.APP_ENV = "test";
    await applySqlMigrations(TEST_MIGRATOR_URL);
  });

  afterAll(async () => {
    const client = await migratorPool.connect();
    try {
      for (const uid of createdUserIds) {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', '', true)");
        await client.query("SELECT set_config('app.user_id', $1, true)", [uid]);
        await client.query(`DELETE FROM security_events WHERE user_id = $1`, [uid]);
        await client.query(`DELETE FROM user_active_contexts WHERE user_id = $1`, [uid]);
        await client.query(`DELETE FROM memberships WHERE user_id = $1`, [uid]);
        await client.query(
          `DELETE FROM audit_events WHERE restaurant_id IN (SELECT id FROM restaurants WHERE primary_owner_user_id = $1)`,
          [uid],
        );
        await client.query(`DELETE FROM restaurants WHERE primary_owner_user_id = $1`, [uid]);
        await client.query(`DELETE FROM organizations WHERE created_by_user_id = $1`, [uid]);
        await client.query(`DELETE FROM auth_user WHERE id = $1`, [uid]);
        await client.query("COMMIT");
      }
    } catch {
      await client.query("ROLLBACK").catch(() => undefined);
    } finally {
      client.release();
      await migratorPool.end();
    }
  });

  it("émet set-auth-token à la connexion, autorise /me et /dashboard sans cookie et révoque au sign-out", async () => {
    // 1. Inscription
    const signUp = await authPost(
      makeBearerRequest("/api/auth/sign-up/email", {
        method: "POST",
        body: { email, password, name: "Restaurateur Mobile" },
      }),
    );
    expect(signUp.status).toBe(200);
    const signUpJson = (await signUp.json()) as { user: { id: string } };
    createdUserIds.push(signUpJson.user.id);

    // 2. Connexion email -> header set-auth-token présent
    const signIn = await authPost(
      makeBearerRequest("/api/auth/sign-in/email", {
        method: "POST",
        body: { email, password },
      }),
    );
    expect(signIn.status).toBe(200);
    const bearerToken = signIn.headers.get("set-auth-token")?.trim();
    expect(bearerToken).toBeTruthy();

    // 3. Appel /api/v1/me avec Authorization: Bearer uniquement (0 cookie)
    const meRes = await meGet(
      makeBearerRequest("/api/v1/me", { bearerToken: bearerToken! }),
    );
    expect(meRes.status).toBe(200);
    const meJson = (await meRes.json()) as {
      data: { user: { id: string; email: string }; restaurants: unknown[] };
    };
    expect(meJson.data.user.email).toBe(email);

    // 4. Création org + restaurant puis consultation /dashboard avec Bearer
    const orgRes = await orgsPost(
      makeBearerRequest("/api/v1/organizations", {
        method: "POST",
        bearerToken: bearerToken!,
        body: { name: `Org Mobile ${runId}` },
      }),
    );
    expect(orgRes.status).toBe(201);
    const orgId = ((await orgRes.json()) as { data: { id: string } }).data.id;

    const restRes = await createRestaurantPost(
      makeBearerRequest(`/api/v1/organizations/${orgId}/restaurants`, {
        method: "POST",
        bearerToken: bearerToken!,
        body: {
          name: `Maquis Mobile ${runId}`,
          slug: `maquis-mobile-${runId}`,
          timezone: "Africa/Abidjan",
        },
      }),
      { params: Promise.resolve({ organizationId: orgId }) },
    );
    expect(restRes.status).toBe(201);
    const restaurantId = ((await restRes.json()) as { data: { id: string } }).data.id;

    const dashRes = await dashboardGet(
      makeBearerRequest(`/api/v1/restaurants/${restaurantId}/dashboard`, {
        bearerToken: bearerToken!,
      }),
      { params: Promise.resolve({ restaurantId }) },
    );
    expect(dashRes.status).toBe(200);

    // 5. Bearer invalide/altéré -> 401 AUTH_REQUIRED
    const invalidRes = await meGet(
      makeBearerRequest("/api/v1/me", { bearerToken: `${bearerToken!}tampered` }),
    );
    expect(invalidRes.status).toBe(401);

    // 6. Sign-out via Bearer -> révocation effective
    const signOutRes = await authPost(
      makeBearerRequest("/api/auth/sign-out", {
        method: "POST",
        bearerToken: bearerToken!,
        body: {},
      }),
    );
    expect(signOutRes.status).toBe(200);

    const afterSignOutRes = await meGet(
      makeBearerRequest("/api/v1/me", { bearerToken: bearerToken! }),
    );
    expect(afterSignOutRes.status).toBe(401);
  });
});
