#!/usr/bin/env node
/**
 * VÉRIFICATION RÉELLE L01 DANS CLOUDFLARE WORKERS LOCAL (`workerd` via `wrangler dev --local`)
 * Exigence Lot 1 #6 :
 *   - Better Auth (sign-up, sessions, TOTP RFC 6238, codes de secours) dans le runtime `workerd`.
 *   - Driver PostgreSQL compatible transactions (`BEGIN / SET LOCAL / COMMIT`) et `FORCE RLS` (`ros_app`).
 *   - Parcours /api/v1/me, organisations, restaurants et test de sécurité SEC-001 live via HTTP dans `workerd`.
 *   - Zéro compte Cloudflare, zéro déploiement, zéro donnée réelle.
 */
import { spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages", "db", "node_modules", "pg"));

const WEB_DIR = path.resolve(process.cwd(), "apps", "web");
const PORT = 8789;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TEST_APP_DB =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@127.0.0.1:5433/restaurant_os_test";
const TEST_MIGRATOR_DB =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@127.0.0.1:5433/restaurant_os_test";

function assert(cond, msg) {
  if (!cond) throw new Error(`ÉCHEC L01 WORKERS LOCAL : ${msg}`);
}

function base32Decode(input) {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = input.replace(/=+$/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes = [];
  for (const ch of cleaned) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) throw new Error(`Base32 char invalide: ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotp(secret) {
  const counter = Math.floor(Date.now() / 1000 / 30);
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", base32Decode(secret)).update(buf).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const code =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

function extractCookies(res) {
  const raw = res.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

function mergeCookies(a, b) {
  const map = new Map();
  for (const src of [a, b]) {
    for (const part of src.split(";").map((s) => s.trim()).filter(Boolean)) {
      const idx = part.indexOf("=");
      if (idx > 0) map.set(part.slice(0, idx), part.slice(idx + 1));
    }
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

const isWin = process.platform === "win32";
const wranglerArgs = [
  "exec",
  "wrangler",
  "dev",
  "--local",
  "--config",
  "dist/server/wrangler.json",
  "--port",
  String(PORT),
  "--ip",
  "127.0.0.1",
  "--var",
  `DATABASE_URL_APP:${TEST_APP_DB}`,
  "--var",
  `BETTER_AUTH_URL:${BASE_URL}`,
  "--var",
  "BETTER_AUTH_SECRET:local-only-synthetic-secret-minimum-32-chars-0000",
  "--var",
  "APP_ENV:test",
];

const child = spawn(
  isWin ? "cmd.exe" : "pnpm",
  isWin ? ["/c", "pnpm", ...wranglerArgs] : wranglerArgs,
  {
    cwd: WEB_DIR,
    stdio: ["ignore", "pipe", "pipe"],
    env: { ...process.env, WRANGLER_SEND_METRICS: "false" },
  },
);

let workerLogs = "";
child.stdout.on("data", (d) => {
  workerLogs += d.toString();
});
child.stderr.on("data", (d) => {
  workerLogs += d.toString();
});

async function waitForReady(timeoutMs = 25_000) {
  const started = Date.now();
  while (Date.now() - started < timeoutMs) {
    if (child.exitCode !== null) {
      throw new Error(`wrangler dev arrêté prématurément (${child.exitCode}).\n${workerLogs}`);
    }
    try {
      const res = await fetch(`${BASE_URL}/api/v1/health`);
      if (res.status === 200) return;
    } catch {
      // en attente
    }
    await new Promise((r) => setTimeout(r, 400));
  }
  throw new Error(`Timeout démarrage worker local.\n${workerLogs}`);
}

const runId = randomUUID().slice(0, 8);
const createdUserIds = [];

async function api(pathname, { method = "GET", body, cookie } = {}) {
  const headers = {
    "cf-connecting-ip": "196.47.128.99",
    origin: BASE_URL,
  };
  if (body !== undefined) headers["content-type"] = "application/json";
  if (cookie) headers.cookie = cookie;
  return fetch(`${BASE_URL}${pathname}`, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
}

try {
  await waitForReady();

  // 1. Vérifie le rendu SSR de toutes les pages L01 dans workerd
  for (const route of ["/", "/connexion", "/inscription", "/app", "/app/onboarding"]) {
    const r = await api(route);
    assert(r.status === 200, `Page ${route} status=${r.status}\n${workerLogs}`);
  }

  const password = "StrongSyntheticPassword#2026";
  const emailA = `wrk.a.${runId}@synthetic.test`;
  const emailB = `wrk.b.${runId}@synthetic.test`;

  // 2. Better Auth sign-up dans Cloudflare Workers local
  const signUpA = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: { email: emailA, password, name: "Worker Owner A" },
  });
  const signUpAText = await signUpA.text();
  assert(signUpA.status === 200, `sign-up A failed (${signUpA.status}): ${signUpAText}\n${workerLogs}`);
  let cookieA = extractCookies(signUpA);
  createdUserIds.push(JSON.parse(signUpAText).user.id);

  const signUpB = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: { email: emailB, password, name: "Worker Owner B" },
  });
  const signUpBText = await signUpB.text();
  assert(signUpB.status === 200, `sign-up B failed (${signUpB.status}): ${signUpBText}`);
  const cookieB = extractCookies(signUpB);
  createdUserIds.push(JSON.parse(signUpBText).user.id);

  // 3. Better Auth 2FA TOTP + codes de secours dans Cloudflare Workers local
  const enable2Fa = await api("/api/auth/two-factor/enable", {
    method: "POST",
    cookie: cookieA,
    body: { password },
  });
  assert(enable2Fa.status === 200, `two-factor/enable failed (${enable2Fa.status})`);
  const twoFaJson = await enable2Fa.json();
  assert(twoFaJson.backupCodes?.length === 10, "10 backup codes attendus");
  const secretA = new URL(twoFaJson.totpURI).searchParams.get("secret");

  const verifyTotp = await api("/api/auth/two-factor/verify-totp", {
    method: "POST",
    cookie: cookieA,
    body: { code: generateTotp(secretA) },
  });
  assert(verifyTotp.status === 200, `verify-totp failed (${verifyTotp.status})`);
  cookieA = mergeCookies(cookieA, extractCookies(verifyTotp));

  await api("/api/auth/sign-out", { method: "POST", cookie: cookieA, body: {} });
  const signInA = await api("/api/auth/sign-in/email", {
    method: "POST",
    body: { email: emailA, password },
  });
  const signInAData = await signInA.json();
  assert(signInAData.twoFactorRedirect === true, "twoFactorRedirect attendu au login");
  const pending2FaCookie = extractCookies(signInA);

  const backupVerify = await api("/api/auth/two-factor/verify-backup-code", {
    method: "POST",
    cookie: pending2FaCookie,
    body: { code: twoFaJson.backupCodes[0] },
  });
  assert(backupVerify.status === 200, `verify-backup-code failed (${backupVerify.status})`);
  cookieA = mergeCookies(pending2FaCookie, extractCookies(backupVerify));

  // 4. Organisations + Restaurants + Transactions PostgreSQL RLS dans workerd
  const orgARes = await api("/api/v1/organizations", {
    method: "POST",
    cookie: cookieA,
    body: { name: "Worker Org A" },
  });
  assert(orgARes.status === 201, `org A create failed (${orgARes.status})`);
  const orgA = (await orgARes.json()).data;

  const restARes = await api(`/api/v1/organizations/${orgA.id}/restaurants`, {
    method: "POST",
    cookie: cookieA,
    body: { name: "Worker Resto A", slug: `wrk-a-${runId}`, timezone: "Africa/Abidjan" },
  });
  assert(restARes.status === 201, `resto A create failed (${restARes.status})`);
  const restA = (await restARes.json()).data;

  const orgBRes = await api("/api/v1/organizations", {
    method: "POST",
    cookie: cookieB,
    body: { name: "Worker Org B" },
  });
  assert(orgBRes.status === 201, `org B create failed (${orgBRes.status})`);
  const orgB = (await orgBRes.json()).data;

  const restBRes = await api(`/api/v1/organizations/${orgB.id}/restaurants`, {
    method: "POST",
    cookie: cookieB,
    body: { name: "Worker Secret B", slug: `wrk-b-${runId}`, timezone: "Africa/Abidjan" },
  });
  assert(restBRes.status === 201, `resto B create failed (${restBRes.status})`);
  const restB = (await restBRes.json()).data;

  // 5. GET /api/v1/me & SEC-001 en direct dans Cloudflare Workers (workerd)
  const meA = await api("/api/v1/me", { cookie: cookieA });
  assert(meA.status === 200, `GET /api/v1/me failed (${meA.status})`);
  const meAData = (await meA.json()).data;
  assert(meAData.user.twoFactorEnabled === true, "twoFactorEnabled doit être true");
  assert(meAData.activeRestaurantId === restA.id, "activeRestaurantId doit être restA");

  const crossRead = await api(`/api/v1/restaurants/${restB.id}`, { cookie: cookieA });
  assert(crossRead.status === 404, `SEC-001 crossRead attendu 404, reçu ${crossRead.status}`);
  const crossReadBody = await crossRead.text();
  assert(!crossReadBody.includes("Worker Secret B"), "SEC-001 fuite détectée dans crossRead");

  const crossSwitch = await api("/api/v1/me/active-restaurant", {
    method: "POST",
    cookie: cookieA,
    body: { restaurantId: restB.id },
  });
  assert(crossSwitch.status === 403, `SEC-001 crossSwitch attendu 403, reçu ${crossSwitch.status}`);

  console.log(
    "OK — L01 RÉELLEMENT EXÉCUTÉ DANS CLOUDFLARE WORKERS LOCAL (workerd) : Better Auth + TOTP + Backup Codes + PG Transactions/RLS (ros_app) + /api/v1/me + SEC-001 100 % VALIDÉS.",
  );
} finally {
  if (isWin && child.pid) {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
  if (createdUserIds.length > 0) {
    const cleanupPool = new Pool({ connectionString: TEST_MIGRATOR_DB, max: 2 });
    const client = await cleanupPool.connect();
    try {
      for (const uid of createdUserIds) {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', '', true)");
        await client.query("SELECT set_config('app.user_id', $1, true)", [uid]);
        await client.query(
          `DELETE FROM security_events WHERE user_id = $1 OR restaurant_id IN (SELECT id FROM restaurants WHERE primary_owner_user_id = $1)`,
          [uid],
        );
        await client.query(`DELETE FROM user_active_contexts WHERE user_id = $1`, [uid]);
        await client.query(`DELETE FROM memberships WHERE user_id = $1`, [uid]);
        await client.query(`DELETE FROM audit_events WHERE restaurant_id IN (SELECT id FROM restaurants WHERE primary_owner_user_id =         )`, [uid]);
        await client.query(`DELETE FROM restaurants WHERE primary_owner_user_id =         `, [uid]);
        await client.query(`DELETE FROM organizations WHERE created_by_user_id = $1`, [uid]);
        await client.query(`DELETE FROM auth_user WHERE id = $1`, [uid]);
        await client.query("COMMIT");
      }
    } catch {
      await client.query("ROLLBACK").catch(() => undefined);
    } finally {
      client.release();
      await cleanupPool.end();
    }
  }
}
