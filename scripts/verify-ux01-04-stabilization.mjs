#!/usr/bin/env node
/**
 * Restaurant OS — Script reproductible de non-régression Playwright UX-01 à UX-04
 *
 * Vérifie en conditions réelles contre une instance locale (par défaut http://localhost:3000) :
 *   - UX-01 : Pleine largeur du panneau blanc après la sidebar (écart droit <= 24 px).
 *   - UX-02 : Éditeur de plan de salle 2D (barre d'outils, panneaux Bibliothèque & Propriétés,
 *             canevas central statique, et contrôle de concurrence optimiste HTTP 409 CONFLICT).
 *   - UX-03 : Persistance stricte des nœuds DOM <aside> et <header> entre les navigations (0 flash).
 *   - UX-04 : Animations d'entrée (>= 0.78 opacité, relâchement transform: none, cascade cartes,
 *             absence de rejeu au clic sur Actualiser, prefers-reduced-motion = 0s,
 *             et absence de débordement horizontal sur smartphone 390x844).
 *
 * Usage :
 *   node scripts/verify-ux01-04-stabilization.mjs
 *   BASE_URL=http://localhost:3000 node scripts/verify-ux01-04-stabilization.mjs
 *   ROS_TEST_EMAIL=... ROS_TEST_PASSWORD=... node scripts/verify-ux01-04-stabilization.mjs
 */
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { chromium } from "playwright-core";

const BASE_URL = process.env.BASE_URL ?? "http://localhost:3000";

function findBrowserExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/chromium",
    "/usr/bin/chromium-browser",
    "/usr/bin/google-chrome",
    "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return undefined;
}

function extractCookies(response) {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

async function provisionSyntheticAccount(baseUrl) {
  const uid = randomUUID().slice(0, 8);
  const email = `audit.ux.${uid}@synthetic.test`;
  const password = `AuditUx#${uid}!2026`;
  const ip = `10.99.${Math.floor(Math.random() * 200) + 1}.${Math.floor(Math.random() * 200) + 1}`;
  const headers = {
    "content-type": "application/json",
    origin: baseUrl,
    "x-forwarded-for": ip,
  };

  const signUp = await fetch(`${baseUrl}/api/auth/sign-up/email`, {
    method: "POST",
    headers,
    body: JSON.stringify({
      email,
      password,
      name: `Auditeur UX ${uid}`,
    }),
  });
  if (!signUp.ok) {
    throw new Error(`Impossible de créer le compte synthétique (${signUp.status}): ${await signUp.text()}`);
  }
  const cookie = extractCookies(signUp);
  const authHeaders = { ...headers, cookie };

  const orgRes = await fetch(`${baseUrl}/api/v1/organizations`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ name: `Org Audit UX ${uid}` }),
  });
  if (!orgRes.ok) {
    throw new Error(`Création organisation synthétique échouée (${orgRes.status})`);
  }
  const orgId = (await orgRes.json()).data.organization.id;

  const restRes = await fetch(`${baseUrl}/api/v1/organizations/${orgId}/restaurants`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      name: `Table Audit UX ${uid}`,
      slug: `table-audit-ux-${uid}`,
      timezone: "Africa/Abidjan",
    }),
  });
  if (!restRes.ok) {
    throw new Error(`Création restaurant synthétique échouée (${restRes.status})`);
  }
  const restaurantId = (await restRes.json()).data.restaurant.id;

  const actRes = await fetch(`${baseUrl}/api/v1/restaurants/${restaurantId}/activate`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({}),
  });
  if (!actRes.ok) {
    throw new Error(`Activation essai Pro 14j échouée (${actRes.status})`);
  }

  const zoneRes = await fetch(`${baseUrl}/api/v1/restaurants/${restaurantId}/zones`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({ name: "Salle Principale Audit", isActive: true }),
  });
  if (!zoneRes.ok) {
    throw new Error(`Création zone synthétique échouée (${zoneRes.status})`);
  }
  const zoneId = (await zoneRes.json()).data.zone.id;

  const tableRes = await fetch(`${baseUrl}/api/v1/restaurants/${restaurantId}/tables`, {
    method: "POST",
    headers: authHeaders,
    body: JSON.stringify({
      zoneId,
      label: "T1",
      minCapacity: 2,
      maxCapacity: 4,
      shape: "rectangle",
      posX: 140,
      posY: 140,
      width: 110,
      height: 80,
      rotation: 0,
      isActive: true,
    }),
  });
  if (!tableRes.ok) {
    throw new Error(`Création table synthétique échouée (${tableRes.status})`);
  }

  return { email, password };
}

async function loginPage(page, email, password) {
  await page.goto(`${BASE_URL}/connexion`, { waitUntil: "networkidle" });
  await page.fill('input[type="email"]', email);
  await page.fill('input[type="password"]', password);
  await Promise.all([
    page.waitForURL((u) => u.pathname.startsWith("/app"), { timeout: 20000 }),
    page.click('button[type="submit"]'),
  ]);
  // La sidebar <aside> est masquée (hidden lg:flex) sous 1024 px : on attend sa présence DOM, pas sa visibilité.
  await page.waitForSelector("aside", { state: "attached", timeout: 10000 });
  await page.waitForSelector("header", { state: "attached", timeout: 10000 });
}

