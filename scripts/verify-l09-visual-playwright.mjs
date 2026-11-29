import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 3104;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

const VIEWPORTS = [
  { name: "360px", width: 360, height: 800 },
  { name: "390px", width: 390, height: 844 },
  { name: "768px", width: 768, height: 1024 },
  { name: "1440px", width: 1440, height: 900 },
];

const FORBIDDEN_PRICE_REGEX = /(15[\s\u00a0]?000|39[\s\u00a0]?000|79[\s\u00a0]?000)\s*(FCFA|XOF|F\s*CFA)/i;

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
  const headers = { "cf-connecting-ip": "196.47.128.61", origin: BASE_URL, ...extra };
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
  const screenshotDir = process.env.L09_SCREENSHOT_DIR
    ? path.resolve(process.env.L09_SCREENSHOT_DIR)
    : path.resolve(process.cwd(), "tmp/l09-visual");
  mkdirSync(screenshotDir, { recursive: true });

  const executablePath = findBrowserExecutable();
  if (!executablePath) {
    throw new Error("Aucun navigateur Chromium/Edge détecté pour Playwright.");
  }

  const isWin = process.platform === "win32";
  const server = spawn(
    isWin ? "pnpm.cmd" : "pnpm",
    ["--filter", "@ros/web", "exec", "next", "start", "-H", "127.0.0.1", "-p", String(PORT)],
    {
      cwd: process.cwd(),
      shell: isWin,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        DATABASE_URL_APP: APP_URL,
        BETTER_AUTH_URL: BASE_URL,
        APP_URL: BASE_URL,
        APP_ENV: "test",
        PAYMENT_PROVIDER_MODE: "jeko_simulator",
      },
    },
  );

  let logs = "";
  server.stdout.on("data", (c) => (logs += c.toString()));
  server.stderr.on("data", (c) => (logs += c.toString()));

  const migratorPool = new Pool({ connectionString: MIGRATOR_URL, max: 3 });
  const runId = randomUUID().slice(0, 8);
  const password = "L09VisualPassword#2026!";

  const createdUsers = [];
  let orgId = "";
  let restId = "";
  let browser;

  try {
    await waitForHealth();

    // 1. Crée un propriétaire + Super Admin SaaS sur restaurant_os_test (AUCUN prix FCFA inventé — DEC-076)
    const ownerSignUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l09-vis-owner-${runId}@ros.test`, password, name: "Kouamé Propriétaire" },
    });
    if (ownerSignUp.status !== 200) {
      throw new Error(`Owner signup failed: ${ownerSignUp.status} ${await ownerSignUp.text()}`);
    }
    const ownerCookie = extractCookies(ownerSignUp);
    const ownerId = (await ownerSignUp.json()).user.id;
    createdUsers.push(ownerId);

    const adminSignUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l09-vis-admin-${runId}@ros.test`, password, name: "Aminata SuperAdmin" },
    });
    if (adminSignUp.status !== 200) {
      throw new Error(`Admin signup failed: ${adminSignUp.status}`);
    }
    const adminCookie = extractCookies(adminSignUp);
    const adminId = (await adminSignUp.json()).user.id;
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

    const orgRes = await api("/api/v1/organizations", {
      method: "POST",
      cookie: ownerCookie,
      body: { name: `Org Visuelle L09 ${runId}` },
    });
    orgId = (await orgRes.json()).data.id;

    const restRes = await api(`/api/v1/organizations/${orgId}/restaurants`, {
      method: "POST",
      cookie: ownerCookie,
      body: { name: "Maquis Ébène Plateau", slug: `ebene-l09-${runId}` },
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
    const z1 = (
      await (
        await api(`/api/v1/restaurants/${restId}/zones`, {
          method: "POST",
          cookie: ownerCookie,
          body: { name: "Salle principale", isActive: true, sortOrder: 0 },
        })
      ).json()
    ).data.id;
    await api(`/api/v1/restaurants/${restId}/zones`, {
      method: "POST",
      cookie: ownerCookie,
      body: { name: "Terrasse", isActive: true, sortOrder: 1 },
    });
    await api(`/api/v1/restaurants/${restId}/tables`, {
      method: "POST",
      cookie: ownerCookie,
      body: { zoneId: z1, label: "T01", minCapacity: 1, maxCapacity: 4, isActive: true },
    });
    await api(`/api/v1/restaurants/${restId}/activate`, {
      method: "POST",
      cookie: ownerCookie,
      body: {},
    });

    // Ouvre un dossier financier + proposition admin afin d'afficher le parcours complet sur les 2 écrans
    const openRes = await api("/api/v1/admin/financial-resolutions", {
      method: "POST",
      cookie: adminCookie,
      body: {
        restaurantId: restId,
        caseType: "prepaid_plan_change_conflict",
        justification: "Vérification visuelle L09 : arbitrage traçable sans activation manuelle frauduleuse.",
        relatedCycles: ["2026-12-01"],
      },
    });
    const resolutionId = (await openRes.json()).data.resolution.id;

    await api(`/api/v1/admin/financial-resolutions/${resolutionId}/propose`, {
      method: "POST",
      cookie: adminCookie,
      body: {
        actionKind: "defer_change_after_prepaid",
        targetPlanCode: "premium",
        summary: "Maintien du cycle courant puis évolution vers Premium après accord propriétaire.",
        noRetroactiveBillingConfirmed: true,
        noAutoRefundOrProrataConfirmed: true,
      },
    });

    browser = await chromium.launch({ headless: true, executablePath });

    const assertPageHealth = async (page, label, vp) => {
      const metrics = await page.evaluate(() => {
        const overflow = document.documentElement.scrollWidth - document.documentElement.clientWidth;
        const primaryToken = getComputedStyle(document.documentElement)
          .getPropertyValue("--ros-brand-primary")
          .trim()
          .toLowerCase();
        const bodyText = document.body.innerText || "";
        return { overflow, primaryToken, bodyText };
      });
      if (metrics.overflow > 1) {
        throw new Error(`Overflow horizontal détecté sur ${label} (${vp.name}) : ${metrics.overflow}px`);
      }
      if (metrics.primaryToken !== "#b45309") {
        throw new Error(`Token --ros-brand-primary inattendu : ${metrics.primaryToken}`);
      }
      if (FORBIDDEN_PRICE_REGEX.test(metrics.bodyText)) {
        throw new Error(`Tarif FCFA hypothétique interdit détecté (DEC-076) sur ${label}`);
      }
    };

    // --- 2. Écran /app/abonnement (Propriétaire : Upgrade, Descente guidée, Accord dossier financier) ---
    const ownerErrors = [];
    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      await ctx.addCookies(cookiesToPlaywright(ownerCookie));
      const page = await ctx.newPage();
      page.on("pageerror", (e) => ownerErrors.push(`pageerror(${vp.name}): ${e.message}`));
      page.on("response", (r) => {
        if (r.status() >= 500) ownerErrors.push(`http500(${vp.name}): ${r.url()}`);
      });

      await page.goto(`${BASE_URL}/app/abonnement`, { waitUntil: "networkidle" });
      await page.getByText("Descente de formule programmée", { exact: false }).waitFor({ timeout: 15000 });
      await page.getByText("Dossiers de résolution financière SaaS", { exact: false }).waitFor({ timeout: 10000 });
      await assertPageHealth(page, "/app/abonnement", vp);
      await page.screenshot({
        path: path.join(screenshotDir, `l09-abonnement-plan-changes-${vp.name}.png`),
        fullPage: true,
      });
      await ctx.close();
    }

    // --- 3. Écran /app/admin/finance (Super Admin SaaS aux 4 résolutions) ---
    const adminErrors = [];
    for (const vp of VIEWPORTS) {
      const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      await ctx.addCookies(cookiesToPlaywright(adminCookie));
      const page = await ctx.newPage();
      page.on("pageerror", (e) => adminErrors.push(`pageerror(${vp.name}): ${e.message}`));
      page.on("response", (r) => {
        if (r.status() >= 500) adminErrors.push(`http500(${vp.name}): ${r.url()}`);
      });

      await page.goto(`${BASE_URL}/app/admin/finance`, { waitUntil: "networkidle" });
      await page.getByText("Super Administration Financière SaaS", { exact: false }).waitFor({ timeout: 15000 });
      await page.getByText("Ouvrir un dossier de résolution financière", { exact: false }).waitFor({ timeout: 10000 });
      await assertPageHealth(page, "/app/admin/finance", vp);
      await page.screenshot({
        path: path.join(screenshotDir, `l09-admin-finance-${vp.name}.png`),
        fullPage: true,
      });
      await ctx.close();
    }

    // --- 4. Garde-fou visuel : un propriétaire non-admin sur /app/admin/finance voit l'écran 403 ---
    {
      const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
      await ctx.addCookies(cookiesToPlaywright(ownerCookie));
      const page = await ctx.newPage();
      await page.goto(`${BASE_URL}/app/admin/finance`, { waitUntil: "networkidle" });
      await page.getByText("Accès strictement réservé", { exact: false }).waitFor({ timeout: 10000 });
      await page.screenshot({
        path: path.join(screenshotDir, "l09-admin-finance-forbidden-1440px.png"),
        fullPage: true,
      });
      await ctx.close();
    }

    if (ownerErrors.length > 0 || adminErrors.length > 0) {
      throw new Error(`Erreurs détectées : ${[...ownerErrors, ...adminErrors].join(" | ")}`);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          screenshotsDir: screenshotDir,
          viewports: VIEWPORTS.map((v) => v.name),
          screensVerified: [
            "/app/abonnement (L09 plan changes + financial resolutions)",
            "/app/admin/finance (Super Admin SaaS)",
            "/app/admin/finance (403 non-admin guard)",
          ],
          tokenBrandPrimary: "#b45309",
          zeroForbiddenFcfaPrices: true,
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
  console.error("Echec verification visuelle Playwright L09 :", err);
  process.exit(1);
});
