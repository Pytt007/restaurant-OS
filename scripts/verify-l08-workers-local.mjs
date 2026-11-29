import { spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 8796;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";
const SIM_WEBHOOK_SECRET = "local-jeko-simulator-hmac-secret-dev-only";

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
  throw new Error(`workerd L08 not ready on ${BASE_URL}`);
}

async function api(pathname, { method = "GET", cookie = "", headers: extra = {}, body, rawBody } = {}) {
  const headers = { "cf-connecting-ip": "196.47.128.59", origin: BASE_URL, ...extra };
  if (cookie) headers.cookie = cookie;
  const serialized = rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined;
  if (serialized !== undefined && !headers["content-type"]) {
    headers["content-type"] = "application/json";
  }
  return fetch(`${BASE_URL}${pathname}`, {
    method,
    headers,
    body: serialized,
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
      "--var",
      `JEKO_SIMULATOR_WEBHOOK_SECRET:${SIM_WEBHOOK_SECRET}`,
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
  const userIds = [];
  let orgId = null;
  let restId = null;
  let testPlanVersionId = null;

  try {
    await waitForHealth();

    const ownerSign = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l08.wk.a.${runId}@example.test`, password: "L08WorkerPassword#2026!", name: "Owner L08 Wk" },
    });
    if (!ownerSign.ok) throw new Error(`owner sign-up failed: ${ownerSign.status}`);
    const ownerCookie = extractCookies(ownerSign);
    userIds.push((await ownerSign.json()).user.id);

    const foreignSign = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l08.wk.b.${runId}@example.test`, password: "L08WorkerPassword#2026!", name: "Foreign L08 Wk" },
    });
    const foreignCookie = extractCookies(foreignSign);
    userIds.push((await foreignSign.json()).user.id);

    orgId = (
      await (
        await api("/api/v1/organizations", {
          method: "POST",
          cookie: ownerCookie,
          body: { name: `Org Wk L08 ${runId}` },
        })
      ).json()
    ).data.id;

    restId = (
      await (
        await api(`/api/v1/organizations/${orgId}/restaurants`, {
          method: "POST",
          cookie: ownerCookie,
          body: { name: "Resto Wk L08", slug: `resto-wk-l08-${runId}` },
        })
      ).json()
    ).data.id;

    await api(`/api/v1/restaurants/${restId}/schedules`, {
      method: "PUT",
      cookie: ownerCookie,
      body: {
        services: [
          {
            weekday: 1,
            serviceName: "Dîner",
            localStart: "19:00",
            localEnd: "23:00",
            durationMinutes: 90,
            slotStepMinutes: 15,
            isActive: true,
          },
        ],
      },
    });
    const zoneId = (
      await (
        await api(`/api/v1/restaurants/${restId}/zones`, {
          method: "POST",
          cookie: ownerCookie,
          body: { name: "Salle", isActive: true, sortOrder: 0 },
        })
      ).json()
    ).data.id;
    await api(`/api/v1/restaurants/${restId}/tables`, {
      method: "POST",
      cookie: ownerCookie,
      body: { zoneId, label: "T01", minCapacity: 1, maxCapacity: 4, isActive: true },
    });
    await api(`/api/v1/restaurants/${restId}/activate`, {
      method: "POST",
      cookie: ownerCookie,
      body: {},
    });

    // 1. DEC-076 : sans prix approuvé -> 422
    const dec076Res = await api(`/api/v1/restaurants/${restId}/subscription/renewal-order`, {
      method: "POST",
      cookie: ownerCookie,
      headers: { "idempotency-key": `wk-noprice-${runId}` },
      body: { planCode: "pro", clientAcknowledged: true },
    });
    if (dec076Res.status !== 422) throw new Error(`DEC-076 non bloqué sous workerd: ${dec076Res.status}`);

    // 2. Seed temporaire version approuvée test (1000 XOF unité test)
    testPlanVersionId = randomUUID();
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        `INSERT INTO plan_versions (id, plan_id, plan_code, version, entitlements, price_amount, currency, price_approved)
         SELECT $1, id, 'pro', $2,
           '{"code":"pro","maxReservationsPerCycle":null,"maxSeats":5,"maxActiveZones":null,"floorPlan2D":true,"publicWidget":true,"advancedReportsAndExport":true,"customRolesPremium":false,"savedAndSharedReports":false,"activityDashboardAndAuditLog":false,"ownerDataPortability":true}'::jsonb,
           1000, 'XOF', true
         FROM plans WHERE code = 'pro'`,
        [testPlanVersionId, 900 + Math.floor(Math.random() * 9000)],
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }

    // 3. Création commande simulateur Jèko sous workerd
    const ordRes = await api(`/api/v1/restaurants/${restId}/subscription/renewal-order`, {
      method: "POST",
      cookie: ownerCookie,
      headers: { "idempotency-key": `wk-ord-${runId}` },
      body: { planCode: "pro", clientAcknowledged: true },
    });
    if (ordRes.status !== 201) throw new Error(`renewal-order status=${ordRes.status}`);
    const ordData = (await ordRes.json()).data;

    // 4. Webhook HMAC invalide -> 401
    const badWh = await api("/api/v1/providers/jeko/webhook", {
      method: "POST",
      headers: { "x-jeko-signature": "f".repeat(64) },
      rawBody: JSON.stringify({ eventId: `wk-bad-${runId}` }),
    });
    if (badWh.status !== 401) throw new Error(`invalid HMAC status=${badWh.status}`);

    // 5. Webhook HMAC valide + 3x rejeu -> 1 processed + 2 duplicate_ignored
    const whBody = JSON.stringify({
      eventId: `wk-ok-${runId}`,
      eventType: "payment.succeeded",
      providerRef: ordData.attempt.providerRef,
      orderReference: ordData.order.orderReference,
      merchantId: ordData.attempt.merchantId,
      amountMinor: 1000,
      currency: "XOF",
      simulatorProviderStatus: "verified_paid",
      simulatorProviderAmountMinor: 1000,
    });
    const sig = createHmac("sha256", SIM_WEBHOOK_SECRET).update(whBody, "utf8").digest("hex");
    const ts = String(Math.floor(Date.now() / 1000));

    const whStatuses = [];
    for (let i = 0; i < 3; i += 1) {
      const r = await api("/api/v1/providers/jeko/webhook", {
        method: "POST",
        headers: { "x-jeko-signature": sig, "x-jeko-timestamp": ts },
        rawBody: whBody,
      });
      if (r.status !== 200) throw new Error(`webhook #${i + 1} status=${r.status}`);
      whStatuses.push((await r.json()).data.status);
    }
    if (whStatuses[0] !== "processed" || whStatuses[1] !== "duplicate_ignored" || whStatuses[2] !== "duplicate_ignored") {
      throw new Error(`Déduplication workerd inattendue : ${JSON.stringify(whStatuses)}`);
    }

    // 6. Vérifie GET /orders (1 document FNE pending) & isolation cross-tenant 404
    const listRes = await api(`/api/v1/restaurants/${restId}/orders`, { cookie: ownerCookie });
    if (listRes.status !== 200) throw new Error(`GET /orders status=${listRes.status}`);
    const listData = (await listRes.json()).data;
    if (listData.billingDocuments.length !== 1 || listData.billingDocuments[0].status !== "pending_fne_verification") {
      throw new Error(`billingDocuments inattendu: ${JSON.stringify(listData.billingDocuments)}`);
    }

    const foreignOrders = await api(`/api/v1/restaurants/${restId}/orders`, { cookie: foreignCookie });
    if (foreignOrders.status !== 404) throw new Error(`Cross-tenant leak: ${foreignOrders.status}`);

    console.log(
      JSON.stringify(
        {
          ok: true,
          runtime: "workerd-local",
          port: PORT,
          dec076Status: dec076Res.status,
          invalidHmacStatus: badWh.status,
          webhookReplayStatuses: whStatuses,
          billingDocumentsCount: listData.billingDocuments.length,
          fneStatus: listData.billingDocuments[0].status,
          crossTenantStatus: foreignOrders.status,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    console.error("ECHEC WORKERD L08 :", err);
    if (logs) console.error("--- wrangler logs ---\n", logs.slice(-2000));
    process.exitCode = 1;
  } finally {
    try {
      const c = await migratorPool.connect();
      try {
        if (restId) {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.tenant_id', $1, true)", [restId]);
          await c.query(`DELETE FROM billing_documents WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM order_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM payment_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM payment_attempts WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM orders WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM subscription_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM subscription_cycles WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM subscriptions WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM restaurants WHERE id = $1`, [restId]);
          await c.query("COMMIT");
        }
        if (testPlanVersionId) {
          await c.query("BEGIN");
          await c.query(`DELETE FROM plan_versions WHERE id = $1`, [testPlanVersionId]);
          await c.query("COMMIT");
        }
        if (orgId && userIds[0]) {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.tenant_id', '', true)");
          await c.query("SELECT set_config('app.user_id', $1, true)", [userIds[0]]);
          await c.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
          await c.query("COMMIT");
        }
        if (userIds.length > 0) {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.tenant_id', '', true)");
          await c.query(`DELETE FROM auth_session WHERE user_id = ANY($1::text[])`, [userIds]);
          await c.query(`DELETE FROM auth_account WHERE user_id = ANY($1::text[])`, [userIds]);
          await c.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [userIds]);
          await c.query("COMMIT");
        }
      } finally {
        c.release();
      }
    } catch {
      // ignore
    }
    await migratorPool.end().catch(() => undefined);
    if (server.pid) {
      if (isWin) {
        spawn("taskkill", ["/pid", String(server.pid), "/t", "/f"], { stdio: "ignore" });
      } else {
        server.kill("SIGTERM");
      }
    }
  }
}

void main();
