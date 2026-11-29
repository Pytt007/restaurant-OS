import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 8810;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test_l10";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test_l10";

function extractCookies(response) {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

async function waitForHealth(getLogs, timeoutMs = 45000) {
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
  throw new Error(`workerd L10 not ready on ${BASE_URL}\n${getLogs()}`);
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

function futureSlotIso(daysAhead, hourUtc) {
  const d = new Date();
  d.setUTCDate(d.getUTCDate() + daysAhead);
  d.setUTCHours(hourUtc, 0, 0, 0);
  return d.toISOString();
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
      "--var",
      "EMAIL_PROVIDER_MODE:local_email_simulator",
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
  const password = "L10WorkersPassword#2026!";

  const createdUsers = [];
  let orgId = "";
  let restId = "";

  try {
    await waitForHealth(() => logs);

    // 1. SSR /app/notifications -> 200 sous workerd
    const ssrNotif = await fetch(`${BASE_URL}/app/notifications`);
    if (ssrNotif.status !== 200) {
      throw new Error(`SSR /app/notifications failed: ${ssrNotif.status}\n${logs}`);
    }

    // 2. Crée Owner + Org + Restaurant activé
    const ownerUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l10-wk-owner-${runId}@ros.test`, password, name: "Owner Workerd L10" },
    });
    if (ownerUp.status !== 200) throw new Error(`Owner signup failed: ${ownerUp.status}`);
    const ownerCookie = extractCookies(ownerUp);
    const ownerId = (await ownerUp.json()).user.id;
    createdUsers.push(ownerId);

    orgId = (
      await (
        await api("/api/v1/organizations", {
          method: "POST",
          cookie: ownerCookie,
          body: { name: `Org Workerd L10 ${runId}` },
        })
      ).json()
    ).data.id;

    restId = (
      await (
        await api(`/api/v1/organizations/${orgId}/restaurants`, {
          method: "POST",
          cookie: ownerCookie,
          body: { name: "Resto Workerd L10", slug: `wk-l10-${runId}` },
        })
      ).json()
    ).data.id;

    await api(`/api/v1/restaurants/${restId}/schedules`, {
      method: "PUT",
      cookie: ownerCookie,
      body: {
        services: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
          weekday,
          serviceName: "Dîner",
          localStart: "18:00",
          localEnd: "23:30",
          durationMinutes: 90,
          slotStepMinutes: 15,
          isActive: true,
        })),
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

    // 3. Crée une réservation -> enqueue outbox + rappel unique T-24h sous workerd
    const resCreate = await api(`/api/v1/restaurants/${restId}/reservations`, {
      method: "POST",
      cookie: ownerCookie,
      headers: { "idempotency-key": `wk-l10-res-${runId}` },
      body: {
        startsAt: futureSlotIso(3, 19),
        partySize: 2,
        name: "Client Workerd L10",
        email: "client-wk-l10@ros.test",
      },
    });
    if (resCreate.status !== 201) {
      throw new Error(`Reservation create failed: ${resCreate.status} ${await resCreate.text()}`);
    }
    const reservationId = (await resCreate.json()).data.reservation.id;

    // 4. GET /notifications -> 200 avec rappel T-24h et outbox
    const notifGet = await api(`/api/v1/restaurants/${restId}/notifications`, {
      cookie: ownerCookie,
    });
    if (notifGet.status !== 200) throw new Error(`GET /notifications failed: ${notifGet.status}`);
    const notifData = (await notifGet.json()).data;
    if (notifData.reminders.length < 1 || notifData.outbox.length < 1) {
      throw new Error("Rappel unique ou outbox manquant après création de réservation sous workerd.");
    }

    // 5. Rejeu idempotent schedule reminder -> 200 idempotentReplay=true
    const schedReplay = await api(
      `/api/v1/restaurants/${restId}/notifications/reminders/${reservationId}/schedule`,
      { method: "POST", cookie: ownerCookie, body: { channel: "email" } },
    );
    if (schedReplay.status !== 200) {
      throw new Error(`Schedule replay failed: ${schedReplay.status}`);
    }
    const schedData = (await schedReplay.json()).data;
    if (!schedData.idempotentReplay) {
      throw new Error("Rejeu idempotent attendu sur schedule reminder.");
    }

    // 6. WhatsApp bloqué 422 (DEC-071)
    const waBlocked = await api(
      `/api/v1/restaurants/${restId}/notifications/reminders/${reservationId}/schedule`,
      { method: "POST", cookie: ownerCookie, body: { channel: "whatsapp" } },
    );
    if (waBlocked.status !== 422) {
      throw new Error(`Attendu 422 DEC-071 WhatsApp, reçu ${waBlocked.status}`);
    }

    // 7. POST /notifications/process -> traitement simulateur local sous workerd
    const procRes = await api(`/api/v1/restaurants/${restId}/notifications/process`, {
      method: "POST",
      cookie: ownerCookie,
      body: { mode: "all", simulateOutcome: "delivered" },
    });
    if (procRes.status !== 200) {
      throw new Error(`POST /notifications/process failed: ${procRes.status} ${await procRes.text()}`);
    }
    const procData = (await procRes.json()).data;
    if (procData.deliveredCount < 1) {
      throw new Error(`Attendu >= 1 notification livrée par simulateur, reçu ${procData.deliveredCount}`);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          runtime: "cloudflare-workers-workerd-local",
          port: PORT,
          verified: [
            "SSR /app/notifications (200)",
            "Reservation -> outbox + unique T-24h reminder",
            "GET /notifications (200)",
            "POST /reminders/{id}/schedule idempotent replay (200)",
            "DEC-071 WhatsApp blocked (422)",
            "POST /notifications/process local simulator (200, delivered >= 1)",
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
        await client.query(`DELETE FROM notification_attempts WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reminder_intents WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM notification_outbox WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM idempotency_keys WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reservation_access_tokens WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reservation_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reservation_table_allocations WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM quota_ledger WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM customers WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM subscription_events WHERE restaurant_id = $1`, [restId]);
        await client.query(
          `UPDATE subscriptions SET current_cycle_id = NULL, next_prepaid_cycle_id = NULL WHERE restaurant_id = $1`,
          [restId],
        );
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
  console.error("Echec verification workerd L10 :", err);
  process.exit(1);
});