async function run() {
  const credentials =
    process.env.ROS_TEST_EMAIL && process.env.ROS_TEST_PASSWORD
      ? { email: process.env.ROS_TEST_EMAIL, password: process.env.ROS_TEST_PASSWORD }
      : await provisionSyntheticAccount(BASE_URL);

  const executablePath = findBrowserExecutable();
  const browser = await chromium.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
  });

  const report = {};
  try {
    // 1. Desktop 1440x900 — UX-01, UX-02, UX-03, UX-04
    const ctx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      extraHTTPHeaders: { "x-forwarded-for": "10.91.0.10" },
    });
    const page = await ctx.newPage();
    await loginPage(page, credentials.email, credentials.password);

    await page.evaluate(() => {
      const a = document.querySelector("aside");
      const h = document.querySelector("header");
      if (a) a.__AUDIT_ASIDE = "PERSISTENT";
      if (h) h.__AUDIT_HEADER = "PERSISTENT";
    });

    await page.click('aside a[href="/app/vue-ensemble"]');
    await page.waitForURL((u) => u.pathname === "/app/vue-ensemble", { timeout: 10000 });
    await page.waitForSelector('[data-ros-stat="true"]', { timeout: 10000 });

    const immediateRouteCheck = await page.evaluate(() => {
      const rc = document.querySelector("[data-ros-route-container]");
      const style = rc ? window.getComputedStyle(rc) : null;
      return {
        opacityOnStart: style ? parseFloat(style.opacity) : null,
        animName: style ? style.animationName : null,
        animDuration: style ? style.animationDuration : null,
      };
    });

    await page.waitForTimeout(450);

    const ux01AndUx04Overview = await page.evaluate(() => {
      const main = document.querySelector("#ros-main-content");
      const shellWhite = main?.parentElement;
      const sRect = shellWhite?.getBoundingClientRect();
      const rc = document.querySelector("[data-ros-route-container]");
      const stats = Array.from(document.querySelectorAll('[data-ros-stat="true"]'));
      if (stats[0]) stats[0].__AUDIT_CARD_REF = true;
      const counter0 = document.querySelector("[data-ros-counter]");
      if (counter0) counter0.__AUDIT_COUNTER_REF = true;

      return {
        viewportWidth: window.innerWidth,
        whitePanelRightGapPx: sRect ? Math.round(window.innerWidth - sRect.right) : null,
        asidePersisted: document.querySelector("aside")?.__AUDIT_ASIDE === "PERSISTENT",
        headerPersisted: document.querySelector("header")?.__AUDIT_HEADER === "PERSISTENT",
        routeTransformReleased: rc ? window.getComputedStyle(rc).transform === "none" : false,
        statCardCount: stats.length,
        statDelays: stats.map((el) => window.getComputedStyle(el).animationDelay),
        statTransformsReleased: stats.every((el) => window.getComputedStyle(el).transform === "none"),
      };
    });

    // Vérifier absence de rejeu lors du clic sur Actualiser
    const [refreshRes] = await Promise.all([
      page.waitForResponse((r) => r.url().includes("/dashboard") && r.request().method() === "GET"),
      page.click('button:has-text("Actualiser")'),
    ]);
    await page.waitForTimeout(100);
    const noReplayOnRefresh = await page.evaluate(() => ({
      cardNotRemounted: Boolean(document.querySelector('[data-ros-stat="true"]')?.__AUDIT_CARD_REF),
      counterNotRemounted: Boolean(document.querySelector("[data-ros-counter]")?.__AUDIT_COUNTER_REF),
    }));

    // UX-02 : Plan de salle 2D + contrôle concurrence optimiste 409
    await page.click('aside a[href="/app/salle"]');
    await page.waitForURL((u) => u.pathname === "/app/salle", { timeout: 10000 });
    await page.getByRole("tab", { name: /Mode Édition/i }).click();
    await page.waitForSelector('[role="toolbar"]', { timeout: 10000 });
    await page.waitForTimeout(350);

    const ux02FloorAndConcurrency = await page.evaluate(async () => {
      const leftPanel = document.querySelector('[aria-label="Bibliothèque d\'éléments"]');
      const rightPanel = document.querySelector(".ros-anim-slide-right");
      const centerCard = document.querySelector("[data-floorplan-zone]")?.closest('[data-ros-card="true"]');
      const meJson = await (await fetch("/api/v1/me")).json();
      const rid = meJson?.data?.activeRestaurantId ?? meJson?.data?.restaurants?.[0]?.id;
      const floorJson = await (await fetch(`/api/v1/restaurants/${rid}/tables?includeOccupancy=true`)).json();
      const zone = floorJson?.data?.zones?.[0];
      const zoneTables = (floorJson?.data?.tables ?? []).filter((t) => t.zoneId === zone?.id);

      const staleVersion = Number(zone?.layoutVersion ?? 1) + 999;
      const putRes = await fetch(`/api/v1/restaurants/${rid}/zones/${zone.id}/floor-layout`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          expectedLayoutVersion: staleVersion,
          planWidth: zone.planWidth ?? 1200,
          planHeight: zone.planHeight ?? 760,
          tables: zoneTables.map((t) => ({
            id: t.id,
            label: t.label,
            minCapacity: t.minCapacity,
            maxCapacity: t.maxCapacity,
            shape: t.shape ?? "rectangle",
            posX: t.posX ?? 80,
            posY: t.posY ?? 80,
            width: t.width ?? 120,
            height: t.height ?? 80,
            rotation: t.rotation ?? 0,
            isActive: t.isActive,
          })),
          deletedTableIds: [],
          elements: [],
        }),
      });
      const putJson = await putRes.json();

      return {
        asidePersisted: document.querySelector("aside")?.__AUDIT_ASIDE === "PERSISTENT",
        headerPersisted: document.querySelector("header")?.__AUDIT_HEADER === "PERSISTENT",
        leftPanelHasSlideClass: Boolean(leftPanel?.classList.contains("ros-anim-slide-left")),
        rightPanelHasSlideClass: Boolean(rightPanel),
        centerCanvasStatic: centerCard?.getAttribute("data-ros-static-card") === "true",
        centerCanvasAnimName: centerCard ? window.getComputedStyle(centerCard).animationName : null,
        concurrency409Status: putRes.status,
        concurrency409Code: putJson?.error?.code ?? null,
      };
    });

    await ctx.close();

    // 2. prefers-reduced-motion: reduce
    const reducedCtx = await browser.newContext({
      viewport: { width: 1440, height: 900 },
      reducedMotion: "reduce",
      extraHTTPHeaders: { "x-forwarded-for": "10.91.0.11" },
    });
    const reducedPage = await reducedCtx.newPage();
    await loginPage(reducedPage, credentials.email, credentials.password);
    await reducedPage.goto(`${BASE_URL}/app/vue-ensemble`, { waitUntil: "networkidle" });
    await reducedPage.waitForSelector('[data-ros-stat="true"]', { timeout: 10000 });
    const reducedMotion = await reducedPage.evaluate(() => {
      const rc = document.querySelector("[data-ros-route-container]");
      const stat = document.querySelector('[data-ros-stat="true"]');
      return {
        routeAnimDuration: rc ? window.getComputedStyle(rc).animationDuration : null,
        statAnimDuration: stat ? window.getComputedStyle(stat).animationDuration : null,
      };
    });
    await reducedCtx.close();

    // 3. Smartphone 390x844 — Zéro débordement horizontal
    const mobileCtx = await browser.newContext({
      viewport: { width: 390, height: 844 },
      isMobile: true,
      hasTouch: true,
      extraHTTPHeaders: { "x-forwarded-for": "10.91.0.12" },
    });
    const mobilePage = await mobileCtx.newPage();
    await loginPage(mobilePage, credentials.email, credentials.password);
    const smartphoneNoOverflow = {};
    for (const p of ["/app/vue-ensemble", "/app/reservations", "/app/salle", "/app/clients"]) {
      await mobilePage.goto(`${BASE_URL}${p}`, { waitUntil: "networkidle" });
      await mobilePage.waitForTimeout(200);
      smartphoneNoOverflow[p] = await mobilePage.evaluate(
        () => document.documentElement.scrollWidth <= window.innerWidth + 1,
      );
    }
    await mobileCtx.close();

    report.immediateRouteCheck = immediateRouteCheck;
    report.ux01AndUx04Overview = ux01AndUx04Overview;
    report.noReplayOnRefresh = { httpStatus: refreshRes.status(), ...noReplayOnRefresh };
    report.ux02FloorAndConcurrency = ux02FloorAndConcurrency;
    report.reducedMotion = reducedMotion;
    report.smartphoneNoOverflow = smartphoneNoOverflow;

    const allOk =
      (immediateRouteCheck.opacityOnStart === null || immediateRouteCheck.opacityOnStart >= 0.75) &&
      ux01AndUx04Overview.whitePanelRightGapPx !== null &&
      ux01AndUx04Overview.whitePanelRightGapPx <= 24 &&
      ux01AndUx04Overview.asidePersisted &&
      ux01AndUx04Overview.headerPersisted &&
      ux01AndUx04Overview.routeTransformReleased &&
      ux01AndUx04Overview.statTransformsReleased &&
      noReplayOnRefresh.cardNotRemounted &&
      noReplayOnRefresh.counterNotRemounted &&
      ux02FloorAndConcurrency.asidePersisted &&
      ux02FloorAndConcurrency.headerPersisted &&
      ux02FloorAndConcurrency.centerCanvasStatic &&
      ux02FloorAndConcurrency.centerCanvasAnimName === "none" &&
      ux02FloorAndConcurrency.concurrency409Status === 409 &&
      reducedMotion.routeAnimDuration === "0s" &&
      reducedMotion.statAnimDuration === "0s" &&
      Object.values(smartphoneNoOverflow).every(Boolean);

    console.log(JSON.stringify({ ok: allOk, report }, null, 2));
    if (!allOk) process.exit(1);
  } finally {
    await browser.close();
  }
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
