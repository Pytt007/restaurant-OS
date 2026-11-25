import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 3112;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test_l12";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test_l12";

const DEFAULT_SCREENSHOT_DIR =
  "C:\\Users\\SUPREME COM\\.gemini\\antigravity\\brain\\84f92308-a67b-4596-8481-b2f58a829ad0\\l12-visual";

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
  const screenshotDir = process.env.L12_SCREENSHOT_DIR
    ? path.resolve(process.env.L12_SCREENSHOT_DIR)
    : DEFAULT_SCREENSHOT_DIR;
  mkdirSync(screenshotDir, { recursive: true });

  const executablePath = findBrowserExecutable();
  if (!executablePath) {
    throw new Error("Aucun navigateur Chromium/Edge détecté pour Playwright.");
  }

  const isWin = process.platform === "win32";
  const nextBin = path.resolve(process.cwd(), "apps/web/node_modules/next/dist/bin/next");
  const server = spawn(
    process.execPath,
    [nextBin, "start", "-H", "127.0.0.1", "-p", String(PORT)],
    {
      cwd: path.resolve(process.cwd(), "apps/web"),
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        DATABASE_URL_APP: APP_URL,
        BETTER_AUTH_URL: BASE_URL,
        APP_URL: BASE_URL,
        APP_ENV: "test",
      },
    },
  );

  let logs = "";
  server.stdout.on("data", (c) => (logs += c.toString()));
  server.stderr.on("data", (c) => (logs += c.toString()));

  const migratorPool = new Pool({ connectionString: MIGRATOR_URL, max: 3 });
  const runId = randomUUID().slice(0, 8);
  const password = "L12VisualPassword#2026!";

  const createdUsers = [];
  let orgId = "";
  let restId = "";
  let browser;

  try {
    await waitForHealth();

    // 1. Crée un propriétaire Premium + Super Admin SaaS actif sur restaurant_os_test_l12
    const ownerSignUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l12-vis-owner-${runId}@ros.test`, password, name: "Awa Propriétaire Premium" },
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
      body: { name: `Org Visuelle L12 ${runId}` },
    });
    orgId = (await orgRes.json()).data.id;

    const restRes = await api(`/api/v1/organizations/${orgId}/restaurants`, {
      method: "POST",
      cookie: ownerCookie,
      body: { name: "Table Lagune Premium", slug: `lagune-l12-${runId}` },
    });
    restId = (await restRes.json()).data.id;

    // Passe le restaurant en Premium + active saas_admin sur le compte pour tester aussi l'onglet Super Admin lecture seule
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
        [ownerId],
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }

    // Sélectionne le restaurant actif
    await api("/api/v1/me/active-restaurant", {
      method: "POST",
      cookie: ownerCookie,
      body: { restaurantId: restId },
    });

    // Crée 2 clients CRM + 1 rapport Premium pour peupler les écrans
    await api(`/api/v1/restaurants/${restId}/customers`, {
      method: "POST",
      cookie: ownerCookie,
      body: {
        name: "Koffi Kouadio",
        phoneE164: "+2250700112233",
        email: "koffi.l12@exemple.ci",
        notesRedacted: "Préfère la salle intérieure",
      },
    });
    await api(`/api/v1/restaurants/${restId}/customers`, {
      method: "POST",
      cookie: ownerCookie,
      body: {
        name: "Mariam Traoré",
        phoneE164: "+2250700445566",
        notesRedacted: "Table calme",
      },
    });
    await api(`/api/v1/restaurants/${restId}/reports`, {
      method: "POST",
      cookie: ownerCookie,
      body: {
        title: "Activité du week-end",
        config: { periodDays: 7, stateFilter: "all", groupBy: "day" },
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
      if (metrics.primaryToken !== "#6647f0") {
        throw new Error(`Token V0.4 --ros-brand-primary inattendu : ${metrics.primaryToken}`);
      }
      if (FORBIDDEN_PRICE_REGEX.test(metrics.bodyText)) {
        throw new Error(`Tarif FCFA hypothétique interdit détecté (DEC-076) sur ${label}`);
      }
    };

    const screens = [
      { path: "/app/clients", slug: "l12-clients", waitText: "Répertoire clients" },
      { path: "/app/rapports", slug: "l12-rapports", waitText: "Configurations sauvegardées" },
      { path: "/app/audit", slug: "l12-audit", waitText: "Journal des actions importantes" },
    ];

    const errors = [];
    for (const screen of screens) {
      for (const vp of VIEWPORTS) {
        const ctx = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
        await ctx.addCookies(cookiesToPlaywright(ownerCookie));
        const page = await ctx.newPage();
        page.on("pageerror", (e) => errors.push(`pageerror(${screen.path} ${vp.name}): ${e.message}`));
        page.on("response", (r) => {
          if (r.status() >= 500) errors.push(`http500(${screen.path} ${vp.name}): ${r.url()}`);
        });

        await page.goto(`${BASE_URL}${screen.path}`, { waitUntil: "networkidle" });
        await page.getByText(screen.waitText, { exact: false }).waitFor({ timeout: 15000 });
        await assertPageHealth(page, screen.path, vp);
        await page.screenshot({
          path: path.join(screenshotDir, `${screen.slug}-${vp.name}.png`),
          fullPage: true,
        });
        await ctx.close();
      }
    }

    if (errors.length > 0) {
      throw new Error(`Erreurs Playwright détectées : ${errors.join(" | ")}`);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          port: PORT,
          screenshotsDir: screenshotDir,
          viewports: VIEWPORTS.map((v) => v.name),
          screensVerified: screens.map((s) => s.path),
          tokenBrandPrimary: "#6647f0",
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
  console.error("Echec verification visuelle Playwright L12 :", err);
  process.exit(1);
});
