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

const PORT = 3099;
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
  const headers = { "cf-connecting-ip": "196.47.128.44", origin: BASE_URL, ...extra };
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
  const issuedTokens = [];

  try {
    await waitForHealth();

    // 1. Seed restaurant + 1 zone + 2 tables + schedule + 2 reservations (1 confirmed + 1 pending)
    const su = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: {
        email: `owner.l04vis.${runId}@example.test`,
        password: "VisualL04Password#2026!",
        name: "Amina Réservations",
      },
    });
    if (!su.ok) throw new Error(`sign-up failed: ${su.status}`);
    const cookie = extractCookies(su);
    userId = (await su.json()).user.id;

    const orgRes = await api("/api/v1/organizations", {
      method: "POST",
      cookie,
      body: { name: `Org L04 Vis ${runId}` },
    });
    orgId = (await orgRes.json()).data.id;

    const restRes = await api(`/api/v1/organizations/${orgId}/restaurants`, {
      method: "POST",
      cookie,
      body: {
        name: `Le Baobab ${runId}`,
        slug: `baobab-vis-${runId}`,
        timezone: "Africa/Abidjan",
      },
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

    await api(`/api/v1/restaurants/${restId}/tables`, {
      method: "POST",
      cookie,
      body: { zoneId: z1, label: "T01", minCapacity: 1, maxCapacity: 2 },
    });
    await api(`/api/v1/restaurants/${restId}/tables`, {
      method: "POST",
      cookie,
      body: { zoneId: z1, label: "T02", minCapacity: 2, maxCapacity: 4 },
    });

    const targetDateObj = new Date(Date.now() + 2 * 24 * 60 * 60 * 1000);
    const targetDate = targetDateObj.toISOString().slice(0, 10);
    const targetWeekday = targetDateObj.getUTCDay();

    // Start in auto mode -> seed 1 confirmed reservation
    await api(`/api/v1/restaurants/${restId}/schedules`, {
      method: "PUT",
      cookie,
      body: {
        timezone: "Africa/Abidjan",
        confirmationMode: "auto",
        pendingTtlMinutes: 60,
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

    const seedConfirmed = await api(`/api/v1/restaurants/${restId}/reservations`, {
      method: "POST",
      cookie,
      headers: { "idempotency-key": `seed-conf-${runId}` },
      body: {
        name: "Moussa Traoré",
        phone: "+2250701111111",
        partySize: 2,
        startsAt: `${targetDate}T19:00:00.000Z`,
        source: "staff",
      },
    });
    if (seedConfirmed.status !== 201) {
      throw new Error(`seed confirmed failed: ${seedConfirmed.status}`);
    }
    const seedConfirmedJson = await seedConfirmed.json();
    if (seedConfirmedJson.data?.privateToken) issuedTokens.push(seedConfirmedJson.data.privateToken);

    // Switch to manual mode -> seed 1 pending reservation
    await api(`/api/v1/restaurants/${restId}/schedules`, {
      method: "PUT",
      cookie,
      body: {
        timezone: "Africa/Abidjan",
        confirmationMode: "manual",
        pendingTtlMinutes: 60,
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

    const seedPending = await api(`/api/v1/restaurants/${restId}/reservations`, {
      method: "POST",
      cookie,
      headers: { "idempotency-key": `seed-pend-${runId}` },
      body: {
        name: "Fatou Bamba",
        phone: "+2250702222222",
        partySize: 3,
        startsAt: `${targetDate}T19:00:00.000Z`,
        source: "staff",
      },
    });
    if (seedPending.status !== 201) {
      throw new Error(`seed pending failed: ${seedPending.status}`);
    }
    const seedPendingJson = await seedPending.json();
    if (seedPendingJson.data?.privateToken) issuedTokens.push(seedPendingJson.data.privateToken);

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
    const getApiPayloads = [];

    // 2. Viewport matrix (360, 390, 768, 1440 px)
    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({ viewport: { width: vp.width, height: vp.height } });
      await context.addCookies(cookiesToPlaywright(cookie));
      const page = await context.newPage();
      const pageErrors = [];
      const consoleErrors = [];
      page.on("pageerror", (e) => pageErrors.push(e.message));
      page.on("console", (msg) => {
        const txt = msg.text();
        allConsoleLogs.push(txt);
        // Ignore Chromium's automatic /favicon.ico 404 resource message; fail on any JS console error
        if (msg.type() === "error" && !txt.includes("status of 404")) {
          consoleErrors.push(txt);
        }
      });
      page.on("response", async (res) => {
        if (
          res.request().method() === "GET" &&
          res.url().includes("/api/v1/restaurants/") &&
          res.url().includes("/reservations")
        ) {
          try {
            getApiPayloads.push(await res.text());
          } catch {
            // ignore
          }
        }
      });

      await page.goto(`${BASE_URL}/app/reservations`, { waitUntil: "networkidle" });
      await page
        .getByRole("heading", { name: /Réservations/i, level: 1 })
        .waitFor({ state: "visible", timeout: 15000 });
      await page.getByText("Moussa Traoré").waitFor({ state: "visible", timeout: 10000 });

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
            overflowing.push({
              tag: el.tagName.toLowerCase(),
              text: (el.textContent ?? "").trim().slice(0, 30),
              right: Math.round(r.right),
              vw,
            });
          }
        }

        const bodySt = getComputedStyle(document.body);
        const firstCard = document.querySelector(
          "main [data-ros-card], main div[class*='rounded-[15px]']",
        );
        const cardSt = firstCard ? getComputedStyle(firstCard) : null;
        const buttons = [...document.querySelectorAll("main button")];
        const primaryBtn = buttons.find((b) =>
          getComputedStyle(b).backgroundColor.includes("24, 24, 24"),
        );
        const dangerBtn = buttons.find((b) =>
          getComputedStyle(b).backgroundColor.includes("169, 53, 76"),
        );

        const spans = [...document.querySelectorAll("main span")];
        const successBadge = spans.find((s) =>
          getComputedStyle(s).backgroundColor.includes("234, 247, 241"),
        );
        const pendingBadge = spans.find((s) =>
          getComputedStyle(s).backgroundColor.includes("255, 244, 223"),
        );

        // Form readability & accessibility audit
        const inputs = [...document.querySelectorAll("main form input")];
        const unlabeledInputs = inputs
          .filter((inp) => {
            const id = inp.getAttribute("id");
            const lbl = id ? document.querySelector(`label[for="${id}"]`) : null;
            return !lbl || !(lbl.textContent ?? "").trim();
          })
          .map((inp) => inp.getAttribute("id") ?? inp.getAttribute("name") ?? "input");

        const smallInputs = inputs
          .filter((inp) => {
            const st = getComputedStyle(inp);
            return parseFloat(st.fontSize) < 13 || inp.getBoundingClientRect().height < 36;
          })
          .map((inp) => inp.getAttribute("id") ?? "input");

        const unnamedButtons = buttons
          .filter((b) => !(b.textContent ?? "").trim() && !b.getAttribute("aria-label"))
          .map((_, idx) => `button-${idx}`);

        const smallTouchTargets = buttons
          .filter((b) => b.getBoundingClientRect().height < 32)
          .map((b) => (b.textContent ?? "").trim());

        const tableRegion = document.querySelector("main [role='region'][tabindex='0']");
        const thWithoutScope = [...document.querySelectorAll("main table thead th")].filter(
          (th) => !th.getAttribute("scope"),
        ).length;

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
          dangerBtnBg: dangerBtn ? getComputedStyle(dangerBtn).backgroundColor : null,
          successBadgeOk: Boolean(successBadge),
          pendingBadgeOk: Boolean(pendingBadge),
          inputCount: inputs.length,
          unlabeledInputs,
          smallInputs,
          unnamedButtons,
          smallTouchTargets,
          hasMain: Boolean(document.querySelector("main")),
          hasScrollableRegion: Boolean(tableRegion),
          thWithoutScope,
          domText: document.body.innerText,
          url: window.location.href,
          localStorageKeys: Object.keys(window.localStorage),
          sessionStorageKeys: Object.keys(window.sessionStorage),
        };
      });

      if (screenshotDir) {
        await page.screenshot({
          path: path.join(screenshotDir, `l04-reservations-${vp.name}.png`),
          fullPage: true,
        });
      }

      const tokenLeakedInDom = issuedTokens.some(
        (tok) => metrics.domText.includes(tok) || metrics.url.includes(tok),
      );

      const check = {
        screen: "reservations",
        viewport: vp.name,
        docOverflow: metrics.docScrollW > metrics.vw || metrics.bodyScrollW > metrics.vw,
        elementOverflowCount: metrics.overflowing.length,
        bodyBgOk: metrics.bodyBg === "rgb(247, 247, 248)",
        bodyColorOk: metrics.bodyColor === "rgb(17, 17, 17)",
        cardRadiusOk: metrics.cardRadius === "15px",
        cardBgOk: metrics.cardBg === "rgb(255, 255, 255)",
        primaryBtnOk: metrics.primaryBtnBg === "rgb(24, 24, 24)",
        dangerBtnOk: metrics.dangerBtnBg === "rgb(169, 53, 76)",
        successBadgeOk: metrics.successBadgeOk,
        pendingBadgeOk: metrics.pendingBadgeOk,
        inputCount: metrics.inputCount,
        unlabeledInputs: metrics.unlabeledInputs,
        smallInputs: metrics.smallInputs,
        unnamedButtons: metrics.unnamedButtons,
        smallTouchTargets: metrics.smallTouchTargets,
        hasMain: metrics.hasMain,
        hasScrollableRegion: metrics.hasScrollableRegion,
        thWithoutScope: metrics.thWithoutScope,
        tokenLeakedInDom,
        pageErrors: [...pageErrors],
        consoleErrors: [...consoleErrors],
      };
      report.viewportChecks.push(check);

      if (check.docOverflow || check.elementOverflowCount > 0) {
        report.anomalies.push(`OVERFLOW ${vp.name}: ${JSON.stringify(metrics.overflowing)}`);
      }
      if (
        !check.bodyBgOk ||
        !check.bodyColorOk ||
        !check.cardRadiusOk ||
        !check.cardBgOk ||
        !check.primaryBtnOk ||
        !check.dangerBtnOk ||
        !check.successBadgeOk ||
        !check.pendingBadgeOk
      ) {
        report.anomalies.push(`TOKENS ${vp.name}: ${JSON.stringify(check)}`);
      }
      if (
        check.unlabeledInputs.length > 0 ||
        check.unnamedButtons.length > 0 ||
        check.smallTouchTargets.length > 0 ||
        !check.hasMain ||
        !check.hasScrollableRegion ||
        check.thWithoutScope > 0
      ) {
        report.anomalies.push(`A11Y ${vp.name}: ${JSON.stringify(check)}`);
      }
      if (check.pageErrors.length > 0 || check.consoleErrors.length > 0) {
        report.anomalies.push(
          `JS_ERROR ${vp.name}: page=${check.pageErrors.join("; ")} console=${check.consoleErrors.join("; ")}`,
        );
      }
      if (check.tokenLeakedInDom) {
        report.anomalies.push(`TOKEN_LEAK_DOM ${vp.name}`);
      }

      await context.close();
    }

    // 3. Interactive + Keyboard navigation + Error banner + Token-leak checks (390px mobile)
    const ctx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await ctx.addCookies(cookiesToPlaywright(cookie));
    const page = await ctx.newPage();
    const interactiveErrors = [];
    page.on("pageerror", (e) => interactiveErrors.push(e.message));
    page.on("console", (msg) => {
      allConsoleLogs.push(msg.text());
      // Ignore Chromium's expected network 409 log from our deliberate conflict booking test
      if (msg.type() === "error" && !msg.text().includes("status of 409")) {
        interactiveErrors.push(msg.text());
      }
    });

    await page.goto(`${BASE_URL}/app/reservations`, { waitUntil: "networkidle" });
    await page.getByText("Moussa Traoré").waitFor({ state: "visible", timeout: 10000 });

    // 3a. Keyboard navigation: Tab through form controls (including native date/time segments) until submit button
    const focusedElements = [];
    await page.locator("#res-name").focus();
    for (let i = 0; i < 16; i += 1) {
      const info = await page.evaluate(() => {
        const el = document.activeElement;
        return el
          ? {
              tag: el.tagName.toLowerCase(),
              id: el.getAttribute("id") ?? "",
              text: (el.textContent ?? "").trim().slice(0, 30),
            }
          : null;
      });
      if (info) focusedElements.push(info);
      if (info && info.tag === "button" && /Réserver/i.test(info.text)) break;
      await page.keyboard.press("Tab");
    }
    const keyboardReachedInputsAndSubmit =
      focusedElements.some((f) => f.id === "res-name") &&
      focusedElements.some((f) => f.id === "res-time") &&
      focusedElements.some((f) => f.tag === "button" && /Réserver/i.test(f.text));
    report.interactiveChecks.push({
      test: "Keyboard Tab navigation traverses form fields and reaches submit button",
      passed: keyboardReachedInputsAndSubmit,
      visited: focusedElements.map((f) => f.id || `${f.tag}:${f.text}`),
    });

    // 3b. Submit a reservation on a slot where both T01 and T02 are already occupied -> 409 danger AlertBanner!
    await page.locator("#res-name").fill("Client Conflit");
    await page.locator("#res-phone").fill("+2250703333333");
    await page.locator("#res-party").fill("2");
    await page.locator("#res-date").fill(targetDate);
    await page.locator("#res-time").fill("19:00");
    await page.getByRole("button", { name: /Réserver transactionnellement/i }).click();

    const errorAlert = page.locator("main [role='alert']").first();
    await errorAlert.waitFor({ state: "visible", timeout: 10000 });
    const errStyle = await errorAlert.evaluate((el) => ({
      text: (el.textContent ?? "").trim(),
      bg: getComputedStyle(el).backgroundColor,
      color: getComputedStyle(el).color,
    }));
    if (screenshotDir) {
      await page.screenshot({
        path: path.join(screenshotDir, "l04-reservations-error-390px.png"),
        fullPage: true,
      });
    }
    report.interactiveChecks.push({
      test: "Conflict booking (all tables occupied) renders V0.4 danger AlertBanner",
      passed:
        errStyle.text.length > 0 &&
        errStyle.bg === "rgb(253, 236, 238)" &&
        errStyle.color === "rgb(169, 53, 76)",
      message: `${errStyle.text} (${errStyle.bg} / ${errStyle.color})`,
    });

    // 3c. Submit a valid booking on an available slot (21:00) -> 201 success + check private token handling!
    let createdTokenFromResponse = null;
    page.once("response", async (res) => {
      if (
        res.request().method() === "POST" &&
        res.url().includes("/api/v1/restaurants/") &&
        res.url().endsWith("/reservations")
      ) {
        try {
          const j = await res.json();
          if (j?.data?.privateToken) {
            createdTokenFromResponse = j.data.privateToken;
            issuedTokens.push(j.data.privateToken);
          }
        } catch {
          // ignore
        }
      }
    });

    await page.locator("#res-name").fill("Awa Koné");
    await page.locator("#res-phone").fill("+2250704444444");
    await page.locator("#res-party").fill("2");
    await page.locator("#res-date").fill(targetDate);
    await page.locator("#res-time").fill("21:00");
    await page.getByRole("button", { name: /Réserver transactionnellement/i }).click();

    await page.getByText("Awa Koné").first().waitFor({ state: "visible", timeout: 10000 });
    const domAfterCreate = await page.evaluate(() => ({
      bodyText: document.body.innerText,
      url: window.location.href,
      localStorageDump: JSON.stringify(window.localStorage),
      sessionStorageDump: JSON.stringify(window.sessionStorage),
    }));
    const plaintextTokenExposedByDefault =
      Boolean(createdTokenFromResponse) &&
      domAfterCreate.bodyText.includes(createdTokenFromResponse);
    report.interactiveChecks.push({
      test: "Valid reservation creation updates table & status badge without exposing plaintext token by default",
      passed: Boolean(createdTokenFromResponse) && !plaintextTokenExposedByDefault,
      plaintextTokenExposedByDefault,
    });
    if (plaintextTokenExposedByDefault) {
      report.anomalies.push("PLAINTEXT_TOKEN_EXPOSED_IN_DOM_BY_DEFAULT");
    }

    // 3d. Keyboard/click state transition: confirm pending reservation Fatou Bamba -> confirmed (v2)
    const confirmBtn = page.getByRole("button", { name: /^Confirmer/i }).first();
    await confirmBtn.focus();
    await page.keyboard.press("Enter");
    await page.getByText(/Action « confirm » exécutée/i).waitFor({ state: "visible", timeout: 10000 });
    report.interactiveChecks.push({
      test: "Keyboard Enter on Confirmer button transitions pending -> confirmed",
      passed: true,
    });

    if (screenshotDir) {
      await page.screenshot({
        path: path.join(screenshotDir, "l04-reservations-after-actions-390px.png"),
        fullPage: true,
      });
    }

    // 4. Security check: verify zero private tokens leaked in GET API payloads, console logs, storage, URL, or server logs
    const leakedInGetApi = issuedTokens.some((tok) =>
      getApiPayloads.some((body) => body.includes(tok)),
    );
    const leakedInConsole = issuedTokens.some((tok) =>
      allConsoleLogs.some((line) => line.includes(tok)),
    );
    const leakedInServerLogs = issuedTokens.some((tok) => serverLogs.includes(tok));
    const leakedInStorageOrUrl = issuedTokens.some(
      (tok) =>
        domAfterCreate.localStorageDump.includes(tok) ||
        domAfterCreate.sessionStorageDump.includes(tok) ||
        domAfterCreate.url.includes(tok),
    );
    const tokenHashFieldExposed = getApiPayloads.some(
      (body) => body.includes("tokenHash") || body.includes("token_hash") || body.includes("privateToken"),
    );

    report.securityChecks.push({
      issuedTokenCount: issuedTokens.length,
      leakedInGetApi,
      leakedInConsole,
      leakedInServerLogs,
      leakedInStorageOrUrl,
      tokenHashFieldExposed,
      interactiveErrors,
    });

    if (
      leakedInGetApi ||
      leakedInConsole ||
      leakedInServerLogs ||
      leakedInStorageOrUrl ||
      tokenHashFieldExposed
    ) {
      report.anomalies.push(
        `TOKEN_LEAK: ${JSON.stringify({
          leakedInGetApi,
          leakedInConsole,
          leakedInServerLogs,
          leakedInStorageOrUrl,
          tokenHashFieldExposed,
        })}`,
      );
    }
    if (interactiveErrors.length > 0) {
      report.anomalies.push(`INTERACTIVE_JS_ERROR: ${interactiveErrors.join("; ")}`);
    }

    await ctx.close();

    console.log(JSON.stringify(report, null, 2));
    if (report.anomalies.length > 0 || report.interactiveChecks.some((c) => !c.passed)) {
      process.exit(1);
    }
    console.log(
      "OK — TESTS VISUELS PLAYWRIGHT L04 PASSÉS (/app/reservations × 360/390/768/1440 px : 0 overflow, 0 erreur JS, tokens V0.4 conformes, clavier/a11y OK, 0 fuite de jeton privé).",
    );
  } finally {
    if (browser) await browser.close().catch(() => undefined);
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
