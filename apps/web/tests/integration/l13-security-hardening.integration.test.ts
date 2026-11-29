import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as acceptInvitePost } from "../../src/app/api/v1/invitations/[token]/accept/route";
import { POST as createOrgPost } from "../../src/app/api/v1/organizations/route";
import { POST as createRestPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { POST as jekoWebhookPost } from "../../src/app/api/v1/providers/jeko/webhook/route";
import { GET as publicAvailabilityGet } from "../../src/app/api/v1/public/restaurants/[slug]/availability/route";
import {
  OPTIONS as publicResOptions,
  POST as publicResPost,
} from "../../src/app/api/v1/public/restaurants/[slug]/reservations/route";
import { POST as createInvitePost } from "../../src/app/api/v1/restaurants/[restaurantId]/invitations/route";
import { POST as initiateTransferPost } from "../../src/app/api/v1/restaurants/[restaurantId]/ownership-transfers/route";
import { GET as listReservationsGet } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/route";
import { POST as createRolePost } from "../../src/app/api/v1/restaurants/[restaurantId]/roles/route";
import { PUT as putSchedules } from "../../src/app/api/v1/restaurants/[restaurantId]/schedules/route";
import { POST as createTablePost } from "../../src/app/api/v1/restaurants/[restaurantId]/tables/route";
import { POST as createZonePost } from "../../src/app/api/v1/restaurants/[restaurantId]/zones/route";
import { MAX_JSON_BODY_BYTES, apiError, parseJsonBody } from "../../src/lib/api-response";
import { resolveBaseUrl, resolveTrustedAuthOrigins } from "../../src/lib/auth";
import { assertJekoSimulatorAllowed, getJekoPaymentGateway } from "../../src/lib/payment-provider";
import { buildSecurityHeaders, sanitizeRequestId } from "../../src/lib/security-headers";
import { PROTECTED_PERMISSION_CODES } from "@ros/contracts";
import { SYSTEM_ROLE_IDS, createPgPool } from "@ros/db";
import { createLogger, redactPayload } from "@ros/observability";
import { JekoProductionBlockedError } from "@ros/providers";

const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

function extractCookies(response: Response): string {
  const anyHeaders = response.headers as unknown as { getSetCookie?: () => string[] };
  const raw = anyHeaders.getSetCookie
    ? anyHeaders.getSetCookie()
    : [response.headers.get("set-cookie")].filter((v): v is string => Boolean(v));
  return raw.map((c) => c.split(";")[0]).join("; ");
}

function makeReq(
  pathname: string,
  options: {
    method?: string;
    body?: unknown;
    rawBody?: string;
    cookie?: string;
    headers?: Record<string, string>;
  } = {},
): Request {
  const headers = new Headers({
    "cf-connecting-ip": "196.47.128.77",
    origin: "http://localhost:3113",
    ...(options.headers ?? {}),
  });
  if (options.cookie) headers.set("cookie", options.cookie);
  const serialized =
    options.rawBody !== undefined
      ? options.rawBody
      : options.body !== undefined
        ? JSON.stringify(options.body)
        : undefined;
  if (serialized !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return new Request(`http://localhost:3113${pathname}`, {
    method: options.method ?? "GET",
    headers,
    ...(serialized !== undefined ? { body: serialized } : {}),
  });
}

function assertNoSensitiveLeak(bodyText: string, forbiddenSecrets: string[] = []) {
  expect(bodyText).not.toMatch(/at\s+\w+\s+\(.+:\d+:\d+\)/); // pas de stack trace Node.js
  expect(bodyText).not.toMatch(/postgresql:\/\/[^"'\s]+/i);
  expect(bodyText).not.toContain("local_app_dev_only");
  expect(bodyText).not.toContain("local_migrator_dev_only");
  expect(bodyText).not.toContain("local-jeko-simulator-hmac-secret-dev-only");
  expect(bodyText).not.toContain("local-only-synthetic-secret");
  expect(bodyText).not.toMatch(/syntax error at or near|relation ".*" does not exist/i);
  for (const s of forbiddenSecrets) {
    expect(bodyText).not.toContain(s);
  }
}

describe("Lot 13 (L13) — Durcissement sécurité HTTP, CORS/CSP, Anti-fuite PII/Secrets, SQLi/DoS, DEC-039 & Confinement Jèko (SEC-001..009)", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 3);
  const runId = randomUUID().slice(0, 8);
  const password = "L13HardeningPassword#2026!";

  const createdUsers: string[] = [];
  const createdOrgs: string[] = [];
  const createdRests: string[] = [];

  let ownerCookie = "";
  let ownerId = "";
  let managerCookie = "";
  let managerId = "";
  let foreignCookie = "";
  let foreignId = "";
  let restId = "";
  let restSlug = "";
  let localDate = "";

  beforeAll(async () => {
    process.env.DATABASE_URL_APP = APP_URL;
    process.env.APP_URL = "http://localhost:3113";
    process.env.BETTER_AUTH_URL = "http://localhost:3113";
    process.env.APP_ENV = "test";
    process.env.PAYMENT_PROVIDER_MODE = "jeko_simulator";

    const signUp = async (email: string, name: string) => {
      const res = await authPost(
        makeReq("/api/auth/sign-up/email", {
          method: "POST",
          body: { email, password, name },
        }),
      );
      expect(res.status).toBe(200);
      const userId = ((await res.json()) as { user: { id: string } }).user.id;
      createdUsers.push(userId);
      return { userId, cookie: extractCookies(res) };
    };

    const owner = await signUp(`l13.owner.${runId}@example.test`, "Propriétaire L13");
    ownerId = owner.userId;
    ownerCookie = owner.cookie;

    const manager = await signUp(`l13.manager.${runId}@example.test`, "Manager L13");
    managerId = manager.userId;
    managerCookie = manager.cookie;

    const foreign = await signUp(`l13.foreign.${runId}@example.test`, "Intrus Externe L13");
    foreignId = foreign.userId;
    foreignCookie = foreign.cookie;

    const orgRes = await createOrgPost(
      makeReq("/api/v1/organizations", {
        method: "POST",
        cookie: ownerCookie,
        body: { name: `Org L13 ${runId}` },
      }),
    );
    expect(orgRes.status).toBe(201);
    const orgId = ((await orgRes.json()) as { data: { id: string } }).data.id;
    createdOrgs.push(orgId);

    restSlug = `resto-l13-sec-${runId}`;
    const restRes = await createRestPost(
      makeReq(`/api/v1/organizations/${orgId}/restaurants`, {
        method: "POST",
        cookie: ownerCookie,
        body: { name: `Bistro L13 ${runId}`, slug: restSlug, timezone: "Africa/Abidjan" },
      }),
      { params: Promise.resolve({ organizationId: orgId }) },
    );
    expect(restRes.status).toBe(201);
    restId = ((await restRes.json()) as { data: { id: string } }).data.id;
    createdRests.push(restId);

    // Passe le restaurant en Premium et actif pour tester la création de rôles personnalisés (DEC-039) & endpoints publics
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restId]);
      await c.query(
        `UPDATE restaurants SET current_plan_code = 'premium', status = 'active', activated_at = now() WHERE id = $1`,
        [restId],
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }

    // Ajoute le manager via le parcours d'invitation officiel
    const invRes = await createInvitePost(
      makeReq(`/api/v1/restaurants/${restId}/invitations`, {
        method: "POST",
        cookie: ownerCookie,
        body: {
          recipient: `l13.manager.${runId}@example.test`,
          roleId: SYSTEM_ROLE_IDS.manager,
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(invRes.status).toBe(201);
    const invToken = ((await invRes.json()) as { data: { acceptToken: string } }).data
      .acceptToken;

    const accRes = await acceptInvitePost(
      makeReq(`/api/v1/invitations/${invToken}/accept`, {
        method: "POST",
        cookie: managerCookie,
      }),
      { params: Promise.resolve({ token: invToken }) },
    );
    expect(accRes.status).toBe(200);

    // Configure 1 zone, 1 table, 1 horaire
    const targetDateObj = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    localDate = targetDateObj.toISOString().slice(0, 10);
    const weekday = targetDateObj.getUTCDay();

    const zRes = await createZonePost(
      makeReq(`/api/v1/restaurants/${restId}/zones`, {
        method: "POST",
        cookie: ownerCookie,
        body: { name: "Salle Principale" },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(zRes.status).toBe(201);
    const zoneId = ((await zRes.json()) as { data: { id: string } }).data.id;

    const tRes = await createTablePost(
      makeReq(`/api/v1/restaurants/${restId}/tables`, {
        method: "POST",
        cookie: ownerCookie,
        body: { zoneId, label: "T01", minCapacity: 1, maxCapacity: 4 },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(tRes.status).toBe(201);

    const sRes = await putSchedules(
      makeReq(`/api/v1/restaurants/${restId}/schedules`, {
        method: "PUT",
        cookie: ownerCookie,
        body: {
          timezone: "Africa/Abidjan",
          confirmationMode: "auto",
          pendingTtlMinutes: 30,
          selfCancelCutoffHours: 2,
          services: [
            {
              weekday,
              serviceName: "Dîner",
              localStart: "19:00",
              localEnd: "23:00",
              durationMinutes: 90,
              slotStepMinutes: 15,
              isActive: true,
            },
          ],
          exceptions: [],
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(sRes.status).toBe(200);
  });

  afterAll(async () => {
    process.env.APP_ENV = "test";
    process.env.PAYMENT_PROVIDER_MODE = "jeko_simulator";

    const c = await migratorPool.connect();
    try {
      for (const rid of createdRests) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', $1, true)", [rid]);
        await c.query(`DELETE FROM idempotency_keys WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM quota_ledger WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservation_access_tokens WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservation_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservation_table_allocations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM customers WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM occupancy_blocks WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM schedule_exceptions WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM invitations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM ownership_transfers WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM user_active_contexts WHERE active_restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM restaurants WHERE id = $1`, [rid]);
        await c.query("COMMIT");
      }
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.webhook_ingest', 'true', true)");
      await c.query(`DELETE FROM payment_events WHERE restaurant_id IS NULL AND created_at > now() - interval '10 minutes'`);
      await c.query("COMMIT");

      for (const oid of createdOrgs) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', '', true)");
        await c.query("SELECT set_config('app.user_id', $1, true)", [ownerId]);
        await c.query(`DELETE FROM organizations WHERE id = $1`, [oid]);
        await c.query("COMMIT");
      }
      if (createdUsers.length > 0) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', '', true)");
        await c.query(`DELETE FROM auth_session WHERE user_id = ANY($1::text[])`, [createdUsers]);
        await c.query(`DELETE FROM auth_account WHERE user_id = ANY($1::text[])`, [createdUsers]);
        await c.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [createdUsers]);
        await c.query("COMMIT");
      }
    } catch {
      await c.query("ROLLBACK").catch(() => undefined);
    } finally {
      c.release();
      await migratorPool.end();
    }
  });

  it("1. Vérifie les en-têtes de sécurité HTTP, HSTS en prod/staging, sanitisation X-Request-ID et origines Auth strictes", () => {
    // En-têtes de base + routes privées + widget
    const apiHeaders = buildSecurityHeaders("/api/v1/health", "valid-req-id:123");
    expect(apiHeaders["X-Content-Type-Options"]).toBe("nosniff");
    expect(apiHeaders["Referrer-Policy"]).toBe("no-referrer");
    expect(apiHeaders["X-Frame-Options"]).toBe("DENY");
    expect(apiHeaders["Content-Security-Policy"]).toBe("frame-ancestors 'none'");
    expect(apiHeaders["Permissions-Policy"]).toBe("camera=(), microphone=(), geolocation=()");
    expect(apiHeaders["X-Request-ID"]).toBe("valid-req-id:123");

    // Sanitisation X-Request-ID : rejette CRLF, espaces, scripts et chaînes surdimensionnées
    const crlfAttempt = sanitizeRequestId("abc\r\nX-Injected: evil");
    expect(crlfAttempt).not.toContain("\r");
    expect(crlfAttempt).not.toContain("\n");
    expect(crlfAttempt).not.toContain("X-Injected");
    expect(sanitizeRequestId("a".repeat(300)).length).toBeLessThanOrEqual(64);

    // HSTS activé en production/staging, absent en local/test
    const prevEnv = process.env.APP_ENV;
    const prevAuthUrl = process.env.BETTER_AUTH_URL;
    const prevAppUrl = process.env.APP_URL;
    try {
      process.env.APP_ENV = "production";
      process.env.BETTER_AUTH_URL = "https://app.restaurant-os.ci";
      process.env.APP_URL = "https://app.restaurant-os.ci";

      const prodHeaders = buildSecurityHeaders("/app/reservations", "req-prod-1");
      expect(prodHeaders["Strict-Transport-Security"]).toBe("max-age=31536000; includeSubDomains");

      // En production, localhost/127.0.0.1 ne sont JAMAIS dans trustedOrigins et Host spoofing est ignoré
      const prodOrigins = resolveTrustedAuthOrigins("https://evil-spoofed.example");
      expect(prodOrigins).toEqual(["https://app.restaurant-os.ci"]);
      expect(prodOrigins.some((o) => o.includes("localhost") || o.includes("127.0.0.1"))).toBe(
        false,
      );

      const spoofedReq = new Request("https://evil-spoofed.example/api/auth/session");
      expect(resolveBaseUrl(spoofedReq)).toBe("https://app.restaurant-os.ci");
    } finally {
      process.env.APP_ENV = prevEnv;
      process.env.BETTER_AUTH_URL = prevAuthUrl;
      process.env.APP_URL = prevAppUrl;
    }
  });

  it("2. Vérifie l'absence de fuite de stack trace / secret / PII sur erreurs 400, 401, 403, 404, 413, 500 et dans les logs structurés", async () => {
    const fakeSecret = "super-secret-token-value-1234567890";

    // 400 INVALID_INPUT (UUID invalide + X-Request-ID malveillant/surdimensionné sanitisé en UUID)
    const res400 = await listReservationsGet(
      makeReq("/api/v1/restaurants/not-a-uuid/reservations", {
        cookie: ownerCookie,
        headers: { "x-request-id": "<script>alert(1)</script> " + "x".repeat(200) },
      }),
      { params: Promise.resolve({ restaurantId: "not-a-uuid" }) },
    );
    expect(res400.status).toBe(400);
    expect(res400.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res400.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res400.headers.get("x-request-id")).not.toContain("<script>");
    expect((res400.headers.get("x-request-id") ?? "").length).toBeLessThanOrEqual(64);
    assertNoSensitiveLeak(await res400.text(), [password]);

    // 401 AUTH_REQUIRED (sans cookie)
    const res401 = await listReservationsGet(
      makeReq(`/api/v1/restaurants/${restId}/reservations`),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(res401.status).toBe(401);
    assertNoSensitiveLeak(await res401.text(), [ownerId, restSlug]);

    // 403 FORBIDDEN (CORS widget non autorisé)
    const res403 = await publicResOptions(
      makeReq(`/api/v1/public/restaurants/${restSlug}/reservations`, {
        method: "OPTIONS",
        headers: { origin: "https://attacker.example" },
      }),
      { params: Promise.resolve({ slug: restSlug }) },
    );
    expect(res403.status).toBe(403);
    expect(res403.headers.get("access-control-allow-origin")).toBeNull();
    assertNoSensitiveLeak(await res403.text(), [restId]);

    // 404 NOT_FOUND (cross-tenant : utilisateur externe sur restaurant d'autrui)
    const res404 = await listReservationsGet(
      makeReq(`/api/v1/restaurants/${restId}/reservations`, { cookie: foreignCookie }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(res404.status).toBe(404);
    assertNoSensitiveLeak(await res404.text(), [restSlug, ownerId]);

    // 500 générique via apiError : aucune stack trace
    const res500 = apiError(500, "PROVIDER_UNAVAILABLE", "Erreur interne du serveur.", "req-500");
    expect(res500.status).toBe(500);
    expect(res500.headers.get("x-content-type-options")).toBe("nosniff");
    assertNoSensitiveLeak(await res500.text());

    // Redaction automatique @ros/observability sur secrets/tokens/cookies/signatures
    const lines: string[] = [];
    const logger = createLogger((line) => lines.push(line));
    logger.error("Incident test L13", {
      requestId: "req-log-1",
      context: {
        authorization: `Bearer ${fakeSecret}`,
        cookie: `better-auth.session_token=${fakeSecret}`,
        jekoSignature: fakeSecret,
        password: fakeSecret,
        privateToken: fakeSecret,
        totpCode: "123456",
        nested: { apiKey: fakeSecret },
      },
    });
    expect(lines.length).toBe(1);
    expect(lines[0]).not.toContain(fakeSecret);
    expect(lines[0]).not.toContain("123456");
    expect(redactPayload({ privateLink: "/reservations/ROS-1#token=abc" })).toEqual({
      privateLink: "[REDACTED]",
    });
  });

  it("3. Résiste aux injections SQL, payloads JSON malformés et charges utiles surdimensionnées (> 256 KiB -> 413)", async () => {
    // 3a. Tentatives d'injection SQL sur slug, query params et champs client
    const sqliPayloads = [
      "' OR '1'='1",
      "'; DROP TABLE restaurants; --",
      "resto-l13' UNION SELECT email FROM auth_user --",
    ];
    for (const badSlug of sqliPayloads) {
      const r = await publicAvailabilityGet(
        makeReq(
          `/api/v1/public/restaurants/${encodeURIComponent(badSlug)}/availability?date=${localDate}&partySize=2`,
        ),
        { params: Promise.resolve({ slug: badSlug }) },
      );
      expect([400, 404]).toContain(r.status);
      assertNoSensitiveLeak(await r.text());
    }

    const badQuery = await publicAvailabilityGet(
      makeReq(
        `/api/v1/public/restaurants/${restSlug}/availability?date=${encodeURIComponent("2026-11-28' OR 1=1--")}&partySize=2`,
      ),
      { params: Promise.resolve({ slug: restSlug }) },
    );
    expect(badQuery.status).toBe(400);
    assertNoSensitiveLeak(await badQuery.text());

    // 3b. JSON malformé -> 400
    const badJsonRes = await publicResPost(
      makeReq(`/api/v1/public/restaurants/${restSlug}/reservations`, {
        method: "POST",
        headers: { "idempotency-key": `l13-badjson-${runId}` },
        rawBody: "{invalid-json-payload",
      }),
      { params: Promise.resolve({ slug: restSlug }) },
    );
    expect(badJsonRes.status).toBe(400);
    assertNoSensitiveLeak(await badJsonRes.text());

    // 3c. Charge utile surdimensionnée (> 256 KiB) sur API réservation & webhook Jèko -> 413
    const oversizedPayload = JSON.stringify({
      name: "DoS Test",
      phone: "+2250700000001",
      partySize: 2,
      startsAt: `${localDate}T19:00:00.000Z`,
      notes: "X".repeat(MAX_JSON_BODY_BYTES + 4096),
    });

    const oversizedRes = await publicResPost(
      makeReq(`/api/v1/public/restaurants/${restSlug}/reservations`, {
        method: "POST",
        headers: { "idempotency-key": `l13-oversized-${runId}` },
        rawBody: oversizedPayload,
      }),
      { params: Promise.resolve({ slug: restSlug }) },
    );
    expect(oversizedRes.status).toBe(413);
    assertNoSensitiveLeak(await oversizedRes.text());

    const oversizedWebhook = await jekoWebhookPost(
      makeReq("/api/v1/providers/jeko/webhook", {
        method: "POST",
        headers: { "x-jeko-signature": "a".repeat(64) },
        rawBody: "Y".repeat(MAX_JSON_BODY_BYTES + 2048),
      }),
    );
    expect(oversizedWebhook.status).toBe(413);
    assertNoSensitiveLeak(await oversizedWebhook.text());

    // Vérifie également le rejet immédiat sur Content-Length déclaré surdimensionné
    const hugeContentLength = await parseJsonBody(
      new Request("http://localhost:3113/test", {
        method: "POST",
        headers: { "content-length": String(MAX_JSON_BODY_BYTES + 1) },
        body: "{}",
      }),
      "req-cl-test",
    );
    expect(hugeContentLength.ok).toBe(false);
    if (!hugeContentLength.ok) {
      expect(hugeContentLength.response.status).toBe(413);
    }
  });

  it("4. Protège strictement les droits non délégables DEC-039 (SEC-002, SEC-003, SEC-004)", async () => {
    // 4a. Un Manager ne peut JAMAIS initier de transfert de propriété (403)
    const mgrTransfer = await initiateTransferPost(
      makeReq(`/api/v1/restaurants/${restId}/ownership-transfers`, {
        method: "POST",
        cookie: managerCookie,
        body: {
          toUserId: foreignId,
          currentPassword: password,
          totpCode: "123456",
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(mgrTransfer.status).toBe(403);
    assertNoSensitiveLeak(await mgrTransfer.text(), [password]);

    // 4b. Un Propriétaire sans 2FA TOTP activé ne peut PAS initier de transfert (403 — SEC-004)
    const ownerNoTotpTransfer = await initiateTransferPost(
      makeReq(`/api/v1/restaurants/${restId}/ownership-transfers`, {
        method: "POST",
        cookie: ownerCookie,
        body: {
          toUserId: managerId,
          currentPassword: password,
          totpCode: "000000",
        },
      }),
      { params: Promise.resolve({ restaurantId: restId }) },
    );
    expect(ownerNoTotpTransfer.status).toBe(403);
    const noTotpBody = await ownerNoTotpTransfer.text();
    expect(noTotpBody).toContain("TOTP");
    assertNoSensitiveLeak(noTotpBody, [password]);

    // 4c. Aucun rôle personnalisé Premium ne peut inclure un droit protégé DEC-039 (SEC-003)
    for (const protectedPerm of Array.from(PROTECTED_PERMISSION_CODES)) {
      const escalationRes = await createRolePost(
        makeReq(`/api/v1/restaurants/${restId}/roles`, {
          method: "POST",
          cookie: ownerCookie,
          body: {
            code: `esc_${protectedPerm.replace(/[^a-z0-9]/gi, "_")}_${runId}`,
            label: `Tentative ${protectedPerm}`,
            permissions: ["reservation:read", protectedPerm],
          },
        }),
        { params: Promise.resolve({ restaurantId: restId }) },
      );
      expect(escalationRes.status, `Droit protégé ${protectedPerm} doit être refusé`).toBe(403);
      assertNoSensitiveLeak(await escalationRes.text());
    }
  });

  it("5. Vérifie la matrice complète de confinement fail-closed du simulateur Jèko (APP_ENV x PAYMENT_PROVIDER_MODE)", async () => {
    const blockedMatrix: Array<{
      label: string;
      env: Record<string, string | undefined>;
    }> = [
      { label: "APP_ENV=production", env: { APP_ENV: "production", PAYMENT_PROVIDER_MODE: "jeko_simulator" } },
      { label: "APP_ENV=staging", env: { APP_ENV: "staging", PAYMENT_PROVIDER_MODE: "jeko_simulator" } },
      { label: "APP_ENV=development", env: { APP_ENV: "development", PAYMENT_PROVIDER_MODE: "jeko_simulator" } },
      { label: "APP_ENV=preview", env: { APP_ENV: "preview", PAYMENT_PROVIDER_MODE: "jeko_simulator" } },
      { label: "APP_ENV absent", env: { APP_ENV: undefined, PAYMENT_PROVIDER_MODE: "jeko_simulator" } },
      { label: "APP_ENV vide", env: { APP_ENV: "", PAYMENT_PROVIDER_MODE: "jeko_simulator" } },
      { label: "APP_ENV invalide", env: { APP_ENV: "prod-ci", PAYMENT_PROVIDER_MODE: "jeko_simulator" } },
      { label: "MODE=jeko_live en test", env: { APP_ENV: "test", PAYMENT_PROVIDER_MODE: "jeko_live" } },
      { label: "MODE=invalid en local", env: { APP_ENV: "local", PAYMENT_PROVIDER_MODE: "custom" } },
    ];

    for (const entry of blockedMatrix) {
      expect(
        () => assertJekoSimulatorAllowed(entry.env),
        `Confinement fail-closed requis pour ${entry.label}`,
      ).toThrow(JekoProductionBlockedError);
    }

    // Seules les combinaisons explicitement autorisées passent
    expect(() => assertJekoSimulatorAllowed({ APP_ENV: "local", PAYMENT_PROVIDER_MODE: "" })).not.toThrow();
    expect(() =>
      assertJekoSimulatorAllowed({ APP_ENV: "test", PAYMENT_PROVIDER_MODE: "jeko_simulator" }),
    ).not.toThrow();

    // Test HTTP end-to-end sur POST /api/v1/providers/jeko/webhook sous APP_ENV=production -> 503 fail-closed
    const prevAppEnv = process.env.APP_ENV;
    const prevMode = process.env.PAYMENT_PROVIDER_MODE;
    try {
      process.env.APP_ENV = "production";
      process.env.PAYMENT_PROVIDER_MODE = "jeko_simulator";
      const blockedWebhook = await jekoWebhookPost(
        makeReq("/api/v1/providers/jeko/webhook", {
          method: "POST",
          headers: { "x-jeko-signature": "a".repeat(64) },
          rawBody: JSON.stringify({ eventId: `prod-block-${runId}` }),
        }),
      );
      expect(blockedWebhook.status).toBe(503);
      assertNoSensitiveLeak(await blockedWebhook.text());
    } finally {
      process.env.APP_ENV = prevAppEnv;
      process.env.PAYMENT_PROVIDER_MODE = prevMode;
    }

    // En test, un webhook mal signé retourne 401 sans exposer le secret HMAC
    const badSigRes = await jekoWebhookPost(
      makeReq("/api/v1/providers/jeko/webhook", {
        method: "POST",
        headers: { "x-jeko-signature": "0".repeat(64) },
        rawBody: JSON.stringify({ eventId: `bad-sig-${runId}` }),
      }),
    );
    expect(badSigRes.status).toBe(401);
    assertNoSensitiveLeak(await badSigRes.text());
    expect(getJekoPaymentGateway().isSimulator).toBe(true);
  });
});
