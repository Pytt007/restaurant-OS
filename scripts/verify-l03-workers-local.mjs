import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Pool } = require(
  path.resolve(process.cwd(), "packages/db/node_modules/pg"),
);

const PORT = 8791;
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

async function waitForHealth(timeoutMs = 30000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE_URL}/api/v1/health`);
      if (r.ok) return;
    } catch {
      // booting
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`workerd did not become ready on ${BASE_URL}`);
}

async function api(pathname, { method = "GET", cookie = "", body } = {}) {
  const headers = {
    "cf-connecting-ip": "196.47.128.77",
    origin: BASE_URL,
  };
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
  const wranglerArgs = [
    "exec",
    "wrangler",
    "dev",
    "--local",
    "--config",
    "dist/server/wrangler.json",
    "--port",
    String(PORT),
    "--ip",
    "127.0.0.1",
    "--var",
    `DATABASE_URL_APP:${APP_URL}`,
    "--var",
    `BETTER_AUTH_URL:${BASE_URL}`,
    "--var",
    `APP_URL:${BASE_URL}`,
    "--var",
    "APP_ENV:test",
  ];
  const server = spawn(isWin ? "pnpm.cmd" : "pnpm", wranglerArgs, {
    cwd: path.resolve(process.cwd(), "apps/web"),
    shell: isWin,
    stdio: ["ignore", "pipe", "pipe"],
  });

  let logs = "";
  server.stdout.on("data", (d) => (logs += d.toString()));
  server.stderr.on("data", (d) => (logs += d.toString()));

  const migratorPool = new Pool({ connectionString: MIGRATOR_URL, max: 3 });
  const runId = randomUUID().slice(0, 8);
  let userId = null;
  let orgId = null;
  let restId = null;

  try {
    await waitForHealth();

    // 1. SSR 200 des écrans L03 dans workerd
    for (const p of ["/app/horaires", "/app/salle"]) {
      const ssr = await fetch(`${BASE_URL}${p}`);
      if (ssr.status !== 200) throw new Error(`SSR ${p} failed: ${ssr.status}`);
    }

    // 2. Sign-up + Org + Restaurant
    const su = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l03.worker.${runId}@example.test`, password: "WorkerL03Password#2026!", name: "Owner Worker L03" },
    });
    if (!su.ok) throw new Error(`Sign-up failed: ${su.status}`);
    const cookie = extractCookies(su);
    userId = (await su.json()).user.id;

    const orgRes = await api("/api/v1/organizations", {
      method: "POST",
      cookie,
      body: { name: `Org Worker L03 ${runId}` },
    });
    if (!orgRes.ok) throw new Error(`Create org failed: ${orgRes.status}`);
    orgId = (await orgRes.json()).data.id;

    const slug = `worker-l03-${runId}`;
    const restRes = await api(`/api/v1/organizations/${orgId}/restaurants`, {
      method: "POST",
      cookie,
      body: { name: "Maquis Workerd", slug, timezone: "Africa/Abidjan" },
    });
    if (!restRes.ok) throw new Error(`Create restaurant failed: ${restRes.status}`);
    restId = (await restRes.json()).data.id;

    // 3. Zones, Tables 2D, Combinaison, Horaires minuit, Bloc d'occupation + 409 + Public availability
    const zRes = await api(`/api/v1/restaurants/${restId}/zones`, {
      method: "POST",
      cookie,
      body: { name: "Salle Lagune" },
    });
    if (zRes.status !== 201) throw new Error(`Create zone failed: ${zRes.status}`);
    const zoneId = (await zRes.json()).data.id;

    const t1 = await api(`/api/v1/restaurants/${restId}/tables`, {
      method: "POST",
      cookie,
      body: { zoneId, label: "T01", minCapacity: 1, maxCapacity: 2, posX: 10, posY: 20 },
    });
    const t2 = await api(`/api/v1/restaurants/${restId}/tables`, {
      method: "POST",
      cookie,
      body: { zoneId, label: "T02", minCapacity: 1, maxCapacity: 2, posX: 35, posY: 20 },
    });
    if (t1.status !== 201 || t2.status !== 201) throw new Error("Create tables failed");
    const t1Id = (await t1.json()).data.id;
    const t2Id = (await t2.json()).data.id;

    const comboRes = await api(`/api/v1/restaurants/${restId}/table-combinations`, {
      method: "POST",
      cookie,
      body: { name: "T01 + T02", tableIds: [t1Id, t2Id], minCapacity: 3, totalCapacity: 4 },
    });
    if (comboRes.status !== 201) throw new Error(`Create combo failed: ${comboRes.status}`);

    const targetDateObj = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    const targetDate = targetDateObj.toISOString().slice(0, 10);
    const targetWeekday = targetDateObj.getUTCDay();

    const schedRes = await api(`/api/v1/restaurants/${restId}/schedules`, {
      method: "PUT",
      cookie,
      body: {
        timezone: "Africa/Abidjan",
        services: [
          {
            weekday: targetWeekday,
            serviceName: "Nocturne",
            localStart: "21:00",
            localEnd: "01:00",
            durationMinutes: 90,
            slotStepMinutes: 15,
            isActive: true,
          },
        ],
        exceptions: [],
      },
    });
    if (schedRes.status !== 200) throw new Error(`PUT schedules failed: ${schedRes.status}`);

    const b1 = await api(`/api/v1/restaurants/${restId}/occupancy-blocks`, {
      method: "POST",
      cookie,
      body: {
        tableId: t2Id,
        startsAt: `${targetDate}T21:00:00.000Z`,
        endsAt: `${targetDate}T22:30:00.000Z`,
        reason: "Bloc test workerd",
      },
    });
    if (b1.status !== 201) throw new Error(`Create block failed: ${b1.status}`);

    const bOverlap = await api(`/api/v1/restaurants/${restId}/occupancy-blocks`, {
      method: "POST",
      cookie,
      body: {
        tableId: t2Id,
        startsAt: `${targetDate}T21:30:00.000Z`,
        endsAt: `${targetDate}T23:00:00.000Z`,
        reason: "Overlap test",
      },
    });
    if (bOverlap.status !== 409) throw new Error(`Expected 409 overlap, got ${bOverlap.status}`);

    // P0-1 : la lecture publique exige que l'établissement soit actif
    const actRes = await api(`/api/v1/restaurants/${restId}/activate`, {
      method: "POST",
      cookie,
      body: {},
    });
    if (actRes.status !== 200) throw new Error(`Activate failed: ${actRes.status}`);

    const pubAvail = await api(
      `/api/v1/public/restaurants/${slug}/availability?date=${targetDate}&partySize=4`,
    );
    if (pubAvail.status !== 200) throw new Error(`Public availability failed: ${pubAvail.status}`);
    const pubJson = await pubAvail.json();
    const s2100 = pubJson.data.slots.find((s) => s.startsAt === `${targetDate}T21:00:00.000Z`);
    const s2230 = pubJson.data.slots.find((s) => s.startsAt === `${targetDate}T22:30:00.000Z`);
    if (!s2100 || s2100.available !== false) throw new Error("Expected 21:00 unavailable for 4");
    if (!s2230 || s2230.available !== true) throw new Error("Expected 22:30 available for 4");

    console.log(
      "OK — L03 RÉELLEMENT EXÉCUTÉ DANS CLOUDFLARE WORKERS LOCAL (workerd) : Écrans /app/horaires & /app/salle, Services passage minuit, Zones/Tables 2D/Combinaisons, Blocs GiST 409 & Disponibilités publiques 100 % VALIDÉS.",
    );
  } catch (err) {
    console.error("L03 workerd failure:", err);
    console.error("workerd logs:", logs.slice(-2000));
    process.exitCode = 1;
  } finally {
    const c = await migratorPool.connect().catch(() => null);
    if (c) {
      try {
        await c.query("BEGIN");
        for (const t of [
          "occupancy_blocks",
          "table_combination_members",
          "table_combinations",
          "dining_tables",
          "zones",
          "schedule_exceptions",
          "service_schedules",
          "memberships",
          "user_active_contexts",
          "security_events",
          "restaurants",
          "organizations",
        ]) {
          await c.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
        }
        if (restId) {
          await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM user_active_contexts WHERE active_restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM restaurants WHERE id = $1`, [restId]);
        }
        if (orgId) await c.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
        if (userId) {
          await c.query(`DELETE FROM user_active_contexts WHERE user_id = $1`, [userId]);
          await c.query(`DELETE FROM security_events WHERE user_id = $1`, [userId]);
          await c.query(`DELETE FROM auth_user WHERE id = $1`, [userId]);
        }
        for (const t of [
          "occupancy_blocks",
          "table_combination_members",
          "table_combinations",
          "dining_tables",
          "zones",
          "schedule_exceptions",
          "service_schedules",
          "memberships",
          "user_active_contexts",
          "security_events",
          "restaurants",
          "organizations",
        ]) {
          await c.query(`ALTER TABLE ${t} FORCE ROW LEVEL SECURITY`);
        }
        await c.query("COMMIT");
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
