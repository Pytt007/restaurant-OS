import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as createOrgPost } from "../../src/app/api/v1/organizations/route";
import { POST as createRestaurantPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { POST as activatePost } from "../../src/app/api/v1/restaurants/[restaurantId]/activate/route";
import { GET as downloadExportGet } from "../../src/app/api/v1/restaurants/[restaurantId]/data/exports/[jobId]/download/route";
import { POST as downloadLinkPost } from "../../src/app/api/v1/restaurants/[restaurantId]/data/exports/[jobId]/download-link/route";
import { GET as getExportGet } from "../../src/app/api/v1/restaurants/[restaurantId]/data/exports/[jobId]/route";
import {
  GET as listExportsGet,
  POST as createExportPost,
} from "../../src/app/api/v1/restaurants/[restaurantId]/data/exports/route";
import { POST as commitImportPost } from "../../src/app/api/v1/restaurants/[restaurantId]/data/imports/[jobId]/commit/route";
import { PUT as putMappingPut } from "../../src/app/api/v1/restaurants/[restaurantId]/data/imports/[jobId]/mapping/route";
import { POST as previewImportPost } from "../../src/app/api/v1/restaurants/[restaurantId]/data/imports/[jobId]/preview/route";
import { GET as resultsImportGet } from "../../src/app/api/v1/restaurants/[restaurantId]/data/imports/[jobId]/results/route";
import { GET as getImportGet } from "../../src/app/api/v1/restaurants/[restaurantId]/data/imports/[jobId]/route";
import { PUT as uploadSourcePut } from "../../src/app/api/v1/restaurants/[restaurantId]/data/imports/[jobId]/source/route";
import {
  GET as listImportsGet,
  POST as createImportPost,
} from "../../src/app/api/v1/restaurants/[restaurantId]/data/imports/route";
import { PUT as putSchedules } from "../../src/app/api/v1/restaurants/[restaurantId]/schedules/route";
import { POST as createTablePost } from "../../src/app/api/v1/restaurants/[restaurantId]/tables/route";
import { POST as createZonePost } from "../../src/app/api/v1/restaurants/[restaurantId]/zones/route";
import { SYSTEM_ROLE_IDS, createPgPool, withTenantTransaction, type Pool } from "@ros/db";
import { buildZipArchive, computeMonthlyCycleKey, extractZipArchive } from "@ros/domain";

const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test_l11";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test_l11";

process.env.DATABASE_URL_APP = APP_URL;
process.env.APP_ENV = "test";

function extractCookies(response: Response): string {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

function req(
  pathname: string,
  options: {
    method?: string;
    body?: unknown;
    cookie?: string;
    headers?: Record<string, string>;
  } = {},
): Request {
  const headers = new Headers({
    "cf-connecting-ip": "196.47.128.88",
    origin: "http://localhost:3000",
    ...(options.headers ?? {}),
  });
  if (options.cookie) headers.set("cookie", options.cookie);
  const bodyStr = options.body !== undefined ? JSON.stringify(options.body) : undefined;
  if (bodyStr !== undefined && !headers.has("content-type")) {
    headers.set("content-type", "application/json");
  }
  return new Request(`http://localhost:3000${pathname}`, {
    method: options.method ?? "GET",
    headers,
    ...(bodyStr !== undefined ? { body: bodyStr } : {}),
  });
}

async function signUp(email: string, name: string, password: string) {
  const r = await authPost(
    req("/api/auth/sign-up/email", { method: "POST", body: { email, password, name } }),
  );
  expect(r.status).toBe(200);
  const json = (await r.json()) as { user: { id: string } };
  return { id: json.user.id, email, cookie: extractCookies(r) };
}

function nextLocalDateForWeekday(daysAhead: number): string {
  const d = new Date(Date.now() + daysAhead * 24 * 60 * 60 * 1000);
  const y = d.getUTCFullYear();
  const m = String(d.getUTCMonth() + 1).padStart(2, "0");
  const day = String(d.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}

function buildXlsxBase64(entries: Array<{ name: string; data: string }>): string {
  return Buffer.from(buildZipArchive(entries)).toString("base64");
}

describe("L11 Portability Import/Export Full Integration (MIG-001..030, DEC-081..090)", () => {
  let migratorPool: Pool;
  const runId = randomUUID().slice(0, 8);
  const password = "L11IntegrationPassword#2026!";

  const createdUsers: string[] = [];
  const createdOrgs: Array<{ id: string; userId: string }> = [];
  const createdRestaurants: string[] = [];

  let ownerA: { id: string; email: string; cookie: string };
  let managerA: { id: string; email: string; cookie: string };
  let ownerB: { id: string; email: string; cookie: string };

  let restStarterId = "";
  let restProId = "";
  let restOtherId = "";

  beforeAll(async () => {
    migratorPool = createPgPool(MIGRATOR_URL, 4);

    ownerA = await signUp(`l11-owner-a-${runId}@ros.test`, "Owner A L11", password);
    managerA = await signUp(`l11-mgr-a-${runId}@ros.test`, "Manager A L11", password);
    ownerB = await signUp(`l11-owner-b-${runId}@ros.test`, "Owner B L11", password);
    createdUsers.push(ownerA.id, managerA.id, ownerB.id);

    // Org A : 2 restaurants (Starter + Pro avec Manager)
    const orgARes = await createOrgPost(
      req("/api/v1/organizations", {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: `Org A L11 ${runId}` },
      }),
    );
    expect(orgARes.status).toBe(201);
    const orgAId = ((await orgARes.json()) as { data: { id: string } }).data.id;
    createdOrgs.push({ id: orgAId, userId: ownerA.id });

    // Restaurant 1 : Starter avec horaires tous les jours 19:00-23:00 + 1 zone + 1 table (T1 1..4)
    const r1Res = await createRestaurantPost(
      req(`/api/v1/organizations/${orgAId}/restaurants`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: "Maquis Starter L11", slug: `starter-l11-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgAId }) },
    );
    expect(r1Res.status).toBe(201);
    restStarterId = ((await r1Res.json()) as { data: { id: string } }).data.id;
    createdRestaurants.push(restStarterId);

    // Configure horaires 7j/7 19:00-23:00 (90 min)
    const allDays = [0, 1, 2, 3, 4, 5, 6].map((weekday) => ({
      weekday,
      serviceName: "Dîner",
      localStart: "19:00",
      localEnd: "23:00",
      durationMinutes: 90,
      slotStepMinutes: 15,
      isActive: true,
    }));
    const schRes = await putSchedules(
      req(`/api/v1/restaurants/${restStarterId}/schedules`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: { services: allDays },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId }) },
    );
    expect(schRes.status).toBe(200);

    const z1Res = await createZonePost(
      req(`/api/v1/restaurants/${restStarterId}/zones`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: "Salle Principale", isActive: true, sortOrder: 0 },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId }) },
    );
    expect(z1Res.status).toBe(201);
    const z1Id = ((await z1Res.json()) as { data: { id: string } }).data.id;

    const t1Res = await createTablePost(
      req(`/api/v1/restaurants/${restStarterId}/tables`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { zoneId: z1Id, label: "T1", minCapacity: 1, maxCapacity: 4, isActive: true },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId }) },
    );
    expect(t1Res.status).toBe(201);

    // Passe le restaurant en plan Starter
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [restStarterId]);
      await c.query(`UPDATE restaurants SET current_plan_code = 'starter' WHERE id = $1`, [
        restStarterId,
      ]);
      await c.query("COMMIT");
    } finally {
      c.release();
    }

    // Restaurant 2 : Pro avec Manager A (détenteur report:export mais PAS propriétaire !)
    const r2Res = await createRestaurantPost(
      req(`/api/v1/organizations/${orgAId}/restaurants`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: "Resto Pro L11", slug: `pro-l11-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgAId }) },
    );
    expect(r2Res.status).toBe(201);
    restProId = ((await r2Res.json()) as { data: { id: string } }).data.id;
    createdRestaurants.push(restProId);

    // Attache managerA comme Manager sur restProId
    const c2 = await migratorPool.connect();
    try {
      await c2.query("BEGIN");
      await c2.query(`SELECT set_config('app.tenant_id', $1, true)`, [restProId]);
      await c2.query(
        `INSERT INTO memberships (restaurant_id, user_id, role_code, role_id, status)
         VALUES ($1, $2, 'manager', $3, 'active')`,
        [restProId, managerA.id, SYSTEM_ROLE_IDS.manager],
      );
      await c2.query("COMMIT");
    } finally {
      c2.release();
    }

    // Org B / Restaurant B (cross-tenant MIG-019 / MIG-027)
    const orgBRes = await createOrgPost(
      req("/api/v1/organizations", {
        method: "POST",
        cookie: ownerB.cookie,
        body: { name: `Org B L11 ${runId}` },
      }),
    );
    const orgBId = ((await orgBRes.json()) as { data: { id: string } }).data.id;
    createdOrgs.push({ id: orgBId, userId: ownerB.id });

    const rBRes = await createRestaurantPost(
      req(`/api/v1/organizations/${orgBId}/restaurants`, {
        method: "POST",
        cookie: ownerB.cookie,
        body: { name: "Resto B Secret", slug: `other-l11-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgBId }) },
    );
    restOtherId = ((await rBRes.json()) as { data: { id: string } }).data.id;
    createdRestaurants.push(restOtherId);
  });

  afterAll(async () => {
    const c = await migratorPool.connect();
    try {
      for (const rid of createdRestaurants) {
        await c.query("BEGIN");
        await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [rid]);
        await c.query(`DELETE FROM migration_audit_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM export_artifacts WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM external_record_links WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM import_rows WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM import_mappings WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM migration_jobs WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM idempotency_keys WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM quota_ledger WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservation_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservation_table_allocations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM customers WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM zone_floor_elements WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM dining_tables WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM zones WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM service_schedules WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM subscription_events WHERE restaurant_id = $1`, [rid]);
        await c.query(
          `UPDATE subscriptions SET current_cycle_id = NULL, next_prepaid_cycle_id = NULL WHERE restaurant_id = $1`,
          [rid],
        );
        await c.query(`DELETE FROM subscription_cycles WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM subscriptions WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM restaurants WHERE id = $1`, [rid]);
        await c.query("COMMIT");
      }
      for (const org of createdOrgs) {
        await c.query("BEGIN");
        await c.query(`SELECT set_config('app.tenant_id', '', true)`);
        await c.query(`SELECT set_config('app.user_id', $1, true)`, [org.userId]);
        await c.query(`DELETE FROM organizations WHERE id = $1`, [org.id]);
        await c.query("COMMIT");
      }
      await c.query("BEGIN");
      await c.query(`SELECT set_config('app.tenant_id', '', true)`);
      await c.query(`DELETE FROM auth_session WHERE user_id = ANY($1::text[])`, [createdUsers]);
      await c.query(`DELETE FROM auth_account WHERE user_id = ANY($1::text[])`, [createdUsers]);
      await c.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [createdUsers]);
      await c.query("COMMIT");
    } catch {
      await c.query("ROLLBACK").catch(() => undefined);
    } finally {
      c.release();
      await migratorPool.end();
    }
  });

  it("MIG-001, MIG-002, MIG-019, MIG-022: RBAC owner-only across Starter/Pro & cross-tenant 404", async () => {
    // MIG-002 : Manager Pro (pourtant détenteur de report:export) reçoit 403 DATA_PORTABILITY_FORBIDDEN
    const mgrExp = await createExportPost(
      req(`/api/v1/restaurants/${restProId}/data/exports`, {
        method: "POST",
        cookie: managerA.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: restProId }) },
    );
    expect(mgrExp.status).toBe(403);
    const mgrExpJson = (await mgrExp.json()) as { error: { code: string } };
    expect(mgrExpJson.error.code).toBe("DATA_PORTABILITY_FORBIDDEN");

    const mgrImp = await createImportPost(
      req(`/api/v1/restaurants/${restProId}/data/imports`, {
        method: "POST",
        cookie: managerA.cookie,
        body: { sourceLabel: "Forbidden" },
      }),
      { params: Promise.resolve({ restaurantId: restProId }) },
    );
    expect(mgrImp.status).toBe(403);
    expect(((await mgrImp.json()) as { error: { code: string } }).error.code).toBe(
      "DATA_PORTABILITY_FORBIDDEN",
    );

    // MIG-019 : Owner B tente d'accéder aux imports/exports du restaurant Starter A -> 404 (0 fuite)
    const crossExp = await listExportsGet(
      req(`/api/v1/restaurants/${restStarterId}/data/exports`, { cookie: ownerB.cookie }),
      { params: Promise.resolve({ restaurantId: restStarterId }) },
    );
    expect(crossExp.status).toBe(404);

    // MIG-001 & MIG-022 : Owner Starter obtient son archive ZIP complète
    const starterExp = await createExportPost(
      req(`/api/v1/restaurants/${restStarterId}/data/exports`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { label: "Export Starter MIG-001" },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId }) },
    );
    expect(starterExp.status).toBe(201);
    const expData = (await starterExp.json()) as {
      data: { job: { id: string; status: string; manifest: { files: Array<{ filename: string }> } } };
    };
    expect(expData.data.job.status).toBe("ready");
    expect(expData.data.job.manifest.files.map((f) => f.filename)).toContain("customers.csv");
  });

  it("MIG-003, MIG-004, MIG-005, MIG-028: CSV BOM/+225, XLSX macro/formula/zip-bomb rejection, mapping whitelist", async () => {
    const createRes = await createImportPost(
      req(`/api/v1/restaurants/${restStarterId}/data/imports`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { sourceLabel: "SecurityTest", entityKind: "customers" },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId }) },
    );
    expect(createRes.status).toBe(201);
    const jobId = ((await createRes.json()) as { data: { job: { id: string } } }).data.job.id;

    // MIG-004 : .xlsm rejeté 400 INVALID_FILE_FORMAT
    const xlsmRes = await uploadSourcePut(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jobId}/source`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: { filename: "evil.xlsm", encoding: "base64", content: "UEsDBBQAAAA=" },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId }) },
    );
    expect(xlsmRes.status).toBe(400);
    expect(((await xlsmRes.json()) as { error: { code: string } }).error.code).toBe(
      "INVALID_FILE_FORMAT",
    );

    // MIG-004 : XLSX avec vbaProject.bin caché -> 400 INVALID_FILE_FORMAT
    const macroBase64 = buildXlsxBase64([
      {
        name: "[Content_Types].xml",
        data: `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
      },
      { name: "xl/vbaProject.bin", data: "macro" },
    ]);
    const macroRes = await uploadSourcePut(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jobId}/source`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: { filename: "disguised.xlsx", encoding: "base64", content: macroBase64 },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId }) },
    );
    expect(macroRes.status).toBe(400);

    // MIG-028 : XLSX zip-bomb (en-tête 50 Mo décompressé) -> 413 FILE_TOO_LARGE
    const normalZip = buildZipArchive([
      {
        name: "[Content_Types].xml",
        data: `<?xml version="1.0"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"/>`,
      },
      {
        name: "xl/worksheets/sheet1.xml",
        data: `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>name</t></is></c></row></sheetData></worksheet>`,
      },
    ]);
    const bomb = new Uint8Array(normalZip);
    const dv = new DataView(bomb.buffer);
    for (let i = 0; i < bomb.length - 46; i += 1) {
      if (dv.getUint32(i, true) === 0x02014b50) {
        dv.setUint32(i + 24, 50 * 1024 * 1024, true);
        break;
      }
    }
    const bombRes = await uploadSourcePut(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jobId}/source`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: {
          filename: "bomb.xlsx",
          encoding: "base64",
          content: Buffer.from(bomb).toString("base64"),
        },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId }) },
    );
    expect(bombRes.status).toBe(413);
    expect(((await bombRes.json()) as { error: { code: string } }).error.code).toBe(
      "FILE_TOO_LARGE",
    );

    // MIG-003 : Upload CSV UTF-8 BOM + accents + téléphone +225 + colonnes mal nommées
    const csvUtf8 =
      "\uFEFFRef_Client;Nom_Client;Tel_CI;Mail;Note;OptIn;Preuve\r\n" +
      'C-101;Kouamé Yao;+2250701020304;kouame@example.ci;Préfère calme;oui;\r\n' +
      'C-102;Aminata Bâ;+2250504030201;;CNI 9988776655 diabète;non;\r\n' +
      'C-103;=HYPERLINK("http://evil.test","Click");+2250102030405;;Note ordinaire;oui;Signé papier 2026-10-01\r\n';
    const upRes = await uploadSourcePut(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jobId}/source`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: { filename: "clients_ci.csv", encoding: "utf8", content: csvUtf8 },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId }) },
    );
    expect(upRes.status).toBe(200);

    // MIG-005 : Champ interdit password_hash -> 422 INVALID_MAPPING
    const badMap = await putMappingPut(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jobId}/mapping`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: {
          entityKind: "customers",
          sourceTimezone: "Africa/Abidjan",
          includeOrdinaryNotes: true,
          mappings: [
            { sourceColumn: "Nom_Client", targetField: "name" },
            { sourceColumn: "Ref_Client", targetField: "password_hash" },
          ],
        },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId }) },
    );
    expect(badMap.status).toBe(422);
    expect(((await badMap.json()) as { error: { code: string } }).error.code).toBe(
      "INVALID_MAPPING",
    );

    // Mapping valide (MIG-005, MIG-015 sans email, MIG-016 opt-in sans preuve, MIG-017 note sensible)
    const okMap = await putMappingPut(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jobId}/mapping`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: {
          entityKind: "customers",
          sourceTimezone: "Africa/Abidjan",
          includeOrdinaryNotes: true,
          mappings: [
            { sourceColumn: "Ref_Client", targetField: "external_id" },
            { sourceColumn: "Nom_Client", targetField: "name" },
            { sourceColumn: "Tel_CI", targetField: "phone" },
            { sourceColumn: "Mail", targetField: "email" },
            { sourceColumn: "Note", targetField: "notes" },
            { sourceColumn: "OptIn", targetField: "marketing_opt_in" },
            { sourceColumn: "Preuve", targetField: "consent_proof" },
          ],
        },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId }) },
    );
    expect(okMap.status).toBe(200);

    const prevRes = await previewImportPost(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jobId}/preview`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId }) },
    );
    expect(prevRes.status).toBe(200);
    const prevJob = ((await prevRes.json()) as {
      data: { job: { previewVersion: string; previewSummary: { readyCount: number; warnings: string[] } } };
    }).data.job;
    expect(prevJob.previewSummary.readyCount).toBe(3);
    expect(prevJob.previewSummary.warnings).toContain("CONSENT_PROOF_MISSING");
    expect(prevJob.previewSummary.warnings).toContain("SENSITIVE_NOTES_EXCLUDED");

    // MIG-026 : Double commit concurrent en parallèle -> un seul effet, 0 doublon
    const [c1, c2] = await Promise.all([
      commitImportPost(
        req(`/api/v1/restaurants/${restStarterId}/data/imports/${jobId}/commit`, {
          method: "POST",
          cookie: ownerA.cookie,
          headers: { "idempotency-key": `mig026-a-${runId}` },
          body: {
            previewVersion: prevJob.previewVersion,
            selectedRowNumbers: [1, 2, 3],
            confirmNoNotifications: true,
            confirmOwnerResponsibility: true,
          },
        }),
        { params: Promise.resolve({ restaurantId: restStarterId, jobId }) },
      ),
      commitImportPost(
        req(`/api/v1/restaurants/${restStarterId}/data/imports/${jobId}/commit`, {
          method: "POST",
          cookie: ownerA.cookie,
          headers: { "idempotency-key": `mig026-b-${runId}` },
          body: {
            previewVersion: prevJob.previewVersion,
            selectedRowNumbers: [1, 2, 3],
            confirmNoNotifications: true,
            confirmOwnerResponsibility: true,
          },
        }),
        { params: Promise.resolve({ restaurantId: restStarterId, jobId }) },
      ),
    ]);
    const statuses = [c1.status, c2.status].sort();
    expect(statuses).toEqual([200, 409]);

    // MIG-007 : Rejeu idempotent avec la clé gagnante -> 200 idempotentReplay: true, 0 doublon
    const winningKey = c1.status === 200 ? `mig026-a-${runId}` : `mig026-b-${runId}`;
    const replay = await commitImportPost(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jobId}/commit`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": winningKey },
        body: {
          previewVersion: prevJob.previewVersion,
          selectedRowNumbers: [1, 2, 3],
          confirmNoNotifications: true,
          confirmOwnerResponsibility: true,
        },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId }) },
    );
    expect(replay.status).toBe(200);
    const replayJson = (await replay.json()) as {
      data: { idempotentReplay: boolean; job: { commitSummary: { importedCount: number; notificationsSent: number } } };
    };
    expect(replayJson.data.idempotentReplay).toBe(true);
    expect(replayJson.data.job.commitSummary.importedCount).toBe(3);
    expect(replayJson.data.job.commitSummary.notificationsSent).toBe(0); // MIG-018

    // Vérifie en base : téléphones +225 exacts (MIG-003), sans email préservé (MIG-015),
    // consentement non inféré sans preuve (MIG-016), note sensible exclue (MIG-017)
    await withTenantTransaction(migratorPool, restStarterId, async (client) => {
      const custs = await client.query<{
        name: string;
        phone_e164: string | null;
        email_normalized: string | null;
        notes_redacted: string | null;
        consent_metadata: { marketingOptInVerified?: boolean };
      }>(
        `SELECT name, phone_e164, email_normalized, notes_redacted, consent_metadata
         FROM customers
         ORDER BY phone_e164 DESC`,
      );
      expect(custs.rows).toHaveLength(3);
      expect(custs.rows[0]?.phone_e164).toBe("+2250701020304");
      expect(custs.rows[0]?.consent_metadata.marketingOptInVerified).toBe(false); // MIG-016
      expect(custs.rows[1]?.email_normalized).toBeNull(); // MIG-015
      expect(custs.rows[1]?.notes_redacted).toBeNull(); // MIG-017 sensible exclue
      expect(custs.rows[2]?.consent_metadata.marketingOptInVerified).toBe(true); // avec preuve
    });

    // Vérifie pagination GET /results et GET /imports/[jobId]
    const jobDetail = await getImportGet(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jobId}`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId }) },
    );
    expect(jobDetail.status).toBe(200);
    const resPage = await resultsImportGet(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jobId}/results?limit=2`, {
        cookie: ownerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId }) },
    );
    expect(resPage.status).toBe(200);
    const pageJson = (await resPage.json()) as {
      data: { total: number; rows: unknown[]; nextCursor: string | null };
    };
    expect(pageJson.data.total).toBe(3);
    expect(pageJson.data.rows).toHaveLength(2);
    expect(pageJson.data.nextCursor).toBe("2");
  });

  it("MIG-006, MIG-008, MIG-014, MIG-025: no auto-merge on name only, historical = 0 Starter quota & 0 allocations, wrong timezone flagged", async () => {
    // MIG-006 : Deuxième client "Kouamé Yao" sans même tél/email -> duplicate_potential, PAS de fusion auto
    const j1 = (
      (await (
        await createImportPost(
          req(`/api/v1/restaurants/${restStarterId}/data/imports`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: { sourceLabel: "DupNameTest", entityKind: "customers" },
          }),
          { params: Promise.resolve({ restaurantId: restStarterId }) },
        )
      ).json()) as { data: { job: { id: string } } }
    ).data.job.id;

    await uploadSourcePut(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${j1}/source`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: {
          filename: "homonyme.csv",
          encoding: "utf8",
          content: "name,phone\nKouamé Yao,+2250799887766\n",
        },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: j1 }) },
    );
    await putMappingPut(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${j1}/mapping`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: {
          entityKind: "customers",
          sourceTimezone: "Africa/Abidjan",
          includeOrdinaryNotes: false,
          mappings: [
            { sourceColumn: "name", targetField: "name" },
            { sourceColumn: "phone", targetField: "phone" },
          ],
        },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: j1 }) },
    );
    const p1 = await previewImportPost(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${j1}/preview`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: j1 }) },
    );
    const p1Job = ((await p1.json()) as {
      data: { job: { previewSummary: { duplicatePotentialCount: number } } };
    }).data.job;
    expect(p1Job.previewSummary.duplicatePotentialCount).toBe(1);

    // MIG-008, MIG-014, MIG-025 : Historique (0 quota Starter, 0 allocation) + anomalie fuseau MIG-014
    const jHist = (
      (await (
        await createImportPost(
          req(`/api/v1/restaurants/${restStarterId}/data/imports`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: { sourceLabel: "HistLegacy", entityKind: "reservations_history" },
          }),
          { params: Promise.resolve({ restaurantId: restStarterId }) },
        )
      ).json()) as { data: { job: { id: string } } }
    ).data.job.id;

    const histCsv =
      "external_id,customer_name,starts_at,party_size,state\n" +
      "H-1,Client Hist 1,2026-09-10 20:00,2,completed\n" +
      "H-2,Client Hist 2,2026-09-11 20:00,4,no_show\n" +
      "H-3,Client Wrong TZ,2026-09-12T20:00:00+02:00,2,completed\n";
    await uploadSourcePut(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jHist}/source`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: { filename: "hist.csv", encoding: "utf8", content: histCsv },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: jHist }) },
    );
    await putMappingPut(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jHist}/mapping`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: {
          entityKind: "reservations_history",
          sourceTimezone: "Africa/Abidjan",
          includeOrdinaryNotes: false,
          mappings: [
            { sourceColumn: "external_id", targetField: "external_id" },
            { sourceColumn: "customer_name", targetField: "customer_name" },
            { sourceColumn: "starts_at", targetField: "starts_at" },
            { sourceColumn: "party_size", targetField: "party_size" },
            { sourceColumn: "state", targetField: "state" },
          ],
        },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: jHist }) },
    );
    const pHist = await previewImportPost(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jHist}/preview`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: jHist }) },
    );
    const pHistJson = (await pHist.json()) as {
      data: {
        job: {
          previewVersion: string;
          previewSummary: { readyCount: number; invalidCount: number; estimatedQuotaUnits: number };
        };
      };
    };
    expect(pHistJson.data.job.previewSummary.readyCount).toBe(2);
    expect(pHistJson.data.job.previewSummary.invalidCount).toBe(1); // MIG-014 TIMEZONE_MISMATCH
    expect(pHistJson.data.job.previewSummary.estimatedQuotaUnits).toBe(0); // MIG-008

    // Commit des 2 lignes historiques valides uniquement -> 0 quota Starter, 0 allocation active
    const cHist = await commitImportPost(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jHist}/commit`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `mig008-hist-${runId}` },
        body: {
          previewVersion: pHistJson.data.job.previewVersion,
          selectedRowNumbers: [1, 2],
          confirmNoNotifications: true,
          confirmOwnerResponsibility: true,
        },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: jHist }) },
    );
    expect(cHist.status).toBe(200);
    const cHistJson = (await cHist.json()) as {
      data: { job: { commitSummary: { importedCount: number; quotaUnitsConsumed: number } } };
    };
    expect(cHistJson.data.job.commitSummary.importedCount).toBe(2);
    expect(cHistJson.data.job.commitSummary.quotaUnitsConsumed).toBe(0);

    await withTenantTransaction(migratorPool, restStarterId, async (client) => {
      const allocs = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM reservation_table_allocations`,
      );
      expect(allocs.rows[0]?.cnt).toBe(0); // MIG-025
      const ledger = await client.query<{ total: number }>(
        `SELECT COALESCE(SUM(units), 0)::int AS total FROM quota_ledger`,
      );
      expect(ledger.rows[0]?.total).toBe(0); // MIG-008
    });
  });

  it("MIG-009, MIG-010, MIG-011, MIG-012, MIG-013, MIG-024: Starter 98/100 quota, occupancy conflict, out-of-hours & stale preview 409", async () => {
    // Prépare le ledger Starter à 98/100 unités consommées sur le cycle courant
    const cycleKey = computeMonthlyCycleKey(new Date(), 1);
    await withTenantTransaction(migratorPool, restStarterId, async (client) => {
      const resRow = await client.query<{ id: string }>(`SELECT id FROM reservations LIMIT 1`);
      const anyResId = resRow.rows[0]!.id;
      for (let i = 1; i <= 98; i += 1) {
        await client.query(
          `INSERT INTO quota_ledger (restaurant_id, reservation_id, cycle_key, entry_kind, units, idempotency_key)
           VALUES ($1, $2, $3, 'consume', 1, $4)`,
          [restStarterId, anyResId, cycleKey, `seed-98-${runId}-${i}`],
        );
      }
    });

    const d1 = nextLocalDateForWeekday(5);
    const d2 = nextLocalDateForWeekday(6);
    const d3 = nextLocalDateForWeekday(7);

    // 5 lignes futures :
    // 1..3 : 3 créneaux valides distincts (pour tester Starter 98/100 -> 3 dépassement MIG-009, 2 OK MIG-010)
    // 4 : même créneau que #1 sur l'unique table T1 -> conflit occupation intra-lot (MIG-011)
    // 5 : hors horaires (14:00 alors que service 19:00-23:00) -> conflit horaire (MIG-013)
    const futureCsv =
      "external_id,customer_name,starts_at,party_size\n" +
      `F-1,Client Futur 1,${d1} 19:30,2\n` +
      `F-2,Client Futur 2,${d2} 19:30,2\n` +
      `F-3,Client Futur 3,${d3} 19:30,2\n` +
      `F-4,Client Conflit Table,${d1} 19:30,2\n` +
      `F-5,Client Hors Horaire,${d2} 14:00,2\n`;

    const jFut = (
      (await (
        await createImportPost(
          req(`/api/v1/restaurants/${restStarterId}/data/imports`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: { sourceLabel: "FutureBatch", entityKind: "reservations_future" },
          }),
          { params: Promise.resolve({ restaurantId: restStarterId }) },
        )
      ).json()) as { data: { job: { id: string } } }
    ).data.job.id;

    await uploadSourcePut(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jFut}/source`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: { filename: "futures.csv", encoding: "utf8", content: futureCsv },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: jFut }) },
    );
    await putMappingPut(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jFut}/mapping`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: {
          entityKind: "reservations_future",
          sourceTimezone: "Africa/Abidjan",
          includeOrdinaryNotes: false,
          mappings: [
            { sourceColumn: "external_id", targetField: "external_id" },
            { sourceColumn: "customer_name", targetField: "customer_name" },
            { sourceColumn: "starts_at", targetField: "starts_at" },
            { sourceColumn: "party_size", targetField: "party_size" },
          ],
        },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: jFut }) },
    );

    const pFut = await previewImportPost(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jFut}/preview`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: jFut }) },
    );
    const pFutJob = ((await pFut.json()) as {
      data: {
        job: {
          previewVersion: string;
          previewSummary: {
            readyCount: number;
            conflictCount: number;
            starterQuotaRemaining: number;
            starterQuotaExceeded: boolean;
          };
        };
      };
    }).data.job;

    expect(pFutJob.previewSummary.readyCount).toBe(3);
    expect(pFutJob.previewSummary.conflictCount).toBe(2); // MIG-011 + MIG-013
    expect(pFutJob.previewSummary.starterQuotaRemaining).toBe(2);
    expect(pFutJob.previewSummary.starterQuotaExceeded).toBe(true); // MIG-009

    // MIG-011 : tenter de committer incluant la ligne #4 en conflit -> 409 OCCUPANCY_CONFLICT, 0 création
    const badConflictCommit = await commitImportPost(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jFut}/commit`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `mig011-conf-${runId}` },
        body: {
          previewVersion: pFutJob.previewVersion,
          selectedRowNumbers: [1, 4],
          confirmNoNotifications: true,
          confirmOwnerResponsibility: true,
        },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: jFut }) },
    );
    expect(badConflictCommit.status).toBe(409);
    expect(((await badConflictCommit.json()) as { error: { code: string } }).error.code).toBe(
      "OCCUPANCY_CONFLICT",
    );

    // MIG-009 : tenter de committer les 3 futures alors qu'il ne reste que 2 unités -> 409 STARTER_QUOTA_EXCEEDED, 0 création partielle !
    const overQuotaCommit = await commitImportPost(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jFut}/commit`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `mig009-over-${runId}` },
        body: {
          previewVersion: pFutJob.previewVersion,
          selectedRowNumbers: [1, 2, 3],
          confirmNoNotifications: true,
          confirmOwnerResponsibility: true,
        },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: jFut }) },
    );
    expect(overQuotaCommit.status).toBe(409);
    expect(((await overQuotaCommit.json()) as { error: { code: string } }).error.code).toBe(
      "STARTER_QUOTA_EXCEEDED",
    );

    // MIG-012 / MIG-024 : modification externe du quota/données après preview -> 409 IMPORT_PREVIEW_STALE
    await withTenantTransaction(migratorPool, restStarterId, async (client) => {
      await client.query(
        `INSERT INTO customers (restaurant_id, name) VALUES ($1, 'Modification externe MIG-024')`,
        [restStarterId],
      );
    });
    const staleCommit = await commitImportPost(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jFut}/commit`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `mig012-stale-${runId}` },
        body: {
          previewVersion: pFutJob.previewVersion,
          selectedRowNumbers: [1, 2],
          confirmNoNotifications: true,
          confirmOwnerResponsibility: true,
        },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: jFut }) },
    );
    expect(staleCommit.status).toBe(409);
    expect(((await staleCommit.json()) as { error: { code: string } }).error.code).toBe(
      "IMPORT_PREVIEW_STALE",
    );

    // MIG-010 : Re-preview propre puis sélection explicite de 2 futures valides -> exactement 2 unités consommées (100/100) !
    const pFut2 = await previewImportPost(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jFut}/preview`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { excludeRowNumbers: [3, 4, 5] },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: jFut }) },
    );
    const pFut2Ver = (
      (await pFut2.json()) as { data: { job: { previewVersion: string } } }
    ).data.job.previewVersion;

    const okTwoCommit = await commitImportPost(
      req(`/api/v1/restaurants/${restStarterId}/data/imports/${jFut}/commit`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "idempotency-key": `mig010-two-${runId}` },
        body: {
          previewVersion: pFut2Ver,
          selectedRowNumbers: [1, 2],
          confirmNoNotifications: true,
          confirmOwnerResponsibility: true,
        },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: jFut }) },
    );
    expect(okTwoCommit.status).toBe(200);
    const okTwoJson = (await okTwoCommit.json()) as {
      data: { job: { commitSummary: { importedCount: number; quotaUnitsConsumed: number } } };
    };
    expect(okTwoJson.data.job.commitSummary.importedCount).toBe(2);
    expect(okTwoJson.data.job.commitSummary.quotaUnitsConsumed).toBe(2);

    await withTenantTransaction(migratorPool, restStarterId, async (client) => {
      const ledger = await client.query<{ total: number }>(
        `SELECT COALESCE(SUM(units), 0)::int AS total FROM quota_ledger WHERE cycle_key = $1`,
        [cycleKey],
      );
      expect(ledger.rows[0]?.total).toBe(100);
      const allocs = await client.query<{ cnt: number }>(
        `SELECT count(*)::int AS cnt FROM reservation_table_allocations WHERE active = true`,
      );
      expect(allocs.rows[0]?.cnt).toBe(2);
    });
  });

  it("MIG-020, MIG-021, MIG-023, MIG-027, MIG-029, MIG-030: ZIP CSV injection neutralization, 0 secrets, restricted export allowed, expired 410, guessed UUID blocked, erased customer omitted", async () => {
    // MIG-030 : Efface le client externe "Modification externe MIG-024" avant l'export
    await withTenantTransaction(migratorPool, restStarterId, async (client) => {
      await client.query(`DELETE FROM customers WHERE name = 'Modification externe MIG-024'`);
    });

    // MIG-029 : Active puis passe l'abonnement en état `restricted` -> export portabilité TOUJOURS autorisé au propriétaire !
    const actRes = await activatePost(
      req(`/api/v1/restaurants/${restStarterId}/activate`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: restStarterId }) },
    );
    expect([200, 201]).toContain(actRes.status);

    await withTenantTransaction(migratorPool, restStarterId, async (client) => {
      await client.query(
        `UPDATE subscriptions SET state = 'restricted', payment_status = 'unpaid' WHERE restaurant_id = $1`,
        [restStarterId],
      );
    });

    // Export complet autorisé même en état `restricted` (DEC-081, MIG-029)
    const expRes = await createExportPost(
      req(`/api/v1/restaurants/${restStarterId}/data/exports`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { label: "Export Restricted Complete" },
      }),
      { params: Promise.resolve({ restaurantId: restStarterId }) },
    );
    expect(expRes.status).toBe(201);
    const expJobId = ((await expRes.json()) as { data: { job: { id: string } } }).data.job.id;

    // Vérifie GET /exports/[jobId] et GET /imports
    const getExp = await getExportGet(
      req(`/api/v1/restaurants/${restStarterId}/data/exports/${expJobId}`, {
        cookie: ownerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: expJobId }) },
    );
    expect(getExp.status).toBe(200);
    const listImp = await listImportsGet(
      req(`/api/v1/restaurants/${restStarterId}/data/imports`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: restStarterId }) },
    );
    expect(listImp.status).toBe(200);

    // Émet lien éphémère 15 min
    const linkRes = await downloadLinkPost(
      req(`/api/v1/restaurants/${restStarterId}/data/exports/${expJobId}/download-link`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: expJobId }) },
    );
    expect(linkRes.status).toBe(200);
    const linkData = ((await linkRes.json()) as { data: { downloadUrl: string; ttlMinutes: number } })
      .data;
    expect(linkData.ttlMinutes).toBe(15);

    // MIG-027 : Accès sans session ou par un autre utilisateur même avec l'URL/token -> REFUSÉ (401/404) !
    const anonDl = await downloadExportGet(req(linkData.downloadUrl), {
      params: Promise.resolve({ restaurantId: restStarterId, jobId: expJobId }),
    });
    expect(anonDl.status).toBe(401);

    const otherTenantDl = await downloadExportGet(
      req(linkData.downloadUrl, { cookie: ownerB.cookie }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: expJobId }) },
    );
    expect(otherTenantDl.status).toBe(404);

    // Téléchargement légitime par le propriétaire authentifié
    const okDl = await downloadExportGet(req(linkData.downloadUrl, { cookie: ownerA.cookie }), {
      params: Promise.resolve({ restaurantId: restStarterId, jobId: expJobId }),
    });
    expect(okDl.status).toBe(200);
    expect(okDl.headers.get("content-type")).toBe("application/zip");
    const zipBytes = new Uint8Array(await okDl.arrayBuffer());
    const entries = extractZipArchive(zipBytes);

    // MIG-021 / RES-01 : 10 fichiers (manifest.json + 9 CSV)
    expect(Array.from(entries.keys())).toEqual([
      "manifest.json",
      "restaurant.csv",
      "customers.csv",
      "reservations.csv",
      "zones.csv",
      "tables.csv",
      "zone_floor_elements.csv",
      "allocations.csv",
      "services.csv",
      "billing_documents.csv",
    ]);

    const customersCsv = new TextDecoder().decode(entries.get("customers.csv")!);
    const reservationsCsv = new TextDecoder().decode(entries.get("reservations.csv")!);
    const csvOnlyText = Array.from(entries.entries())
      .filter(([name]) => name.endsWith(".csv"))
      .map(([, b]) => new TextDecoder().decode(b))
      .join("\n");

    // MIG-020 : Formule =HYPERLINK neutralisée avec apostrophe
    expect(customersCsv).toContain("'=HYPERLINK");
    // MIG-030 : Client effacé absent de l'archive
    expect(customersCsv).not.toContain("Modification externe MIG-024");
    // MIG-021 : Réservations & zones/tables cohérentes, zéro secret ni donnée d'autre tenant
    expect(reservationsCsv).toContain("imported");
    expect(csvOnlyText).not.toContain("Resto B Secret");
    expect(csvOnlyText).not.toContain(password);
    expect(csvOnlyText).not.toContain("totp");
    expect(csvOnlyText).not.toContain("token_hash");
    expect(csvOnlyText).not.toContain("password");

    // MIG-023 : Expiration du lien (15 min) & purge de l'artefact (24h) -> 410 ARTIFACT_EXPIRED
    await withTenantTransaction(migratorPool, restStarterId, async (client) => {
      await client.query(
        `UPDATE export_artifacts SET token_expires_at = now() - interval '1 minute' WHERE job_id = $1`,
        [expJobId],
      );
    });
    const expTokenDl = await downloadExportGet(
      req(linkData.downloadUrl, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: expJobId }) },
    );
    expect(expTokenDl.status).toBe(410);
    expect(((await expTokenDl.json()) as { error: { code: string } }).error.code).toBe(
      "ARTIFACT_EXPIRED",
    );

    await withTenantTransaction(migratorPool, restStarterId, async (client) => {
      await client.query(
        `UPDATE export_artifacts SET purge_at = now() - interval '1 minute' WHERE job_id = $1`,
        [expJobId],
      );
    });
    const purgedLink = await downloadLinkPost(
      req(`/api/v1/restaurants/${restStarterId}/data/exports/${expJobId}/download-link`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: restStarterId, jobId: expJobId }) },
    );
    expect(purgedLink.status).toBe(410);
    expect(((await purgedLink.json()) as { error: { code: string } }).error.code).toBe(
      "ARTIFACT_EXPIRED",
    );

    // Vérifie que archive_bytes a bien été purgé à NULL en base (MIG-023)
    await withTenantTransaction(migratorPool, restStarterId, async (client) => {
      const art = await client.query<{ has_bytes: boolean; purged_at: Date | null }>(
        `SELECT (archive_bytes IS NOT NULL) AS has_bytes, purged_at FROM export_artifacts WHERE job_id = $1`,
        [expJobId],
      );
      expect(art.rows[0]?.has_bytes).toBe(false);
      expect(art.rows[0]?.purged_at).not.toBeNull();
    });
  });

  it("RES-01 : exporte et réimporte intégralement la géométrie 2D (zones, tables, rotation négative, is_locked) et zone_floor_elements", async () => {
    // 1. Seed 2D sur restProId (zone avec dimensions 1400x820, table ronde pivotée -45° verrouillée, 2 éléments décoratifs)
    const zProRes = await createZonePost(
      req(`/api/v1/restaurants/${restProId}/zones`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: "Terrasse 2D", isActive: true, sortOrder: 1 },
      }),
      { params: Promise.resolve({ restaurantId: restProId }) },
    );
    expect(zProRes.status).toBe(201);
    const zProId = ((await zProRes.json()) as { data: { id: string } }).data.id;

    await withTenantTransaction(migratorPool, restProId, async (client) => {
      await client.query(
        `UPDATE zones SET plan_width = 1400, plan_height = 820 WHERE restaurant_id = $1 AND id = $2`,
        [restProId, zProId],
      );
      await client.query(
        `INSERT INTO dining_tables (
           restaurant_id, zone_id, label, label_normalized, min_capacity, max_capacity, is_active,
           shape, pos_x, pos_y, width, height, rotation, is_locked
         )
         VALUES ($1, $2, 'R1', 'r1', 2, 6, true, 'round', 320, 240, 110, 110, -45, true)`,
        [restProId, zProId],
      );
      await client.query(
        `INSERT INTO zone_floor_elements (
           restaurant_id, zone_id, kind, label, pos_x, pos_y, width, height, rotation, is_locked, z_index
         )
         VALUES
           ($1, $2, 'counter', 'Bar Central', 820, 140, 220, 60, -15, true, 1),
           ($1, $2, 'plant', 'Palmier Entrée', 90, 80, 44, 44, 0, false, 2)`,
        [restProId, zProId],
      );
    });

    // 2. Export complet de restProId
    const expRes = await createExportPost(
      req(`/api/v1/restaurants/${restProId}/data/exports`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { label: "Export 2D RES-01" },
      }),
      { params: Promise.resolve({ restaurantId: restProId }) },
    );
    expect(expRes.status).toBe(201);
    const expJobId = ((await expRes.json()) as { data: { job: { id: string } } }).data.job.id;

    const dlLinkRes = await downloadLinkPost(
      req(`/api/v1/restaurants/${restProId}/data/exports/${expJobId}/download-link`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: restProId, jobId: expJobId }) },
    );
    expect(dlLinkRes.status).toBe(200);
    const dlUrl = ((await dlLinkRes.json()) as { data: { downloadUrl: string } }).data
      .downloadUrl;

    const dlRes = await downloadExportGet(req(dlUrl, { cookie: ownerA.cookie }), {
      params: Promise.resolve({ restaurantId: restProId, jobId: expJobId }),
    });
    expect(dlRes.status).toBe(200);
    const zipEntries = extractZipArchive(new Uint8Array(await dlRes.arrayBuffer()));

    const zonesCsv = new TextDecoder().decode(zipEntries.get("zones.csv")!);
    const tablesCsv = new TextDecoder().decode(zipEntries.get("tables.csv")!);
    const floorElsCsv = new TextDecoder().decode(zipEntries.get("zone_floor_elements.csv")!);

    expect(zonesCsv).toContain("1400,820");
    expect(tablesCsv).toContain("Terrasse 2D,R1,2,6,true,round,320,240,110,110,'-45,true");
    expect(floorElsCsv).toContain("counter,Bar Central,820,140,220,60,'-15,true,1");
    expect(floorElsCsv).toContain("plant,Palmier Entrée,90,80,44,44,0,false,2");

    // 3. Crée un restaurant cible vierge et réimporte tables.csv (enrichi de plan_width/plan_height) + zone_floor_elements.csv
    const orgAId = createdOrgs[0]!.id;
    const targetRestRes = await createRestaurantPost(
      req(`/api/v1/organizations/${orgAId}/restaurants`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { name: "Cible Portabilité 2D", slug: `target-2d-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgAId }) },
    );
    expect(targetRestRes.status).toBe(201);
    const targetRestId = ((await targetRestRes.json()) as { data: { id: string } }).data.id;
    createdRestaurants.push(targetRestId);

    const tablesImportCsv = [
      "external_id,zone_name,table_label,min_capacity,max_capacity,is_active,plan_width,plan_height,shape,pos_x,pos_y,width,height,rotation,is_locked",
      "TBL-2D-1,Terrasse 2D,R1,2,6,true,1400,820,round,320,240,110,110,'-45,true",
      "TBL-2D-BAD,Terrasse 2D,R2,2,4,true,1400,820,round,9999,240,110,110,0,false",
    ].join("\r\n");

    const impTablesRes = await createImportPost(
      req(`/api/v1/restaurants/${targetRestId}/data/imports`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { sourceLabel: "Import 2D Tables", entityKind: "zones_tables" },
      }),
      { params: Promise.resolve({ restaurantId: targetRestId }) },
    );
    expect(impTablesRes.status).toBe(201);
    const impTablesJobId = ((await impTablesRes.json()) as { data: { job: { id: string } } }).data
      .job.id;

    expect(
      (
        await uploadSourcePut(
          req(`/api/v1/restaurants/${targetRestId}/data/imports/${impTablesJobId}/source`, {
            method: "PUT",
            cookie: ownerA.cookie,
            body: { filename: "tables-2d.csv", encoding: "utf8", content: tablesImportCsv },
          }),
          { params: Promise.resolve({ restaurantId: targetRestId, jobId: impTablesJobId }) },
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await putMappingPut(
          req(`/api/v1/restaurants/${targetRestId}/data/imports/${impTablesJobId}/mapping`, {
            method: "PUT",
            cookie: ownerA.cookie,
            body: {
              entityKind: "zones_tables",
              sourceTimezone: "Africa/Abidjan",
              includeOrdinaryNotes: false,
              mappings: [
                { sourceColumn: "external_id", targetField: "external_id" },
                { sourceColumn: "zone_name", targetField: "zone_name" },
                { sourceColumn: "table_label", targetField: "table_label" },
                { sourceColumn: "min_capacity", targetField: "min_capacity" },
                { sourceColumn: "max_capacity", targetField: "max_capacity" },
                { sourceColumn: "is_active", targetField: "is_active" },
                { sourceColumn: "plan_width", targetField: "plan_width" },
                { sourceColumn: "plan_height", targetField: "plan_height" },
                { sourceColumn: "shape", targetField: "shape" },
                { sourceColumn: "pos_x", targetField: "pos_x" },
                { sourceColumn: "pos_y", targetField: "pos_y" },
                { sourceColumn: "width", targetField: "width" },
                { sourceColumn: "height", targetField: "height" },
                { sourceColumn: "rotation", targetField: "rotation" },
                { sourceColumn: "is_locked", targetField: "is_locked" },
              ],
            },
          }),
          { params: Promise.resolve({ restaurantId: targetRestId, jobId: impTablesJobId }) },
        )
      ).status,
    ).toBe(200);

    const previewTablesRes = await previewImportPost(
      req(`/api/v1/restaurants/${targetRestId}/data/imports/${impTablesJobId}/preview`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: targetRestId, jobId: impTablesJobId }) },
    );
    expect(previewTablesRes.status).toBe(200);
    const previewTablesJson = (await previewTablesRes.json()) as {
      data: { job: { previewVersion: string; previewSummary: { readyCount: number; invalidCount: number } } };
    };
    expect(previewTablesJson.data.job.previewSummary.readyCount).toBe(1);
    expect(previewTablesJson.data.job.previewSummary.invalidCount).toBe(1);

    const commitTablesRes = await commitImportPost(
      req(`/api/v1/restaurants/${targetRestId}/data/imports/${impTablesJobId}/commit`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "Idempotency-Key": `res01-tables-${runId}` },
        body: {
          previewVersion: previewTablesJson.data.job.previewVersion,
          selectedRowNumbers: [1],
          confirmNoNotifications: true,
          confirmOwnerResponsibility: true,
        },
      }),
      { params: Promise.resolve({ restaurantId: targetRestId, jobId: impTablesJobId }) },
    );
    expect(commitTablesRes.status).toBe(200);

    // 4. Réimport des éléments décoratifs directement depuis zone_floor_elements.csv exporté
    const impElsRes = await createImportPost(
      req(`/api/v1/restaurants/${targetRestId}/data/imports`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { sourceLabel: "Import 2D Décor", entityKind: "zone_floor_elements" },
      }),
      { params: Promise.resolve({ restaurantId: targetRestId }) },
    );
    expect(impElsRes.status).toBe(201);
    const impElsJobId = ((await impElsRes.json()) as { data: { job: { id: string } } }).data.job.id;

    expect(
      (
        await uploadSourcePut(
          req(`/api/v1/restaurants/${targetRestId}/data/imports/${impElsJobId}/source`, {
            method: "PUT",
            cookie: ownerA.cookie,
            body: { filename: "zone_floor_elements.csv", encoding: "utf8", content: floorElsCsv },
          }),
          { params: Promise.resolve({ restaurantId: targetRestId, jobId: impElsJobId }) },
        )
      ).status,
    ).toBe(200);

    expect(
      (
        await putMappingPut(
          req(`/api/v1/restaurants/${targetRestId}/data/imports/${impElsJobId}/mapping`, {
            method: "PUT",
            cookie: ownerA.cookie,
            body: {
              entityKind: "zone_floor_elements",
              sourceTimezone: "Africa/Abidjan",
              includeOrdinaryNotes: false,
              mappings: [
                { sourceColumn: "id", targetField: "external_id" },
                { sourceColumn: "zone_name", targetField: "zone_name" },
                { sourceColumn: "kind", targetField: "kind" },
                { sourceColumn: "label", targetField: "label" },
                { sourceColumn: "pos_x", targetField: "pos_x" },
                { sourceColumn: "pos_y", targetField: "pos_y" },
                { sourceColumn: "width", targetField: "width" },
                { sourceColumn: "height", targetField: "height" },
                { sourceColumn: "rotation", targetField: "rotation" },
                { sourceColumn: "is_locked", targetField: "is_locked" },
                { sourceColumn: "z_index", targetField: "z_index" },
              ],
            },
          }),
          { params: Promise.resolve({ restaurantId: targetRestId, jobId: impElsJobId }) },
        )
      ).status,
    ).toBe(200);

    const previewElsRes = await previewImportPost(
      req(`/api/v1/restaurants/${targetRestId}/data/imports/${impElsJobId}/preview`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: targetRestId, jobId: impElsJobId }) },
    );
    expect(previewElsRes.status).toBe(200);
    const previewElsJson = (await previewElsRes.json()) as {
      data: { job: { previewVersion: string; previewSummary: { readyCount: number } } };
    };
    expect(previewElsJson.data.job.previewSummary.readyCount).toBe(2);

    const commitElsRes = await commitImportPost(
      req(`/api/v1/restaurants/${targetRestId}/data/imports/${impElsJobId}/commit`, {
        method: "POST",
        cookie: ownerA.cookie,
        headers: { "Idempotency-Key": `res01-elements-${runId}` },
        body: {
          previewVersion: previewElsJson.data.job.previewVersion,
          selectedRowNumbers: [1, 2],
          confirmNoNotifications: true,
          confirmOwnerResponsibility: true,
        },
      }),
      { params: Promise.resolve({ restaurantId: targetRestId, jobId: impElsJobId }) },
    );
    expect(commitElsRes.status).toBe(200);

    // 5. Vérification en base cible que toutes les coordonnées, rotation négative, plan_width/height et éléments 2D sont restaurés
    await withTenantTransaction(migratorPool, targetRestId, async (client) => {
      const zRow = await client.query<{ plan_width: number; plan_height: number }>(
        `SELECT plan_width, plan_height FROM zones WHERE restaurant_id = $1 AND name_normalized = 'terrasse 2d'`,
        [targetRestId],
      );
      expect(zRow.rows[0]?.plan_width).toBe(1400);
      expect(zRow.rows[0]?.plan_height).toBe(820);

      const tRow = await client.query<{
        shape: string;
        pos_x: string;
        pos_y: string;
        width: string;
        height: string;
        rotation: string;
        is_locked: boolean;
      }>(
        `SELECT shape, pos_x, pos_y, width, height, rotation, is_locked
         FROM dining_tables WHERE restaurant_id = $1 AND label_normalized = 'r1'`,
        [targetRestId],
      );
      expect(tRow.rows[0]?.shape).toBe("round");
      expect(Number(tRow.rows[0]?.pos_x)).toBe(320);
      expect(Number(tRow.rows[0]?.pos_y)).toBe(240);
      expect(Number(tRow.rows[0]?.width)).toBe(110);
      expect(Number(tRow.rows[0]?.height)).toBe(110);
      expect(Number(tRow.rows[0]?.rotation)).toBe(-45);
      expect(tRow.rows[0]?.is_locked).toBe(true);

      const els = await client.query<{
        kind: string;
        label: string;
        rotation: string;
        is_locked: boolean;
        z_index: number;
      }>(
        `SELECT kind, label, rotation, is_locked, z_index
         FROM zone_floor_elements WHERE restaurant_id = $1 ORDER BY z_index ASC`,
        [targetRestId],
      );
      expect(els.rows).toHaveLength(2);
      expect(els.rows[0]?.kind).toBe("counter");
      expect(Number(els.rows[0]?.rotation)).toBe(-15);
      expect(els.rows[0]?.is_locked).toBe(true);
      expect(els.rows[1]?.kind).toBe("plant");
    });

    // 6. Vérifie la détection de doublon lors d'un second import des mêmes éléments décoratifs
    const dupElsJobRes = await createImportPost(
      req(`/api/v1/restaurants/${targetRestId}/data/imports`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { sourceLabel: "Import 2D Décor", entityKind: "zone_floor_elements" },
      }),
      { params: Promise.resolve({ restaurantId: targetRestId }) },
    );
    const dupElsJobId = ((await dupElsJobRes.json()) as { data: { job: { id: string } } }).data.job
      .id;
    await uploadSourcePut(
      req(`/api/v1/restaurants/${targetRestId}/data/imports/${dupElsJobId}/source`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: { filename: "zone_floor_elements.csv", encoding: "utf8", content: floorElsCsv },
      }),
      { params: Promise.resolve({ restaurantId: targetRestId, jobId: dupElsJobId }) },
    );
    await putMappingPut(
      req(`/api/v1/restaurants/${targetRestId}/data/imports/${dupElsJobId}/mapping`, {
        method: "PUT",
        cookie: ownerA.cookie,
        body: {
          entityKind: "zone_floor_elements",
          sourceTimezone: "Africa/Abidjan",
          includeOrdinaryNotes: false,
          mappings: [
            { sourceColumn: "id", targetField: "external_id" },
            { sourceColumn: "zone_name", targetField: "zone_name" },
            { sourceColumn: "kind", targetField: "kind" },
            { sourceColumn: "label", targetField: "label" },
            { sourceColumn: "pos_x", targetField: "pos_x" },
            { sourceColumn: "pos_y", targetField: "pos_y" },
            { sourceColumn: "width", targetField: "width" },
            { sourceColumn: "height", targetField: "height" },
          ],
        },
      }),
      { params: Promise.resolve({ restaurantId: targetRestId, jobId: dupElsJobId }) },
    );
    const dupPreviewRes = await previewImportPost(
      req(`/api/v1/restaurants/${targetRestId}/data/imports/${dupElsJobId}/preview`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: targetRestId, jobId: dupElsJobId }) },
    );
    const dupPreviewJson = (await dupPreviewRes.json()) as {
      data: { job: { previewSummary: { readyCount: number; duplicateExistingCount: number } } };
    };
    expect(dupPreviewJson.data.job.previewSummary.readyCount).toBe(0);
    expect(dupPreviewJson.data.job.previewSummary.duplicateExistingCount).toBe(2);
  });
});
