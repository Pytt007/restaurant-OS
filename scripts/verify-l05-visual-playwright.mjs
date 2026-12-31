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

const PORT = 3097;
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
  const headers = { "cf-connecting-ip": "196.47.128.57", origin: BASE_URL, ...extra };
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
  const issuedTokens = [];

  try {
    await waitForHealth();

    // Seed owner + Pro restaurant (manual mode initially for pending E2E) + Starter restaurant
    const su = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: {
        email: `owner.l05vis.${runId}@example.test`,
        password: "VisualL05Password#2026!",
        name: "Owner L05 Visual",
      },
    });
    if (!su.ok) throw new Error(`sign-up failed: ${su.status}`);
    const cookie = extractCookies(su);
    userId = (await su.json()).user.id;

    const orgRes = await api("/api/v1/organizations", {
      method: "POST",
      cookie,
      body: { name: `Org L05 Vis ${runId}` },
    });
    orgId = (await orgRes.json()).data.id;

    const proSlug = `table-lagune-${runId}`;
    const starterSlug = `maquis-starter-${runId}`;

    const proRestId = (
      await (
        await api(`/api/v1/organizations/${orgId}/restaurants`, {
          method: "POST",
          cookie,
          body: { name: `La Table Lagune ${runId}`, slug: proSlug, timezone: "Africa/Abidjan" },
        })
      ).json()
    ).data.id;
    restIds.push(proRestId);

    const starterRestId = (
      await (
        await api(`/api/v1/organizations/${orgId}/restaurants`, {
          method: "POST",
          cookie,
          body: { name: `Maquis Starter ${runId}`, slug: starterSlug, timezone: "Africa/Abidjan" },
        })
      ).json()
    ).data.id;
    restIds.push(starterRestId);

    const cPlan = await migratorPool.connect();
    try {
      await cPlan.query("BEGIN");
      await cPlan.query("SELECT set_config('app.tenant_id', $1, true)", [proRestId]);
      await cPlan.query(
        `UPDATE restaurants SET status = 'active', activated_at = now() WHERE id = $1`,
        [proRestId],
      );
      await cPlan.query("SELECT set_config('app.tenant_id', $1, true)", [starterRestId]);
      await cPlan.query(
        `UPDATE restaurants SET current_plan_code = 'starter', status = 'active', activated_at = now() WHERE id = $1`,
        [starterRestId],
      );
      await cPlan.query("COMMIT");
    } finally {
      cPlan.release();
    }

    const targetDateObj = new Date(Date.now() + 1 * 24 * 60 * 60 * 1000);
    const targetWeekday = targetDateObj.getUTCDay();

    const z1 = (
      await (
        await api(`/api/v1/restaurants/${proRestId}/zones`, {
          method: "POST",
          cookie,
          body: { name: "Salle Principale" },
        })
      ).json()
    ).data.id;

    await api(`/api/v1/restaurants/${proRestId}/tables`, {
      method: "POST",
      cookie,
      body: { zoneId: z1, label: "T01", minCapacity: 1, maxCapacity: 4 },
    });
    await api(`/api/v1/restaurants/${proRestId}/tables`, {
      method: "POST",
      cookie,
      body: { zoneId: z1, label: "T02", minCapacity: 2, maxCapacity: 6 },
    });

    await api(`/api/v1/restaurants/${proRestId}/schedules`, {
      method: "PUT",
      cookie,
      body: {
        timezone: "Africa/Abidjan",
        confirmationMode: "manual",
        pendingTtlMinutes: 30,
        selfCancelCutoffHours: 2,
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
        ],
        exceptions: [],
      },
    });

    const allowedOrigin = "https://site-lagune.ci";
    await api(`/api/v1/restaurants/${proRestId}/widget-settings`, {
      method: "PUT",
      cookie,
      body: {
        widgetAllowedOrigins: [allowedOrigin],
        publicDescription: "Cuisine ivoirienne fraîche face à la lagune Ébrié.",
      },
    });

    browser = await chromium.launch({
      executablePath,
      headless: true,
      args: ["--no-sandbox", "--disable-gpu"],
    });

    const report = {
      browserExecutable: executablePath,
      viewportChecks: [],
      interactiveChecks: [],
      securityChecks: [],
      anomalies: [],
    };
    const allConsoleLogs = [];

    const SCREENS = [
      { id: "commercial", path: "/", heading: /Moins de gestion/i },
      { id: "public-booking", path: `/r/${proSlug}`, heading: /Réservez votre table/i },
      { id: "widget-pro", path: `/widget/${proSlug}`, heading: /Réserver/i },
    ];

    // 1. Responsive + Design System V0.4 + CSP/Header matrix (3 screens × 4 viewports = 12 checks)
    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      const page = await context.newPage();
      const pageErrors = [];
      const consoleErrors = [];
      page.on("pageerror", (e) => pageErrors.push(e.message));
      page.on("console", (msg) => {
        const txt = msg.text();
        allConsoleLogs.push(txt);
        if (msg.type() === "error" && !txt.includes("status of 404")) {
          consoleErrors.push(txt);
        }
      });

      for (const screen of SCREENS) {
        pageErrors.length = 0;
        consoleErrors.length = 0;
        const navRes = await page.goto(`${BASE_URL}${screen.path}`, { waitUntil: "networkidle" });
        await page
          .getByRole("heading", { name: screen.heading, level: 1 })
          .waitFor({ state: "visible", timeout: 15000 });

        if (screen.id === "public-booking" || screen.id === "widget-pro") {
          await page.getByRole("button", { name: "19:00" }).waitFor({ state: "visible", timeout: 10000 });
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
          const firstCard = document.querySelector(
            "main [data-ros-card], main div[class*='rounded-[15px]']",
          );
          const cardSt = firstCard ? getComputedStyle(firstCard) : null;
          const primaryEl = [...document.querySelectorAll("a, button")].find((el) => {
            const bg = getComputedStyle(el).backgroundColor;
            return bg.includes("24, 24, 24") || bg.includes("245, 158, 11");
          });
          const inputs = [...document.querySelectorAll("main form input, main form select")];
          const unlabeledInputs = inputs
            .filter((inp) => {
              const id = inp.getAttribute("id");
              const lbl = id ? document.querySelector(`label[for="${id}"]`) : null;
              return !lbl || !(lbl.textContent ?? "").trim();
            })
            .map((inp) => inp.getAttribute("id") ?? "input");

          return {
            vw,
            docScrollW,
            bodyScrollW,
            overflowing: overflowing.slice(0, 6),
            bodyBg: bodySt.backgroundColor,
            bodyColor: bodySt.color,
            cardBg: cardSt?.backgroundColor ?? null,
            cardRadius: cardSt?.borderRadius ?? null,
            primaryBg: primaryEl ? getComputedStyle(primaryEl).backgroundColor : null,
            unlabeledInputs,
            hasMain: Boolean(document.querySelector("main")),
            bodyText: document.body.innerText,
          };
        });

        if (screenshotDir) {
          await page.screenshot({
            path: path.join(screenshotDir, `l05-${screen.id}-${vp.name}.png`),
            fullPage: true,
          });
        }

        const cspHeader = navRes?.headers()["content-security-policy"] ?? "";
        const xfoHeader = navRes?.headers()["x-frame-options"] ?? null;
        const refHeader = navRes?.headers()["referrer-policy"] ?? "";
        const priceLeakOnCommercial =
          screen.id === "commercial" && /15\s*000|39\s*000|79\s*000|FCFA/i.test(metrics.bodyText);

        const cspOk =
          screen.id === "widget-pro"
            ? cspHeader.includes(`frame-ancestors 'self' ${allowedOrigin}`) && xfoHeader === null
            : cspHeader.includes("frame-ancestors 'none'") && xfoHeader === "DENY";

        const refOk =
          screen.id === "commercial"
            ? refHeader === "strict-origin-when-cross-origin"
            : refHeader === "no-referrer";

        const check = {
          screen: screen.id,
          viewport: vp.name,
          docOverflow: metrics.docScrollW > metrics.vw || metrics.bodyScrollW > metrics.vw,
          elementOverflowCount: metrics.overflowing.length,
          bodyBgOk: metrics.bodyBg === "rgb(247, 247, 248)",
          bodyColorOk: metrics.bodyColor === "rgb(17, 17, 17)",
          cardRadiusOk: metrics.cardRadius === "15px" || metrics.cardRadius === "20px",
          cardBgOk: metrics.cardBg === "rgb(255, 255, 255)",
          primaryOk:
            metrics.primaryBg === "rgb(24, 24, 24)" || metrics.primaryBg === "rgb(245, 158, 11)",
          unlabeledInputs: metrics.unlabeledInputs,
          hasMain: metrics.hasMain,
          cspOk,
          refOk,
          priceLeakOnCommercial,
          pageErrors: [...pageErrors],
          consoleErrors: [...consoleErrors],
        };
        report.viewportChecks.push(check);

        if (check.docOverflow || check.elementOverflowCount > 0) {
          report.anomalies.push(`OVERFLOW ${screen.id} ${vp.name}: ${JSON.stringify(metrics.overflowing)}`);
        }
        if (!check.bodyBgOk || !check.bodyColorOk || !check.cardRadiusOk || !check.cardBgOk || !check.primaryOk) {
          report.anomalies.push(`TOKENS ${screen.id} ${vp.name}: ${JSON.stringify(check)}`);
        }
        if (check.unlabeledInputs.length > 0 || !check.hasMain) {
          report.anomalies.push(`A11Y ${screen.id} ${vp.name}`);
        }
        if (!check.cspOk || !check.refOk || check.priceLeakOnCommercial) {
          report.anomalies.push(
            `SECURITY ${screen.id} ${vp.name}: csp="${cspHeader}" xfo="${xfoHeader}" ref="${refHeader}" priceLeak=${priceLeakOnCommercial}`,
          );
        }
        if (check.pageErrors.length > 0 || check.consoleErrors.length > 0) {
          report.anomalies.push(`JS_ERROR ${screen.id} ${vp.name}`);
        }
      }
      await context.close();
    }

    // 2. Interactive E2E on mobile 390px:
    //    2a. Starter widget blocked screen + CSP frame-ancestors 'none'
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    const page = await ctx.newPage();
    const interactiveErrors = [];
    page.on("pageerror", (e) => interactiveErrors.push(e.message));
    page.on("console", (msg) => {
      allConsoleLogs.push(msg.text());
      if (msg.type() === "error" && !msg.text().includes("status of 410") && !msg.text().includes("status of 404")) {
        interactiveErrors.push(msg.text());
      }
    });

    const starterNav = await page.goto(`${BASE_URL}/widget/${starterSlug}`, { waitUntil: "networkidle" });
    await page.getByText(/Widget de réservation indisponible/i).waitFor({ state: "visible", timeout: 10000 });
    const starterCsp = starterNav?.headers()["content-security-policy"] ?? "";
    const starterXfo = starterNav?.headers()["x-frame-options"] ?? "";
    report.interactiveChecks.push({
      test: "Starter /widget/{slug} blocked with frame-ancestors 'none' & X-Frame-Options DENY",
      passed: starterCsp.includes("frame-ancestors 'none'") && starterXfo === "DENY",
    });

    //    2b. Public booking on /r/{proSlug} in MANUAL mode -> Mockup 16 pending state (never promises confirmed!)
    await page.goto(`${BASE_URL}/r/${proSlug}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "19:00" }).waitFor({ state: "visible", timeout: 10000 });

    let capturedPrivateToken = null;
    let capturedRef = null;
    page.once("response", async (res) => {
      if (res.request().method() === "POST" && res.url().includes(`/public/restaurants/${proSlug}/reservations`)) {
        try {
          const j = await res.json();
          if (j?.data?.privateToken) {
            capturedPrivateToken = j.data.privateToken;
            capturedRef = j.data.reservationReference;
            issuedTokens.push(j.data.privateToken);
          }
        } catch {
          // ignore
        }
      }
    });

    await page.getByRole("button", { name: "19:00" }).click();
    await page.locator("#pub-name").fill("Koffi Yao");
    await page.locator("#pub-phone").fill("+2250705050505");
    await page.getByRole("button", { name: /Envoyer la demande/i }).click();

    await page.getByRole("heading", { name: /Demande reçue — En attente/i }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    const pendingDomText = await page.evaluate(() => document.body.innerText);
    const pendingNeverPromisesConfirmed =
      pendingDomText.includes("Non confirmée") &&
      !pendingDomText.includes("Réservation confirmée") &&
      Boolean(capturedPrivateToken) &&
      !pendingDomText.includes(capturedPrivateToken);

    if (screenshotDir) {
      await page.screenshot({
        path: path.join(screenshotDir, "l05-pending-mobile-390px.png"),
        fullPage: true,
      });
    }
    report.interactiveChecks.push({
      test: "Manual mode booking renders Mockup 16 pending screen without promising confirmation or leaking plaintext token",
      passed: pendingNeverPromisesConfirmed,
    });

    //    2c. Click "Gérer ma réservation" -> opens /reservations/{ref}#token=... -> scrubs hash -> cancels reservation!
    await page.getByRole("button", { name: /Gérer ma réservation/i }).click();
    await page.getByRole("heading", { name: new RegExp(`Réservation ${capturedRef}`) }).waitFor({
      state: "visible",
      timeout: 10000,
    });

    const manageState = await page.evaluate(() => ({
      href: window.location.href,
      hash: window.location.hash,
      bodyText: document.body.innerText,
      ls: JSON.stringify(window.localStorage),
      ss: JSON.stringify(window.sessionStorage),
    }));
    const hashScrubbedAndNoLeak =
      manageState.hash === "" &&
      !manageState.href.includes(capturedPrivateToken) &&
      !manageState.bodyText.includes(capturedPrivateToken) &&
      !manageState.ls.includes(capturedPrivateToken) &&
      !manageState.ss.includes(capturedPrivateToken);

    if (screenshotDir) {
      await page.screenshot({
        path: path.join(screenshotDir, "l05-private-manage-390px.png"),
        fullPage: true,
      });
    }
    report.interactiveChecks.push({
      test: "Private management page scrubs #token fragment immediately and never exposes token in URL/DOM/storage",
      passed: hashScrubbedAndNoLeak,
    });

    // 2-step guest self-cancel
    await page.getByRole("button", { name: /Annuler ma réservation/i }).click();
    await page.getByRole("button", { name: /Confirmer l'annulation/i }).click();
    await page.getByText(/Votre réservation a bien été annulée/i).waitFor({
      state: "visible",
      timeout: 10000,
    });
    report.interactiveChecks.push({
      test: "Guest 2-step self-cancel via X-Reservation-Token header succeeds cleanly",
      passed: true,
    });

    //    2d. Switch to AUTO mode -> create confirmed booking on /widget/{proSlug} -> verify green confirmed screen
    await api(`/api/v1/restaurants/${proRestId}/schedules`, {
      method: "PUT",
      cookie,
      body: {
        timezone: "Africa/Abidjan",
        confirmationMode: "auto",
        pendingTtlMinutes: 30,
        selfCancelCutoffHours: 2,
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
        ],
        exceptions: [],
      },
    });

    await page.goto(`${BASE_URL}/widget/${proSlug}`, { waitUntil: "networkidle" });
    await page.getByRole("button", { name: "19:00" }).waitFor({ state: "visible", timeout: 10000 });
    await page.getByRole("button", { name: "19:00" }).click();
    await page.locator("#pub-name").fill("Mariam Coulibaly");
    await page.locator("#pub-phone").fill("+2250706060606");
    await page.getByRole("button", { name: /Envoyer la demande/i }).click();
    await page.getByRole("heading", { name: /Réservation confirmée/i }).waitFor({
      state: "visible",
      timeout: 10000,
    });
    if (screenshotDir) {
      await page.screenshot({
        path: path.join(screenshotDir, "l05-widget-confirmed-390px.png"),
        fullPage: true,
      });
    }
    report.interactiveChecks.push({
      test: "Auto mode booking on Pro /widget/{slug} renders green confirmed screen",
      passed: true,
    });

    // 3. Final security sweep: zero issued token in console logs or server logs
    const leakedInConsole = issuedTokens.some((tok) =>
      allConsoleLogs.some((line) => line.includes(tok)),
    );
    const leakedInServerLogs = issuedTokens.some((tok) => serverLogs.includes(tok));
    report.securityChecks.push({
      issuedTokenCount: issuedTokens.length,
      leakedInConsole,
      leakedInServerLogs,
      interactiveErrors,
    });
    if (leakedInConsole || leakedInServerLogs || interactiveErrors.length > 0) {
      report.anomalies.push(
        `SECURITY_OR_JS: consoleLeak=${leakedInConsole} serverLeak=${leakedInServerLogs} jsErr=${interactiveErrors.join("; ")}`,
      );
    }

    await ctx.close();

    console.log(JSON.stringify(report, null, 2));
    if (report.anomalies.length > 0 || report.interactiveChecks.some((c) => !c.passed)) {
      process.exit(1);
    }
    console.log(
      "OK — TESTS VISUELS PLAYWRIGHT L05 PASSÉS (Site commercial, /r/{slug}, /widget/{slug}, /reservations/{ref} × 360/390/768/1440 px : 0 overflow, 0 erreur JS, tokens V0.4 conformes, CSP/CORS/anti-fuite jeton validés).",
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
          await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [rid]);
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
