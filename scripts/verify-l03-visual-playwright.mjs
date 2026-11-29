import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { Pool } = require(
  path.resolve(process.cwd(), "packages/db/node_modules/pg"),
);

const PORT = 3098;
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

const SCREENS = [
  { id: "horaires", path: "/app/horaires", heading: "Horaires & services" },
  { id: "salle", path: "/app/salle", heading: "Salle & tables" },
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

async function api(pathname, { method = "GET", cookie = "", body } = {}) {
  const headers = { "cf-connecting-ip": "196.47.128.43", origin: BASE_URL };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  return fetch(`${BASE_URL}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function main() {
  const executablePath = findBrowserExecutable();
  if (!executablePath) {
    console.error("NO_BROWSER_FOUND");
    process.exit(2);
  }

  const screenshotDir = process.env.ROS_VISUAL_OUT_DIR
    ? path.resolve(process.env.ROS_VISUAL_OUT_DIR)
    : null;
  if (screenshotDir) mkdirSync(screenshotDir, { recursive: true });

  const nextBin = path.resolve(process.cwd(), "apps/web/node_modules/next/dist/bin/next");
  const server = spawn(process.execPath, [nextBin, "start", "-H", "127.0.0.1", "-p", String(PORT)], {
    cwd: path.resolve(process.cwd(), "apps/web"),
    env: {
      ...process.env,
      NODE_ENV: "production",
      APP_ENV: "test",
      DATABASE_URL_APP: APP_URL,
      DATABASE_URL_MIGRATOR: MIGRATOR_URL,
      BETTER_AUTH_URL: BASE_URL,
      APP_URL: BASE_URL,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let serverLogs = "";
  server.stdout.on("data", (c) => (serverLogs += c.toString()));
  server.stderr.on("data", (c) => (serverLogs += c.toString()));

  const migratorPool = new Pool({ connectionString: MIGRATOR_URL, max: 3 });
  const runId = randomUUID().slice(0, 8);
  let userId = null;
  let orgId = null;
  let restId = null;
  let browser = null;

  try {
    await waitForHealth();

    // Seed synthetic Pro restaurant with schedules (including midnight service), 2 zones, 3 tables (2D), 1 combo, 1 block
    const su = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: {
        email: `owner.l03vis.${runId}@example.test`,
        password: "VisualL03Password#2026!",
        name: "Kouadio Salle",
      },
    });
    if (!su.ok) throw new Error(`sign-up failed: ${su.status}`);
    const cookie = extractCookies(su);
    userId = (await su.json()).user.id;

    const orgRes = await api("/api/v1/organizations", {
      method: "POST",
      cookie,
      body: { name: `Org L03 Vis ${runId}` },
    });
    orgId = (await orgRes.json()).data.id;

    const restRes = await api(`/api/v1/organizations/${orgId}/restaurants`, {
      method: "POST",
      cookie,
      body: { name: `La Terrasse ${runId}`, slug: `terrasse-vis-${runId}`, timezone: "Africa/Abidjan" },
    });
    restId = (await restRes.json()).data.id;

    const z1 = (
      await (
        await api(`/api/v1/restaurants/${restId}/zones`, {
          method: "POST",
          cookie,
          body: { name: "Salle Principale" },
        })
      ).json()
    ).data.id;

    await api(`/api/v1/restaurants/${restId}/zones`, {
      method: "POST",
      cookie,
      body: { name: "Terrasse", sortOrder: 2 },
    });

    const t1 = (
      await (
        await api(`/api/v1/restaurants/${restId}/tables`, {
          method: "POST",
          cookie,
          body: { zoneId: z1, label: "T01", minCapacity: 1, maxCapacity: 2, posX: 10, posY: 18 },
        })
      ).json()
    ).data.id;
    const t2 = (
      await (
        await api(`/api/v1/restaurants/${restId}/tables`, {
          method: "POST",
          cookie,
          body: { zoneId: z1, label: "T02", minCapacity: 2, maxCapacity: 4, posX: 38, posY: 18 },
        })
      ).json()
    ).data.id;

    await api(`/api/v1/restaurants/${restId}/table-combinations`, {
      method: "POST",
      cookie,
      body: { name: "T01 + T02", tableIds: [t1, t2], minCapacity: 4, totalCapacity: 6 },
    });

    const targetDateObj = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const targetDate = targetDateObj.toISOString().slice(0, 10);
    const targetWeekday = targetDateObj.getUTCDay();

    await api(`/api/v1/restaurants/${restId}/schedules`, {
      method: "PUT",
      cookie,
      body: {
        timezone: "Africa/Abidjan",
        services: [
          {
            weekday: targetWeekday,
            serviceName: "Dîner",
            localStart: "19:00",
            localEnd: "23:00",
            durationMinutes: 90,
            slotStepMinutes: 15,
            isActive: true,
          },
          {
            weekday: targetWeekday,
            serviceName: "Nocturne",
            localStart: "23:00",
            localEnd: "02:00",
            durationMinutes: 90,
            slotStepMinutes: 15,
            isActive: true,
          },
        ],
        exceptions: [],
      },
    });

    await api(`/api/v1/restaurants/${restId}/occupancy-blocks`, {
      method: "POST",
      cookie,
      body: {
        tableId: t1,
        startsAt: `${targetDate}T19:00:00.000Z`,
        endsAt: `${targetDate}T20:30:00.000Z`,
        reason: "Table réservée VIP",
      },
    });

    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu"],
    });

    const report = { browserExecutable: executablePath, viewportChecks: [], interactiveChecks: [], anomalies: [] };

    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      await context.addCookies(cookiesToPlaywright(cookie));
      const page = await context.newPage();
      const pageErrors = [];
      page.on("pageerror", (e) => pageErrors.push(e.message));

      for (const screen of SCREENS) {
        pageErrors.length = 0;
        await page.goto(`${BASE_URL}${screen.path}`, { waitUntil: "networkidle" });
        await page.getByRole("heading", { name: screen.heading, level: 1 }).waitFor({ state: "visible", timeout: 15000 });

        const metrics = await page.evaluate(() => {
          const vw = window.innerWidth;
          const docScrollW = document.documentElement.scrollWidth;
          const bodyScrollW = document.body.scrollWidth;
          function hasScrollParent(el) {
            let cur = el.parentElement;
            while (cur && cur !== document.body) {
              const st = getComputedStyle(cur);
              if (st.overflowX === "auto" || st.overflowX === "scroll") return true;
              cur = cur.parentElement;
            }
            return false;
          }
          const overflowing = [];
          for (const el of document.querySelectorAll("body *")) {
            const st = getComputedStyle(el);
            if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") continue;
            const r = el.getBoundingClientRect();
            if (r.width === 0 || r.height === 0) continue;
            if (hasScrollParent(el)) continue;
            if (r.right > vw + 1.5 || r.left < -1.5) {
              overflowing.push({ tag: el.tagName.toLowerCase(), right: Math.round(r.right), vw });
            }
          }
          const bodySt = getComputedStyle(document.body);
          const firstCard = document.querySelector(
            "main [data-ros-card], main div[class*='rounded-[15px]']",
          );
          const cardSt = firstCard ? getComputedStyle(firstCard) : null;
          const primaryBtn = [...document.querySelectorAll("button")].find((b) =>
            getComputedStyle(b).backgroundColor.includes("24, 24, 24"),
          );
          return {
            vw,
            docScrollW,
            bodyScrollW,
            overflowing: overflowing.slice(0, 8),
            bodyBg: bodySt.backgroundColor,
            bodyColor: bodySt.color,
            cardBg: cardSt?.backgroundColor ?? null,
            cardRadius: cardSt?.borderRadius ?? null,
            primaryBtnBg: primaryBtn ? getComputedStyle(primaryBtn).backgroundColor : null,
          };
        });

        if (screenshotDir) {
          await page.screenshot({
            path: path.join(screenshotDir, `l03-${screen.id}-${vp.name}.png`),
            fullPage: true,
          });
        }

        const check = {
          screen: screen.id,
          viewport: vp.name,
          docOverflow: metrics.docScrollW > metrics.vw || metrics.bodyScrollW > metrics.vw,
          elementOverflowCount: metrics.overflowing.length,
          bodyBgOk: metrics.bodyBg === "rgb(247, 247, 248)",
          bodyColorOk: metrics.bodyColor === "rgb(17, 17, 17)",
          cardRadiusOk: metrics.cardRadius === "15px",
          cardBgOk: metrics.cardBg === "rgb(255, 255, 255)",
          primaryBtnOk: metrics.primaryBtnBg === "rgb(24, 24, 24)",
          pageErrors: [...pageErrors],
        };
        report.viewportChecks.push(check);

        if (check.docOverflow || check.elementOverflowCount > 0) {
          report.anomalies.push(`OVERFLOW ${screen.id} ${vp.name}: ${JSON.stringify(metrics.overflowing)}`);
        }
        if (!check.bodyBgOk || !check.bodyColorOk || !check.cardRadiusOk || !check.cardBgOk || !check.primaryBtnOk) {
          report.anomalies.push(`TOKENS ${screen.id} ${vp.name}: ${JSON.stringify(metrics)}`);
        }
        if (check.pageErrors.length > 0) {
          report.anomalies.push(`PAGE_ERROR ${screen.id} ${vp.name}: ${check.pageErrors.join("; ")}`);
        }
      }
      await context.close();
    }

    // Interactive checks: simulate availability on /app/horaires + trigger overlap 409 banner on /app/salle
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addCookies(cookiesToPlaywright(cookie));
    const page = await ctx.newPage();

    await page.goto(`${BASE_URL}/app/horaires`, { waitUntil: "networkidle" });
    await page.getByLabel(/Date à vérifier/i).fill(targetDate);
    await page.getByLabel(/Couverts/i).fill("4");
    await page.getByRole("button", { name: /Calculer les créneaux/i }).click();
    await page.getByText(/Libre \(/i).first().waitFor({ state: "visible", timeout: 10000 });
    report.interactiveChecks.push({
      screen: "horaires",
      test: "Availability simulation renders slots in 390px mobile view",
      passed: true,
    });

    await page.goto(`${BASE_URL}/app/salle`, { waitUntil: "networkidle" });
    await page.getByLabel(/Date \(UTC\)/i).fill(targetDate);
    await page.getByRole("button", { name: /Poser le bloc/i }).click();
    const alert = page.locator("main [role='alert']").first();
    await alert.waitFor({ state: "visible", timeout: 10000 });
    const alertText = (await alert.textContent())?.trim() ?? "";
    report.interactiveChecks.push({
      screen: "salle",
      test: "Overlapping occupancy block 409 danger alert rendered",
      passed: /chevauchant/i.test(alertText),
      message: alertText,
    });

    await ctx.close();

    console.log(JSON.stringify(report, null, 2));
    if (report.anomalies.length > 0 || report.interactiveChecks.some((c) => !c.passed)) {
      process.exit(1);
    }
    console.log(
      "OK — TESTS VISUELS PLAYWRIGHT L03 PASSÉS (/app/horaires & /app/salle × 360/390/768/1440 px : 0 overflow, tokens V0.4 conformes, simulation & erreur 409 validées).",
    );
  } finally {
    if (browser) await browser.close().catch(() => undefined);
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
      if (process.platform === "win32" && server.pid) {
        spawn("taskkill", ["/pid", String(server.pid), "/t", "/f"], { stdio: "ignore" });
      } else {
        server.kill("SIGTERM");
      }
    }
    if (serverLogs.trim() && process.exitCode) {
      console.error("Server logs:", serverLogs.slice(-1500));
    }
  }
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
