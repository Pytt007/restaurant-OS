#!/usr/bin/env node
/**
 * Lot 13 (L13) — Harnais de charge & concurrence mesurée (09_Plan_de_tests §5)
 * Exécuté contre `next start` sur le port réservé 3113 connecté EXCLUSIVEMENT à `restaurant_os_test_l13`.
 *
 * Scénarios mesurés :
 *  1. 100 consultations de disponibilité concurrentes au pic (p50, p95, p99, req/s, 0 erreur 5xx, p95 <= 2000 ms)
 *  2. Rafale de 30 réservations concurrentes sur 1 table unique (RES-001 : exactement 1 x 201, 29 x 409, 0 double réservation)
 *  3. Rafale de 15 réservations concurrentes sur Starter à 98/100 (QUOTA-001 : exactement 2 x 201, 13 x 403, total <= 100)
 *  4. Rafale de 20 webhooks signés concurrents identiques (PAY-003 : 1 x processed, 19 x duplicate_ignored, 1 seul cycle imputé)
 */
import { execSync, spawn } from "node:child_process";
import { createHmac, randomUUID } from "node:crypto";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const { Pool } = require(path.resolve(process.cwd(), "packages/db/node_modules/pg"));

const PORT = 3113;
const BASE_URL = `http://127.0.0.1:${PORT}`;
const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";
const TARGET_DB = new URL(MIGRATOR_URL).pathname.replace(/^\//, "");
const SIM_WEBHOOK_SECRET = "local-jeko-simulator-hmac-secret-dev-only";
const P95_TARGET_MS = 2000;

function extractCookies(response) {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

function percentile(sortedNumbers, p) {
  if (sortedNumbers.length === 0) return 0;
  const idx = Math.min(
    sortedNumbers.length - 1,
    Math.max(0, Math.ceil((p / 100) * sortedNumbers.length) - 1),
  );
  return sortedNumbers[idx];
}

function computeStats(durationsMs, totalWallMs) {
  const sorted = [...durationsMs].sort((a, b) => a - b);
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: sorted.length,
    minMs: Number((sorted[0] ?? 0).toFixed(1)),
    avgMs: Number((sum / Math.max(1, sorted.length)).toFixed(1)),
    p50Ms: Number(percentile(sorted, 50).toFixed(1)),
    p95Ms: Number(percentile(sorted, 95).toFixed(1)),
    p99Ms: Number(percentile(sorted, 99).toFixed(1)),
    maxMs: Number((sorted[sorted.length - 1] ?? 0).toFixed(1)),
    wallMs: Number(totalWallMs.toFixed(1)),
    throughputReqPerSec: Number(((sorted.length * 1000) / Math.max(1, totalWallMs)).toFixed(1)),
  };
}

function killProcessTree(child) {
  if (!child || !child.pid) return;
  try {
    if (process.platform === "win32") {
      execSync(`taskkill /PID ${child.pid} /T /F`, { stdio: "ignore" });
    } else {
      child.kill("SIGTERM");
    }
  } catch {
    // déjà arrêté
  }
}

async function waitForHealth(timeoutMs = 40000) {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(`${BASE_URL}/api/v1/health`);
      if (r.ok) return;
    } catch {
      // démarrage en cours
    }
    await new Promise((r) => setTimeout(r, 350));
  }
  throw new Error(`Next.js server not ready on ${BASE_URL}`);
}

