import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 3102;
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
  const headers = { "cf-connecting-ip": "196.47.128.47", origin: BASE_URL, ...extra };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  return fetch(`${BASE_URL}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function main() {
  const outDir = process.env.L07_SCREENSHOT_DIR
    ? path.resolve(process.env.L07_SCREENSHOT_DIR)
    : path.resolve(process.cwd(), ".playwright-l07");
  mkdirSync(outDir, { recursive: true });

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
      env: {
        ...process.env,
        DATABASE_URL_APP: APP_URL,
        BETTER_AUTH_URL: BASE_URL,
        APP_URL: BASE_URL,
        APP_ENV: "test",
      },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );

  let serverLogs = "";
  server.stdout.on("data", (c) => (serverLogs += c.toString()));
  server.stderr.on("data", (c) => (serverLogs += c.toString()));

  const migratorPool = new Pool({ connectionString: MIGRATOR_URL, max: 3 });
  const runId = randomUUID().slice(0, 8);
  const userIds = [];
  let orgId = null;
  let restId = null;
  let browser = null;

  try {
    await waitForHealth();

    // 1. Seed utilisateur, organisation et restaurant configuré en brouillon
    const email = `l07.ui.${runId}@example.test`;
    const password = "L07UiPassword#2026!";
    const signUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email, password, name: "Propriétaire L07 UI" },
    });
    if (!signUp.ok) throw new Error(`sign-up failed: ${signUp.status}`);
    const ownerCookie = extractCookies(signUp);
    const ownerId = (await signUp.json()).user.id;
    userIds.push(ownerId);

    const orgRes = await api("/api/v1/organizations", {
      method: "POST",
      cookie: ownerCookie,
      body: { name: `Org L07 UI ${runId}` },
    });
    orgId = (await orgRes.json()).data.id;

    const restRes = await api(`/api/v1/organizations/${orgId}/restaurants`, {
      method: "POST",
      cookie: ownerCookie,
      body: { name: "Le Plateau L07", slug: `le-plateau-l07-${runId}` },
    });
    restId = (await restRes.json()).data.id;

    await api("/api/v1/me/active-restaurant", {
      method: "POST",
      cookie: ownerCookie,
      body: { restaurantId: restId },
    });

    await api(`/api/v1/restaurants/${restId}/schedules`, {
      method: "PUT",
      cookie: ownerCookie,
      body: {
        services: [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
          weekday,
          serviceName: "Dîner",
          localStart: "18:00",
          localEnd: "23:00",
          durationMinutes: 90,
          slotStepMinutes: 15,
          isActive: true,
        })),
      },
    });
    const zRes = await api(`/api/v1/restaurants/${restId}/zones`, {
      method: "POST",
      cookie: ownerCookie,
      body: { name: "Salle Principale", isActive: true, sortOrder: 0 },
    });
    const zoneId = (await zRes.json()).data.id;
    await api(`/api/v1/restaurants/${restId}/tables`, {
      method: "POST",
      cookie: ownerCookie,
      body: { zoneId, label: "T01", minCapacity: 1, maxCapacity: 4, isActive: true },
    });

    browser = await chromium.launch({ executablePath, headless: true });
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await context.addCookies(cookiesToPlaywright(ownerCookie));

    const page = await context.newPage();
    const consoleErrors = [];
    const pageErrors = [];
    const failedResponses = [];
    page.on("response", (res) => {
      if (res.status() >= 400 && !res.url().endsWith("/favicon.ico")) {
        failedResponses.push({ status: res.status(), url: res.url() });
      }
    });
    page.on("console", (msg) => {
      if (msg.type() === "error") {
        const locUrl = msg.location?.()?.url ?? "";
        if (locUrl.endsWith("/favicon.ico")) return;
        consoleErrors.push({ text: msg.text(), url: locUrl });
      }
    });
    page.on("pageerror", (err) => pageErrors.push(String(err)));

    // 2. Capture état brouillon prêt à activer (1440px) + clic réel sur activation -> essai Pro 14 jours
    await page.goto(`${BASE_URL}/app/abonnement`, { waitUntil: "networkidle" });
    await page.getByRole("heading", { name: /Abonnement, cycles et formule/i }).waitFor({ timeout: 15000 });
    await page.getByText(/Prêt à activer/i).waitFor({ timeout: 10000 });

    const draftText = await page.locator("body").innerText();
    if (FORBIDDEN_PRICE_REGEX.test(draftText)) {
      throw new Error("Tarif FCFA hypothétique détecté sur /app/abonnement (violation DEC-076) !");
    }
    await page.screenshot({ path: path.join(outDir, "l07-abonnement-draft-1440px.png"), fullPage: true });

    // Clic CTA réel d'activation
    await page.getByRole("button", { name: /Activer et démarrer l'essai Pro 14 jours/i }).click();
    await page.getByText(/Essai gratuit Pro 14 jours actif/i).waitFor({ timeout: 15000 });
    await page.getByText(/trial_started_on_activation/i).waitFor({ timeout: 10000 });

    // 3. Vérification des 4 résolutions obligatoires (360, 390, 768, 1440 px) + tokens V0.4 + 0 overflow
    const report = [];
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(`${BASE_URL}/app/abonnement`, { waitUntil: "networkidle" });
      await page.getByRole("heading", { name: /Abonnement, cycles et formule/i }).waitFor({ timeout: 15000 });

      const metrics = await page.evaluate(() => {
        const rootStyle = getComputedStyle(document.documentElement);
        const overflowX = document.documentElement.scrollWidth - document.documentElement.clientWidth;
        return {
          overflowX,
          brandPrimary: rootStyle.getPropertyValue("--ros-brand-primary").trim(),
          bg: rootStyle.getPropertyValue("--ros-bg").trim(),
          surface: rootStyle.getPropertyValue("--ros-surface").trim(),
          bodyText: document.body.innerText,
        };
      });

      if (metrics.overflowX > 2) {
        throw new Error(`Débordement horizontal détecté sur /app/abonnement (${vp.name}) : +${metrics.overflowX}px`);
      }
      if (metrics.brandPrimary.toLowerCase() !== "#b45309") {
        throw new Error(`Token --ros-brand-primary altéré : ${metrics.brandPrimary}`);
      }
      if (
        metrics.bg.toLowerCase() !== "#f7f7f8" ||
        !["#fff", "#ffffff"].includes(metrics.surface.toLowerCase())
      ) {
        throw new Error(`Tokens --ros-bg/--ros-surface altérés : ${metrics.bg} / ${metrics.surface}`);
      }
      if (FORBIDDEN_PRICE_REGEX.test(metrics.bodyText)) {
        throw new Error(`Tarif FCFA hypothétique détecté (${vp.name}) !`);
      }

      const shotPath = path.join(outDir, `l07-abonnement-trial-${vp.name}.png`);
      await page.screenshot({ path: shotPath, fullPage: true });
      report.push({ viewport: vp.name, overflowX: metrics.overflowX, brandPrimary: metrics.brandPrimary });
    }

    // 4. Simulation mode restreint après expiration essai -> capture du bandeau restreint (1440px)
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restId]);
      await c.query(
        `UPDATE subscriptions
         SET trial_started_at = now() - interval '15 days',
             trial_ends_at = now() - interval '2 hours'
         WHERE restaurant_id = $1`,
        [restId],
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE_URL}/app/abonnement`, { waitUntil: "networkidle" });
    await page.getByText(/Abonnement en mode restreint/i).waitFor({ timeout: 15000 });
    await page.getByText(/trial_expired_restricted/i).waitFor({ timeout: 10000 });
    await page.screenshot({ path: path.join(outDir, "l07-abonnement-restricted-1440px.png"), fullPage: true });

    if (consoleErrors.length > 0 || pageErrors.length > 0 || failedResponses.length > 0) {
      throw new Error(
        `Erreurs JS console/page/réseau détectées : ${JSON.stringify({ consoleErrors, pageErrors, failedResponses })}`,
      );
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          screen: "/app/abonnement",
          statesVerified: ["draft", "trial_14d_activated", "restricted"],
          zeroHypotheticalPrices: true,
          viewports: report,
          screenshotsDir: outDir,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    console.error("ECHEC PLAYWRIGHT L07 :", err);
    if (serverLogs) console.error("--- Next.js logs ---\n", serverLogs.slice(-2000));
    process.exitCode = 1;
  } finally {
    if (browser) await browser.close().catch(() => undefined);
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
      // ignore cleanup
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
