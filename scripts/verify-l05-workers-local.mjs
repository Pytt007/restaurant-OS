import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Pool } = require(
  path.resolve(process.cwd(), "packages/db/node_modules/pg"),
);

const PORT = 8793;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

function extractCookies(response) {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

async function waitForHealth(timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE_URL}/api/v1/health`);
      if (r.ok) return;
    } catch {
      // booting
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`workerd L05 not ready on ${BASE_URL}`);
}

async function api(pathname, { method = "GET", cookie = "", headers: extra = {}, body } = {}) {
  const headers = { "cf-connecting-ip": "196.47.128.56", origin: BASE_URL, ...extra };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  return fetch(`${BASE_URL}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function main() {
  const isWin = process.platform === "win32";
  const server = spawn(
    isWin ? "pnpm.cmd" : "pnpm",
    [
      "exec",
      "wrangler",
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(PORT),
      "--config",
      "dist/server/wrangler.json",
      "--var",
      `DATABASE_URL_APP:${APP_URL}`,
      "--var",
      `BETTER_AUTH_URL:${BASE_URL}`,
      "--var",
      `APP_URL:${BASE_URL}`,
      "--var",
      "APP_ENV:test",
    ],
    {
      cwd: path.resolve(process.cwd(), "apps/web"),
      shell: isWin,
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let logs = "";
  server.stdout.on("data", (c) => (logs += c.toString()));
  server.stderr.on("data", (c) => (logs += c.toString()));

  const migratorPool = new Pool({ connectionString: MIGRATOR_URL, max: 3 });
  const runId = randomUUID().slice(0, 8);
  let userId = null;
  let orgId = null;
  const restIds = [];

  try {
    await waitForHealth();

    // 1. Commercial home page `/` : HTTP 200, X-Frame-Options DENY, zero FCFA price (DEC-076)
    const homeRes = await fetch(`${BASE_URL}/`);
    if (homeRes.status !== 200) throw new Error(`/ returned ${homeRes.status}`);
    if (homeRes.headers.get("x-frame-options") !== "DENY") {
      throw new Error("Missing X-Frame-Options: DENY on /");
    }
    const homeHtml = await homeRes.text();
    if (/15\s*000|39\s*000|79\s*000|FCFA/i.test(homeHtml)) {
      throw new Error("DEC-076 VIOLATION: hypothetical price leaked on /");
    }

    // 2. Seed owner + Pro restaurant + Starter restaurant
    const su = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: {
        email: `owner.l05wk.${runId}@example.test`,
        password: "WorkersL05Password#2026!",
        name: "Owner L05 Workers",
      },
    });
    if (!su.ok) throw new Error(`sign-up failed: ${su.status}`);
    const cookie = extractCookies(su);
    userId = (await su.json()).user.id;

    const orgRes = await api("/api/v1/organizations", {
      method: "POST",
      cookie,
      body: { name: `Org L05 WK ${runId}` },
    });
    orgId = (await orgRes.json()).data.id;

    const proSlug = `pro-wk-${runId}`;
    const starterSlug = `starter-wk-${runId}`;

    const proRestId = (
      await (
        await api(`/api/v1/organizations/${orgId}/restaurants`, {
          method: "POST",
          cookie,
          body: { name: `Pro WK ${runId}`, slug: proSlug, timezone: "Africa/Abidjan" },
        })
      ).json()
    ).data.id;
    restIds.push(proRestId);

    const starterRestId = (
      await (
        await api(`/api/v1/organizations/${orgId}/restaurants`, {
          method: "POST",
          cookie,
          body: { name: `Starter WK ${runId}`, slug: starterSlug, timezone: "Africa/Abidjan" },
        })
      ).json()
    ).data.id;
    restIds.push(starterRestId);

    // Downgrade second restaurant to Starter & mark both active for public/widget tests (P0-1)
    const cPlan = await migratorPool.connect();
    try {
      await cPlan.query("BEGIN");
      await cPlan.query("SELECT set_config('app.tenant_id', $1, true)", [proRestId]);
      await cPlan.query(
        `UPDATE restaurants SET status = 'active', activated_at = now() WHERE id = $1`,
        [proRestId],
      );
      await cPlan.query("SELECT set_config('app.tenant_id', $1, true)", [starterRestId]);
      await cPlan.query(
        `UPDATE restaurants SET current_plan_code = 'starter', status = 'active', activated_at = now() WHERE id = $1`,
        [starterRestId],
      );
      await cPlan.query("COMMIT");
    } finally {
      cPlan.release();
    }

    const targetDateObj = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const localDate = targetDateObj.toISOString().slice(0, 10);
    const weekday = targetDateObj.getUTCDay();

    for (const rid of [proRestId, starterRestId]) {
      const z = (
        await (
          await api(`/api/v1/restaurants/${rid}/zones`, {
            method: "POST",
            cookie,
            body: { name: "Salle" },
          })
        ).json()
      ).data.id;
      await api(`/api/v1/restaurants/${rid}/tables`, {
        method: "POST",
        cookie,
        body: { zoneId: z, label: "T01", minCapacity: 1, maxCapacity: 4 },
      });
      await api(`/api/v1/restaurants/${rid}/schedules`, {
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
      });
    }

    // 3. Configure Pro widget allowed origin
    const allowedOrigin = "https://partner-abidjan.ci";
    const cfg = await api(`/api/v1/restaurants/${proRestId}/widget-settings`, {
      method: "PUT",
      cookie,
      body: { widgetAllowedOrigins: [allowedOrigin], publicDescription: "Bienvenue" },
    });
    if (cfg.status !== 200) throw new Error(`widget-settings PUT failed: ${cfg.status}`);

    // 4. Verify SSR pages & security headers in workerd
    const pubPage = await fetch(`${BASE_URL}/r/${proSlug}`);
    if (pubPage.status !== 200) throw new Error(`/r/${proSlug} returned ${pubPage.status}`);
    if (pubPage.headers.get("referrer-policy") !== "no-referrer") {
      throw new Error("Missing no-referrer on /r/{slug}");
    }

    const starterWidgetPage = await fetch(`${BASE_URL}/widget/${starterSlug}`);
    if (starterWidgetPage.status !== 200) {
      throw new Error(`/widget/${starterSlug} returned ${starterWidgetPage.status}`);
    }
    const starterWidgetHtml = await starterWidgetPage.text();
    if (!starterWidgetHtml.includes("indisponible")) {
      throw new Error("Starter widget page must show unavailable notice");
    }

    const proWidgetPage = await fetch(`${BASE_URL}/widget/${proSlug}`, {
      headers: {
        "x-forwarded-host": "evil.example",
        "x-forwarded-proto": "https",
      },
    });
    if (proWidgetPage.status !== 200) {
      throw new Error(`/widget/${proSlug} returned ${proWidgetPage.status}`);
    }
    const proCsp = proWidgetPage.headers.get("content-security-policy") ?? "";
    if (!proCsp.includes("frame-ancestors") || proCsp.includes("evil.example") || proCsp.includes("*")) {
      throw new Error(`Invalid CSP frame-ancestors on /widget/${proSlug} under spoofed headers: ${proCsp}`);
    }

    // 5. Verify Starter widget API block + Pro widget CORS + spoofed X-Forwarded-Host rejection
    const spoofedPost = await api(`/api/v1/public/restaurants/${proSlug}/reservations`, {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        "x-forwarded-host": "evil.example",
        "x-forwarded-proto": "https",
        "idempotency-key": `wk-spoof-${runId}`,
      },
      body: {
        name: "Spoofed Worker",
        phone: "+2250701112232",
        partySize: 2,
        startsAt: `${localDate}T19:00:00.000Z`,
        source: "widget",
      },
    });
    if (spoofedPost.status !== 403 || spoofedPost.headers.get("access-control-allow-origin")) {
      throw new Error(`Spoofed X-Forwarded-Host MUST be 403 without ACAO, got ${spoofedPost.status}`);
    }
    const starterWidgetPost = await api(`/api/v1/public/restaurants/${starterSlug}/reservations`, {
      method: "POST",
      headers: { "idempotency-key": `wk-starter-${runId}` },
      body: {
        name: "Test Starter",
        phone: "+2250701112233",
        partySize: 2,
        startsAt: `${localDate}T19:00:00.000Z`,
        source: "widget",
      },
    });
    if (starterWidgetPost.status !== 403) {
      throw new Error(`Starter widget POST expected 403, got ${starterWidgetPost.status}`);
    }

    const evilPost = await api(`/api/v1/public/restaurants/${proSlug}/reservations`, {
      method: "POST",
      headers: {
        origin: "https://evil.example",
        "idempotency-key": `wk-evil-${runId}`,
      },
      body: {
        name: "Evil",
        phone: "+2250701112234",
        partySize: 2,
        startsAt: `${localDate}T19:00:00.000Z`,
        source: "widget",
      },
    });
    if (evilPost.status !== 403) throw new Error(`Evil origin expected 403, got ${evilPost.status}`);

    const goodPost = await api(`/api/v1/public/restaurants/${proSlug}/reservations`, {
      method: "POST",
      headers: {
        origin: allowedOrigin,
        "idempotency-key": `wk-good-${runId}`,
      },
      body: {
        name: "Client Pro Widget",
        phone: "+2250701112235",
        partySize: 2,
        startsAt: `${localDate}T19:00:00.000Z`,
        source: "widget",
      },
    });
    if (goodPost.status !== 201) throw new Error(`Good widget POST failed: ${goodPost.status}`);
    if (goodPost.headers.get("access-control-allow-origin") !== allowedOrigin) {
      throw new Error("Missing strict ACAO header on Pro widget POST");
    }
    const { reservationReference, privateToken } = (await goodPost.json()).data;

    const managePage = await fetch(`${BASE_URL}/reservations/${reservationReference}`);
    if (managePage.status !== 200) {
      throw new Error(`/reservations/${reservationReference} returned ${managePage.status}`);
    }
    if (managePage.headers.get("referrer-policy") !== "no-referrer") {
      throw new Error("Missing no-referrer on /reservations/{ref}");
    }

    const cancelRes = await api(`/api/v1/public/reservations/${reservationReference}/cancel`, {
      method: "POST",
      headers: { "x-reservation-token": privateToken },
      body: { reason: "Test workerd L05" },
    });
    if (cancelRes.status !== 200) throw new Error(`Guest cancel failed: ${cancelRes.status}`);

    console.log(
      "OK — L05 RÉELLEMENT EXÉCUTÉ DANS CLOUDFLARE WORKERS LOCAL (workerd) : Site commercial (0 tarif DEC-076), /r/{slug}, /reservations/{ref} (no-referrer), Widget Starter bloqué (403), Widget Pro CORS/CSP strict & annulation 100 % VALIDÉS.",
    );
  } catch (err) {
    console.error("FAIL L05 WORKERS:", err);
    console.error("workerd logs:", logs.slice(-2000));
    process.exitCode = 1;
  } finally {
    const c = await migratorPool.connect().catch(() => null);
    if (c) {
      try {
        for (const rid of restIds) {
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
          await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM user_active_contexts WHERE active_restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM restaurants WHERE id = $1`, [rid]);
          await c.query("COMMIT");
        }
        if (userId) {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.tenant_id', '', true)");
          await c.query("SELECT set_config('app.user_id', $1, true)", [userId]);
          await c.query(`DELETE FROM user_active_contexts WHERE user_id = $1`, [userId]);
          await c.query(`DELETE FROM security_events WHERE user_id = $1`, [userId]);
          await c.query(`DELETE FROM memberships WHERE user_id = $1`, [userId]);
          if (orgId) await c.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
          await c.query(`DELETE FROM auth_user WHERE id = $1`, [userId]);
          await c.query("COMMIT");
        }
      } catch {
        await c.query("ROLLBACK").catch(() => undefined);
      } finally {
        c.release();
      }
    }
    await migratorPool.end().catch(() => undefined);
    if (!server.killed) {
      if (isWin && server.pid) {
        spawn("taskkill", ["/pid", String(server.pid), "/t", "/f"], { stdio: "ignore" });
      } else {
        server.kill("SIGTERM");
      }
    }
  }
}

main();
