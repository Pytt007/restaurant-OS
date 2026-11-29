import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 3110;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test_l10";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test_l10";

const VIEWPORTS = [
  { name: "360px", width: 360, height: 800 },
  { name: "390px", width: 390, height: 844 },
  { name: "768px", width: 768, height: 1024 },
  { name: "1440px", width: 1440, height: 900 },
];

function findBrowserExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
  ].filter(Boolean);
  for (const c of candidates) {
    if (existsSync(c)) return c;
  }
  return null;
}

function extractCookies(response) {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

function cookiesToPlaywright(cookieHeader) {
  return cookieHeader
    .split(";")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((part) => {
      const eq = part.indexOf("=");
      return {
        name: part.slice(0, eq),
        value: part.slice(eq + 1),
        domain: "127.0.0.1",
        path: "/",
      };
    });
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
  throw new Error(`Next.js server not ready on ${BASE_URL}`);
}

async function api(pathname, { method = "GET", cookie = "", headers: extra = {}, body } = {}) {
  const headers = { "cf-connecting-ip": "196.47.128.111", origin: BASE_URL, ...extra };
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
  const screenshotDir = process.env.L10_SCREENSHOT_DIR
    ? path.resolve(process.env.L10_SCREENSHOT_DIR)
    : "C:\\Users\\SUPREME COM\\.gemini\\antigravity\\brain\\84f92308-a67b-4596-8481-b2f58a829ad0\\l10-visual";
  mkdirSync(screenshotDir, { recursive: true });

  const executablePath = findBrowserExecutable();
  if (!executablePath) {
    throw new Error("Aucun navigateur Chromium/Edge détecté pour Playwright.");
  }

  const isWin = process.platform === "win32";
  const server = spawn(
    process.execPath,
    [
      path.resolve(process.cwd(), "apps/web/node_modules/next/dist/bin/next"),
      "start",
      "-H",
      "127.0.0.1",
      "-p",
      String(PORT),
    ],
    {
      cwd: path.resolve(process.cwd(), "apps/web"),
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        DATABASE_URL_APP: APP_URL,
        BETTER_AUTH_URL: BASE_URL,
        APP_URL: BASE_URL,
        APP_ENV: "test",
        EMAIL_PROVIDER_MODE: "local_email_simulator",
      },
    },
  );

  let logs = "";
  server.stdout.on("data", (c) => (logs += c.toString()));
  server.stderr.on("data", (c) => (logs += c.toString()));

  const migratorPool = new Pool({ connectionString: MIGRATOR_URL, max: 3 });
  const runId = randomUUID().slice(0, 8);
  const password = "L10VisualPassword#2026!";

  const createdUsers = [];
  let orgId = "";
  let restId = "";
  let browser;

  try {
    await waitForHealth();

    // 1. Crée un propriétaire + restaurant activé + réservations avec rappels variés (programmé, accepté, incertain)
    const ownerSignUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l10-vis-owner-${runId}@ros.test`, password, name: "Awa Propriétaire" },
    });
    if (ownerSignUp.status !== 200) {
      throw new Error(`Owner signup failed: ${ownerSignUp.status} ${await ownerSignUp.text()}`);
    }
    const ownerCookie = extractCookies(ownerSignUp);
    const ownerId = (await ownerSignUp.json()).user.id;
    createdUsers.push(ownerId);

    const orgRes = await api("/api/v1/organizations", {
      method: "POST",
      cookie: ownerCookie,
      body: { name: `Org Visuelle L10 ${runId}` },
    });
    orgId = (await orgRes.json()).data.id;

    const restRes = await api(`/api/v1/organizations/${orgId}/restaurants`, {
      method: "POST",
      cookie: ownerCookie,
      body: { name: "Maquis Ébène Plateau", slug: `ebene-l10-${runId}` },
    });
    restId = (await restRes.json()).data.id;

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
          body: { name: "Salle principale", isActive: true, sortOrder: 0 },
        })
      ).json()
    ).data.id;

    for (let i = 1; i <= 4; i += 1) {
      await api(`/api/v1/restaurants/${restId}/tables`, {
        method: "POST",
        cookie: ownerCookie,
        body: { zoneId: z1, label: `T0${i}`, minCapacity: 1, maxCapacity: 4, isActive: true },
      });
    }

    await api(`/api/v1/restaurants/${restId}/activate`, {
      method: "POST",
      cookie: ownerCookie,
      body: {},
    });

    // Crée 3 réservations -> 3 rappels T-24h + 3 confirmations outbox
    const r1 = await api(`/api/v1/restaurants/${restId}/reservations`, {
      method: "POST",
      cookie: ownerCookie,
      headers: { "idempotency-key": `l10-vis-1-${runId}` },
      body: {
        startsAt: futureSlotIso(3, 19),
        partySize: 2,
        name: "Kouassi Yao",
        email: "kouassi@ros.test",
      },
    });
    const r2 = await api(`/api/v1/restaurants/${restId}/reservations`, {
      method: "POST",
      cookie: ownerCookie,
      headers: { "idempotency-key": `l10-vis-2-${runId}` },
      body: {
        startsAt: futureSlotIso(4, 20),
        partySize: 4,
        name: "Mariam Koné",
        email: "mariam@ros.test",
      },
    });
    const r3 = await api(`/api/v1/restaurants/${restId}/reservations`, {
      method: "POST",
      cookie: ownerCookie,
      headers: { "idempotency-key": `l10-vis-3-${runId}` },
      body: {
        startsAt: futureSlotIso(5, 21),
        partySize: 2,
        name: "Jean-Luc Bamba",
        email: "jeanluc@ros.test",
      },
    });
    if (r1.status !== 201 || r2.status !== 201 || r3.status !== 201) {
      throw new Error(`Création réservations visuelles échouée: ${r1.status}/${r2.status}/${r3.status}`);
    }

    // Traite 2 confirmations en `delivered` + 1 en `uncertain_timeout` pour afficher les 3 KPIs de 15_notifications_rappels.html
    const notifRes = await api(`/api/v1/restaurants/${restId}/notifications`, {
      cookie: ownerCookie,
    });
    const notifData = (await notifRes.json()).data;
    const confirmItems = notifData.outbox.filter((o) => o.eventType === "reservation_confirmed");
    if (confirmItems[0]) {
      await api(`/api/v1/restaurants/${restId}/notifications/process`, {
        method: "POST",
        cookie: ownerCookie,
        body: { outboxId: confirmItems[0].id, simulateOutcome: "delivered" },
      });
    }
    if (confirmItems[1]) {
      await api(`/api/v1/restaurants/${restId}/notifications/process`, {
        method: "POST",
        cookie: ownerCookie,
        body: { outboxId: confirmItems[1].id, simulateOutcome: "uncertain_timeout" },
      });
    }

    browser = await chromium.launch({ headless: true, executablePath });

    const errors = [];
    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      await ctx.addCookies(cookiesToPlaywright(ownerCookie));
      const page = await ctx.newPage();
      page.on("pageerror", (e) => errors.push(`pageerror(${vp.name}): ${e.message}`));
      page.on("response", (r) => {
        if (r.status() >= 500) errors.push(`http500(${vp.name}): ${r.url()}`);
      });

      await page.goto(`${BASE_URL}/app/notifications`, { waitUntil: "networkidle" });
      await page.getByRole("heading", { name: "Notifications & rappels" }).waitFor({ timeout: 15000 });
      await page.getByText("Suivi des rappels", { exact: false }).first().waitFor({ timeout: 10000 });

      const metrics = await page.evaluate(() => {
        const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
        const primaryToken = getComputedStyle(document.documentElement)
          .getPropertyValue("--ros-brand-primary")
          .trim()
          .toLowerCase();
        return { overflow, primaryToken };
      });
      if (metrics.overflow > 1) {
        throw new Error(`Overflow horizontal détecté sur /app/notifications (${vp.name}) : ${metrics.overflow}px`);
      }
      if (metrics.primaryToken !== "#b45309") {
        throw new Error(`Token --ros-brand-primary inattendu : ${metrics.primaryToken}`);
      }

      await page.screenshot({
        path: path.join(screenshotDir, `l10-notifications-${vp.name}.png`),
        fullPage: true,
      });

      // Capture additionnelle desktop sur l'onglet Incidents + Paramètres canaux
      if (vp.width === 1440) {
        await page.getByRole("button", { name: "Paramètres des canaux" }).click();
        await page.getByRole("tab", { name: /Incidents/i }).click();
        await page.getByText("Incidents techniques & rapprochements", { exact: false }).waitFor({ timeout: 5000 });
        await page.screenshot({
          path: path.join(screenshotDir, "l10-notifications-incidents-channels-1440px.png"),
          fullPage: true,
        });
      }

      await ctx.close();
    }

    if (errors.length > 0) {
      throw new Error(`Erreurs détectées : ${errors.join(" | ")}`);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          port: PORT,
          screenshotsDir: screenshotDir,
          viewports: VIEWPORTS.map((v) => v.name),
          screensVerified: [
            "/app/notifications (360/390/768/1440px)",
            "/app/notifications (Incidents + Paramètres des canaux 1440px)",
          ],
          tokenBrandPrimary: "#b45309",
          zeroOverflow: true,
        },
        null,
        2,
      ),
    );
  } finally {
    if (browser) await browser.close().catch(() => undefined);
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
  console.error("Echec verification visuelle Playwright L10 :", err);
  process.exit(1);
});
