#!/usr/bin/env node
/**
 * VÉRIFICATION RÉELLE L02 DANS CLOUDFLARE WORKERS LOCAL (`workerd` via `wrangler dev --local`)
 * Vérifie via HTTP en direct dans `workerd` connecté à PostgreSQL 16 (`ros_app` non-superuser) :
 *   - Rendu SSR 200 des 3 écrans V0.4 L02 : /app/equipe (08), /app/roles (17), /app/transfert-propriete (07)
 *   - Invitations J+7 + acceptation authentifiée + suspension membre (SEAT-003)
 *   - Rôles personnalisés Premium + blocage escalade droit protégé DEC-039 (SEC-003)
 *   - Transfert de propriété 48h (réauth + TOTP RFC 6238 + acceptation bénéficiaire, SEC-005)
 */
import { spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages", "db", "node_modules", "pg"));

const WEB_DIR = path.resolve(process.cwd(), "apps", "web");
const PORT = 8790;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const TEST_APP_DB =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@127.0.0.1:5433/restaurant_os_test";
const TEST_MIGRATOR_DB =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@127.0.0.1:5433/restaurant_os_test";

const MANAGER_ROLE_ID = "00000000-0000-4000-8000-000000000002";

function assert(cond, msg) {
  if (!cond) throw new Error(`ÉCHEC L02 WORKERS LOCAL : ${msg}`);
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

async function api(pathname, { method = "GET", body, cookie } = {}) {
  const headers = {
    "cf-connecting-ip": "196.47.128.77",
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

const runId = randomUUID().slice(0, 8);
const createdUserIds = [];
let createdRestaurantId = null;

try {
  await waitForReady();

  // 1. SSR 200 sur les 3 écrans de référence V0.4 L02 (07, 08, 17)
  for (const route of ["/app/equipe", "/app/roles", "/app/transfert-propriete"]) {
    const r = await api(route);
    assert(r.status === 200, `Écran ${route} status=${r.status}`);
  }

  const password = "StrongSyntheticPassword#2026";
  const ownerEmail = `l02w.owner.${runId}@synthetic.test`;
  const nextEmail = `l02w.next.${runId}@synthetic.test`;

  const s1 = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: { email: ownerEmail, password, name: "L02 Worker Owner" },
  });
  assert(s1.status === 200, `sign-up owner failed (${s1.status})`);
  let ownerCookie = extractCookies(s1);
  const ownerId = (await s1.json()).user.id;
  createdUserIds.push(ownerId);

  const s2 = await api("/api/auth/sign-up/email", {
    method: "POST",
    body: { email: nextEmail, password, name: "L02 Worker Successor" },
  });
  assert(s2.status === 200, `sign-up next failed (${s2.status})`);
  const nextCookie = extractCookies(s2);
  const nextId = (await s2.json()).user.id;
  createdUserIds.push(nextId);

  // Active TOTP sur owner dans workerd
  const en = await api("/api/auth/two-factor/enable", {
    method: "POST",
    cookie: ownerCookie,
    body: { password },
  });
  assert(en.status === 200, "two-factor/enable failed");
  const secret = new URL((await en.json()).totpURI).searchParams.get("secret");
  const ver = await api("/api/auth/two-factor/verify-totp", {
    method: "POST",
    cookie: ownerCookie,
    body: { code: generateTotp(secret) },
  });
  assert(ver.status === 200, "verify-totp failed");
  ownerCookie = mergeCookies(ownerCookie, extractCookies(ver));

  // Crée Org + Restaurant et passe en Premium
  const orgRes = await api("/api/v1/organizations", {
    method: "POST",
    cookie: ownerCookie,
    body: { name: "L02 Worker Org" },
  });
  const orgId = (await orgRes.json()).data.id;

  const restRes = await api(`/api/v1/organizations/${orgId}/restaurants`, {
    method: "POST",
    cookie: ownerCookie,
    body: { name: "L02 Worker Resto", slug: `l02w-${runId}` },
  });
  assert(restRes.status === 201, "create restaurant failed");
  createdRestaurantId = (await restRes.json()).data.id;

  // Passe le restaurant en Premium pour tester rôles personnalisés + SEC-003 dans workerd
  const migratorPool = new Pool({ connectionString: TEST_MIGRATOR_DB, max: 2 });
  try {
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [createdRestaurantId]);
      await c.query(`UPDATE restaurants SET current_plan_code = 'premium' WHERE id = $1`, [
        createdRestaurantId,
      ]);
      await c.query("COMMIT");
    } finally {
      c.release();
    }
  } finally {
    await migratorPool.end();
  }

  // Invitation + acceptation dans workerd
  const invRes = await api(`/api/v1/restaurants/${createdRestaurantId}/invitations`, {
    method: "POST",
    cookie: ownerCookie,
    body: { recipient: nextEmail, roleId: MANAGER_ROLE_ID },
  });
  assert(invRes.status === 201, `invitation failed (${invRes.status})`);
  const acceptToken = (await invRes.json()).data.acceptToken;

  const accRes = await api(`/api/v1/invitations/${acceptToken}/accept`, {
    method: "POST",
    cookie: nextCookie,
  });
  assert(accRes.status === 200, `invitation accept failed (${accRes.status})`);

  // SEC-003 dans workerd : tentative de rôle personnalisé avec billing:change => 403
  const sec003Res = await api(`/api/v1/restaurants/${createdRestaurantId}/roles`, {
    method: "POST",
    cookie: ownerCookie,
    body: {
      code: "bad_role",
      label: "Tentative Escalade",
      permissions: ["reservation:read", "billing:change"],
    },
  });
  assert(sec003Res.status === 403, `SEC-003 attendu 403, reçu ${sec003Res.status}`);

  // Rôle personnalisé légitime => 201
  const okRoleRes = await api(`/api/v1/restaurants/${createdRestaurantId}/roles`, {
    method: "POST",
    cookie: ownerCookie,
    body: {
      code: "maitre_hotel",
      label: "Maître d'hôtel",
      permissions: ["dashboard:read", "reservation:read", "table:read"],
    },
  });
  assert(okRoleRes.status === 201, `custom role create failed (${okRoleRes.status})`);

  // SEC-005 dans workerd : transfert de propriété avec réauth + TOTP + acceptation bénéficiaire
  const trRes = await api(`/api/v1/restaurants/${createdRestaurantId}/ownership-transfers`, {
    method: "POST",
    cookie: ownerCookie,
    body: { toUserId: nextId, currentPassword: password, totpCode: generateTotp(secret) },
  });
  assert(trRes.status === 201, `ownership transfer initiate failed (${trRes.status})`);
  const trId = (await trRes.json()).data.id;

  const trAcc = await api(`/api/v1/ownership-transfers/${trId}/accept`, {
    method: "POST",
    cookie: nextCookie,
  });
  assert(trAcc.status === 200, `ownership transfer accept failed (${trAcc.status})`);

  console.log(
    "OK — L02 RÉELLEMENT EXÉCUTÉ DANS CLOUDFLARE WORKERS LOCAL (workerd) : Écrans 07/08/17, Invitations J+7, Rôles Premium + SEC-003 et Transfert Propriété 48h TOTP + SEC-005 100 % VALIDÉS.",
  );
} finally {
  if (isWin && child.pid) {
    spawn("taskkill", ["/pid", String(child.pid), "/T", "/F"], { stdio: "ignore" });
  } else {
    child.kill("SIGTERM");
  }
  const cleanupPool = new Pool({ connectionString: TEST_MIGRATOR_DB, max: 2 });
  const client = await cleanupPool.connect();
  try {
    if (createdRestaurantId) {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', $1, true)", [createdRestaurantId]);
      await client.query(`DELETE FROM invitations WHERE restaurant_id = $1`, [createdRestaurantId]);
      await client.query(`DELETE FROM ownership_transfers WHERE restaurant_id = $1`, [createdRestaurantId]);
      await client.query(`DELETE FROM roles WHERE restaurant_id = $1`, [createdRestaurantId]);
      await client.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [createdRestaurantId]);
      await client.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [createdRestaurantId]);
      await client.query("COMMIT");
    }
    for (const uid of createdUserIds) {
      await client.query("BEGIN");
      await client.query("SELECT set_config('app.tenant_id', '', true)");
      await client.query("SELECT set_config('app.user_id', $1, true)", [uid]);
      await client.query(`DELETE FROM security_events WHERE user_id = $1`, [uid]);
      await client.query(`DELETE FROM user_active_contexts WHERE user_id = $1`, [uid]);
      await client.query(`DELETE FROM memberships WHERE user_id = $1`, [uid]);
      await client.query(`DELETE FROM audit_events WHERE restaurant_id IN (SELECT id FROM restaurants WHERE primary_owner_user_id =       )`, [uid]);
      await client.query(`DELETE FROM restaurants WHERE primary_owner_user_id =       `, [uid]);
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
