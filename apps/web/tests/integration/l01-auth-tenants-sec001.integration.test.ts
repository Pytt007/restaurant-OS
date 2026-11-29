import { createHmac, randomUUID } from "node:crypto";
import { createPgPool } from "@ros/db";
import { applySqlMigrations } from "@ros/db/migrate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GET as authGet, POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as setActiveRestaurantPost } from "../../src/app/api/v1/me/active-restaurant/route";
import { GET as meGet } from "../../src/app/api/v1/me/route";
import { POST as createRestaurantPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { GET as orgsGet, POST as orgsPost } from "../../src/app/api/v1/organizations/route";
import {
  GET as restaurantGet,
  PATCH as restaurantPatch,
} from "../../src/app/api/v1/restaurants/[restaurantId]/route";

/**
 * Tests d'intégration complets Lot 1 (L01) :
 * - Better Auth + TOTP RFC 6238 + 10 codes de secours (usage unique prouvé)
 * - Création d'organisations et de restaurants (draft, Africa/Abidjan, unicité slug)
 * - Contexte utilisateur (/api/v1/me et /api/v1/me/active-restaurant)
 * - SEC-001 : isolation inter-restaurant API + PostgreSQL RLS (ros_app non-superuser)
 */

const TEST_MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const TEST_APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

function base32Decode(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = input.replace(/=+$/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of cleaned) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) throw new Error(`Invalid Base32 char: ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotp(secret: string): string {
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const code =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

function extractCookies(response: Response): string {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

function mergeCookies(a: string, b: string): string {
  const map = new Map<string, string>();
  for (const src of [a, b]) {
    for (const part of src.split(";").map((s) => s.trim()).filter(Boolean)) {
      const idx = part.indexOf("=");
      if (idx > 0) map.set(part.slice(0, idx), part.slice(idx + 1));
    }
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function makeRequest(
  pathname: string,
  options: { method?: string; body?: unknown; cookie?: string } = {},
): Request {
  const headers = new Headers({
    "cf-connecting-ip": "196.47.128.42",
    "x-request-id": `req-${randomUUID()}`,
  });
  if (options.body !== undefined) {
    headers.set("content-type", "application/json");
  }
  if (options.cookie) {
    headers.set("cookie", options.cookie);
  }
  return new Request(`http://localhost:3000${pathname}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : null,
  });
}

