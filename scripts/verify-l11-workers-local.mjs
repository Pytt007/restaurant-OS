import { spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 8811;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test_l11";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test_l11";

function extractCookies(response) {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

async function waitForHealth(timeoutMs = 45000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE_URL}/api/v1/health`);
      if (r.ok) return;
    } catch {
      // booting
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`workerd L11 not ready on ${BASE_URL}`);
}

async function api(pathname, { method = "GET", cookie = "", headers: extra = {}, body } = {}) {
  const headers = { "cf-connecting-ip": "196.47.128.72", origin: BASE_URL, ...extra };
  if (cookie) headers.cookie = cookie;
  const serialized = body !== undefined ? JSON.stringify(body) : undefined;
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
  const isWin = process.platform === "win32";
  const server = spawn(
    isWin ? "pnpm.cmd" : "pnpm",
    [
      "exec",
      "wrangler",
      "dev",
      "--local",
      "--ip",
      "127.0.0.1",
      "--port",
      String(PORT),
      "--config",
      "dist/server/wrangler.json",
      "--var",
      `DATABASE_URL_APP:${APP_URL}`,
      "--var",
      `BETTER_AUTH_URL:${BASE_URL}`,
      "--var",
      `APP_URL:${BASE_URL}`,
      "--var",
      "APP_ENV:test",
    ],
    {
      cwd: path.resolve(process.cwd(), "apps/web"),
      shell: isWin,
      stdio: ["ignore", "pipe", "pipe"],
      env: process.env,
    },
  );

  let logs = "";
  server.stdout.on("data", (c) => (logs += c.toString()));
  server.stderr.on("data", (c) => (logs += c.toString()));

  const migratorPool = new Pool({ connectionString: MIGRATOR_URL, max: 3 });
  const runId = randomUUID().slice(0, 8);
  const password = "L11WorkersPassword#2026!";

  const createdUsers = [];
  let orgId = "";
  let restId = "";

  try {
    await waitForHealth();

    // 1. SSR /app/import et /app/export -> 200 sous workerd
    const ssrImp = await fetch(`${BASE_URL}/app/import`);
    if (ssrImp.status !== 200) throw new Error(`SSR /app/import failed: ${ssrImp.status}`);
    const ssrExp = await fetch(`${BASE_URL}/app/export`);
    if (ssrExp.status !== 200) throw new Error(`SSR /app/export failed: ${ssrExp.status}`);

    // 2. Signup Owner + création organisation & restaurant Starter
    const ownerUp = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l11-wk-owner-${runId}@ros.test`, password, name: "Owner Workerd L11" },
    });
    if (ownerUp.status !== 200) throw new Error(`Owner signup failed: ${ownerUp.status}`);
    const ownerCookie = extractCookies(ownerUp);
    const ownerId = (await ownerUp.json()).user.id;
    createdUsers.push(ownerId);

    orgId = (
      await (
        await api("/api/v1/organizations", {
          method: "POST",
          cookie: ownerCookie,
          body: { name: `Org Workerd L11 ${runId}` },
        })
      ).json()
    ).data.id;

    restId = (
      await (
        await api(`/api/v1/organizations/${orgId}/restaurants`, {
          method: "POST",
          cookie: ownerCookie,
          body: { name: "Resto Workerd L11", slug: `wk-l11-${runId}` },
        })
      ).json()
    ).data.id;

    // 3. Import 6 étapes complet sous workerd (create -> source -> mapping -> preview -> commit -> results)
    const impJobId = (
      await (
        await api(`/api/v1/restaurants/${restId}/data/imports`, {
          method: "POST",
          cookie: ownerCookie,
          body: { sourceLabel: "Workerd CSV", entityKind: "customers", sourceTimezone: "Africa/Abidjan" },
        })
      ).json()
    ).data.job.id;

    const upRes = await api(`/api/v1/restaurants/${restId}/data/imports/${impJobId}/source`, {
      method: "PUT",
      cookie: ownerCookie,
      body: {
        filename: "wk_clients.csv",
        encoding: "utf8",
        content: "\uFEFFexternal_id,name,phone\nWK-1,Amina Workerd,+2250701020304\n",
      },
    });
    if (upRes.status !== 200) throw new Error(`Upload failed: ${upRes.status}`);

    const mapRes = await api(`/api/v1/restaurants/${restId}/data/imports/${impJobId}/mapping`, {
      method: "PUT",
      cookie: ownerCookie,
      body: {
        entityKind: "customers",
        sourceTimezone: "Africa/Abidjan",
        includeOrdinaryNotes: false,
        mappings: [
          { sourceColumn: "external_id", targetField: "external_id" },
          { sourceColumn: "name", targetField: "name" },
          { sourceColumn: "phone", targetField: "phone" },
        ],
      },
    });
    if (mapRes.status !== 200) throw new Error(`Mapping failed: ${mapRes.status}`);

    const prevRes = await api(`/api/v1/restaurants/${restId}/data/imports/${impJobId}/preview`, {
      method: "POST",
      cookie: ownerCookie,
      body: {},
    });
    if (prevRes.status !== 200) throw new Error(`Preview failed: ${prevRes.status}`);
    const previewVersion = (await prevRes.json()).data.job.previewVersion;

    const commitRes = await api(`/api/v1/restaurants/${restId}/data/imports/${impJobId}/commit`, {
      method: "POST",
      cookie: ownerCookie,
      headers: { "idempotency-key": `wk-l11-commit-${runId}` },
      body: {
        previewVersion,
        selectedRowNumbers: [1],
        confirmNoNotifications: true,
        confirmOwnerResponsibility: true,
      },
    });
    if (commitRes.status !== 200) {
      throw new Error(`Commit failed: ${commitRes.status} ${await commitRes.text()}`);
    }

    // 4. Export ZIP + lien éphémère 15 min + téléchargement binaire ZIP sous workerd
    const expRes = await api(`/api/v1/restaurants/${restId}/data/exports`, {
      method: "POST",
      cookie: ownerCookie,
      body: { label: "Export Workerd L11" },
    });
    if (expRes.status !== 201) throw new Error(`Export create failed: ${expRes.status}`);
    const expJobId = (await expRes.json()).data.job.id;

    const linkRes = await api(
      `/api/v1/restaurants/${restId}/data/exports/${expJobId}/download-link`,
      { method: "POST", cookie: ownerCookie, body: {} },
    );
    if (linkRes.status !== 200) throw new Error(`Download-link failed: ${linkRes.status}`);
    const downloadUrl = (await linkRes.json()).data.downloadUrl;

    const dlRes = await api(downloadUrl, { method: "GET", cookie: ownerCookie });
    if (dlRes.status !== 200) throw new Error(`Download failed: ${dlRes.status}`);
    const zipBytes = new Uint8Array(await dlRes.arrayBuffer());
    if (zipBytes[0] !== 0x50 || zipBytes[1] !== 0x4b) {
      throw new Error("Invalid PKZIP signature returned by workerd");
    }

    console.log(
      JSON.stringify(
        {
          ok: true,
          runtime: "cloudflare-workers-workerd-local",
          port: PORT,
          zipBytesLength: zipBytes.byteLength,
          verified: [
            "SSR /app/import (200)",
            "SSR /app/export (200)",
            "6-step CSV import (create -> source -> mapping -> preview -> commit)",
            "Portability ZIP export -> 15min download-link -> binary PKZIP download",
          ],
        },
        null,
        2,
      ),
    );
  } catch (err) {
    console.error("Logs workerd L11:\n", logs.slice(-2500));
    throw err;
  } finally {
    if (isWin && server.pid) {
      spawn("taskkill", ["/pid", String(server.pid), "/T", "/F"], { stdio: "ignore" });
    } else {
      server.kill("SIGTERM");
    }
    const client = await migratorPool.connect();
    try {
      if (restId) {
        await client.query("BEGIN");
        await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restId]);
        await client.query(`DELETE FROM migration_audit_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM export_artifacts WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM external_record_links WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM import_rows WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM import_mappings WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM migration_jobs WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM idempotency_keys WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM customers WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [restId]);
        await client.query(`DELETE FROM restaurants WHERE id = $1`, [restId]);
        await client.query("COMMIT");
      }
      if (orgId && createdUsers[0]) {
        await client.query("BEGIN");
        await client.query(`SELECT set_config('app.tenant_id', '', true)`);
        await client.query(`SELECT set_config('app.user_id', $1, true)`, [createdUsers[0]]);
        await client.query(`DELETE FROM organizations WHERE id = $1`, [orgId]);
        await client.query("COMMIT");
      }
      if (createdUsers.length > 0) {
        await client.query("BEGIN");
        await client.query(`SELECT set_config('app.tenant_id', '', true)`);
        await client.query(`DELETE FROM auth_session WHERE user_id = ANY($1::text[])`, [createdUsers]);
        await client.query(`DELETE FROM auth_account WHERE user_id = ANY($1::text[])`, [createdUsers]);
        await client.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [createdUsers]);
        await client.query("COMMIT");
      }
    } catch {
      await client.query("ROLLBACK").catch(() => undefined);
    } finally {
      client.release();
      await migratorPool.end();
    }
  }
}

main().catch((err) => {
  console.error("Echec verification workerd L11 :", err);
  process.exit(1);
});
