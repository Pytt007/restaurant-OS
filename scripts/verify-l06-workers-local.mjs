import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 8794;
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
  throw new Error(`workerd L06 not ready on ${BASE_URL}`);
}

async function api(pathname, { method = "GET", cookie = "", headers: extra = {}, body } = {}) {
  const headers = { "cf-connecting-ip": "196.47.128.57", origin: BASE_URL, ...extra };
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

    // 1. SSR routes L06 HTTP 200 + X-Frame-Options: DENY
    for (const route of ["/app/vue-ensemble", "/app/calendrier", "/app/reservations", "/app/salle"]) {
      const r = await fetch(`${BASE_URL}${route}`);
      if (r.status !== 200) throw new Error(`${route} returned ${r.status} in workerd`);
      if (r.headers.get("x-frame-options") !== "DENY") {
        throw new Error(`Missing X-Frame-Options: DENY on ${route}`);
      }
    }

    // 2. Seed Owner A + Owner B (cross-tenant check)
    const suA = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: {
        email: `owner.a.l06wk.${runId}@example.test`,
        password: "WorkersL06Password#2026!",
        name: "Owner A L06 Workers",
      },
    });
    if (!suA.ok) throw new Error(`sign-up A failed: ${suA.status}`);
    const cookieA = extractCookies(suA);
    userIds.push((await suA.json()).user.id);

    const suB = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: {
        email: `owner.b.l06wk.${runId}@example.test`,
        password: "WorkersL06Password#2026!",
        name: "Owner B L06 Workers",
      },
    });
    if (!suB.ok) throw new Error(`sign-up B failed: ${suB.status}`);
    const cookieB = extractCookies(suB);
    userIds.push((await suB.json()).user.id);

    orgId = (
      await (
        await api("/api/v1/organizations", {
          method: "POST",
          cookie: cookieA,
          body: { name: `Org L06 Wk ${runId}` },
        })
      ).json()
    ).data.id;

    restId = (
      await (
        await api(`/api/v1/organizations/${orgId}/restaurants`, {
          method: "POST",
          cookie: cookieA,
          body: {
            name: `Resto L06 Wk ${runId}`,
            slug: `resto-l06wk-${runId}`,
            timezone: "Africa/Abidjan",
          },
        })
      ).json()
    ).data.id;

    const z1 = (
      await (
        await api(`/api/v1/restaurants/${restId}/zones`, {
          method: "POST",
          cookie: cookieA,
          body: { name: "Salle principale" },
        })
      ).json()
    ).data.id;

    const t1 = (
      await (
        await api(`/api/v1/restaurants/${restId}/tables`, {
          method: "POST",
          cookie: cookieA,
          body: { zoneId: z1, label: "T01", minCapacity: 1, maxCapacity: 4, posX: 15, posY: 20 },
        })
      ).json()
    ).data.id;

    const t2 = (
      await (
        await api(`/api/v1/restaurants/${restId}/tables`, {
          method: "POST",
          cookie: cookieA,
          body: { zoneId: z1, label: "T02", minCapacity: 1, maxCapacity: 4, posX: 45, posY: 20 },
        })
      ).json()
    ).data.id;

    const targetDateObj = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const targetDate = targetDateObj.toISOString().slice(0, 10);
    const targetWeekday = targetDateObj.getUTCDay();

    await api(`/api/v1/restaurants/${restId}/schedules`, {
      method: "PUT",
      cookie: cookieA,
      body: {
        timezone: "Africa/Abidjan",
        confirmationMode: "auto",
        pendingTtlMinutes: 60,
        selfCancelCutoffHours: 2,
        services: [
          {
            weekday: targetWeekday,
            serviceName: "Dîner Nocturne",
            localStart: "20:00",
            localEnd: "02:00",
            durationMinutes: 90,
            slotStepMinutes: 15,
            isActive: true,
          },
        ],
        exceptions: [],
      },
    });

    const createRes = await api(`/api/v1/restaurants/${restId}/reservations`, {
      method: "POST",
      cookie: cookieA,
      headers: { "idempotency-key": `wk-l06-${runId}` },
      body: {
        name: "Awa Workers",
        phone: "+2250701122334",
        partySize: 2,
        startsAt: `${targetDate}T20:00:00.000Z`,
        source: "staff",
        preferredTableId: t1,
      },
    });
    if (createRes.status !== 201) throw new Error(`create failed: ${createRes.status}`);
    const created = (await createRes.json()).data.reservation;

    // 3. Dashboard API in workerd
    const dashRes = await api(`/api/v1/restaurants/${restId}/dashboard?date=${targetDate}`, {
      cookie: cookieA,
    });
    if (dashRes.status !== 200) throw new Error(`dashboard failed: ${dashRes.status}`);
    const dash = (await dashRes.json()).data;
    if (dash.kpis.reservationsTotal !== 1 || dash.kpis.expectedCovers !== 2) {
      throw new Error(`Unexpected dashboard KPIs: ${JSON.stringify(dash.kpis)}`);
    }

    // 4. Filtered reservations + Floor Plan occupancy + Reassign in workerd
    const listRes = await api(
      `/api/v1/restaurants/${restId}/reservations?date=${targetDate}&search=Awa`,
      { cookie: cookieA },
    );
    if (listRes.status !== 200) throw new Error(`filtered list failed: ${listRes.status}`);
    const listJson = (await listRes.json()).data;
    if (listJson.reservations.length !== 1) throw new Error("Expected 1 filtered reservation");

    const floorRes = await api(
      `/api/v1/restaurants/${restId}/tables?includeOccupancy=true&date=${targetDate}&time=20:00`,
      { cookie: cookieA },
    );
    if (floorRes.status !== 200) throw new Error(`floor occupancy failed: ${floorRes.status}`);
    const floor = (await floorRes.json()).data;
    if (floor.occupancy.tableStatuses[t1]?.status !== "occupied") {
      throw new Error("Expected T01 occupied in workerd");
    }

    const reassignRes = await api(`/api/v1/restaurants/${restId}/reservations/${created.id}/reassign`, {
      method: "POST",
      cookie: cookieA,
      body: { expectedVersion: created.version, tableId: t2 },
    });
    if (reassignRes.status !== 200) throw new Error(`reassign failed: ${reassignRes.status}`);

    // 5. Cross-tenant isolation in workerd -> 404
    const idorDash = await api(`/api/v1/restaurants/${restId}/dashboard?date=${targetDate}`, {
      cookie: cookieB,
    });
    if (idorDash.status !== 404) {
      throw new Error(`Expected 404 cross-tenant dashboard, got ${idorDash.status}`);
    }

    console.log(
      "OK — WORKERD LOCAL L06 VALIDÉ (4 pages SSR, GET /dashboard, filtres /reservations, occupation 2D /tables, /reassign et isolation cross-tenant 404 dans Cloudflare Workers).",
    );
  } finally {
    const c = await migratorPool.connect().catch(() => null);
    if (c) {
      try {
        if (restId) {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.tenant_id', $1, true)", [restId]);
          await c.query(`DELETE FROM idempotency_keys WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM quota_ledger WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM recovery_requests WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM reservation_access_tokens WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM reservation_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM reservation_table_allocations WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM customers WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM occupancy_blocks WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM table_combination_members WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM table_combinations WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM schedule_exceptions WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM user_active_contexts WHERE active_restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM restaurants WHERE id = $1`, [restId]);
          await c.query("COMMIT");
        }
        for (const uid of userIds) {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.tenant_id', '', true)");
          await c.query("SELECT set_config('app.user_id', $1, true)", [uid]);
          await c.query(`DELETE FROM user_active_contexts WHERE user_id = $1`, [uid]);
          await c.query(`DELETE FROM security_events WHERE user_id = $1`, [uid]);
          await c.query(`DELETE FROM memberships WHERE user_id = $1`, [uid]);
          await c.query("COMMIT");
        }
        if (orgId) {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.user_id', $1, true)", [userIds[0] ?? ""]);
          await c.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
          await c.query("COMMIT");
        }
        for (const uid of userIds) {
          await c.query("BEGIN");
          await c.query(`DELETE FROM auth_user WHERE id = $1`, [uid]);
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
      if (process.platform === "win32" && server.pid) {
        spawn("taskkill", ["/pid", String(server.pid), "/t", "/f"], { stdio: "ignore" });
      } else {
        server.kill("SIGTERM");
      }
    }
    if (logs.trim() && process.exitCode) {
      console.error("workerd logs:", logs.slice(-2000));
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
