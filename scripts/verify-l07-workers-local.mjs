import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 8795;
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
  throw new Error(`workerd L07 not ready on ${BASE_URL}`);
}

async function api(pathname, { method = "GET", cookie = "", headers: extra = {}, body } = {}) {
  const headers = { "cf-connecting-ip": "196.47.128.58", origin: BASE_URL, ...extra };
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
  const userIds = [];
  let orgId = null;
  let restId = null;

  try {
    await waitForHealth();

    // 1. SSR /app/abonnement renvoie 200
    const ssrRes = await fetch(`${BASE_URL}/app/abonnement`);
    if (ssrRes.status !== 200) throw new Error(`SSR /app/abonnement status=${ssrRes.status}`);

    // 2. Owner + Org + Resto + configuration minimale
    const ownerSign = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l07.wk.a.${runId}@example.test`, password: "L07WorkerPassword#2026!", name: "Owner L07 Wk" },
    });
    if (!ownerSign.ok) throw new Error(`owner sign-up failed: ${ownerSign.status}`);
    const ownerCookie = extractCookies(ownerSign);
    userIds.push((await ownerSign.json()).user.id);

    const foreignSign = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l07.wk.b.${runId}@example.test`, password: "L07WorkerPassword#2026!", name: "Foreign L07 Wk" },
    });
    const foreignCookie = extractCookies(foreignSign);
    userIds.push((await foreignSign.json()).user.id);

    const orgRes = await api("/api/v1/organizations", {
      method: "POST",
      cookie: ownerCookie,
      body: { name: `Org Wk L07 ${runId}` },
    });
    orgId = (await orgRes.json()).data.id;

    const restRes = await api(`/api/v1/organizations/${orgId}/restaurants`, {
      method: "POST",
      cookie: ownerCookie,
      body: { name: "Resto Wk L07", slug: `resto-wk-l07-${runId}` },
    });
    restId = (await restRes.json()).data.id;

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
    const zRes = await api(`/api/v1/restaurants/${restId}/zones`, {
      method: "POST",
      cookie: ownerCookie,
      body: { name: "Salle", isActive: true, sortOrder: 0 },
    });
    const zoneId = (await zRes.json()).data.id;
    await api(`/api/v1/restaurants/${restId}/tables`, {
      method: "POST",
      cookie: ownerCookie,
      body: { zoneId, label: "T01", minCapacity: 1, maxCapacity: 4, isActive: true },
    });

    // 3. Activation sous workerd -> essai Pro 14j
    const actRes = await api(`/api/v1/restaurants/${restId}/activate`, {
      method: "POST",
      cookie: ownerCookie,
      body: {},
    });
    if (actRes.status !== 200) throw new Error(`activate status=${actRes.status}`);
    const actJson = (await actRes.json()).data;
    if (!actJson.trialGranted || actJson.subscription.state !== "trial") {
      throw new Error(`activation inattendue : ${JSON.stringify(actJson)}`);
    }

    // 4. GET /subscription et /subscription/cycles sous workerd
    const subRes = await api(`/api/v1/restaurants/${restId}/subscription`, { cookie: ownerCookie });
    if (subRes.status !== 200) throw new Error(`GET /subscription status=${subRes.status}`);
    const subData = (await subRes.json()).data;
    if (subData.plansCatalog.some((p) => p.priceAmount !== null || p.priceApproved !== false)) {
      throw new Error("Violation DEC-076 sur catalogue workerd !");
    }

    const cycRes = await api(`/api/v1/restaurants/${restId}/subscription/cycles`, { cookie: ownerCookie });
    if (cycRes.status !== 200) throw new Error(`GET /subscription/cycles status=${cycRes.status}`);
    const cycData = (await cycRes.json()).data;
    if (cycData.cycles.length < 1 || cycData.events.length < 1) {
      throw new Error("Cycles/events manquants sous workerd");
    }

    // 5. Isolation cross-tenant -> 404
    const foreignSub = await api(`/api/v1/restaurants/${restId}/subscription`, { cookie: foreignCookie });
    if (foreignSub.status !== 404) throw new Error(`Cross-tenant leak: ${foreignSub.status}`);

    console.log(
      JSON.stringify(
        {
          ok: true,
          runtime: "workerd-local",
          port: PORT,
          ssrAbonnementStatus: ssrRes.status,
          trialGranted: actJson.trialGranted,
          subscriptionState: subData.subscription.state,
          cyclesCount: cycData.cycles.length,
          eventsCount: cycData.events.length,
          crossTenantStatus: foreignSub.status,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    console.error("ECHEC WORKERD L07 :", err);
    if (logs) console.error("--- wrangler logs ---\n", logs.slice(-2000));
    process.exitCode = 1;
  } finally {
    try {
      const c = await migratorPool.connect();
      try {
        if (restId) {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.tenant_id', $1, true)", [restId]);
          await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM subscription_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM subscription_cycles WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM subscriptions WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM restaurants WHERE id = $1`, [restId]);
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
