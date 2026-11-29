import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { chromium } from "playwright-core";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 3101;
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
  { id: "vue-ensemble", path: "/app/vue-ensemble", heading: /Tableau de bord/i },
  { id: "calendrier", path: "/app/calendrier", heading: /Calendrier des réservations/i },
  { id: "reservations", path: "/app/reservations", heading: /^Réservations$/i },
  { id: "salle", path: "/app/salle", heading: /Salle & tables/i },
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
  const headers = { "cf-connecting-ip": "196.47.128.46", origin: BASE_URL, ...extra };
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
  const restIds = [];
  let browser = null;

  try {
    await waitForHealth();

    // 1. Seed owner + Pro restaurant (2 zones, 4 tables 2D, 2 réservations) + Starter restaurant (vue liste)
    const su = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: {
        email: `owner.l06vis.${runId}@example.test`,
        password: "VisualL06Password#2026!",
        name: "Koffi Exploitation",
      },
    });
    if (!su.ok) throw new Error(`sign-up failed: ${su.status}`);
    const cookie = extractCookies(su);
    userId = (await su.json()).user.id;

    const orgRes = await api("/api/v1/organizations", {
      method: "POST",
      cookie,
      body: { name: `Org L06 Vis ${runId}` },
    });
    orgId = (await orgRes.json()).data.id;

    const restRes = await api(`/api/v1/organizations/${orgId}/restaurants`, {
      method: "POST",
      cookie,
      body: {
        name: `Maison Abidjan ${runId}`,
        slug: `maison-abidjan-${runId}`,
        timezone: "Africa/Abidjan",
      },
    });
    const restId = (await restRes.json()).data.id;
    restIds.push(restId);

    const z1 = (
      await (
        await api(`/api/v1/restaurants/${restId}/zones`, {
          method: "POST",
          cookie,
          body: { name: "Salle principale" },
        })
      ).json()
    ).data.id;
    const z2 = (
      await (
        await api(`/api/v1/restaurants/${restId}/zones`, {
          method: "POST",
          cookie,
          body: { name: "Terrasse", sortOrder: 2 },
        })
      ).json()
    ).data.id;

    const t1 = (
      await (
        await api(`/api/v1/restaurants/${restId}/tables`, {
          method: "POST",
          cookie,
          body: { zoneId: z1, label: "T01", minCapacity: 1, maxCapacity: 2, posX: 10, posY: 16 },
        })
      ).json()
    ).data.id;
    const t2 = (
      await (
        await api(`/api/v1/restaurants/${restId}/tables`, {
          method: "POST",
          cookie,
          body: { zoneId: z1, label: "T02", minCapacity: 2, maxCapacity: 4, posX: 40, posY: 16 },
        })
      ).json()
    ).data.id;
    await api(`/api/v1/restaurants/${restId}/tables`, {
      method: "POST",
      cookie,
      body: { zoneId: z1, label: "T03", minCapacity: 2, maxCapacity: 6, posX: 10, posY: 54 },
    });
    await api(`/api/v1/restaurants/${restId}/tables`, {
      method: "POST",
      cookie,
      body: { zoneId: z2, label: "T04", minCapacity: 2, maxCapacity: 4, posX: 40, posY: 54 },
    });

    const todayDate = new Date().toISOString().slice(0, 10);
    const futureDateObj = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const targetDate = futureDateObj.toISOString().slice(0, 10);
    const targetWeekday = futureDateObj.getUTCDay();
    const todayWeekday = new Date().getUTCDay();

    const weekdays = Array.from(new Set([todayWeekday, targetWeekday]));
    await api(`/api/v1/restaurants/${restId}/schedules`, {
      method: "PUT",
      cookie,
      body: {
        timezone: "Africa/Abidjan",
        confirmationMode: "auto",
        pendingTtlMinutes: 60,
        selfCancelCutoffHours: 2,
        services: weekdays.map((w) => ({
          weekday: w,
          serviceName: "Dîner",
          localStart: "19:00",
          localEnd: "23:30",
          durationMinutes: 90,
          slotStepMinutes: 15,
          isActive: true,
        })),
        exceptions: [],
      },
    });

    // Seed 1 confirmed + 1 pending reservation on targetDate
    const r1 = await api(`/api/v1/restaurants/${restId}/reservations`, {
      method: "POST",
      cookie,
      headers: { "idempotency-key": `l06-vis-r1-${runId}` },
      body: {
        name: "Awa Koné",
        phone: "+2250701112233",
        partySize: 2,
        startsAt: `${targetDate}T19:00:00.000Z`,
        source: "staff",
        preferredTableId: t1,
      },
    });
    if (r1.status !== 201) throw new Error(`r1 seed failed: ${r1.status}`);

    // Switch to manual for pending
    await api(`/api/v1/restaurants/${restId}/schedules`, {
      method: "PUT",
      cookie,
      body: {
        timezone: "Africa/Abidjan",
        confirmationMode: "manual",
        pendingTtlMinutes: 60,
        selfCancelCutoffHours: 2,
        services: weekdays.map((w) => ({
          weekday: w,
          serviceName: "Dîner",
          localStart: "19:00",
          localEnd: "23:30",
          durationMinutes: 90,
          slotStepMinutes: 15,
          isActive: true,
        })),
        exceptions: [],
      },
    });

    const r2 = await api(`/api/v1/restaurants/${restId}/reservations`, {
      method: "POST",
      cookie,
      headers: { "idempotency-key": `l06-vis-r2-${runId}` },
      body: {
        name: "Fatou Bamba",
        phone: "+2250702223344",
        partySize: 4,
        startsAt: `${targetDate}T19:30:00.000Z`,
        source: "staff",
        preferredTableId: t2,
      },
    });
    if (r2.status !== 201) throw new Error(`r2 seed failed: ${r2.status}`);

    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu"],
    });

    const report = {
      browserExecutable: executablePath,
      viewportChecks: [],
      interactiveChecks: [],
      anomalies: [],
    };

    // 2. Viewport matrix across all 4 L06 screens x 4 viewports (16 checks)
    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      await context.addCookies(cookiesToPlaywright(cookie));
      const page = await context.newPage();
      const pageErrors = [];
      const consoleErrors = [];
      page.on("pageerror", (e) => pageErrors.push(e.message));
      page.on("console", (msg) => {
        if (msg.type() === "error" && !msg.text().includes("status of 404")) {
          consoleErrors.push(msg.text());
        }
      });

      for (const screen of SCREENS) {
        pageErrors.length = 0;
        consoleErrors.length = 0;
        await page.goto(`${BASE_URL}${screen.path}`, { waitUntil: "networkidle" });
        await page
          .getByRole("heading", { name: screen.heading, level: 1 })
          .waitFor({ state: "visible", timeout: 15000 });

        // Aligne la date opérationnelle sur targetDate pour voir les données réelles sur les 4 écrans
        if (screen.id === "vue-ensemble") {
          const filterToggle = page.getByRole("button", { name: /Filtrer/i });
          if (await filterToggle.isVisible()) {
            await filterToggle.click();
          }
          await page.locator("#dash-date").fill(targetDate);
          await page.getByText("Awa Koné").first().waitFor({ state: "visible", timeout: 10000 });
        } else if (screen.id === "calendrier") {
          await page.locator("#cal-date-input").fill(targetDate);
          await page.getByText("Awa Koné").first().waitFor({ state: "visible", timeout: 10000 });
        } else if (screen.id === "salle") {
          await page.locator("#floor-date").fill(targetDate);
          await page.waitForTimeout(300);
        }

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
          const firstCard = document.querySelector("main [data-ros-card]");
          const cardSt = firstCard ? getComputedStyle(firstCard) : null;
          const primaryControl = [...document.querySelectorAll("main button, main a")].find((b) => {
            const bg = getComputedStyle(b).backgroundColor;
            return bg.includes("24, 24, 24") || bg.includes("245, 158, 11");
          });
          return {
            vw,
            docScrollW,
            bodyScrollW,
            overflowing: overflowing.slice(0, 8),
            bodyBg: bodySt.backgroundColor,
            bodyColor: bodySt.color,
            cardBg: cardSt?.backgroundColor ?? null,
            cardRadius: cardSt?.borderRadius ?? null,
            primaryBg: primaryControl ? getComputedStyle(primaryControl).backgroundColor : null,
          };
        });

        if (screenshotDir) {
          await page.screenshot({
            path: path.join(screenshotDir, `l06-${screen.id}-${vp.name}.png`),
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
          cardBgOk:
            metrics.cardBg === "rgb(255, 255, 255)" ||
            metrics.cardBg === "rgb(250, 250, 251)" ||
            metrics.cardBg === "rgba(0, 0, 0, 0)",
          primaryOk:
            metrics.primaryBg === "rgb(24, 24, 24)" || metrics.primaryBg === "rgb(245, 158, 11)",
          pageErrors: [...pageErrors],
          consoleErrors: [...consoleErrors],
        };
        report.viewportChecks.push(check);

        if (check.docOverflow || check.elementOverflowCount > 0) {
          report.anomalies.push(`OVERFLOW ${screen.id} ${vp.name}: ${JSON.stringify(metrics.overflowing)}`);
        }
        if (!check.bodyBgOk || !check.bodyColorOk || !check.cardRadiusOk || !check.cardBgOk || !check.primaryOk) {
          report.anomalies.push(`TOKENS ${screen.id} ${vp.name}: ${JSON.stringify(metrics)}`);
        }
        if (check.pageErrors.length > 0 || check.consoleErrors.length > 0) {
          report.anomalies.push(
            `JS_ERROR ${screen.id} ${vp.name}: ${check.pageErrors.join("; ")} ${check.consoleErrors.join("; ")}`,
          );
        }
      }
      await context.close();
    }

    // 3. Interactive checks: Empty state, Week view + Detail/History, Reassign, Plan 2D interactive placement, Starter list-only
    const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    await ctx.addCookies(cookiesToPlaywright(cookie));
    const page = await ctx.newPage();

    // 3a. Empty state on /app/vue-ensemble for a day with 0 reservations
    await page.goto(`${BASE_URL}/app/vue-ensemble`, { waitUntil: "networkidle" });
    await page.locator("#dash-date").fill(todayDate);
    await page.getByText(/Aucune arrivée/i).first().waitFor({ state: "visible", timeout: 10000 });
    report.interactiveChecks.push({
      test: "Dashboard empty state rendered cleanly when 0 reservations exist",
      passed: true,
    });

    // 3b. Calendar Week view switch + open Detail panel & event history
    await page.goto(`${BASE_URL}/app/calendrier`, { waitUntil: "networkidle" });
    await page.locator("#cal-date-input").fill(targetDate);
    await page.getByRole("tab", { name: "Semaine" }).click();
    await page.getByText(/Semaine du/i).waitFor({ state: "visible", timeout: 10000 });
    await page.getByText(/Awa Koné/i).first().click();
    await page.getByText(/Historique des événements/i).waitFor({ state: "visible", timeout: 10000 });
    if (screenshotDir) {
      await page.screenshot({
        path: path.join(screenshotDir, "l06-calendrier-semaine-detail-1440px.png"),
        fullPage: true,
      });
    }
    report.interactiveChecks.push({
      test: "Calendar Week view + Reservation detail & event history",
      passed: true,
    });

    // 3c. /app/reservations search filter + detail + server reassign T01 -> T03
    await page.goto(`${BASE_URL}/app/reservations`, { waitUntil: "networkidle" });
    await page.locator("tbody").getByText("Fatou Bamba").waitFor({ state: "visible", timeout: 10000 });
    await page.locator("#filter-search").fill("Awa");
    await page.locator("tbody").getByText("Fatou Bamba").waitFor({ state: "hidden", timeout: 10000 });
    await page.locator("tbody").getByRole("button", { name: /^Détail /i }).first().click();
    await page.getByText(/Historique des événements/i).waitFor({ state: "visible", timeout: 10000 });
    const tableSelect = page.locator("select[id^='reassign-table-']").first();
    const t3OptionVal = await tableSelect.evaluate((sel) => {
      const opt = [...sel.options].find((o) => o.text.includes("T03"));
      return opt?.value ?? "";
    });
    await tableSelect.selectOption(t3OptionVal);
    await page.getByRole("button", { name: /^Réaffecter/i }).click();
    await page.getByText(/réaffectée vers T03/i).first().waitFor({ state: "visible", timeout: 10000 });
    report.interactiveChecks.push({
      test: "Reservations search + detail history + transactional table reassignment (T01 -> T03)",
      passed: true,
    });

    // 3d. /app/salle Plan 2D interactive selection + confirm pending reservation from 2D side panel
    await page.goto(`${BASE_URL}/app/salle`, { waitUntil: "networkidle" });
    await page.locator("#floor-date").fill(targetDate);
    await page.getByText("Fatou Bamba").first().waitFor({ state: "visible", timeout: 10000 });
    await page.getByRole("button", { name: /Table T02/i }).click();
    await page.getByRole("button", { name: /^Confirmer$/i }).click();
    await page.getByText(/Confirmation enregistrée|Confirmation effectuée|Action « confirm » exécutée/i).first().waitFor({ state: "visible", timeout: 10000 });
    report.interactiveChecks.push({
      test: "Floor Plan 2D interactive table selection + controlled server confirmation",
      passed: true,
    });

    // 3e. Switch restaurant to Starter (under tenant RLS) and verify NO 2D interactive map is rendered (list only)
    const sc = await migratorPool.connect();
    try {
      await sc.query("BEGIN");
      await sc.query("SELECT set_config('app.tenant_id', $1, true)", [restId]);
      await sc.query(`UPDATE restaurants SET current_plan_code = 'starter' WHERE id = $1`, [restId]);
      await sc.query("COMMIT");
    } finally {
      sc.release();
    }
    await page.goto(`${BASE_URL}/app/salle`, { waitUntil: "networkidle" });
    await page.getByText(/STARTER · Vue liste uniquement/i).waitFor({ state: "visible", timeout: 10000 });
    const has2DMap = await page.locator("[aria-label='Plan de salle 2D interactif']").count();
    if (screenshotDir) {
      await page.screenshot({
        path: path.join(screenshotDir, "l06-salle-starter-list-1440px.png"),
        fullPage: true,
      });
    }
    report.interactiveChecks.push({
      test: "Starter plan renders list-only view without interactive 2D floor map",
      passed: has2DMap === 0,
    });
    if (has2DMap !== 0) {
      report.anomalies.push("STARTER_SHOWED_2D_MAP");
    }

    await ctx.close();

    console.log(JSON.stringify(report, null, 2));
    if (report.anomalies.length > 0 || report.interactiveChecks.some((c) => !c.passed)) {
      process.exit(1);
    }
    console.log(
      "OK — TESTS VISUELS PLAYWRIGHT L06 PASSÉS (4 écrans × 360/390/768/1440 px + état vide + semaine + détail/historique + réaffectation + plan 2D + Starter liste).",
    );
  } finally {
    if (browser) await browser.close().catch(() => undefined);
    const c = await migratorPool.connect().catch(() => null);
    if (c) {
      try {
        for (const rid of restIds) {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.tenant_id', $1, true)", [rid]);
          await c.query(`DELETE FROM idempotency_keys WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM quota_ledger WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM recovery_requests WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM reservation_access_tokens WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM reservation_events WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM reservation_table_allocations WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM customers WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM occupancy_blocks WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM table_combination_members WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM table_combinations WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM schedule_exceptions WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM user_active_contexts WHERE active_restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM restaurants WHERE id = $1`, [rid]);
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
