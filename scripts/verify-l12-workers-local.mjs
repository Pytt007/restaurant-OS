import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 8812;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test_l12";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test_l12";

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
  throw new Error(`workerd L12 not ready on ${BASE_URL}`);
}

async function api(pathname, { method = "GET", cookie = "", headers: extra = {}, body } = {}) {
  const headers = { "cf-connecting-ip": "196.47.128.112", origin: BASE_URL, ...extra };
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
  const wranglerBin = path.resolve(
    process.cwd(),
    "apps/web/node_modules/wrangler/bin/wrangler.js",
  );
  const server = spawn(
    process.execPath,
    [
      wranglerBin,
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
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let logs = "";
  server.stdout.on("data", (c) => (logs += c.toString()));
  server.stderr.on("data", (c) => (logs += c.toString()));

  const migratorPool = new Pool({ connectionString: MIGRATOR_URL, max: 3 });
  const runId = randomUUID().slice(0, 8);
  const password = "L12WorkersPassword#2026!";

  const createdUsers = [];
  let orgId = "";
  let restId = "";

  try {
    await waitForHealth();

    // 1. SSR des 3 pages L12 sous Cloudflare Workers workerd
    for (const p of ["/app/clients", "/app/rapports", "/app/audit"]) {
      const r = await fetch(`${BASE_URL}${p}`);
      if (r.status !== 200) throw new Error(`SSR ${p} failed under workerd: ${r.status}`);
    }

    // 2. Signup Owner + Super Admin
    const ownerUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l12-wk-owner-${runId}@ros.test`, password, name: "Owner Workerd L12" },
    });
    if (ownerUp.status !== 200) throw new Error(`Owner signup failed: ${ownerUp.status}`);
    const ownerCookie = extractCookies(ownerUp);
    const ownerId = (await ownerUp.json()).user.id;
    createdUsers.push(ownerId);

    const adminUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l12-wk-admin-${runId}@ros.test`, password, name: "Admin Workerd L12" },
    });
    if (adminUp.status !== 200) throw new Error(`Admin signup failed: ${adminUp.status}`);
    const adminCookie = extractCookies(adminUp);
    const adminId = (await adminUp.json()).user.id;
    createdUsers.push(adminId);

    // 3. Non-admin -> 403 sur /admin/organizations, /admin/restaurants, /admin/incidents
    for (const p of ["/api/v1/admin/organizations", "/api/v1/admin/restaurants", "/api/v1/admin/incidents"]) {
      const r = await api(p, { cookie: ownerCookie });
      if (r.status !== 403) throw new Error(`Attendu 403 sur ${p}, reçu ${r.status}`);
    }

    // 4. Crée org + restaurant Premium + active saas_admin
    orgId = (
      await (
        await api("/api/v1/organizations", {
          method: "POST",
          cookie: ownerCookie,
          body: { name: `Org Workerd L12 ${runId}` },
        })
      ).json()
    ).data.id;

    restId = (
      await (
        await api(`/api/v1/organizations/${orgId}/restaurants`, {
          method: "POST",
          cookie: ownerCookie,
          body: { name: "Resto Workerd L12", slug: `wk-l12-${runId}` },
        })
      ).json()
    ).data.id;

    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [restId]);
      await c.query(
        `UPDATE restaurants SET current_plan_code = 'premium', status = 'active' WHERE id = $1`,
        [restId],
      );
      await c.query(
        `INSERT INTO saas_admins (user_id, status) VALUES ($1, 'active') ON CONFLICT (user_id) DO NOTHING`,
        [adminId],
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }

    // 5. CRM + Rapports Premium + Export CSV + Audit Premium sous workerd
    const crmRes = await api(`/api/v1/restaurants/${restId}/customers`, {
      method: "POST",
      cookie: ownerCookie,
      body: { name: "Client Workerd L12", phoneE164: "+2250700998877" },
    });
    if (crmRes.status !== 201) throw new Error(`CRM POST failed: ${crmRes.status}`);

    const repRes = await api(`/api/v1/restaurants/${restId}/reports`, {
      method: "POST",
      cookie: ownerCookie,
      body: { title: "Rapport Workerd L12", config: { periodDays: 7, stateFilter: "all", groupBy: "day" } },
    });
    if (repRes.status !== 201) throw new Error(`Report POST failed: ${repRes.status}`);
    const reportId = (await repRes.json()).data.report.id;

    const expRes = await api(`/api/v1/restaurants/${restId}/reports/${reportId}/export`, {
      method: "POST",
      cookie: ownerCookie,
      body: { delimiter: ";" },
    });
    if (expRes.status !== 200) throw new Error(`Report export failed: ${expRes.status}`);

    const audRes = await api(`/api/v1/restaurants/${restId}/audit`, { cookie: ownerCookie });
    if (audRes.status !== 200) throw new Error(`Audit GET failed: ${audRes.status}`);

    // 6. Super Admin actif -> 200 sur les 3 endpoints lecture seule
    for (const p of ["/api/v1/admin/organizations", "/api/v1/admin/restaurants", "/api/v1/admin/incidents"]) {
      const r = await api(p, { cookie: adminCookie });
      if (r.status !== 200) throw new Error(`Super Admin GET ${p} failed: ${r.status}`);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          runtime: "cloudflare-workers-workerd-local",
          port: PORT,
          verified: [
            "SSR /app/clients, /app/rapports, /app/audit (200)",
            "Non-admin 403 on /admin/organizations, /admin/restaurants, /admin/incidents",
            "CRM POST (201) + Reports POST (201) + CSV Export (200) + Audit GET (200)",
            "Super Admin active GET (200) on /admin/organizations, /admin/restaurants, /admin/incidents",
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
        await client.query(`DELETE FROM report_shares WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM saved_reports WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM customers WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [restId]);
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
  console.error("Echec verification workerd L12 :", err);
  process.exit(1);
});
