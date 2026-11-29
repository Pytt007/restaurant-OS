import { spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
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

const SCREENS = [
  { id: "08", path: "/app/equipe", heading: "Équipe & invitations" },
  { id: "17", path: "/app/roles", heading: "Rôles & permissions" },
  { id: "07", path: "/app/transfert-propriete", heading: "Transfert de propriété" },
];

function findBrowserExecutable() {
  const candidates = [
    process.env.PLAYWRIGHT_CHROME_PATH,
    "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Google\\Chrome\\Application\\chrome.exe",
    "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe",
    "C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe",
    "/usr/bin/chromium",
    "/usr/bin/google-chrome",
  ].filter(Boolean);
  for (const candidate of candidates) {
    if (existsSync(candidate)) return candidate;
  }
  return null;
}

function base32Decode(input) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = input.replace(/=+$/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of cleaned) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) throw new Error(`Invalid Base32 char: ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotp(base32Secret) {
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", base32Decode(base32Secret)).update(buf).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const code =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

function extractCookies(response) {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

function mergeCookies(existing, next) {
  const map = new Map();
  for (const source of [existing, next]) {
    for (const part of source
      .split(";")
      .map((s) => s.trim())
      .filter(Boolean)) {
      const eq = part.indexOf("=");
      if (eq > 0) map.set(part.slice(0, eq), part.slice(eq + 1));
    }
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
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
      const res = await fetch(`${BASE_URL}/api/v1/health`);
      if (res.ok) return;
    } catch {
      // Server booting
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Next.js local server did not become ready on ${BASE_URL}`);
}

