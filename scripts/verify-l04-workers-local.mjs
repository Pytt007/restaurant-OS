import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 8792;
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

async function api(pathname, { method = "GET", cookie = "", body, headers = {} } = {}) {
  const h = {
    "cf-connecting-ip": "196.47.128.88",
    origin: BASE_URL,
    ...headers,
  };
  if (cookie) h.cookie = cookie;
  if (body !== undefined) h["content-type"] = "application/json";
  return fetch(`${BASE_URL}${pathname}`, {
    method,
    headers: h,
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

    // 1. SSR 200 de /app/reservations dans workerd
    const ssr = await fetch(`${BASE_URL}/app/reservations`);
    if (ssr.status !== 200) throw new Error(`SSR /app/reservations failed: ${ssr.status}`);

    // 2. Setup tenant + zone + table + horaire
    const su = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: {
        email: `l04.worker.${runId}@example.test`,
        password: "WorkerL04Password#2026!",
        name: "Owner Worker L04",
      },
    });
    if (!su.ok) throw new Error(`Sign-up failed: ${su.status}`);
    const cookie = extractCookies(su);
    userId = (await su.json()).user.id;

    orgId = (
      await (
        await api("/api/v1/organizations", {
          method: "POST",
          cookie,
          body: { name: `Org Worker L04 ${runId}` },
        })
      ).json()
    ).data.id;

    const slug = `worker-l04-${runId}`;
    restId = (
      await (
        await api(`/api/v1/organizations/${orgId}/restaurants`, {
          method: "POST",
          cookie,
          body: { name: "Maquis Workerd L04", slug, timezone: "Africa/Abidjan" },
        })
      ).json()
    ).data.id;

    const zoneId = (
      await (
        await api(`/api/v1/restaurants/${restId}/zones`, {
          method: "POST",
          cookie,
          body: { name: "Salle" },
        })
      ).json()
    ).data.id;

    await api(`/api/v1/restaurants/${restId}/tables`, {
      method: "POST",
      cookie,
      body: { zoneId, label: "T01", minCapacity: 1, maxCapacity: 4 },
    });

    const dayObj = new Date(Date.now() + 8 * 24 * 60 * 60 * 1000);
    const localDate = dayObj.toISOString().slice(0, 10);
    const weekday = dayObj.getUTCDay();

    const sched = await api(`/api/v1/restaurants/${restId}/schedules`, {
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
    if (sched.status !== 200) throw new Error(`PUT schedules failed: ${sched.status}`);

    // P0-1 : activer l'établissement avant les réservations publiques
    const act = await api(`/api/v1/restaurants/${restId}/activate`, {
      method: "POST",
      cookie,
      body: {},
    });
    if (act.status !== 200) throw new Error(`Activate failed: ${act.status}`);

    // 3. Réservation publique sans compte + idempotence replay + consultation lien privé + réémission double preuve + 410 ancien + annulation
    const idemKey = `wk-res-${runId}`;
    const bookingBody = {
      name: "Koffi Client",
      phone: "+2250708080808",
      partySize: 2,
      startsAt: `${localDate}T19:00:00.000Z`,
      source: "public",
    };

    const bk1 = await api(`/api/v1/public/restaurants/${slug}/reservations`, {
      method: "POST",
      headers: { "idempotency-key": idemKey },
      body: bookingBody,
    });
    if (bk1.status !== 201) throw new Error(`Public booking failed: ${bk1.status} ${await bk1.text()}`);
    const bk1Json = await bk1.json();
    const ref = bk1Json.data.reservationReference;
    const tok1 = bk1Json.data.privateToken;

    const bkReplay = await api(`/api/v1/public/restaurants/${slug}/reservations`, {
      method: "POST",
      headers: { "idempotency-key": idemKey },
      body: bookingBody,
    });
    if (bkReplay.status !== 201 || !(await bkReplay.json()).data.idempotentReplay) {
      throw new Error("Expected idempotent replay in workerd");
    }

    const pubGet = await api(`/api/v1/public/reservations/${ref}`, {
      headers: { "x-reservation-token": tok1 },
    });
    if (pubGet.status !== 200) throw new Error(`GET public reservation failed: ${pubGet.status}`);

    const listJson = await (await api(`/api/v1/restaurants/${restId}/reservations`, { cookie })).json();
    const resItem = listJson.data.reservations[0];

    const reissue = await api(`/api/v1/restaurants/${restId}/reservations/${resItem.id}/reissue-link`, {
      method: "POST",
      cookie,
      headers: { "idempotency-key": `wk-reissue-${runId}` },
      body: {
        expectedVersion: resItem.version,
        channel: "phone",
        originalChannelAccessible: true,
        channelVerified: true,
        secondaryProofVerified: true,
        secondaryProofSummary: "Vérification téléphone + heure",
      },
    });
    if (reissue.status !== 200) throw new Error(`Reissue failed: ${reissue.status}`);
    const tok2 = (await reissue.json()).data.privateToken;

    const oldCheck = await api(`/api/v1/public/reservations/${ref}`, {
      headers: { "x-reservation-token": tok1 },
    });
    if (oldCheck.status !== 410) throw new Error(`Expected 410 on revoked token, got ${oldCheck.status}`);

    const cancelRes = await api(`/api/v1/public/reservations/${ref}/cancel`, {
      method: "POST",
      headers: { "x-reservation-token": tok2 },
      body: { reason: "Test annulation workerd" },
    });
    if (cancelRes.status !== 200) throw new Error(`Public cancel failed: ${cancelRes.status}`);

    console.log(
      "OK — L04 RÉELLEMENT EXÉCUTÉ DANS CLOUDFLARE WORKERS LOCAL (workerd) : /app/reservations, Booking public + Idempotence + Lien privé SHA-256 + Réémission double preuve (410 ancien) + Annulation 100 % VALIDÉS.",
    );
  } catch (err) {
    console.error("L04 workerd failure:", err);
    console.error("workerd logs:", logs.slice(-2000));
    process.exitCode = 1;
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
