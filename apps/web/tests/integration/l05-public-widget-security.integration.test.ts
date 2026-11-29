import { createHash, randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as createOrgPost } from "../../src/app/api/v1/organizations/route";
import { POST as createRestPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { POST as publicCancelPost } from "../../src/app/api/v1/public/reservations/[reference]/cancel/route";
import { GET as publicGetReservation } from "../../src/app/api/v1/public/reservations/[reference]/route";
import { POST as recoveryRequestPost } from "../../src/app/api/v1/public/reservations/recovery-requests/route";
import {
  GET as publicAvailabilityGet,
  OPTIONS as publicAvailabilityOptions,
} from "../../src/app/api/v1/public/restaurants/[slug]/availability/route";
import {
  OPTIONS as publicCreateResOptions,
  POST as publicCreateResPost,
} from "../../src/app/api/v1/public/restaurants/[slug]/reservations/route";
import {
  GET as publicProfileGet,
  OPTIONS as publicProfileOptions,
} from "../../src/app/api/v1/public/restaurants/[slug]/route";
import { GET as widgetPolicyGet } from "../../src/app/api/v1/public/restaurants/[slug]/widget-policy/route";
import { GET as listReservations } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/route";
import { POST as reissueLinkPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reservations/[reservationId]/reissue-link/route";
import { PUT as putSchedules } from "../../src/app/api/v1/restaurants/[restaurantId]/schedules/route";
import { POST as createTablePost } from "../../src/app/api/v1/restaurants/[restaurantId]/tables/route";
import {
  GET as widgetSettingsGet,
  PUT as widgetSettingsPut,
} from "../../src/app/api/v1/restaurants/[restaurantId]/widget-settings/route";
import { POST as createZonePost } from "../../src/app/api/v1/restaurants/[restaurantId]/zones/route";
import { createPgPool } from "@ros/db";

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

function req(
  path: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    headers?: Record<string, string>;
  } = {},
): Request {
  const headers: Record<string, string> = {
    "cf-connecting-ip": "196.47.128.55",
    ...(options.headers ?? {}),
  };
  if (options.cookie) headers.cookie = options.cookie;
  if (options.body !== undefined) headers["content-type"] = "application/json";
  return new Request(`http://localhost:3000${path}`, {
    method: options.method ?? "GET",
    headers,
    ...(options.body !== undefined ? { body: JSON.stringify(options.body) } : {}),
  });
}

describe("L05 Intégration — Profil public, Widget Pro/Premium vs Starter, CORS/CSP, Concurrence & Liens privés sécurisés", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 3);
  const runId = randomUUID().slice(0, 8);
  const createdUsers: string[] = [];
  const createdRests: string[] = [];

  beforeAll(() => {
    process.env.DATABASE_URL_APP = APP_URL;
    process.env.BETTER_AUTH_URL = "http://localhost:3000";
    process.env.APP_ENV = "test";
  });

  afterAll(async () => {
    const c = await migratorPool.connect();
    try {
      for (const rid of createdRests) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', $1, true)", [rid]);
        await c.query(`DELETE FROM idempotency_keys WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM quota_ledger WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM recovery_requests WHERE restaurant_id = $1`, [rid]);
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
        await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM user_active_contexts WHERE active_restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM restaurants WHERE id = $1`, [rid]);
        await c.query("COMMIT");
      }
      for (const uid of createdUsers) {
        await c.query("BEGIN");
        await c.query("SELECT set_config('app.tenant_id', '', true)");
        await c.query("SELECT set_config('app.user_id', $1, true)", [uid]);
        await c.query(`DELETE FROM user_active_contexts WHERE user_id = $1`, [uid]);
        await c.query(`DELETE FROM security_events WHERE user_id = $1`, [uid]);
        await c.query(`DELETE FROM memberships WHERE user_id = $1`, [uid]);
        await c.query(`DELETE FROM organizations WHERE created_by_user_id = $1`, [uid]);
        await c.query(`DELETE FROM auth_user WHERE id = $1`, [uid]);
        await c.query("COMMIT");
      }
    } catch {
      await c.query("ROLLBACK").catch(() => undefined);
    } finally {
      c.release();
      await migratorPool.end();
    }
  });

  async function setPlan(restaurantId: string, plan: "starter" | "pro" | "premium") {
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restaurantId]);
      await c.query(`UPDATE restaurants SET current_plan_code = $2 WHERE id = $1`, [
        restaurantId,
        plan,
      ]);
      await c.query("COMMIT");
    } finally {
      c.release();
    }
  }

  async function markRestaurantActive(restaurantId: string) {
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restaurantId]);
      await c.query(
        `UPDATE restaurants SET status = 'active', activated_at = COALESCE(activated_at, now()) WHERE id = $1`,
        [restaurantId],
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }
  }

  it("valide profil public sans fuite interne, Starter sans widget, Pro widget CORS/CSP strict, concurrence, liens privés et anti-énumération", async () => {
    // 1. Crée un propriétaire + 2 restaurants (Pro + Starter)
    const su = await authPost(
      req("/api/auth/sign-up/email", {
        method: "POST",
        body: {
          email: `owner.l05.${runId}@example.test`,
          password: "Lot5SecurePassword#2026!",
          name: "Propriétaire L05",
        },
      }),
    );
    expect(su.status).toBe(200);
    const cookie = extractCookies(su);
    const userId = ((await su.json()) as { user: { id: string } }).user.id;
    createdUsers.push(userId);

    const orgRes = await createOrgPost(
      req("/api/v1/organizations", {
        method: "POST",
        cookie,
        body: { name: `Org L05 ${runId}` },
      }),
    );
    expect(orgRes.status).toBe(201);
    const orgId = ((await orgRes.json()) as { data: { id: string } }).data.id;

    const proSlug = `pro-l05-${runId}`;
    const starterSlug = `starter-l05-${runId}`;

    const proRestRes = await createRestPost(
      req(`/api/v1/organizations/${orgId}/restaurants`, {
        method: "POST",
        cookie,
        body: { name: `Bistro Pro ${runId}`, slug: proSlug, timezone: "Africa/Abidjan" },
      }),
      { params: Promise.resolve({ organizationId: orgId }) },
    );
    expect(proRestRes.status).toBe(201);
    const proRestId = ((await proRestRes.json()) as { data: { id: string } }).data.id;
    createdRests.push(proRestId);

    const starterRestRes = await createRestPost(
      req(`/api/v1/organizations/${orgId}/restaurants`, {
        method: "POST",
        cookie,
        body: { name: `Maquis Starter ${runId}`, slug: starterSlug, timezone: "Africa/Abidjan" },
      }),
      { params: Promise.resolve({ organizationId: orgId }) },
    );
    expect(starterRestRes.status).toBe(201);
    const starterRestId = ((await starterRestRes.json()) as { data: { id: string } }).data.id;
    createdRests.push(starterRestId);
    await setPlan(starterRestId, "starter");

    // Configure 1 zone + 1 table (2 couverts) + horaire Dîner sur chacun
    const targetDateObj = new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    const localDate = targetDateObj.toISOString().slice(0, 10);
    const weekday = targetDateObj.getUTCDay();

    for (const rid of [proRestId, starterRestId]) {
      const z = await createZonePost(
        req(`/api/v1/restaurants/${rid}/zones`, {
          method: "POST",
          cookie,
          body: { name: "Salle" },
        }),
        { params: Promise.resolve({ restaurantId: rid }) },
      );
      expect(z.status).toBe(201);
      const zoneId = ((await z.json()) as { data: { id: string } }).data.id;

      const t = await createTablePost(
        req(`/api/v1/restaurants/${rid}/tables`, {
          method: "POST",
          cookie,
          body: { zoneId, label: "T01", minCapacity: 1, maxCapacity: 2 },
        }),
        { params: Promise.resolve({ restaurantId: rid }) },
      );
      expect(t.status).toBe(201);

      const s = await putSchedules(
        req(`/api/v1/restaurants/${rid}/schedules`, {
          method: "PUT",
          cookie,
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
        { params: Promise.resolve({ restaurantId: rid }) },
      );
      expect(s.status).toBe(200);
      await markRestaurantActive(rid);
    }

    // 2. Profil public GET /public/restaurants/{slug} : zéro UUID interne / tables / équipe / CRM
    const pubProfileRes = await publicProfileGet(req(`/api/v1/public/restaurants/${proSlug}`), {
      params: Promise.resolve({ slug: proSlug }),
    });
    expect(pubProfileRes.status).toBe(200);
    const pubProfileText = await pubProfileRes.text();
    expect(pubProfileText).not.toContain(proRestId);
    expect(pubProfileText).not.toContain(orgId);
    expect(pubProfileText).not.toContain("T01");
    const pubProfileJson = JSON.parse(pubProfileText) as {
      data: { slug: string; widgetEnabled: boolean; services: unknown[] };
    };
    expect(pubProfileJson.data.slug).toBe(proSlug);
    expect(pubProfileJson.data.widgetEnabled).toBe(true);
    expect(pubProfileJson.data.services.length).toBe(1);

    // 3. Starter : widget strictement interdit (profil, widget-policy, widget-settings, POST source='widget', OPTIONS)
    const starterProfileRes = await publicProfileGet(
      req(`/api/v1/public/restaurants/${starterSlug}`),
      { params: Promise.resolve({ slug: starterSlug }) },
    );
    expect(starterProfileRes.status).toBe(200);
    expect(
      ((await starterProfileRes.json()) as { data: { widgetEnabled: boolean } }).data.widgetEnabled,
    ).toBe(false);

    const starterPolicyRes = await widgetPolicyGet(
      req(`/api/v1/public/restaurants/${starterSlug}/widget-policy`),
      { params: Promise.resolve({ slug: starterSlug }) },
    );
    expect(starterPolicyRes.status).toBe(200);
    const starterPolicy = (
      (await starterPolicyRes.json()) as {
        data: { widgetEnabled: boolean; frameAncestors: string };
      }
    ).data;
    expect(starterPolicy).toEqual({
      widgetEnabled: false,
      frameAncestors: "frame-ancestors 'none'",
    });

    const starterWidgetCfgAttempt = await widgetSettingsPut(
      req(`/api/v1/restaurants/${starterRestId}/widget-settings`, {
        method: "PUT",
        cookie,
        body: { widgetAllowedOrigins: ["https://site-starter.ci"] },
      }),
      { params: Promise.resolve({ restaurantId: starterRestId }) },
    );
    expect(starterWidgetCfgAttempt.status).toBe(403);

    const starterWidgetBookAttempt = await publicCreateResPost(
      req(`/api/v1/public/restaurants/${starterSlug}/reservations`, {
        method: "POST",
        headers: { "idempotency-key": `starter-widget-${runId}` },
        body: {
          name: "Client Widget Starter",
          phone: "+2250701010101",
          partySize: 2,
          startsAt: `${localDate}T19:00:00.000Z`,
          source: "widget",
        },
      }),
      { params: Promise.resolve({ slug: starterSlug }) },
    );
    expect(starterWidgetBookAttempt.status).toBe(403);

    const starterPreflight = await publicProfileOptions(
      req(`/api/v1/public/restaurants/${starterSlug}`, {
        method: "OPTIONS",
        headers: { origin: "https://site-starter.ci" },
      }),
      { params: Promise.resolve({ slug: starterSlug }) },
    );
    expect(starterPreflight.status).toBe(403);

    // 4. Pro : configuration origines autorisées (rejette wildcard `*`, accepte HTTPS strict)
    const badWildcard = await widgetSettingsPut(
      req(`/api/v1/restaurants/${proRestId}/widget-settings`, {
        method: "PUT",
        cookie,
        body: { widgetAllowedOrigins: ["https://*.evil.ci"] },
      }),
      { params: Promise.resolve({ restaurantId: proRestId }) },
    );
    expect(badWildcard.status).toBe(400);

    const allowedOrigin = "https://bistro-pro-abidjan.ci";
    const goodCfg = await widgetSettingsPut(
      req(`/api/v1/restaurants/${proRestId}/widget-settings`, {
        method: "PUT",
        cookie,
        body: {
          widgetAllowedOrigins: [allowedOrigin],
          publicDescription: "Cuisine ivoirienne contemporaine au Plateau.",
        },
      }),
      { params: Promise.resolve({ restaurantId: proRestId }) },
    );
    expect(goodCfg.status).toBe(200);
    const cfgData = (
      (await goodCfg.json()) as {
        data: { frameAncestors: string; widgetEmbedPath: string | null };
      }
    ).data;
    expect(cfgData.frameAncestors).toBe(`frame-ancestors 'self' ${allowedOrigin}`);
    expect(cfgData.widgetEmbedPath).toBe(`/widget/${proSlug}`);

    const getCfg = await widgetSettingsGet(
      req(`/api/v1/restaurants/${proRestId}/widget-settings`, { cookie }),
      { params: Promise.resolve({ restaurantId: proRestId }) },
    );
    expect(getCfg.status).toBe(200);

    const proPolicyRes = await widgetPolicyGet(
      req(`/api/v1/public/restaurants/${proSlug}/widget-policy`),
      { params: Promise.resolve({ slug: proSlug }) },
    );
    expect(proPolicyRes.status).toBe(200);
    expect(
      ((await proPolicyRes.json()) as { data: { frameAncestors: string } }).data.frameAncestors,
    ).toBe(`frame-ancestors 'self' ${allowedOrigin}`);

    // CORS strict : origine autorisée => 204 + ACAO exact (jamais `*`, jamais Credentials)
    const allowedPreflight = await publicAvailabilityOptions(
      req(`/api/v1/public/restaurants/${proSlug}/availability`, {
        method: "OPTIONS",
        headers: { origin: allowedOrigin },
      }),
      { params: Promise.resolve({ slug: proSlug }) },
    );
    expect(allowedPreflight.status).toBe(204);
    expect(allowedPreflight.headers.get("access-control-allow-origin")).toBe(allowedOrigin);
    expect(allowedPreflight.headers.get("access-control-allow-credentials")).toBeNull();

    // CORS strict : origine non autorisée => 403 preflight + 403 POST widget
    const evilPreflight = await publicCreateResOptions(
      req(`/api/v1/public/restaurants/${proSlug}/reservations`, {
        method: "OPTIONS",
        headers: { origin: "https://evil.example" },
      }),
      { params: Promise.resolve({ slug: proSlug }) },
    );
    expect(evilPreflight.status).toBe(403);
    expect(evilPreflight.headers.get("access-control-allow-origin")).toBeNull();

    const evilWidgetBook = await publicCreateResPost(
      req(`/api/v1/public/restaurants/${proSlug}/reservations`, {
        method: "POST",
        headers: {
          origin: "https://evil.example",
          "idempotency-key": `evil-widget-${runId}`,
        },
        body: {
          name: "Intrus Widget",
          phone: "+2250709090909",
          partySize: 2,
          startsAt: `${localDate}T19:00:00.000Z`,
          source: "widget",
        },
      }),
      { params: Promise.resolve({ slug: proSlug }) },
    );
    expect(evilWidgetBook.status).toBe(403);

    // 4b. Tentative de contournement CORS par falsification de Host / X-Forwarded-Host / X-Forwarded-Proto
    const spoofedHeaders = {
      origin: "https://evil.example",
      host: "evil.example",
      "x-forwarded-host": "evil.example",
      "x-forwarded-proto": "https",
    };

    const spoofedPreflightPro = await publicCreateResOptions(
      req(`/api/v1/public/restaurants/${proSlug}/reservations`, {
        method: "OPTIONS",
        headers: spoofedHeaders,
      }),
      { params: Promise.resolve({ slug: proSlug }) },
    );
    expect(spoofedPreflightPro.status).toBe(403);
    expect(spoofedPreflightPro.headers.get("access-control-allow-origin")).toBeNull();

    const spoofedPostPro = await publicCreateResPost(
      req(`/api/v1/public/restaurants/${proSlug}/reservations`, {
        method: "POST",
        headers: { ...spoofedHeaders, "idempotency-key": `spoof-pro-${runId}` },
        body: {
          name: "Spoof Pro",
          phone: "+2250709090910",
          partySize: 2,
          startsAt: `${localDate}T19:00:00.000Z`,
          source: "widget",
        },
      }),
      { params: Promise.resolve({ slug: proSlug }) },
    );
    expect(spoofedPostPro.status).toBe(403);
    expect(spoofedPostPro.headers.get("access-control-allow-origin")).toBeNull();

    const spoofedAvailPro = await publicAvailabilityGet(
      req(`/api/v1/public/restaurants/${proSlug}/availability?date=${localDate}&partySize=2`, {
        headers: spoofedHeaders,
      }),
      { params: Promise.resolve({ slug: proSlug }) },
    );
    expect(spoofedAvailPro.status).toBe(200);
    expect(spoofedAvailPro.headers.get("access-control-allow-origin")).toBeNull();

    const spoofedPreflightStarter = await publicProfileOptions(
      req(`/api/v1/public/restaurants/${starterSlug}`, {
        method: "OPTIONS",
        headers: spoofedHeaders,
      }),
      { params: Promise.resolve({ slug: starterSlug }) },
    );
    expect(spoofedPreflightStarter.status).toBe(403);
    expect(spoofedPreflightStarter.headers.get("access-control-allow-origin")).toBeNull();

    const spoofedPostStarter = await publicCreateResPost(
      req(`/api/v1/public/restaurants/${starterSlug}/reservations`, {
        method: "POST",
        headers: { ...spoofedHeaders, "idempotency-key": `spoof-starter-${runId}` },
        body: {
          name: "Spoof Starter",
          phone: "+2250709090911",
          partySize: 2,
          startsAt: `${localDate}T19:00:00.000Z`,
          source: "widget",
        },
      }),
      { params: Promise.resolve({ slug: starterSlug }) },
    );
    expect(spoofedPostStarter.status).toBe(403);

    // 5. Concurrence widget (2 requêtes simultanées sur la dernière table T01) -> exactement 1 succès + 1 conflit 409
    const [w1, w2] = await Promise.all([
      publicCreateResPost(
        req(`/api/v1/public/restaurants/${proSlug}/reservations`, {
          method: "POST",
          headers: {
            origin: allowedOrigin,
            "idempotency-key": `widget-race-1-${runId}`,
          },
          body: {
            name: "Client Widget 1",
            phone: "+2250702020201",
            partySize: 2,
            startsAt: `${localDate}T19:00:00.000Z`,
            source: "widget",
          },
        }),
        { params: Promise.resolve({ slug: proSlug }) },
      ),
      publicCreateResPost(
        req(`/api/v1/public/restaurants/${proSlug}/reservations`, {
          method: "POST",
          headers: {
            origin: allowedOrigin,
            "idempotency-key": `widget-race-2-${runId}`,
          },
          body: {
            name: "Client Widget 2",
            phone: "+2250702020202",
            partySize: 2,
            startsAt: `${localDate}T19:00:00.000Z`,
            source: "widget",
          },
        }),
        { params: Promise.resolve({ slug: proSlug }) },
      ),
    ]);
    const statuses = [w1.status, w2.status].sort((a, b) => a - b);
    expect(statuses).toEqual([201, 409]);

    const winningRes = w1.status === 201 ? w1 : w2;
    expect(winningRes.headers.get("access-control-allow-origin")).toBe(allowedOrigin);
    const winningJson = (await winningRes.json()) as {
      data: {
        reservationReference: string;
        state: string;
        privateToken: string;
        privateLink: string;
      };
    };
    expect(winningJson.data.state).toBe("confirmed");
    expect(winningJson.data.privateLink).toBe(
      `/reservations/${winningJson.data.reservationReference}#token=${winningJson.data.privateToken}`,
    );

    const ref = winningJson.data.reservationReference;
    const rawToken = winningJson.data.privateToken;
    const tokenSha256Hash = createHash("sha256").update(rawToken, "utf8").digest("hex");

    // 6. Sécurité lien privé :
    // 6a. Utiliser le hash SHA-256 comme jeton d'accès DOIT être refusé (404) !
    const hashAsTokenAttempt = await publicGetReservation(
      req(`/api/v1/public/reservations/${ref}`, {
        headers: { "x-reservation-token": tokenSha256Hash },
      }),
      { params: Promise.resolve({ reference: ref }) },
    );
    expect(hashAsTokenAttempt.status).toBe(404);

    // 6b. Vrai jeton via en-tête X-Reservation-Token => 200 sans fuite de téléphone/email ni IDs de tables
    const validGet = await publicGetReservation(
      req(`/api/v1/public/reservations/${ref}`, {
        headers: { "x-reservation-token": rawToken },
      }),
      { params: Promise.resolve({ reference: ref }) },
    );
    expect(validGet.status).toBe(200);
    const validGetText = await validGet.text();
    expect(validGetText).not.toContain("+225070202020");
    expect(validGetText).not.toContain("T01");
    expect(validGetText).not.toContain(rawToken);
    expect(validGetText).not.toContain(tokenSha256Hash);

    // 6c. Réémission staff double preuve -> ancien jeton 410 sans PII, nouveau jeton 200
    const listRes = await listReservations(
      req(`/api/v1/restaurants/${proRestId}/reservations`, { cookie }),
      { params: Promise.resolve({ restaurantId: proRestId }) },
    );
    const resItem = (
      (await listRes.json()) as {
        data: { reservations: Array<{ id: string; publicReference: string; version: number }> };
      }
    ).data.reservations.find((r) => r.publicReference === ref)!;

    const reissue = await reissueLinkPost(
      req(`/api/v1/restaurants/${proRestId}/reservations/${resItem.id}/reissue-link`, {
        method: "POST",
        cookie,
        headers: { "idempotency-key": `reissue-l05-${runId}` },
        body: {
          expectedVersion: resItem.version,
          channel: "phone",
          originalChannelAccessible: true,
          channelVerified: true,
          secondaryProofVerified: true,
          secondaryProofSummary: "Date + nombre de couverts confirmés par téléphone",
        },
      }),
      { params: Promise.resolve({ restaurantId: proRestId, reservationId: resItem.id }) },
    );
    expect(reissue.status).toBe(200);
    const newToken = ((await reissue.json()) as { data: { privateToken: string } }).data
      .privateToken;

    const oldTokenCheck = await publicGetReservation(
      req(`/api/v1/public/reservations/${ref}`, {
        headers: { "x-reservation-token": rawToken },
      }),
      { params: Promise.resolve({ reference: ref }) },
    );
    expect(oldTokenCheck.status).toBe(410);
    const oldTokenBody = await oldTokenCheck.text();
    expect(oldTokenBody).not.toContain("Client Widget");

    // 6d. Annulation autonome avec le nouveau jeton -> 200 et libération immédiate des disponibilités
    const cancelRes = await publicCancelPost(
      req(`/api/v1/public/reservations/${ref}/cancel`, {
        method: "POST",
        headers: { "x-reservation-token": newToken },
        body: { reason: "Changement de programme" },
      }),
      { params: Promise.resolve({ reference: ref }) },
    );
    expect(cancelRes.status).toBe(200);

    const availAfterCancel = await publicAvailabilityGet(
      req(`/api/v1/public/restaurants/${proSlug}/availability?date=${localDate}&partySize=2`, {
        headers: { origin: allowedOrigin },
      }),
      { params: Promise.resolve({ slug: proSlug }) },
    );
    expect(availAfterCancel.status).toBe(200);
    expect(availAfterCancel.headers.get("access-control-allow-origin")).toBe(allowedOrigin);
    const availJson = (await availAfterCancel.json()) as {
      data: { slots: Array<{ startsAt: string; available: boolean }> };
    };
    const slot19 = availJson.data.slots.find((s) => s.startsAt === `${localDate}T19:00:00.000Z`);
    expect(slot19?.available).toBe(true);

    // 6e. Anti-énumération recovery-requests : existant vs inexistant => réponse 202 identique
    const recExisting = await recoveryRequestPost(
      req("/api/v1/public/reservations/recovery-requests", {
        method: "POST",
        body: {
          restaurantSlug: proSlug,
          channel: "phone",
          contactValue: "+2250702020201",
        },
      }),
    );
    const recUnknown = await recoveryRequestPost(
      req("/api/v1/public/reservations/recovery-requests", {
        method: "POST",
        body: {
          restaurantSlug: "slug-inexistant-999",
          channel: "phone",
          contactValue: "+2250799999999",
        },
      }),
    );
    expect(recExisting.status).toBe(202);
    expect(recUnknown.status).toBe(202);
    const bodyExisting = ((await recExisting.json()) as { data: { message: string } }).data.message;
    const bodyUnknown = ((await recUnknown.json()) as { data: { message: string } }).data.message;
    expect(bodyExisting).toBe(bodyUnknown);

    // 6f. Cycle complet jeton privé — Expiration naturelle (+24h) : GET et POST /cancel => 410 sans PII
    const expBook = await publicCreateResPost(
      req(`/api/v1/public/restaurants/${proSlug}/reservations`, {
        method: "POST",
        headers: { "idempotency-key": `exp-token-${runId}` },
        body: {
          name: "Client Expire Token",
          phone: "+2250708080808",
          partySize: 2,
          startsAt: `${localDate}T21:00:00.000Z`,
          source: "public",
        },
      }),
      { params: Promise.resolve({ slug: proSlug }) },
    );
    expect(expBook.status).toBe(201);
    const expData = (
      (await expBook.json()) as {
        data: { reservationReference: string; privateToken: string };
      }
    ).data;
    const expHash = createHash("sha256").update(expData.privateToken, "utf8").digest("hex");

    // Force l'expiration du jeton en base (simule passage à service_start + 24h00m01s)
    const cExp = await migratorPool.connect();
    try {
      await cExp.query("BEGIN");
      await cExp.query("SELECT set_config('app.tenant_id', $1, true)", [proRestId]);
      // Vérifie également qu'aucun jeton en clair n'est présent en base
      const rawCheck = await cExp.query(
        `SELECT COUNT(*)::int AS cnt FROM reservation_access_tokens WHERE token_hash = $1`,
        [expData.privateToken],
      );
      expect(rawCheck.rows[0]?.cnt).toBe(0);
      await cExp.query(
        `UPDATE reservation_access_tokens
         SET expires_at = now() - interval '1 second'
         WHERE restaurant_id = $1 AND token_hash = $2`,
        [proRestId, expHash],
      );
      await cExp.query("COMMIT");
    } finally {
      cExp.release();
    }

    const expiredGet = await publicGetReservation(
      req(`/api/v1/public/reservations/${expData.reservationReference}`, {
        headers: { "x-reservation-token": expData.privateToken },
      }),
      { params: Promise.resolve({ reference: expData.reservationReference }) },
    );
    expect(expiredGet.status).toBe(410);
    const expiredGetBody = await expiredGet.text();
    expect(expiredGetBody).not.toContain("Client Expire Token");
    expect(expiredGetBody).not.toContain("+2250708080808");

    const expiredCancel = await publicCancelPost(
      req(`/api/v1/public/reservations/${expData.reservationReference}/cancel`, {
        method: "POST",
        headers: { "x-reservation-token": expData.privateToken },
        body: { reason: "Tentative après expiration 24h" },
      }),
      { params: Promise.resolve({ reference: expData.reservationReference }) },
    );
    expect(expiredCancel.status).toBe(410);
  });
});