async function api(pathname, { method = "GET", cookie = "", body } = {}) {
  const headers = {
    "cf-connecting-ip": "196.47.128.42",
    origin: BASE_URL,
  };
  if (cookie) headers.cookie = cookie;
  if (body !== undefined) headers["content-type"] = "application/json";
  return fetch(`${BASE_URL}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

async function signUpAndEnableTotp(email, name, password) {
  const signUp = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: { email, password, name },
  });
  if (!signUp.ok) throw new Error(`signUp failed (${signUp.status}): ${await signUp.text()}`);
  let cookie = extractCookies(signUp);
  const signUpJson = await signUp.json();
  const userId = signUpJson.user.id;

  const enableRes = await api("/api/auth/two-factor/enable", {
    method: "POST",
    cookie,
    body: { password },
  });
  if (!enableRes.ok) throw new Error(`2FA enable failed (${enableRes.status})`);
  cookie = mergeCookies(cookie, extractCookies(enableRes));
  const { totpURI } = await enableRes.json();
  const secret = new URL(totpURI).searchParams.get("secret");
  if (!secret) throw new Error("Missing TOTP secret");

  const verifyRes = await api("/api/auth/two-factor/verify-totp", {
    method: "POST",
    cookie,
    body: { code: generateTotp(secret) },
  });
  if (!verifyRes.ok) throw new Error(`2FA verify failed (${verifyRes.status})`);
  cookie = mergeCookies(cookie, extractCookies(verifyRes));

  return { userId, email, cookie, secret };
}

async function main() {
  const executablePath = findBrowserExecutable();
  if (!executablePath) {
    console.error("NO_BROWSER_FOUND: Aucun binaire Chromium/Chrome/Edge détecté.");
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
      DATABASE_URL_APP: APP_URL,
      DATABASE_URL_MIGRATOR: MIGRATOR_URL,
      BETTER_AUTH_URL: BASE_URL,
      APP_URL: BASE_URL,
    },
    stdio: ["ignore", "pipe", "pipe"],
  });

  let serverLogs = "";
  server.stdout.on("data", (chunk) => {
    serverLogs += chunk.toString();
  });
  server.stderr.on("data", (chunk) => {
    serverLogs += chunk.toString();
  });

  const migratorPool = new Pool({ connectionString: MIGRATOR_URL, max: 3 });
  const runId = randomUUID().slice(0, 8);
  const password = "VisualTestPassword#2026!";
  const createdUserIds = [];
  let createdOrgId = null;
  let createdRestId = null;
  let browser = null;

  try {
    await waitForHealth();

    // 1. Seed synthetic owner (with 2FA TOTP), organization, restaurant (Premium), 1 active member, 1 pending invite
    const owner = await signUpAndEnableTotp(
      `owner.visual.${runId}@example.test`,
      "Kouadio Propriétaire",
      password,
    );
    createdUserIds.push(owner.userId);

    const collab = await signUpAndEnableTotp(
      `collab.visual.${runId}@example.test`,
      "Amina Gérante",
      password,
    );
    createdUserIds.push(collab.userId);

    const orgRes = await api("/api/v1/organizations", {
      method: "POST",
      cookie: owner.cookie,
      body: { name: `Groupe Lagune ${runId}` },
    });
    if (!orgRes.ok) throw new Error(`Create org failed: ${orgRes.status}`);
    createdOrgId = (await orgRes.json()).data.id;

    const restRes = await api(`/api/v1/organizations/${createdOrgId}/restaurants`, {
      method: "POST",
      cookie: owner.cookie,
      body: {
        name: `Le Maquis Chic ${runId}`,
        slug: `maquis-chic-${runId}`,
        city: "Abidjan",
        district: "Cocody",
        cuisineType: "Ivoirienne contemporaine",
      },
    });
    if (!restRes.ok) throw new Error(`Create restaurant failed: ${restRes.status}`);
    createdRestId = (await restRes.json()).data.id;

    // Upgrade to Premium inside a tenant-scoped transaction (respects FORCE ROW LEVEL SECURITY)
    const upgradeClient = await migratorPool.connect();
    try {
      await upgradeClient.query("BEGIN");
      await upgradeClient.query("SELECT set_config('app.tenant_id', $1, true)", [createdRestId]);
      await upgradeClient.query(
        `UPDATE restaurants SET current_plan_code = 'premium' WHERE id = $1`,
        [createdRestId],
      );
      await upgradeClient.query("COMMIT");
    } finally {
      upgradeClient.release();
    }

    // Invite collab & accept so members list + Screen 07 eligible recipients are populated
    const rolesRes = await api(`/api/v1/restaurants/${createdRestId}/roles`, {
      cookie: owner.cookie,
    });
    const managerRole = (await rolesRes.json()).data.roles.find((r) => r.code === "manager");

    const invCollabRes = await api(`/api/v1/restaurants/${createdRestId}/invitations`, {
      method: "POST",
      cookie: owner.cookie,
      body: { recipient: collab.email, roleId: managerRole.id },
    });
    const collabToken = (await invCollabRes.json()).data.acceptToken;
    const acceptCollabRes = await api(`/api/v1/invitations/${collabToken}/accept`, {
      method: "POST",
      cookie: collab.cookie,
    });
    if (!acceptCollabRes.ok) throw new Error(`Collab accept failed: ${acceptCollabRes.status}`);

    // Create 1 pending invitation so invitations table is populated
    const pendingEmail = `hotesse.visual.${runId}@example.test`;
    const invPendingRes = await api(`/api/v1/restaurants/${createdRestId}/invitations`, {
      method: "POST",
      cookie: owner.cookie,
      body: { recipient: pendingEmail, roleId: managerRole.id },
    });
    if (!invPendingRes.ok) throw new Error(`Pending invite failed: ${invPendingRes.status}`);

    // 2. Launch Playwright Chromium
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

    // 3. Responsive & Design System V0.4 audit on 3 screens x 4 viewports (12 combinations)
    for (const vp of VIEWPORTS) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
      });
      await context.addCookies(cookiesToPlaywright(owner.cookie));
      const page = await context.newPage();

      const pageErrors = [];
      page.on("pageerror", (err) => pageErrors.push(err.message));

      for (const screen of SCREENS) {
        pageErrors.length = 0;
        await page.goto(`${BASE_URL}${screen.path}`, { waitUntil: "networkidle" });
        await page.getByRole("heading", { name: screen.heading, level: 1 }).waitFor({
          state: "visible",
          timeout: 15000,
        });

        const metrics = await page.evaluate(() => {
          const vw = window.innerWidth;
          const docScrollW = document.documentElement.scrollWidth;
          const bodyScrollW = document.body.scrollWidth;

          function hasHorizontalScrollAncestor(el) {
            let cur = el.parentElement;
            while (cur && cur !== document.body) {
              const st = getComputedStyle(cur);
              if (st.overflowX === "auto" || st.overflowX === "scroll") return true;
              cur = cur.parentElement;
            }
            return false;
          }

          const overflowingElements = [];
          for (const el of document.querySelectorAll("body *")) {
            const st = getComputedStyle(el);
            if (st.display === "none" || st.visibility === "hidden" || st.opacity === "0") continue;
            const rect = el.getBoundingClientRect();
            if (rect.width === 0 || rect.height === 0) continue;
            if (hasHorizontalScrollAncestor(el)) continue;
            if (rect.right > vw + 1.5 || rect.left < -1.5) {
              overflowingElements.push({
                tag: el.tagName.toLowerCase(),
                text: (el.textContent ?? "").trim().slice(0, 40),
                left: Math.round(rect.left),
                right: Math.round(rect.right),
                vw,
              });
            }
          }

          const bodyStyle = getComputedStyle(document.body);
          const firstCard = document.querySelector(
            "main [data-ros-card], main div[class*='rounded-[15px]']",
          );
          const cardStyle = firstCard ? getComputedStyle(firstCard) : null;
          const primaryBtn = [...document.querySelectorAll("button")].find((b) =>
            getComputedStyle(b).backgroundColor.includes("24, 24, 24"),
          );
          const primaryBtnStyle = primaryBtn ? getComputedStyle(primaryBtn) : null;
          const dangerBtn = [...document.querySelectorAll("button")].find((b) =>
            /Révoquer/i.test(b.textContent ?? ""),
          );
          const dangerBtnStyle = dangerBtn ? getComputedStyle(dangerBtn) : null;
          const successBadge = [...document.querySelectorAll("span")].find((s) =>
            /^Actif$/i.test((s.textContent ?? "").trim()),
          );
          const successBadgeStyle = successBadge ? getComputedStyle(successBadge) : null;

          const smallTouchTargets = [];
          if (vw <= 420) {
            for (const ctrl of document.querySelectorAll("button, input, select, a[href]")) {
              const st = getComputedStyle(ctrl);
              if (st.display === "none" || st.visibility === "hidden") continue;
              const rect = ctrl.getBoundingClientRect();
              if (rect.width === 0 || rect.height === 0) continue;
              if (ctrl.tagName === "INPUT" && ctrl.getAttribute("type") === "checkbox") continue;
              if (rect.height < 36) {
                smallTouchTargets.push({
                  tag: ctrl.tagName.toLowerCase(),
                  text: (ctrl.textContent ?? "").trim().slice(0, 30),
                  height: Math.round(rect.height),
                });
              }
            }
          }

          return {
            vw,
            docScrollW,
            bodyScrollW,
            overflowingElements: overflowingElements.slice(0, 8),
            bodyBg: bodyStyle.backgroundColor,
            bodyColor: bodyStyle.color,
            cardBg: cardStyle?.backgroundColor ?? null,
            cardRadius: cardStyle?.borderRadius ?? null,
            primaryBtnBg: primaryBtnStyle?.backgroundColor ?? null,
            primaryBtnRadius: primaryBtnStyle?.borderRadius ?? null,
            dangerBtnBg: dangerBtnStyle?.backgroundColor ?? null,
            successBadgeBg: successBadgeStyle?.backgroundColor ?? null,
            successBadgeColor: successBadgeStyle?.color ?? null,
            smallTouchTargets: smallTouchTargets.slice(0, 8),
          };
        });

        if (screenshotDir) {
          await page.screenshot({
            path: path.join(screenshotDir, `screen-${screen.id}-${vp.name}.png`),
            fullPage: true,
          });
        }

        const check = {
          screen: screen.id,
          path: screen.path,
          viewport: vp.name,
          docOverflow: metrics.docScrollW > metrics.vw || metrics.bodyScrollW > metrics.vw,
          elementOverflowCount: metrics.overflowingElements.length,
          overflowingElements: metrics.overflowingElements,
          bodyBgOk: metrics.bodyBg === "rgb(247, 247, 248)",
          bodyColorOk: metrics.bodyColor === "rgb(17, 17, 17)",
          cardRadiusOk: metrics.cardRadius === "15px",
          cardBgOk: metrics.cardBg === "rgb(255, 255, 255)",
          primaryBtnOk: metrics.primaryBtnBg === "rgb(24, 24, 24)",
          dangerBtnOk: screen.id !== "08" || metrics.dangerBtnBg === "rgb(169, 53, 76)",
          successBadgeOk:
            screen.id !== "08" ||
            (metrics.successBadgeBg === "rgb(234, 247, 241)" &&
              metrics.successBadgeColor === "rgb(20, 121, 75)"),
          pageErrors: [...pageErrors],
          smallTouchTargets: metrics.smallTouchTargets,
        };
        report.viewportChecks.push(check);

        if (check.docOverflow || check.elementOverflowCount > 0) {
          report.anomalies.push(
            `OVERFLOW on screen ${screen.id} (${vp.name}): doc=${metrics.docScrollW}/${metrics.vw}, elems=${JSON.stringify(metrics.overflowingElements)}`,
          );
        }
        if (
          !check.bodyBgOk ||
          !check.bodyColorOk ||
          !check.cardRadiusOk ||
          !check.cardBgOk ||
          !check.primaryBtnOk ||
          !check.dangerBtnOk ||
          !check.successBadgeOk
        ) {
          report.anomalies.push(
            `TOKEN_MISMATCH on screen ${screen.id} (${vp.name}): bg=${metrics.bodyBg}, color=${metrics.bodyColor}, cardRadius=${metrics.cardRadius}, cardBg=${metrics.cardBg}, primaryBtn=${metrics.primaryBtnBg}, dangerBtn=${metrics.dangerBtnBg}, successBadge=${metrics.successBadgeBg}/${metrics.successBadgeColor}`,
          );
        }
        if (check.pageErrors.length > 0) {
          report.anomalies.push(
            `PAGE_ERROR on screen ${screen.id} (${vp.name}): ${check.pageErrors.join("; ")}`,
          );
        }
      }

      await context.close();
    }

    // 4. Interactive forms & error-state verification at 390px (mobile) and 1440px (desktop)
    const interactiveCtx = await browser.newContext({ viewport: { width: 390, height: 844 } });
    await interactiveCtx.addCookies(cookiesToPlaywright(owner.cookie));
    const page = await interactiveCtx.newPage();

    // 4a. Screen 08 — Duplicate invitation error state
    await page.goto(`${BASE_URL}/app/equipe`, { waitUntil: "networkidle" });
    await page.getByLabel(/Adresse e-mail ou téléphone/i).fill(pendingEmail);
    await page.getByRole("button", { name: /Envoyer l'invitation/i }).click();
    const dupAlert = page.locator("main [role='alert']").first();
    await dupAlert.waitFor({ state: "visible", timeout: 10000 });
    const dupText = (await dupAlert.textContent())?.trim() ?? "";
    const dupAlertStyle = await dupAlert.evaluate((el) => {
      const s = getComputedStyle(el);
      return { bg: s.backgroundColor, color: s.color };
    });
    report.interactiveChecks.push({
      screen: "08",
      test: "Duplicate invitation error banner (409) + V0.4 danger styling",
      passed:
        dupText.length > 0 &&
        dupAlertStyle.bg === "rgb(253, 237, 239)" &&
        dupAlertStyle.color === "rgb(169, 53, 76)",
      message: `${dupText} (${dupAlertStyle.bg} / ${dupAlertStyle.color})`,
    });

    if (screenshotDir) {
      await page.screenshot({
        path: path.join(screenshotDir, "screen-08-error-state-390px.png"),
        fullPage: true,
      });
    }

    // 4b. Screen 17 — Create custom role + verify DEC-039 locked section + duplicate role error
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`${BASE_URL}/app/roles`, { waitUntil: "networkidle" });
    await page.getByLabel(/Libellé du rôle/i).fill("Maître d'hôtel");
    await page.getByLabel(/Code technique/i).fill("maitre_hotel");
    await page.getByRole("button", { name: /Créer le rôle personnalisé/i }).click();
    await page.getByText(/Rôle personnalisé « Maître d'hôtel » créé/i).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    const protectedVisible = await page.getByText("ownership:transfer").isVisible();
    report.interactiveChecks.push({
      screen: "17",
      test: "Create custom Premium role & verify DEC-039 locked section",
      passed: protectedVisible,
      message: "Rôle créé et ownership:transfer affiché en section verrouillée",
    });

    // Duplicate role error
    await page.getByLabel(/Libellé du rôle/i).fill("Doublon");
    await page.getByLabel(/Code technique/i).fill("maitre_hotel");
    await page.getByRole("button", { name: /Créer le rôle personnalisé/i }).click();
    const dupRoleAlert = page.locator("main [role='alert']").first();
    await dupRoleAlert.waitFor({ state: "visible", timeout: 10000 });
    const dupRoleText = (await dupRoleAlert.textContent())?.trim() ?? "";
    report.interactiveChecks.push({
      screen: "17",
      test: "Duplicate custom role error banner (409)",
      passed: dupRoleText.length > 0,
      message: dupRoleText,
    });

    // 4c. Screen 07 — Wrong TOTP error state -> valid TOTP transfer -> revoke
    await page.goto(`${BASE_URL}/app/transfert-propriete`, { waitUntil: "networkidle" });
    await page.getByLabel(/Mot de passe actuel/i).fill(password);
    await page.getByLabel(/Code de votre application TOTP/i).fill("000000");
    await page.getByRole("button", { name: /Vérifier et initier le transfert/i }).click();
    const badTotpAlert = page.locator("main [role='alert']").first();
    await badTotpAlert.waitFor({ state: "visible", timeout: 10000 });
    const badTotpText = (await badTotpAlert.textContent())?.trim() ?? "";
    report.interactiveChecks.push({
      screen: "07",
      test: "Invalid TOTP error banner (403 SEC-004)",
      passed: /TOTP/i.test(badTotpText),
      message: badTotpText,
    });

    if (screenshotDir) {
      await page.screenshot({
        path: path.join(screenshotDir, "screen-07-error-state-1440px.png"),
        fullPage: true,
      });
    }

    await page.getByLabel(/Mot de passe actuel/i).fill(password);
    await page.getByLabel(/Code de votre application TOTP/i).fill(generateTotp(owner.secret));
    await page.getByRole("button", { name: /Vérifier et initier le transfert/i }).click();
    await page.getByText(/Demande de transfert créée/i).first().waitFor({
      state: "visible",
      timeout: 10000,
    });

    await page.getByRole("button", { name: /Révoquer la demande/i }).click();
    await page.getByText(/Demande de transfert révoquée/i).first().waitFor({
      state: "visible",
      timeout: 10000,
    });
    report.interactiveChecks.push({
      screen: "07",
      test: "Valid TOTP initiation (48h) + Revocation flow",
      passed: true,
      message: "Initiation 48h TOTP et révocation validées dans le navigateur",
    });

    await interactiveCtx.close();

    console.log(JSON.stringify(report, null, 2));

    if (report.anomalies.length > 0) {
      console.error("VISUAL_ANOMALIES_DETECTED:", report.anomalies);
      process.exit(1);
    }
    if (report.interactiveChecks.some((c) => !c.passed)) {
      console.error("INTERACTIVE_CHECK_FAILED");
      process.exit(1);
    }

    console.log(
      "OK — TESTS VISUELS PLAYWRIGHT L02 PASSÉS (Écrans 07, 08, 17 × 360/390/768/1440 px : 0 overflow, tokens V0.4 conformes, formulaires & erreurs validés).",
    );
  } finally {
    if (browser) await browser.close().catch(() => undefined);

    // Cleanup synthetic test records from restaurant_os_test
    const c = await migratorPool.connect().catch(() => null);
    if (c) {
      try {
        await c.query("BEGIN");
        for (const t of [
          "ownership_recovery_cases",
          "ownership_transfers",
          "invitations",
          "role_permissions",
          "roles",
          "memberships",
          "security_events",
          "audit_logs",
          "restaurants",
          "organizations",
        ]) {
          await c.query(`ALTER TABLE ${t} NO FORCE ROW LEVEL SECURITY`);
        }
        if (createdRestId) {
          await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [createdRestId]);
          await c.query(`DELETE FROM restaurants WHERE id = $1`, [createdRestId]);
        }
        if (createdOrgId) {
          await c.query(`DELETE FROM organizations WHERE id = $1`, [createdOrgId]);
        }
        if (createdUserIds.length > 0) {
          await c.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [createdUserIds]);
        }
        for (const t of [
          "ownership_recovery_cases",
          "ownership_transfers",
          "invitations",
          "role_permissions",
          "roles",
          "memberships",
          "security_events",
          "audit_logs",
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
    if (serverLogs.trim().length > 0 && process.exitCode) {
      console.error("Server logs:", serverLogs.slice(-1500));
    }
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