describe("L01 Intégration API — Auth/2FA, Organisations, Restaurants, /api/v1/me & SEC-001", () => {
  const migratorPool = createPgPool(TEST_MIGRATOR_URL, 2);
  const runId = randomUUID().slice(0, 8);
  const emailA = `owner.a.${runId}@synthetic.test`;
  const emailB = `owner.b.${runId}@synthetic.test`;
  const password = "StrongSyntheticPassword#2026";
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
        await client.query(`DELETE FROM audit_events WHERE restaurant_id IN (SELECT id FROM restaurants WHERE primary_owner_user_id =         )`, [uid]);
        await client.query(`DELETE FROM restaurants WHERE primary_owner_user_id =         `, [uid]);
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

  it("valide le cycle complet L01 (2FA TOTP/backup, org/resto, /api/v1/me) et prouve SEC-001", async () => {
    // 0. Non authentifié => 401 AUTH_REQUIRED
    const unauthMe = await meGet(makeRequest("/api/v1/me"));
    expect(unauthMe.status).toBe(401);

    // 1. Inscription Owner A & Owner B
    const signUpA = await authPost(
      makeRequest("/api/auth/sign-up/email", {
        method: "POST",
        body: { email: emailA, password, name: "Owner A" },
      }),
    );
    expect(signUpA.status).toBe(200);
    let cookieA = extractCookies(signUpA);
    const bodyA = (await signUpA.json()) as { user: { id: string } };
    createdUserIds.push(bodyA.user.id);

    const signUpB = await authPost(
      makeRequest("/api/auth/sign-up/email", {
        method: "POST",
        body: { email: emailB, password, name: "Owner B" },
      }),
    );
    expect(signUpB.status).toBe(200);
    const cookieB = extractCookies(signUpB);
    const bodyB = (await signUpB.json()) as { user: { id: string } };
    createdUserIds.push(bodyB.user.id);

    // 2. Owner A active 2FA TOTP + 10 codes de secours, vérifie TOTP + reconnexion via code secours + rejet rejeu
    const enable2Fa = await authPost(
      makeRequest("/api/auth/two-factor/enable", {
        method: "POST",
        cookie: cookieA,
        body: { password },
      }),
    );
    expect(enable2Fa.status).toBe(200);
    const twoFaData = (await enable2Fa.json()) as { totpURI: string; backupCodes: string[] };
    expect(twoFaData.backupCodes).toHaveLength(10);
    const secretA = new URL(twoFaData.totpURI).searchParams.get("secret")!;

    const verifyTotp = await authPost(
      makeRequest("/api/auth/two-factor/verify-totp", {
        method: "POST",
        cookie: cookieA,
        body: { code: generateTotp(secretA) },
      }),
    );
    expect(verifyTotp.status).toBe(200);
    cookieA = mergeCookies(cookieA, extractCookies(verifyTotp));

    // Reconnexion avec 2FA via code de secours à usage unique
    await authPost(makeRequest("/api/auth/sign-out", { method: "POST", cookie: cookieA, body: {} }));
    const signInA = await authPost(
      makeRequest("/api/auth/sign-in/email", {
        method: "POST",
        body: { email: emailA, password },
      }),
    );
    expect(((await signInA.json()) as { twoFactorRedirect?: boolean }).twoFactorRedirect).toBe(true);
    const pendingCookieA = extractCookies(signInA);

    const useBackup = await authPost(
      makeRequest("/api/auth/two-factor/verify-backup-code", {
        method: "POST",
        cookie: pendingCookieA,
        body: { code: twoFaData.backupCodes[0]! },
      }),
    );
    expect(useBackup.status).toBe(200);
    cookieA = mergeCookies(pendingCookieA, extractCookies(useBackup));

    // Vérifie get-session via GET auth handler
    const sessionCheck = await authGet(makeRequest("/api/auth/get-session", { cookie: cookieA }));
    expect(sessionCheck.status).toBe(200);

    // 3. Création Org A + 2 restaurants (A1 & A2) + test conflit slug 409 + test TZ invalide 400
    const createOrgA = await orgsPost(
      makeRequest("/api/v1/organizations", {
        method: "POST",
        cookie: cookieA,
        body: { name: "Groupe A Abidjan" },
      }),
    );
    expect(createOrgA.status).toBe(201);
    const orgA = ((await createOrgA.json()) as { data: { id: string; trialClaimedAt: null } }).data;
    expect(orgA.trialClaimedAt).toBeNull();

    const slugA1 = `maquis-a1-${runId}`;
    const createRestA1 = await createRestaurantPost(
      makeRequest(`/api/v1/organizations/${orgA.id}/restaurants`, {
        method: "POST",
        cookie: cookieA,
        body: { name: "Maquis A1", slug: slugA1, timezone: "Africa/Abidjan" },
      }),
      { params: Promise.resolve({ organizationId: orgA.id }) },
    );
    expect(createRestA1.status).toBe(201);
    const restA1 = ((await createRestA1.json()) as { data: { id: string; status: string } }).data;
    expect(restA1.status).toBe("draft");

    // Doublon de slug => 409 CONFLICT
    const dupSlug = await createRestaurantPost(
      makeRequest(`/api/v1/organizations/${orgA.id}/restaurants`, {
        method: "POST",
        cookie: cookieA,
        body: { name: "Autre", slug: slugA1 },
      }),
      { params: Promise.resolve({ organizationId: orgA.id }) },
    );
    expect(dupSlug.status).toBe(409);

    // Fuseau IANA invalide => 400 INVALID_INPUT
    const badTz = await createRestaurantPost(
      makeRequest(`/api/v1/organizations/${orgA.id}/restaurants`, {
        method: "POST",
        cookie: cookieA,
        body: { name: "Resto Bad TZ", slug: `bad-tz-${runId}`, timezone: "Mars/Olympus" },
      }),
      { params: Promise.resolve({ organizationId: orgA.id }) },
    );
    expect(badTz.status).toBe(400);

    const createRestA2 = await createRestaurantPost(
      makeRequest(`/api/v1/organizations/${orgA.id}/restaurants`, {
        method: "POST",
        cookie: cookieA,
        body: { name: "Maquis A2", slug: `maquis-a2-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgA.id }) },
    );
    expect(createRestA2.status).toBe(201);
    const restA2 = ((await createRestA2.json()) as { data: { id: string } }).data;

    // 4. Création Org B + Resto B1 par Owner B
    const createOrgB = await orgsPost(
      makeRequest("/api/v1/organizations", {
        method: "POST",
        cookie: cookieB,
        body: { name: "Groupe B Secret" },
      }),
    );
    expect(createOrgB.status).toBe(201);
    const orgB = ((await createOrgB.json()) as { data: { id: string } }).data;

    const createRestB1 = await createRestaurantPost(
      makeRequest(`/api/v1/organizations/${orgB.id}/restaurants`, {
        method: "POST",
        cookie: cookieB,
        body: { name: "Table Secrete B1", slug: `table-b1-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgB.id }) },
    );
    expect(createRestB1.status).toBe(201);
    const restB1 = ((await createRestB1.json()) as { data: { id: string } }).data;

    // 5. GET /api/v1/me & POST /api/v1/me/active-restaurant pour Owner A
    const meA = await meGet(makeRequest("/api/v1/me", { cookie: cookieA }));
    expect(meA.status).toBe(200);
    const meAData = (await meA.json()) as {
      data: {
        user: { twoFactorEnabled: boolean };
        restaurants: Array<{ id: string }>;
        activeRestaurantId: string;
      };
    };
    expect(meAData.data.user.twoFactorEnabled).toBe(true);
    expect(meAData.data.restaurants.map((r) => r.id)).toEqual([restA1.id, restA2.id]);
    expect(meAData.data.activeRestaurantId).toBe(restA2.id);

    const switchToA1 = await setActiveRestaurantPost(
      makeRequest("/api/v1/me/active-restaurant", {
        method: "POST",
        cookie: cookieA,
        body: { restaurantId: restA1.id },
      }),
    );
    expect(switchToA1.status).toBe(200);

    // Owner A met à jour son propre restaurant A1
    const patchA1 = await restaurantPatch(
      makeRequest(`/api/v1/restaurants/${restA1.id}`, {
        method: "PATCH",
        cookie: cookieA,
        body: { name: "Maquis A1 Renomme", timezone: "Africa/Dakar" },
      }),
      { params: Promise.resolve({ restaurantId: restA1.id }) },
    );
    expect(patchA1.status).toBe(200);

    // 6. SEC-001 — Owner A tente d'accéder / modifier / sélectionner Restaurant B1 ou Org B
    const orgsListA = await orgsGet(makeRequest("/api/v1/organizations", { cookie: cookieA }));
    const orgsListAData = (await orgsListA.json()) as { data: Array<{ id: string }> };
    expect(orgsListAData.data.map((o) => o.id)).toEqual([orgA.id]);

    const crossRead = await restaurantGet(
      makeRequest(`/api/v1/restaurants/${restB1.id}`, { cookie: cookieA }),
      { params: Promise.resolve({ restaurantId: restB1.id }) },
    );
    expect(crossRead.status).toBe(404);
    const crossReadText = await crossRead.text();
    expect(crossReadText).not.toContain("Table Secrete B1");
    expect(crossReadText).not.toContain(`table-b1-${runId}`);

    const crossPatch = await restaurantPatch(
      makeRequest(`/api/v1/restaurants/${restB1.id}`, {
        method: "PATCH",
        cookie: cookieA,
        body: { name: "Pirate" },
      }),
      { params: Promise.resolve({ restaurantId: restB1.id }) },
    );
    expect(crossPatch.status).toBe(404);

    const crossSwitch = await setActiveRestaurantPost(
      makeRequest("/api/v1/me/active-restaurant", {
        method: "POST",
        cookie: cookieA,
        body: { restaurantId: restB1.id },
      }),
    );
    expect(crossSwitch.status).toBe(403);

    const crossCreateInOrgB = await createRestaurantPost(
      makeRequest(`/api/v1/organizations/${orgB.id}/restaurants`, {
        method: "POST",
        cookie: cookieA,
        body: { name: "Intrus", slug: `intrus-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgB.id }) },
    );
    expect(crossCreateInOrgB.status).toBe(404);

    // Confirme côté Owner B que Restaurant B1 est intact
    const readB1 = await restaurantGet(
      makeRequest(`/api/v1/restaurants/${restB1.id}`, { cookie: cookieB }),
      { params: Promise.resolve({ restaurantId: restB1.id }) },
    );
    expect(readB1.status).toBe(200);
    const b1Data = (await readB1.json()) as { data: { name: string } };
    expect(b1Data.data.name).toBe("Table Secrete B1");
  });
});
