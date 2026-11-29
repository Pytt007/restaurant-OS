import { spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 3103;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";
const SIM_WEBHOOK_SECRET = "local-jeko-simulator-hmac-secret-dev-only";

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

async function api(pathname, { method = "GET", cookie = "", headers: extra = {}, body, rawBody } = {}) {
  const headers = { "cf-connecting-ip": "196.47.128.48", origin: BASE_URL, ...extra };
  if (cookie) headers.cookie = cookie;
  const serialized = rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined;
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
  const outDir = process.env.L08_SCREENSHOT_DIR
    ? path.resolve(process.env.L08_SCREENSHOT_DIR)
    : path.resolve(process.cwd(), ".playwright-l08");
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
        JEKO_SIMULATOR_WEBHOOK_SECRET: SIM_WEBHOOK_SECRET,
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
  let testPlanVersionId = null;
  let browser = null;

  try {
    await waitForHealth();

    const email = `l08.ui.${runId}@example.test`;
    const signUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email, password: "L08UiPassword#2026!", name: "Propriétaire L08 UI" },
    });
    if (!signUp.ok) throw new Error(`sign-up failed: ${signUp.status}`);
    const ownerCookie = extractCookies(signUp);
    userIds.push((await signUp.json()).user.id);

    orgId = (
      await (
        await api("/api/v1/organizations", {
          method: "POST",
          cookie: ownerCookie,
          body: { name: `Org L08 UI ${runId}` },
        })
      ).json()
    ).data.id;

    restId = (
      await (
        await api(`/api/v1/organizations/${orgId}/restaurants`, {
          method: "POST",
          cookie: ownerCookie,
          body: { name: "Le Cocody L08", slug: `le-cocody-l08-${runId}` },
        })
      ).json()
    ).data.id;

    await api("/api/v1/me/active-restaurant", {
      method: "POST",
      cookie: ownerCookie,
      body: { restaurantId: restId },
    });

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
    const zoneId = (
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
      body: { zoneId, label: "T01", minCapacity: 1, maxCapacity: 4, isActive: true },
    });
    await api(`/api/v1/restaurants/${restId}/activate`, {
      method: "POST",
      cookie: ownerCookie,
      body: {},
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

    // 1. État DEC-076 (tarifs non approuvés : zéro tarif hypothétique, commande bloquée)
    await page.goto(`${BASE_URL}/app/abonnement`, { waitUntil: "networkidle" });
    await page.getByText(/Tarification commerciale en attente de validation/i).waitFor({ timeout: 15000 });
    const dec076Body = await page.locator("body").innerText();
    if (FORBIDDEN_PRICE_REGEX.test(dec076Body)) {
      throw new Error("Tarif FCFA hypothétique détecté (violation DEC-076) !");
    }
    await page.screenshot({ path: path.join(outDir, "l08-billing-dec076-1440px.png"), fullPage: true });

    // 2. Seed temporaire d'une version synthétique approuvée (1000 XOF unité test) pour valider le parcours simulateur complet
    testPlanVersionId = randomUUID();
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query(
        `INSERT INTO plan_versions (id, plan_id, plan_code, version, entitlements, price_amount, currency, price_approved)
         SELECT $1, id, 'pro', $2,
           '{"code":"pro","maxReservationsPerCycle":null,"maxSeats":5,"maxActiveZones":null,"floorPlan2D":true,"publicWidget":true,"advancedReportsAndExport":true,"customRolesPremium":false,"savedAndSharedReports":false,"activityDashboardAndAuditLog":false,"ownerDataPortability":true}'::jsonb,
           1000, 'XOF', true
         FROM plans WHERE code = 'pro'`,
        [testPlanVersionId, 900 + Math.floor(Math.random() * 9000)],
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }

    await page.goto(`${BASE_URL}/app/abonnement`, { waitUntil: "networkidle" });
    await page.getByRole("checkbox").check();
    await page.getByRole("button", { name: /Créer une commande de renouvellement \(simulateur\)/i }).click();
    await page.getByText(/En attente serveur/i).first().waitFor({ timeout: 15000 });

    // Récupère la commande créée + teste le retour navigateur PAY-004 (?checkout=success&orderId=...)
    const ordersResp = await api(`/api/v1/restaurants/${restId}/orders`, { cookie: ownerCookie });
    const ordersJson = (await ordersResp.json()).data;
    const ord = ordersJson.orders[0];
    const att = ordersJson.attemptsByOrderId[ord.id][0];

    await page.goto(`${BASE_URL}/app/abonnement?checkout=success&orderId=${ord.id}`, { waitUntil: "networkidle" });
    await page.getByText(/Aucun droit commercial n'est accordé sur simple redirection/i).waitFor({ timeout: 15000 });
    await page.screenshot({ path: path.join(outDir, "l08-billing-pay004-pending-1440px.png"), fullPage: true });

    // Envoi du webhook signé HMAC-SHA256 -> paiement vérifié + document FNE pending
    const whBody = JSON.stringify({
      eventId: `evt-ui-ok-${runId}`,
      eventType: "payment.succeeded",
      providerRef: att.providerRef,
      orderReference: ord.orderReference,
      merchantId: att.merchantId,
      amountMinor: 1000,
      currency: "XOF",
      simulatorProviderStatus: "verified_paid",
      simulatorProviderAmountMinor: 1000,
    });
    const sig = createHmac("sha256", SIM_WEBHOOK_SECRET).update(whBody, "utf8").digest("hex");
    const whRes = await api("/api/v1/providers/jeko/webhook", {
      method: "POST",
      headers: { "x-jeko-signature": sig, "x-jeko-timestamp": String(Math.floor(Date.now() / 1000)) },
      rawBody: whBody,
    });
    if (!whRes.ok) throw new Error(`webhook failed: ${whRes.status}`);

    // 3. Vérification des 4 résolutions obligatoires (360, 390, 768, 1440 px) après paiement vérifié
    const report = [];
    for (const vp of VIEWPORTS) {
      await page.setViewportSize({ width: vp.width, height: vp.height });
      await page.goto(`${BASE_URL}/app/abonnement`, { waitUntil: "networkidle" });
      await page.getByText(/Payée \(vérifiée\)/i).first().waitFor({ timeout: 15000 });
      await page.getByText(/En attente conformité FNE/i).first().waitFor({ timeout: 10000 });

      const metrics = await page.evaluate(() => {
        const rootStyle = getComputedStyle(document.documentElement);
        return {
          overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
          brandPrimary: rootStyle.getPropertyValue("--ros-brand-primary").trim(),
          bg: rootStyle.getPropertyValue("--ros-bg").trim(),
          surface: rootStyle.getPropertyValue("--ros-surface").trim(),
          bodyText: document.body.innerText,
        };
      });

      if (metrics.overflowX > 2) {
        throw new Error(`Débordement horizontal détecté sur /app/abonnement L08 (${vp.name}) : +${metrics.overflowX}px`);
      }
      if (metrics.brandPrimary.toLowerCase() !== "#b45309") {
        throw new Error(`Token --ros-brand-primary altéré : ${metrics.brandPrimary}`);
      }
      if (FORBIDDEN_PRICE_REGEX.test(metrics.bodyText)) {
        throw new Error(`Tarif FCFA hypothétique détecté (${vp.name}) !`);
      }

      await page.screenshot({ path: path.join(outDir, `l08-billing-paid-${vp.name}.png`), fullPage: true });
      report.push({ viewport: vp.name, overflowX: metrics.overflowX, brandPrimary: metrics.brandPrimary });
    }

    if (consoleErrors.length > 0 || pageErrors.length > 0 || failedResponses.length > 0) {
      throw new Error(`Erreurs JS/réseau détectées : ${JSON.stringify({ consoleErrors, pageErrors, failedResponses })}`);
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          screen: "/app/abonnement (L08)",
          flowsVerified: ["dec076_no_approved_price", "pay004_redirect_pending", "signed_webhook_verified_paid_and_fne_pending"],
          zeroHypotheticalPrices: true,
          viewports: report,
          screenshotsDir: outDir,
        },
        null,
        2,
      ),
    );
  } catch (err) {
    console.error("ECHEC PLAYWRIGHT L08 :", err);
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
          await c.query(`DELETE FROM billing_documents WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM order_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM payment_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM payment_attempts WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM orders WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM subscription_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM subscription_cycles WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM subscriptions WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [restId]);
          await c.query(`DELETE FROM restaurants WHERE id = $1`, [restId]);
          await c.query("COMMIT");
        }
        if (testPlanVersionId) {
          await c.query("BEGIN");
          await c.query(`DELETE FROM plan_versions WHERE id = $1`, [testPlanVersionId]);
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
      // ignore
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
