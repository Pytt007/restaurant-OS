import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 8797;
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
  throw new Error(`workerd L09 not ready on ${BASE_URL}`);
}

async function api(pathname, { method = "GET", cookie = "", headers: extra = {}, body } = {}) {
  const headers = { "cf-connecting-ip": "196.47.128.62", origin: BASE_URL, ...extra };
  if (cookie) headers.cookie = cookie;
  const serialized = body !== undefined ? JSON.stringify(body) : undefined;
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
  const password = "L09WorkersPassword#2026!";

  const createdUsers = [];
  let orgId = "";
  let restId = "";

  try {
    await waitForHealth();

    // 1. SSR /app/abonnement et /app/admin/finance -> 200 sous workerd
    const ssrAbo = await fetch(`${BASE_URL}/app/abonnement`);
    if (ssrAbo.status !== 200) throw new Error(`SSR /app/abonnement failed: ${ssrAbo.status}`);
    const ssrAdm = await fetch(`${BASE_URL}/app/admin/finance`);
    if (ssrAdm.status !== 200) throw new Error(`SSR /app/admin/finance failed: ${ssrAdm.status}`);

    // 2. Crée Owner + Super Admin SaaS
    const ownerUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l09-wk-owner-${runId}@ros.test`, password, name: "Owner Workerd L09" },
    });
    if (ownerUp.status !== 200) throw new Error(`Owner signup failed: ${ownerUp.status}`);
    const ownerCookie = extractCookies(ownerUp);
    const ownerId = (await ownerUp.json()).user.id;
    createdUsers.push(ownerId);

    const adminUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l09-wk-admin-${runId}@ros.test`, password, name: "Admin Workerd L09" },
    });
    if (adminUp.status !== 200) throw new Error(`Admin signup failed: ${adminUp.status}`);
    const adminCookie = extractCookies(adminUp);
    const adminId = (await adminUp.json()).user.id;
    createdUsers.push(adminId);

    const c = await migratorPool.connect();
    try {
      await c.query(
        `INSERT INTO saas_admins (user_id, status) VALUES ($1, 'active') ON CONFLICT (user_id) DO NOTHING`,
        [adminId],
      );
    } finally {
      c.release();
    }

    // 3. Non-admin bloqué 403 sous workerd
    const forbiddenAdmin = await api("/api/v1/admin/financial-resolutions", { cookie: ownerCookie });
    if (forbiddenAdmin.status !== 403) {
      throw new Error(`Attendu 403 pour non-admin, reçu ${forbiddenAdmin.status}`);
    }

    // 4. Crée org + restaurant activé (essai Pro 14j)
    orgId = (
      await (
        await api("/api/v1/organizations", {
          method: "POST",
          cookie: ownerCookie,
          body: { name: `Org Workerd L09 ${runId}` },
        })
      ).json()
    ).data.id;

    restId = (
      await (
        await api(`/api/v1/organizations/${orgId}/restaurants`, {
          method: "POST",
          cookie: ownerCookie,
          body: { name: "Resto Workerd L09", slug: `wk-l09-${runId}` },
        })
      ).json()
    ).data.id;

    await api(`/api/v1/restaurants/${restId}/schedules`, {
      method: "PUT",
      cookie: ownerCookie,
      body: {
        services: [
          {
            weekday: 2,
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
    const z1 = (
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
      body: { zoneId: z1, label: "T1", minCapacity: 1, maxCapacity: 4, isActive: true },
    });
    await api(`/api/v1/restaurants/${restId}/activate`, {
      method: "POST",
      cookie: ownerCookie,
      body: {},
    });

    // 5. DEC-076 : upgrade bloqué 422 sans prix approuvé sous workerd
    const upBlocked = await api(`/api/v1/restaurants/${restId}/subscription/upgrade-order`, {
      method: "POST",
      cookie: ownerCookie,
      headers: { "idempotency-key": `wk-up-${runId}` },
      body: { targetPlanCode: "premium", clientAcknowledged: true },
    });
    if (upBlocked.status !== 422) {
      throw new Error(`DEC-076 attendu 422 sous workerd, reçu ${upBlocked.status}`);
    }

    // 6. Downgrade preview + schedule + cancel sous workerd
    const downOverviewRes = await api(
      `/api/v1/restaurants/${restId}/subscription/downgrade-request`,
      { cookie: ownerCookie },
    );
    if (downOverviewRes.status !== 200) {
      throw new Error(`Downgrade preview failed: ${downOverviewRes.status}`);
    }
    const downOverview = (await downOverviewRes.json()).data;
    const ownerMemberId = downOverview.activeMembers[0].membershipId;

    const schedRes = await api(`/api/v1/restaurants/${restId}/subscription/downgrade-request`, {
      method: "POST",
      cookie: ownerCookie,
      headers: { "idempotency-key": `wk-down-${runId}` },
      body: {
        targetPlanCode: "starter",
        retainMemberIds: [ownerMemberId],
        retainZoneIds: [z1],
        clientAcknowledged: true,
      },
    });
    if (schedRes.status !== 201) {
      throw new Error(`Schedule downgrade failed: ${schedRes.status} ${await schedRes.text()}`);
    }

    const cancelRes = await api(
      `/api/v1/restaurants/${restId}/subscription/downgrade-request/cancel`,
      { method: "POST", cookie: ownerCookie, body: { reason: "Test workerd L09" } },
    );
    if (cancelRes.status !== 200) {
      throw new Error(`Cancel downgrade failed: ${cancelRes.status}`);
    }

    // 7. Super Admin Finance : open -> propose -> owner ack -> close sous workerd
    const openRes = await api("/api/v1/admin/financial-resolutions", {
      method: "POST",
      cookie: adminCookie,
      body: {
        restaurantId: restId,
        caseType: "prepaid_plan_change_conflict",
        justification: "Test E2E Cloudflare Workers workerd L09.",
        relatedCycles: ["2026-12-01"],
      },
    });
    if (openRes.status !== 201) throw new Error(`Admin open failed: ${openRes.status}`);
    const resolutionId = (await openRes.json()).data.resolution.id;

    const propRes = await api(`/api/v1/admin/financial-resolutions/${resolutionId}/propose`, {
      method: "POST",
      cookie: adminCookie,
      body: {
        actionKind: "close_no_payment",
        targetPlanCode: "pro",
        summary: "Résolution opérationnelle sans paiement après validation propriétaire.",
        noRetroactiveBillingConfirmed: true,
        noAutoRefundOrProrataConfirmed: true,
      },
    });
    if (propRes.status !== 200) throw new Error(`Admin propose failed: ${propRes.status}`);

    const ackRes = await api(
      `/api/v1/restaurants/${restId}/financial-resolutions/${resolutionId}/acknowledge`,
      { method: "POST", cookie: ownerCookie, body: { clientAcknowledged: true } },
    );
    if (ackRes.status !== 200) throw new Error(`Owner ack failed: ${ackRes.status}`);

    const closeRes = await api(`/api/v1/admin/financial-resolutions/${resolutionId}/close`, {
      method: "POST",
      cookie: adminCookie,
      body: { outcome: "closed_resolved", reason: "Clôture vérifiée sous workerd L09." },
    });
    if (closeRes.status !== 200) throw new Error(`Admin close failed: ${closeRes.status}`);

    console.log(
      JSON.stringify(
        {
          ok: true,
          runtime: "cloudflare-workers-workerd-local",
          port: PORT,
          verified: [
            "SSR /app/abonnement (200)",
            "SSR /app/admin/finance (200)",
            "Non-admin 403 guard",
            "DEC-076 upgrade blocked (422)",
            "Downgrade preview + schedule (201) + cancel (200)",
            "Super Admin open (201) -> propose (200) -> owner ack (200) -> close (200)",
          ],
        },
        null,
        2,
      ),
    );
  } finally {
    if (isWin && server.pid) {
      spawn("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      server.kill("SIGTERM");
    }
    const client = await migratorPool.connect();
    try {
      if (restId) {
        await client.query("BEGIN");
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restId]);
        await client.query(`DELETE FROM financial_resolution_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM financial_resolutions WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM plan_change_requests WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM subscription_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`UPDATE subscriptions SET current_cycle_id = NULL, next_prepaid_cycle_id = NULL WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM subscription_cycles WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM subscriptions WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM zones WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM restaurants WHERE id = $1`, [restId]);
        await client.query("COMMIT");
      }
      if (orgId && createdUsers[0]) {
        await client.query("BEGIN");
        await client.query(`SELECT set_config('app.tenant_id', '', true)`);
        await client.query(`SELECT set_config('app.user_id', $1, true)`, [createdUsers[0]]);
        await client.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
        await client.query("COMMIT");
      }
      if (createdUsers.length > 0) {
        await client.query("BEGIN");
        await client.query(`SELECT set_config('app.tenant_id', '', true)`);
        await client.query(`DELETE FROM saas_admins WHERE user_id = ANY($1::text[])`, [createdUsers]);
        await client.query(`DELETE FROM auth_session WHERE user_id = ANY($1::text[])`, [createdUsers]);
        await client.query(`DELETE FROM auth_account WHERE user_id = ANY($1::text[])`, [createdUsers]);
        await client.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [createdUsers]);
        await client.query("COMMIT");
      }
    } catch {
      await client.query("ROLLBACK").catch(() => undefined);
    } finally {
      client.release();
      await migratorPool.end();
    }
  }
}

main().catch((err) => {
  console.error("Echec verification workerd L09 :", err);
  process.exit(1);
});