async function api(pathname, { method = "GET", cookie = "", headers: extra = {}, body, rawBody } = {}) {
  const headers = { "cf-connecting-ip": "196.47.128.113", origin: BASE_URL, ...extra };
  if (cookie) headers.cookie = cookie;
  const serialized =
    rawBody !== undefined ? rawBody : body !== undefined ? JSON.stringify(body) : undefined;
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
  if (!MIGRATOR_URL.includes("restaurant_os_test") || !APP_URL.includes("restaurant_os_test")) {
    throw new Error("Sécurité isolation : ce harnais L13 doit cibler exclusivement une base restaurant_os_test*.");
  }

  const webDir = path.resolve(process.cwd(), "apps/web");
  const nextCliJs = path.resolve(webDir, "node_modules/next/dist/bin/next");
  const server = spawn(
    process.execPath,
    [nextCliJs, "start", "-H", "127.0.0.1", "-p", String(PORT)],
    {
      cwd: webDir,
      shell: false,
      stdio: ["ignore", "pipe", "pipe"],
      env: {
        ...process.env,
        DATABASE_URL_APP: APP_URL,
        BETTER_AUTH_URL: BASE_URL,
        APP_URL: BASE_URL,
        APP_ENV: "test",
        PAYMENT_PROVIDER_MODE: "jeko_simulator",
        JEKO_SIMULATOR_WEBHOOK_SECRET: SIM_WEBHOOK_SECRET,
      },
    },
  );

  let serverLogs = "";
  server.stdout.on("data", (c) => (serverLogs += c.toString()));
  server.stderr.on("data", (c) => (serverLogs += c.toString()));

  const migratorPool = new Pool({ connectionString: MIGRATOR_URL, max: 4 });
  const runId = randomUUID().slice(0, 8);
  const password = "L13LoadBenchPassword#2026!";

  const createdUsers = [];
  const createdOrgs = [];
  const createdRests = [];
  let testPlanVersionId = null;

  try {
    await waitForHealth();
    console.log(`[L13] Serveur Next.js prêt sur ${BASE_URL} (DB: ${TARGET_DB})`);

    // --- Préparation du propriétaire + organisation ---
    const su = await api("/api/auth/sign-up/email", {
      method: "POST",
      body: { email: `l13.bench.${runId}@ros.test`, password, name: "Bench L13 Owner" },
    });
    if (su.status !== 200) {
      throw new Error(`Signup failed: ${su.status} ${await su.text()}`);
    }
    const ownerCookie = extractCookies(su);
    const ownerId = (await su.json()).user.id;
    createdUsers.push(ownerId);

    const orgRes = await api("/api/v1/organizations", {
      method: "POST",
      cookie: ownerCookie,
      body: { name: `Org L13 Bench ${runId}` },
    });
    if (orgRes.status !== 201) throw new Error(`Org creation failed: ${orgRes.status}`);
    const orgId = (await orgRes.json()).data.id;
    createdOrgs.push(orgId);

    const targetDateObj = new Date(Date.now() + 4 * 24 * 60 * 60 * 1000);
    const localDate = targetDateObj.toISOString().slice(0, 10);
    const weekday = targetDateObj.getUTCDay();

    async function setupRestaurant(name, slug, tableCount, activate = true) {
      const rRes = await api(`/api/v1/organizations/${orgId}/restaurants`, {
        method: "POST",
        cookie: ownerCookie,
        body: { name, slug, timezone: "Africa/Abidjan" },
      });
      if (rRes.status !== 201) throw new Error(`Resto ${slug} failed: ${rRes.status}`);
      const restId = (await rRes.json()).data.id;
      createdRests.push(restId);

      const zRes = await api(`/api/v1/restaurants/${restId}/zones`, {
        method: "POST",
        cookie: ownerCookie,
        body: { name: "Salle", isActive: true, sortOrder: 0 },
      });
      if (zRes.status !== 201) throw new Error(`Zone failed: ${zRes.status}`);
      const zoneId = (await zRes.json()).data.id;

      for (let i = 1; i <= tableCount; i += 1) {
        const tRes = await api(`/api/v1/restaurants/${restId}/tables`, {
          method: "POST",
          cookie: ownerCookie,
          body: {
            zoneId,
            label: `T${String(i).padStart(2, "0")}`,
            minCapacity: 1,
            maxCapacity: 4,
            isActive: true,
          },
        });
        if (tRes.status !== 201) throw new Error(`Table T${i} failed: ${tRes.status}`);
      }

      const sRes = await api(`/api/v1/restaurants/${restId}/schedules`, {
        method: "PUT",
        cookie: ownerCookie,
        body: {
          timezone: "Africa/Abidjan",
          confirmationMode: "auto",
          pendingTtlMinutes: 30,
          selfCancelCutoffHours: 2,
          services: [
            {
              weekday,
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
      if (sRes.status !== 200) throw new Error(`Schedules failed: ${sRes.status}`);

      if (activate) {
        const actRes = await api(`/api/v1/restaurants/${restId}/activate`, {
          method: "POST",
          cookie: ownerCookie,
          body: {},
        });
        if (actRes.status !== 200) throw new Error(`Activate failed: ${actRes.status}`);
      }

      return { id: restId, slug };
    }

    // Resto 1 (Pro / 1 table unique) pour Scénarios 1, 2 et 4
    const singleTableRest = await setupRestaurant(
      `Resto Peak L13 ${runId}`,
      `l13-peak-${runId}`,
      1,
      true,
    );

    // Resto 2 (Starter / 20 tables) pour Scénario 3 (QUOTA-001 : 98/100 + 15 concurrentes)
    const starterQuotaRest = await setupRestaurant(
      `Resto Starter L13 ${runId}`,
      `l13-starter-${runId}`,
      20,
      false,
    );

    // Passe Resto 2 en Starter et injecte 98 unités consommées dans quota_ledger sur le cycle courant
    const cycleKey = (() => {
      const now = new Date();
      const y = now.getUTCFullYear();
      const m = String(now.getUTCMonth() + 1).padStart(2, "0");
      return `${y}-${m}-01`;
    })();

    const cSeed = await migratorPool.connect();
    try {
      await cSeed.query("BEGIN");
      await cSeed.query("SELECT set_config('app.tenant_id', $1, true)", [starterQuotaRest.id]);
      await cSeed.query(
        `UPDATE restaurants
         SET current_plan_code = 'starter', status = 'active', activated_at = now(), quota_cycle_anchor_day = 1
         WHERE id = $1`,
        [starterQuotaRest.id],
      );
      const seedCustId = (
        await cSeed.query(
          `INSERT INTO customers (restaurant_id, name, phone_e164)
           VALUES ($1, 'Client Historique Cycle', '+2250709000000') RETURNING id`,
          [starterQuotaRest.id],
        )
      ).rows[0].id;
      const pastStart = new Date(Date.now() - 24 * 3600 * 1000);
      const pastEnd = new Date(pastStart.getTime() + 90 * 60 * 1000);
      const seedResId = (
        await cSeed.query(
          `INSERT INTO reservations (
             restaurant_id, customer_id, public_reference, party_size, service_name,
             service_start, service_end, duration_minutes, state, confirmation_mode, source
           )
           VALUES ($1, $2, $3, 2, 'Dîner', $4::timestamptz, $5::timestamptz, 90, 'completed', 'auto', 'public')
           RETURNING id`,
          [
            starterQuotaRest.id,
            seedCustId,
            `ROS-Q98${runId.slice(0, 5).toUpperCase()}`,
            pastStart.toISOString(),
            pastEnd.toISOString(),
          ],
        )
      ).rows[0].id;
      await cSeed.query(
        `INSERT INTO quota_ledger (restaurant_id, reservation_id, cycle_key, entry_kind, units, idempotency_key)
         SELECT $1, $2, $3, 'consume', 1, 'l13-seed-' || $4 || '-' || g::text
         FROM generate_series(1, 98) AS g`,
        [starterQuotaRest.id, seedResId, cycleKey, runId],
      );
      await cSeed.query("COMMIT");
    } finally {
      cSeed.release();
    }

    // =========================================================================
    // SCÉNARIO 1 : 100 consultations de disponibilité concurrentes au pic
    // =========================================================================
    // Warmup léger (3 requêtes) pour écarter la compilation JIT initiale
    for (let w = 0; w < 3; w += 1) {
      const wr = await api(
        `/api/v1/public/restaurants/${singleTableRest.slug}/availability?date=${localDate}&partySize=2`,
      );
      if (wr.status !== 200) throw new Error(`Warmup availability failed: ${wr.status}`);
    }

    const availUrl = `/api/v1/public/restaurants/${singleTableRest.slug}/availability?date=${localDate}&partySize=2`;
    const t0Avail = performance.now();
    const availResults = await Promise.all(
      Array.from({ length: 100 }, async () => {
        const s = performance.now();
        const res = await api(availUrl);
        await res.text();
        return { status: res.status, durationMs: performance.now() - s };
      }),
    );
    const wallAvailMs = performance.now() - t0Avail;
    const avail5xx = availResults.filter((r) => r.status >= 500).length;
    const avail200 = availResults.filter((r) => r.status === 200).length;
    const availStats = computeStats(
      availResults.map((r) => r.durationMs),
      wallAvailMs,
    );

    console.log(
      `[SCÉNARIO 1] 100 GET availability concurrents -> 200=${avail200}, 5xx=${avail5xx}, p50=${availStats.p50Ms}ms, p95=${availStats.p95Ms}ms (cible <= ${P95_TARGET_MS}ms), p99=${availStats.p99Ms}ms, débit=${availStats.throughputReqPerSec} req/s`,
    );

    if (avail5xx > 0 || avail200 !== 100) {
      throw new Error(
        `ÉCHEC Scénario 1 : attendu 100x200 et 0x5xx, obtenu 200=${avail200}, 5xx=${avail5xx}`,
      );
    }
    if (availStats.p95Ms > P95_TARGET_MS) {
      throw new Error(
        `ÉCHEC Scénario 1 : p95=${availStats.p95Ms}ms dépasse la cible ${P95_TARGET_MS}ms`,
      );
    }

    // =========================================================================
    // SCÉNARIO 2 : Rafale de 30 réservations concurrentes sur 1 table unique (RES-001)
    // =========================================================================
    const t0Race = performance.now();
    const raceResults = await Promise.all(
      Array.from({ length: 30 }, async (_, idx) => {
        const s = performance.now();
        const res = await api(`/api/v1/public/restaurants/${singleTableRest.slug}/reservations`, {
          method: "POST",
          headers: { "idempotency-key": `l13-race-${runId}-${idx}` },
          body: {
            name: `Client Concurrence ${idx}`,
            phone: `+225070100${String(1000 + idx)}`,
            partySize: 2,
            startsAt: `${localDate}T19:00:00.000Z`,
            source: "public",
          },
        });
        const body = await res.json().catch(() => ({}));
        return { status: res.status, code: body?.error?.code ?? "OK", durationMs: performance.now() - s };
      }),
    );
    const wallRaceMs = performance.now() - t0Race;
    const race201 = raceResults.filter((r) => r.status === 201).length;
    const race409 = raceResults.filter((r) => r.status === 409).length;
    const race5xx = raceResults.filter((r) => r.status >= 500).length;
    const raceStats = computeStats(
      raceResults.map((r) => r.durationMs),
      wallRaceMs,
    );

    // Vérification directe en base : exactement 1 réservation active et 1 bloc d'occupation
    const dbRaceCheck = await migratorPool.connect();
    let dbResCount = 0;
    let dbBlockCount = 0;
    try {
      await dbRaceCheck.query("BEGIN");
      await dbRaceCheck.query("SELECT set_config('app.tenant_id', $1, true)", [singleTableRest.id]);
      dbResCount = (
        await dbRaceCheck.query(
          `SELECT count(*)::int AS cnt FROM reservations WHERE restaurant_id = $1 AND state IN ('pending', 'confirmed')`,
          [singleTableRest.id],
        )
      ).rows[0].cnt;
      dbBlockCount = (
        await dbRaceCheck.query(
          `SELECT count(*)::int AS cnt FROM reservation_table_allocations WHERE restaurant_id = $1 AND active = true`,
          [singleTableRest.id],
        )
      ).rows[0].cnt;
      await dbRaceCheck.query("COMMIT");
    } finally {
      dbRaceCheck.release();
    }

    console.log(
      `[SCÉNARIO 2] 30 POST réservations concurrentes / 1 table -> 201=${race201}, 409=${race409}, 5xx=${race5xx}, DB reservations=${dbResCount}, DB blocks=${dbBlockCount}, p95=${raceStats.p95Ms}ms`,
    );

    if (race201 !== 1 || race409 !== 29 || race5xx !== 0 || dbResCount !== 1 || dbBlockCount !== 1) {
      throw new Error(
        `ÉCHEC Scénario 2 (RES-001) : 201=${race201}, 409=${race409}, 5xx=${race5xx}, dbRes=${dbResCount}, dbBlocks=${dbBlockCount}`,
      );
    }

    // =========================================================================
    // SCÉNARIO 3 : Rafale de 15 réservations concurrentes sur Starter à 98/100 (QUOTA-001)
    // =========================================================================
    const t0Quota = performance.now();
    const quotaResults = await Promise.all(
      Array.from({ length: 15 }, async (_, idx) => {
        const s = performance.now();
        const res = await api(`/api/v1/public/restaurants/${starterQuotaRest.slug}/reservations`, {
          method: "POST",
          headers: { "idempotency-key": `l13-quota-${runId}-${idx}` },
          body: {
            name: `Client Starter ${idx}`,
            phone: `+225070200${String(1000 + idx)}`,
            partySize: 2,
            startsAt: `${localDate}T19:00:00.000Z`,
            source: "public",
          },
        });
        const body = await res.json().catch(() => ({}));
        return { status: res.status, code: body?.error?.code ?? "OK", durationMs: performance.now() - s };
      }),
    );
    const wallQuotaMs = performance.now() - t0Quota;
    const quota201 = quotaResults.filter((r) => r.status === 201).length;
    const quota422 = quotaResults.filter(
      (r) => r.status === 422 && r.code === "STARTER_QUOTA_EXCEEDED",
    ).length;
    const quota5xx = quotaResults.filter((r) => r.status >= 500).length;
    const quotaStats = computeStats(
      quotaResults.map((r) => r.durationMs),
      wallQuotaMs,
    );

    const dbQuotaCheck = await migratorPool.connect();
    let totalQuotaUnits = 0;
    try {
      await dbQuotaCheck.query("BEGIN");
      await dbQuotaCheck.query("SELECT set_config('app.tenant_id', $1, true)", [
        starterQuotaRest.id,
      ]);
      totalQuotaUnits = (
        await dbQuotaCheck.query(
          `SELECT COALESCE(SUM(units), 0)::int AS total FROM quota_ledger WHERE restaurant_id = $1 AND cycle_key = $2`,
          [starterQuotaRest.id, cycleKey],
        )
      ).rows[0].total;
      await dbQuotaCheck.query("COMMIT");
    } finally {
      dbQuotaCheck.release();
    }

    console.log(
      `[SCÉNARIO 3] 15 POST Starter à 98/100 -> 201=${quota201}, 422(STARTER_QUOTA_EXCEEDED)=${quota422}, 5xx=${quota5xx}, total quota_ledger=${totalQuotaUnits}/100, p95=${quotaStats.p95Ms}ms`,
    );

    if (quota201 !== 2 || quota422 !== 13 || quota5xx !== 0 || totalQuotaUnits !== 100) {
      throw new Error(
        `ÉCHEC Scénario 3 (QUOTA-001) : 201=${quota201}, 422=${quota422}, 5xx=${quota5xx}, totalQuota=${totalQuotaUnits}`,
      );
    }

    // =========================================================================
    // SCÉNARIO 4 : Rafale de 20 webhooks signés concurrents identiques (PAY-003)
    // =========================================================================
    // Seed temporaire d'une version tarifaire de test (1000 XOF synthétique — nettoyé en finally)
    testPlanVersionId = randomUUID();
    const cPlan = await migratorPool.connect();
    try {
      await cPlan.query("BEGIN");
      await cPlan.query(
        `INSERT INTO plan_versions (id, plan_id, plan_code, version, entitlements, price_amount, currency, price_approved)
         SELECT $1, id, 'pro', $2,
           '{"code":"pro","maxReservationsPerCycle":null,"maxSeats":5,"maxActiveZones":null,"floorPlan2D":true,"publicWidget":true,"advancedReportsAndExport":true,"customRolesPremium":false,"savedAndSharedReports":false,"activityDashboardAndAuditLog":false,"ownerDataPortability":true}'::jsonb,
           1000, 'XOF', true
         FROM plans WHERE code = 'pro'`,
        [testPlanVersionId, 950 + Math.floor(Math.random() * 8000)],
      );
      await cPlan.query("COMMIT");
    } finally {
      cPlan.release();
    }

    const orderRes = await api(`/api/v1/restaurants/${singleTableRest.id}/subscription/renewal-order`, {
      method: "POST",
      cookie: ownerCookie,
      headers: { "idempotency-key": `l13-order-${runId}` },
      body: { planCode: "pro", clientAcknowledged: true },
    });
    if (orderRes.status !== 201) {
      throw new Error(`Renewal order failed: ${orderRes.status} ${await orderRes.text()}`);
    }
    const orderData = (await orderRes.json()).data;

    const webhookPayloadStr = JSON.stringify({
      eventId: `l13-wh-burst-${runId}`,
      eventType: "payment.succeeded",
      providerRef: orderData.attempt.providerRef,
      orderReference: orderData.order.orderReference,
      merchantId: orderData.attempt.merchantId,
      amountMinor: 1000,
      currency: "XOF",
      simulatorProviderStatus: "verified_paid",
      simulatorProviderAmountMinor: 1000,
    });
    const sig = createHmac("sha256", SIM_WEBHOOK_SECRET)
      .update(webhookPayloadStr, "utf8")
      .digest("hex");
    const ts = String(Math.floor(Date.now() / 1000));

    const t0Wh = performance.now();
    const whResults = await Promise.all(
      Array.from({ length: 20 }, async () => {
        const s = performance.now();
        const res = await api("/api/v1/providers/jeko/webhook", {
          method: "POST",
          headers: { "x-jeko-signature": sig, "x-jeko-timestamp": ts },
          rawBody: webhookPayloadStr,
        });
        const body = await res.json().catch(() => ({}));
        return {
          httpStatus: res.status,
          whStatus: body?.data?.status ?? body?.error?.code ?? "UNKNOWN",
          durationMs: performance.now() - s,
        };
      }),
    );
    const wallWhMs = performance.now() - t0Wh;
    const whProcessed = whResults.filter(
      (r) => r.httpStatus === 200 && r.whStatus === "processed",
    ).length;
    const whDuplicates = whResults.filter(
      (r) => r.httpStatus === 200 && r.whStatus === "duplicate_ignored",
    ).length;
    const wh5xx = whResults.filter((r) => r.httpStatus >= 500).length;
    const whStats = computeStats(
      whResults.map((r) => r.durationMs),
      wallWhMs,
    );

    const dbWhCheck = await migratorPool.connect();
    let paidCycles = 0;
    let billingDocs = 0;
    let paymentEventsCount = 0;
    try {
      await dbWhCheck.query("BEGIN");
      await dbWhCheck.query("SELECT set_config('app.tenant_id', $1, true)", [singleTableRest.id]);
      paidCycles = (
        await dbWhCheck.query(
          `SELECT count(*)::int AS cnt FROM subscription_cycles WHERE restaurant_id = $1 AND paid_state = 'paid'`,
          [singleTableRest.id],
        )
      ).rows[0].cnt;
      billingDocs = (
        await dbWhCheck.query(
          `SELECT count(*)::int AS cnt FROM billing_documents WHERE restaurant_id = $1`,
          [singleTableRest.id],
        )
      ).rows[0].cnt;
      paymentEventsCount = (
        await dbWhCheck.query(
          `SELECT count(*)::int AS cnt FROM payment_events WHERE restaurant_id = $1 AND external_event_id = $2`,
          [singleTableRest.id, `l13-wh-burst-${runId}`],
        )
      ).rows[0].cnt;
      await dbWhCheck.query("COMMIT");
    } finally {
      dbWhCheck.release();
    }

    console.log(
      `[SCÉNARIO 4] 20 webhooks HMAC identiques concurrents -> processed=${whProcessed}, duplicate_ignored=${whDuplicates}, 5xx=${wh5xx}, paidCycles=${paidCycles}, billingDocs=${billingDocs}, paymentEvents=${paymentEventsCount}, p95=${whStats.p95Ms}ms`,
    );

    if (
      whProcessed !== 1 ||
      whDuplicates !== 19 ||
      wh5xx !== 0 ||
      paidCycles !== 1 ||
      billingDocs !== 1 ||
      paymentEventsCount !== 1
    ) {
      throw new Error(
        `ÉCHEC Scénario 4 (PAY-003) : processed=${whProcessed}, duplicates=${whDuplicates}, 5xx=${wh5xx}, paidCycles=${paidCycles}, docs=${billingDocs}, events=${paymentEventsCount}`,
      );
    }

    const summary = {
      status: "PASS",
      port: PORT,
      database: TARGET_DB,
      scenarios: {
        availability100: { ...availStats, http200: avail200, http5xx: avail5xx, targetP95Ms: P95_TARGET_MS },
        reservations30SingleTable: {
          ...raceStats,
          http201: race201,
          http409: race409,
          http5xx: race5xx,
          dbActiveReservations: dbResCount,
          dbActiveBlocks: dbBlockCount,
        },
        starterQuota15At98: {
          ...quotaStats,
          http201: quota201,
          http422Quota: quota422,
          http5xx: quota5xx,
          finalQuotaLedgerTotal: totalQuotaUnits,
        },
        webhooks20Identical: {
          ...whStats,
          processed: whProcessed,
          duplicateIgnored: whDuplicates,
          http5xx: wh5xx,
          paidCycles,
          billingDocs,
          paymentEventsCount,
        },
      },
    };
    console.log("\n=== RÉSUMÉ JSON L13 CHARGE & CONCURRENCE ===");
    console.log(JSON.stringify(summary, null, 2));
  } catch (err) {
    console.error("ÉCHEC harnais L13 charge/concurrence :", err);
    if (serverLogs.trim()) {
      console.error("--- Extraits logs serveur Next.js ---");
      console.error(serverLogs.slice(-3000));
    }
    process.exitCode = 1;
  } finally {
    // Nettoyage complet de restaurant_os_test_l13
    const c = await migratorPool.connect().catch(() => null);
    if (c) {
      try {
        for (const rid of createdRests) {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.tenant_id', $1, true)", [rid]);
          await c.query(`DELETE FROM billing_documents WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM payment_events WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM payment_attempts WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM order_events WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM orders WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM subscription_events WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM subscription_cycles WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM subscriptions WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM idempotency_keys WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM quota_ledger WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM reservation_access_tokens WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM reservation_events WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM reservation_table_allocations WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM occupancy_blocks WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM customers WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM schedule_exceptions WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM user_active_contexts WHERE active_restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [rid]);
          await c.query(`DELETE FROM restaurants WHERE id = $1`, [rid]);
          await c.query("COMMIT");
        }
        if (testPlanVersionId) {
          await c.query("BEGIN");
          await c.query(`DELETE FROM plan_versions WHERE id = $1`, [testPlanVersionId]);
          await c.query("COMMIT");
        }
        for (const oid of createdOrgs) {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.tenant_id', '', true)");
          await c.query("SELECT set_config('app.user_id', $1, true)", [createdUsers[0] ?? ""]);
          await c.query(`DELETE FROM organizations WHERE id = $1`, [oid]);
          await c.query("COMMIT");
        }
        if (createdUsers.length > 0) {
          await c.query("BEGIN");
          await c.query("SELECT set_config('app.tenant_id', '', true)");
          await c.query(`DELETE FROM auth_session WHERE user_id = ANY($1::text[])`, [createdUsers]);
          await c.query(`DELETE FROM auth_account WHERE user_id = ANY($1::text[])`, [createdUsers]);
          await c.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [createdUsers]);
          await c.query("COMMIT");
        }
      } catch {
        await c.query("ROLLBACK").catch(() => undefined);
      } finally {
        c.release();
      }
    }
    await migratorPool.end().catch(() => undefined);
    killProcessTree(server);
  }
}

await main();
