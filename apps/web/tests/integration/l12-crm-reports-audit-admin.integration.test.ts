import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { GET as adminIncidentsGet } from "../../src/app/api/v1/admin/incidents/route";
import { GET as adminOrgsGet } from "../../src/app/api/v1/admin/organizations/route";
import { GET as adminRestaurantsGet } from "../../src/app/api/v1/admin/restaurants/route";
import { POST as createOrgPost } from "../../src/app/api/v1/organizations/route";
import { POST as createRestaurantPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { GET as listAuditGet } from "../../src/app/api/v1/restaurants/[restaurantId]/audit/route";
import {
  GET as getCustomerDetail,
  PATCH as patchCustomer,
} from "../../src/app/api/v1/restaurants/[restaurantId]/customers/[customerId]/route";
import {
  GET as listCustomersGet,
  POST as createCustomerPost,
} from "../../src/app/api/v1/restaurants/[restaurantId]/customers/route";
import { PATCH as updateMemberRolePatch } from "../../src/app/api/v1/restaurants/[restaurantId]/members/[memberId]/role/route";
import { POST as suspendMemberPost } from "../../src/app/api/v1/restaurants/[restaurantId]/members/[memberId]/suspend/route";
import { POST as copyReportPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reports/[reportId]/copy/route";
import { POST as exportReportPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reports/[reportId]/export/route";
import {
  GET as getReportDetail,
  PATCH as patchReport,
} from "../../src/app/api/v1/restaurants/[restaurantId]/reports/[reportId]/route";
import { DELETE as revokeShareDelete } from "../../src/app/api/v1/restaurants/[restaurantId]/reports/[reportId]/shares/[shareId]/route";
import { POST as shareReportPost } from "../../src/app/api/v1/restaurants/[restaurantId]/reports/[reportId]/shares/route";
import {
  GET as listReportsGet,
  POST as createReportPost,
} from "../../src/app/api/v1/restaurants/[restaurantId]/reports/route";
import { POST as createCustomRolePost } from "../../src/app/api/v1/restaurants/[restaurantId]/roles/route";
import { SYSTEM_ROLE_IDS, createPgPool } from "@ros/db";

const MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test_l12";
const APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test_l12";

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
    "cf-connecting-ip": "196.47.128.112",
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

describe("Lot 12 (L12) — Intégration API complète : CRM, REPORT-001..005, AUDIT-001..002, Starter/Pro/Premium & Super Admin", () => {
  const migratorPool = createPgPool(MIGRATOR_URL, 5);
  const runId = randomUUID().slice(0, 8);
  const password = "L12IntegrationPassword#2026!";

  const createdUserIds: string[] = [];
  const createdRestIds: string[] = [];
  const createdOrgIds: string[] = [];

  let ownerA: { id: string; email: string; cookie: string };
  let managerA: { id: string; email: string; cookie: string };
  let receptionistA: { id: string; email: string; cookie: string };
  let ownerB: { id: string; email: string; cookie: string };
  let activeAdmin: { id: string; email: string; cookie: string };
  let suspendedAdmin: { id: string; email: string; cookie: string };

  let orgAId = "";
  let orgBId = "";
  let restPremiumId = "";
  let restProId = "";
  let restStarterId = "";
  let restBId = "";

  let managerAMembershipId = "";
  let receptionistAMembershipId = "";
  let noReportRoleId = "";

  beforeAll(async () => {
    process.env.DATABASE_URL_APP = APP_URL;
    process.env.APP_ENV = "test";

    ownerA = await signUp(`l12-own-a-${runId}@ros.test`, "Propriétaire A", password);
    managerA = await signUp(`l12-mgr-a-${runId}@ros.test`, "Manager A", password);
    receptionistA = await signUp(`l12-rec-a-${runId}@ros.test`, "Réceptionniste A", password);
    ownerB = await signUp(`l12-own-b-${runId}@ros.test`, "Propriétaire B", password);
    activeAdmin = await signUp(`l12-adm-ok-${runId}@ros.test`, "Admin SaaS Actif", password);
    suspendedAdmin = await signUp(`l12-adm-ko-${runId}@ros.test`, "Admin SaaS Suspendu", password);

    createdUserIds.push(
      ownerA.id,
      managerA.id,
      receptionistA.id,
      ownerB.id,
      activeAdmin.id,
      suspendedAdmin.id,
    );

    // Crée Org A avec 3 restaurants (Premium, Pro, Starter) + Org B avec Resto B (Premium)
    orgAId = (
      await (
        await createOrgPost(
          req("/api/v1/organizations", {
            method: "POST",
            cookie: ownerA.cookie,
            body: { name: `Org L12 A ${runId}` },
          }),
        )
      ).json()
    ).data.id;
    createdOrgIds.push(orgAId);

    for (const [label, slugSuffix] of [
      ["Resto Premium L12", "prem"],
      ["Resto Pro L12", "pro"],
      ["Resto Starter L12", "start"],
    ] as const) {
      const r = await createRestaurantPost(
        req(`/api/v1/organizations/${orgAId}/restaurants`, {
          method: "POST",
          cookie: ownerA.cookie,
          body: { name: label, slug: `l12-${slugSuffix}-${runId}` },
        }),
        { params: Promise.resolve({ organizationId: orgAId }) },
      );
      expect(r.status).toBe(201);
      const id = ((await r.json()) as { data: { id: string } }).data.id;
      createdRestIds.push(id);
      if (slugSuffix === "prem") restPremiumId = id;
      if (slugSuffix === "pro") restProId = id;
      if (slugSuffix === "start") restStarterId = id;
    }

    orgBId = (
      await (
        await createOrgPost(
          req("/api/v1/organizations", {
            method: "POST",
            cookie: ownerB.cookie,
            body: { name: `Org L12 B ${runId}` },
          }),
        )
      ).json()
    ).data.id;
    createdOrgIds.push(orgBId);

    const rB = await createRestaurantPost(
      req(`/api/v1/organizations/${orgBId}/restaurants`, {
        method: "POST",
        cookie: ownerB.cookie,
        body: { name: "Resto B Isolé", slug: `l12-b-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgBId }) },
    );
    restBId = ((await rB.json()) as { data: { id: string } }).data.id;
    createdRestIds.push(restBId);

    // Configure les plans + memberships + saas_admins via ros_migrator
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`INSERT INTO saas_admins (user_id, status) VALUES ($1, 'active')`, [
        activeAdmin.id,
      ]);
      await c.query(`INSERT INTO saas_admins (user_id, status) VALUES ($1, 'suspended')`, [
        suspendedAdmin.id,
      ]);

      // Fixe les plans sur les 4 restaurants
      for (const [rid, plan] of [
        [restPremiumId, "premium"],
        [restProId, "pro"],
        [restStarterId, "starter"],
        [restBId, "premium"],
      ] as const) {
        await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [rid]);
        await c.query(
          `UPDATE restaurants SET current_plan_code = $2, status = 'active' WHERE id = $1`,
          [rid, plan],
        );
      }

      // Ajoute Manager A + Réceptionniste A sur le restaurant Premium
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [restPremiumId]);
      managerAMembershipId = (
        await c.query<{ id: string }>(
          `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
           VALUES ($1, $2, $3, 'manager', 'active') RETURNING id`,
          [restPremiumId, managerA.id, SYSTEM_ROLE_IDS.manager],
        )
      ).rows[0]!.id;

      receptionistAMembershipId = (
        await c.query<{ id: string }>(
          `INSERT INTO memberships (restaurant_id, user_id, role_id, role_code, status)
           VALUES ($1, $2, $3, 'receptionist', 'active') RETURNING id`,
          [restPremiumId, receptionistA.id, SYSTEM_ROLE_IDS.receptionist],
        )
      ).rows[0]!.id;

      await c.query("COMMIT");
    } catch (err) {
      await c.query("ROLLBACK").catch(() => undefined);
      throw err;
    } finally {
      c.release();
    }

    // Crée un rôle personnalisé sans `report:read` ni `customer:write` pour tester REPORT-005 & CRM RBAC
    const roleRes = await createCustomRolePost(
      req(`/api/v1/restaurants/${restPremiumId}/roles`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {
          code: `accueil-minimal-${runId}`,
          label: "Accueil sans rapports",
          permissions: ["dashboard:read", "customer:read"],
        },
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId }) },
    );
    expect(roleRes.status).toBe(201);
    noReportRoleId = ((await roleRes.json()) as { data: { id: string } }).data.id;
  });

  afterAll(async () => {
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      for (const rid of createdRestIds) {
        await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [rid]);
        await c.query(`DELETE FROM report_shares WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM saved_reports WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM audit_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM reservations WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM customers WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM roles WHERE restaurant_id = $1`, [rid]);
        await c.query(`DELETE FROM restaurants WHERE id = $1`, [rid]);
      }
      await c.query(`SELECT set_config('app.tenant_id', '', true)`);
      for (const [oid, uid] of [
        [orgAId, ownerA.id],
        [orgBId, ownerB.id],
      ] as const) {
        if (!oid) continue;
        await c.query(`SELECT set_config('app.user_id', $1, true)`, [uid]);
        await c.query(`DELETE FROM organizations WHERE id = $1`, [oid]);
      }
      await c.query(`DELETE FROM saas_admins WHERE user_id = ANY($1::text[])`, [createdUserIds]);
      await c.query(`DELETE FROM auth_session WHERE user_id = ANY($1::text[])`, [createdUserIds]);
      await c.query(`DELETE FROM auth_account WHERE user_id = ANY($1::text[])`, [createdUserIds]);
      await c.query(`DELETE FROM auth_user WHERE id = ANY($1::text[])`, [createdUserIds]);
      await c.query("COMMIT");
    } catch {
      await c.query("ROLLBACK").catch(() => undefined);
    } finally {
      c.release();
      await migratorPool.end();
    }
  });

  it("CRM Clients : création, zéro fusion auto risquée (409), mise à jour, injection CSV maîtrisée et isolation tenant", async () => {
    // 1. Création client avec formule dangereuse dans le nom pour vérifier la neutralisation CSV plus tard
    const createRes = await createCustomerPost(
      req(`/api/v1/restaurants/${restPremiumId}/customers`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {
          name: "=HYPERLINK(\"http://evil.ci\",\"Awa\")",
          phoneE164: "+2250700001212",
          email: "awa.l12@exemple.ci",
          notesRedacted: "Table calme près de la fenêtre",
        },
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId }) },
    );
    expect(createRes.status).toBe(201);
    const createdCustomer = ((await createRes.json()) as { data: { customer: { id: string } } })
      .data.customer;

    // 2. Zéro fusion automatique sur même téléphone -> 409 CONFLICT
    const dupRes = await createCustomerPost(
      req(`/api/v1/restaurants/${restPremiumId}/customers`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: {
          name: "Autre Nom Même Téléphone",
          phoneE164: "+2250700001212",
        },
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId }) },
    );
    expect(dupRes.status).toBe(409);

    // 3. Liste CRM + mise à jour
    const listRes = await listCustomersGet(
      req(`/api/v1/restaurants/${restPremiumId}/customers?search=awa`),
      { params: Promise.resolve({ restaurantId: restPremiumId }) },
    );
    expect(listRes.status).toBe(401); // sans cookie -> 401

    const listAuthed = await listCustomersGet(
      req(`/api/v1/restaurants/${restPremiumId}/customers?search=awa`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: restPremiumId }) },
    );
    expect(listAuthed.status).toBe(200);
    const listData = (await listAuthed.json()) as {
      data: { kpis: { uniqueCustomers: number }; customers: Array<{ id: string; phoneMasked: string }> };
    };
    expect(listData.data.kpis.uniqueCustomers).toBe(1);
    expect(listData.data.customers[0]?.phoneMasked).toContain("••••");

    const patchRes = await patchCustomer(
      req(`/api/v1/restaurants/${restPremiumId}/customers/${createdCustomer.id}`, {
        method: "PATCH",
        cookie: ownerA.cookie,
        body: { notesRedacted: "Préfère terrasse" },
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId, customerId: createdCustomer.id }) },
    );
    expect(patchRes.status).toBe(200);

    // 4. Cross-tenant Owner B ne peut pas lire les clients du Restaurant A
    const crossRes = await getCustomerDetail(
      req(`/api/v1/restaurants/${restPremiumId}/customers/${createdCustomer.id}`, {
        cookie: ownerB.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId, customerId: createdCustomer.id }) },
    );
    expect(crossRes.status).toBe(404);
  });

  it("Plans Starter vs Pro vs Premium : Starter 403, Pro stats/export basique mais sauvegarde/partage 403", async () => {
    // Starter : bloqué 403 sur GET /reports, POST /reports, POST /export et GET /audit
    expect(
      (
        await listReportsGet(
          req(`/api/v1/restaurants/${restStarterId}/reports`, { cookie: ownerA.cookie }),
          { params: Promise.resolve({ restaurantId: restStarterId }) },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await exportReportPost(
          req(`/api/v1/restaurants/${restStarterId}/reports/live/export`, {
            method: "POST",
            cookie: ownerA.cookie,
            body: {},
          }),
          { params: Promise.resolve({ restaurantId: restStarterId, reportId: "live" }) },
        )
      ).status,
    ).toBe(403);

    expect(
      (
        await listAuditGet(
          req(`/api/v1/restaurants/${restStarterId}/audit`, { cookie: ownerA.cookie }),
          { params: Promise.resolve({ restaurantId: restStarterId }) },
        )
      ).status,
    ).toBe(403);

    // Pro : GET /reports -> 200 (stats live uniquement), export 'live' -> 200, mais POST /reports -> 403 & GET /audit -> 403
    const proGet = await listReportsGet(
      req(`/api/v1/restaurants/${restProId}/reports`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: restProId }) },
    );
    expect(proGet.status).toBe(200);
    const proJson = (await proGet.json()) as {
      data: { entitlements: { advancedReportsAndExport: boolean; savedAndSharedReports: boolean } };
    };
    expect(proJson.data.entitlements.advancedReportsAndExport).toBe(true);
    expect(proJson.data.entitlements.savedAndSharedReports).toBe(false);

    const proExport = await exportReportPost(
      req(`/api/v1/restaurants/${restProId}/reports/live/export`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { delimiter: ";" },
      }),
      { params: Promise.resolve({ restaurantId: restProId, reportId: "live" }) },
    );
    expect(proExport.status).toBe(200);
    expect(proExport.headers.get("content-type")).toContain("text/csv");

    const proCreateBlocked = await createReportPost(
      req(`/api/v1/restaurants/${restProId}/reports`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { title: "Interdit en Pro", config: { periodDays: 7, stateFilter: "all", groupBy: "day" } },
      }),
      { params: Promise.resolve({ restaurantId: restProId }) },
    );
    expect(proCreateBlocked.status).toBe(403);

    const proAuditBlocked = await listAuditGet(
      req(`/api/v1/restaurants/${restProId}/audit`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: restProId }) },
    );
    expect(proAuditBlocked.status).toBe(403);
  });

  it("REPORT-001..005 : privé par défaut, partage readonly (403 sur PATCH), créateur suspendu -> readonly + copie owner, perte de rôle -> partage révoqué & CSV neutralisé", async () => {
    // REPORT-001 : Manager A crée un rapport Premium -> privé par défaut
    const createRes = await createReportPost(
      req(`/api/v1/restaurants/${restPremiumId}/reports`, {
        method: "POST",
        cookie: managerA.cookie,
        body: {
          title: "Activité Dîner Manager",
          config: { periodDays: 30, stateFilter: "all", groupBy: "day" },
        },
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId }) },
    );
    expect(createRes.status).toBe(201);
    const report = ((await createRes.json()) as { data: { report: { id: string; visibility: string; version: number } } })
      .data.report;
    expect(report.visibility).toBe("private");

    // Invisible pour Réceptionniste A ET même pour Owner A tant que créateur actif sans partage
    expect(
      (
        await getReportDetail(
          req(`/api/v1/restaurants/${restPremiumId}/reports/${report.id}`, {
            cookie: receptionistA.cookie,
          }),
          { params: Promise.resolve({ restaurantId: restPremiumId, reportId: report.id }) },
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await getReportDetail(
          req(`/api/v1/restaurants/${restPremiumId}/reports/${report.id}`, {
            cookie: ownerA.cookie,
          }),
          { params: Promise.resolve({ restaurantId: restPremiumId, reportId: report.id }) },
        )
      ).status,
    ).toBe(404);

    // REPORT-002 : Manager A partage explicitement avec Réceptionniste A
    const shareRes = await shareReportPost(
      req(`/api/v1/restaurants/${restPremiumId}/reports/${report.id}/shares`, {
        method: "POST",
        cookie: managerA.cookie,
        body: { recipientMembershipId: receptionistAMembershipId },
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId, reportId: report.id }) },
    );
    expect(shareRes.status).toBe(201);
    const shareId = ((await shareRes.json()) as { data: { share: { id: string } } }).data.share.id;

    // Réceptionniste A peut désormais consulter le rapport
    const recGet = await getReportDetail(
      req(`/api/v1/restaurants/${restPremiumId}/reports/${report.id}`, {
        cookie: receptionistA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId, reportId: report.id }) },
    );
    expect(recGet.status).toBe(200);

    // REPORT-003 : Réceptionniste A tente de modifier l'original -> 403 FORBIDDEN !
    const recPatch = await patchReport(
      req(`/api/v1/restaurants/${restPremiumId}/reports/${report.id}`, {
        method: "PATCH",
        cookie: receptionistA.cookie,
        body: { title: "Modification interdite", expectedVersion: report.version },
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId, reportId: report.id }) },
    );
    expect(recPatch.status).toBe(403);

    // Réceptionniste A n'a pas `report:export` -> 403 sur export CSV ; Manager A l'a -> 200 CSV neutralisé !
    const recExport = await exportReportPost(
      req(`/api/v1/restaurants/${restPremiumId}/reports/${report.id}/export`, {
        method: "POST",
        cookie: receptionistA.cookie,
        body: {},
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId, reportId: report.id }) },
    );
    expect(recExport.status).toBe(403);

    // Insère une réservation pour le client dont le nom commence par `=HYPERLINK(...)` afin de vérifier la neutralisation CSV réelle
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query(`SELECT set_config('app.tenant_id', $1, true)`, [restPremiumId]);
      const custId = (
        await c.query<{ id: string }>(
          `SELECT id FROM customers WHERE restaurant_id = $1 LIMIT 1`,
          [restPremiumId],
        )
      ).rows[0]!.id;
      await c.query(
        `INSERT INTO reservations (
           restaurant_id, public_reference, customer_id, party_size,
           service_name, service_start, service_end, duration_minutes,
           state, confirmation_mode, source
         )
         VALUES ($1, $2, $3, 2, 'Dîner', now(), now() + interval '90 minutes', 90, 'confirmed', 'auto', 'staff')`,
        [restPremiumId, `ROS-${runId.toUpperCase().slice(0, 6)}`, custId],
      );
      await c.query("COMMIT");
    } finally {
      c.release();
    }

    const mgrExport = await exportReportPost(
      req(`/api/v1/restaurants/${restPremiumId}/reports/${report.id}/export`, {
        method: "POST",
        cookie: managerA.cookie,
        body: { delimiter: ";" },
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId, reportId: report.id }) },
    );
    expect(mgrExport.status).toBe(200);
    const csvBuf = Buffer.from(await mgrExport.arrayBuffer());
    // UTF-8 BOM (EF BB BF) préservé sur le flux binaire HTTP
    expect(csvBuf[0]).toBe(0xef);
    expect(csvBuf[1]).toBe(0xbb);
    expect(csvBuf[2]).toBe(0xbf);
    const csvText = csvBuf.toString("utf8");
    expect(csvText).toContain("'=HYPERLINK(");

    // REPORT-005 : Réceptionniste A change vers le rôle sans `report:read` -> perte immédiate d'accès + partage révoqué !
    const changeRoleRes = await updateMemberRolePatch(
      req(`/api/v1/restaurants/${restPremiumId}/members/${receptionistAMembershipId}/role`, {
        method: "PATCH",
        cookie: ownerA.cookie,
        body: { roleId: noReportRoleId },
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId, memberId: receptionistAMembershipId }) },
    );
    expect(changeRoleRes.status).toBe(200);

    const recAfterLoss = await getReportDetail(
      req(`/api/v1/restaurants/${restPremiumId}/reports/${report.id}`, {
        cookie: receptionistA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId, reportId: report.id }) },
    );
    expect(recAfterLoss.status).toBe(403);

    // Même si on révoque explicitement ce shareId, il est déjà révoqué automatiquement (404)
    const doubleRevoke = await revokeShareDelete(
      req(`/api/v1/restaurants/${restPremiumId}/reports/${report.id}/shares/${shareId}`, {
        method: "DELETE",
        cookie: managerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId, reportId: report.id, shareId }) },
    );
    expect(doubleRevoke.status).toBe(404);

    // REPORT-004 : Manager A est suspendu -> rapport bascule en `historical_readonly` ; Owner A ne peut pas PATCH (403) mais PEUT copier (201) !
    const suspendRes = await suspendMemberPost(
      req(`/api/v1/restaurants/${restPremiumId}/members/${managerAMembershipId}/suspend`, {
        method: "POST",
        cookie: ownerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId, memberId: managerAMembershipId }) },
    );
    expect(suspendRes.status).toBe(200);

    const ownerReadArchived = await getReportDetail(
      req(`/api/v1/restaurants/${restPremiumId}/reports/${report.id}`, {
        cookie: ownerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId, reportId: report.id }) },
    );
    expect(ownerReadArchived.status).toBe(200);
    const archivedData = (await ownerReadArchived.json()) as {
      data: { report: { historicalReadonly: boolean; capabilities: { canEdit: boolean; canCopy: boolean } } };
    };
    expect(archivedData.data.report.historicalReadonly).toBe(true);
    expect(archivedData.data.report.capabilities.canEdit).toBe(false);
    expect(archivedData.data.report.capabilities.canCopy).toBe(true);

    // PATCH sur l'original historique -> 403
    expect(
      (
        await patchReport(
          req(`/api/v1/restaurants/${restPremiumId}/reports/${report.id}`, {
            method: "PATCH",
            cookie: ownerA.cookie,
            body: { title: "Edit impossible", expectedVersion: report.version },
          }),
          { params: Promise.resolve({ restaurantId: restPremiumId, reportId: report.id }) },
        )
      ).status,
    ).toBe(403);

    // Copie par le propriétaire -> 201 avec nouvel ID et originalReportId pointant sur l'archive
    const copyRes = await copyReportPost(
      req(`/api/v1/restaurants/${restPremiumId}/reports/${report.id}/copy`, {
        method: "POST",
        cookie: ownerA.cookie,
        body: { title: "Activité Dîner (reprise propriétaire)" },
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId, reportId: report.id }) },
    );
    expect(copyRes.status).toBe(201);
    const copied = ((await copyRes.json()) as {
      data: { report: { id: string; originalReportId: string; historicalReadonly: boolean; version: number } };
    }).data.report;
    expect(copied.id).not.toBe(report.id);
    expect(copied.originalReportId).toBe(report.id);
    expect(copied.historicalReadonly).toBe(false);

    // La copie est bien modifiable par le propriétaire
    const patchCopy = await patchReport(
      req(`/api/v1/restaurants/${restPremiumId}/reports/${copied.id}`, {
        method: "PATCH",
        cookie: ownerA.cookie,
        body: { title: "Activité Dîner (éditée)", expectedVersion: copied.version },
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId, reportId: copied.id }) },
    );
    expect(patchCopy.status).toBe(200);
  });

  it("AUDIT-001 & AUDIT-002 : événements tracés par famille/acteur, isolation inter-restaurants et RBAC audit:read", async () => {
    // AUDIT-001 : Owner A consulte l'audit Premium de son restaurant et retrouve les événements staff/permissions/reports/crm
    const auditRes = await listAuditGet(
      req(`/api/v1/restaurants/${restPremiumId}/audit?limit=50`, { cookie: ownerA.cookie }),
      { params: Promise.resolve({ restaurantId: restPremiumId }) },
    );
    expect(auditRes.status).toBe(200);
    const auditData = (await auditRes.json()) as {
      data: {
        events: Array<{ eventFamily: string; action: string }>;
        kpis: { actionsToday: number; permissionActions: number };
      };
    };
    expect(auditData.data.kpis.actionsToday).toBeGreaterThanOrEqual(5);
    const families = new Set(auditData.data.events.map((e) => e.eventFamily));
    expect(families.has("reports")).toBe(true);
    expect(families.has("staff")).toBe(true);
    expect(families.has("permissions")).toBe(true);
    expect(families.has("crm")).toBe(true);

    // Filtre par famille
    const filtered = await listAuditGet(
      req(`/api/v1/restaurants/${restPremiumId}/audit?family=permissions`, {
        cookie: ownerA.cookie,
      }),
      { params: Promise.resolve({ restaurantId: restPremiumId }) },
    );
    expect(filtered.status).toBe(200);
    const filteredEvents = ((await filtered.json()) as {
      data: { events: Array<{ eventFamily: string }> };
    }).data.events;
    expect(filteredEvents.length).toBeGreaterThanOrEqual(1);
    expect(filteredEvents.every((e) => e.eventFamily === "permissions")).toBe(true);

    // Réceptionniste A sans `audit:read` -> 403
    expect(
      (
        await listAuditGet(
          req(`/api/v1/restaurants/${restPremiumId}/audit`, { cookie: receptionistA.cookie }),
          { params: Promise.resolve({ restaurantId: restPremiumId }) },
        )
      ).status,
    ).toBe(403);

    // AUDIT-002 : Owner B tente de lire l'audit Premium du restaurant A -> 404 (refus sans fuite)
    expect(
      (
        await listAuditGet(
          req(`/api/v1/restaurants/${restPremiumId}/audit`, { cookie: ownerB.cookie }),
          { params: Promise.resolve({ restaurantId: restPremiumId }) },
        )
      ).status,
    ).toBe(404);
  });

  it("Super Administration lecture seule (/admin/organizations, /admin/restaurants, /admin/incidents) : actif 200, non-admin et suspendu 403", async () => {
    // Non-admin -> 403 sur les 3 endpoints
    for (const [handler, url] of [
      [adminOrgsGet, "/api/v1/admin/organizations"],
      [adminRestaurantsGet, "/api/v1/admin/restaurants"],
      [adminIncidentsGet, "/api/v1/admin/incidents"],
    ] as const) {
      expect((await handler(req(url, { cookie: ownerA.cookie }))).status).toBe(403);
      expect((await handler(req(url, { cookie: suspendedAdmin.cookie }))).status).toBe(403);
      expect((await handler(req(url))).status).toBe(401);
    }

    // Super Admin actif -> 200 lecture seule
    const orgsRes = await adminOrgsGet(
      req(`/api/v1/admin/organizations?search=${runId}`, { cookie: activeAdmin.cookie }),
    );
    expect(orgsRes.status).toBe(200);
    const orgsData = (await orgsRes.json()) as { data: { organizations: Array<{ id: string }> } };
    expect(orgsData.data.organizations.some((o) => o.id === orgAId)).toBe(true);

    const restosRes = await adminRestaurantsGet(
      req(`/api/v1/admin/restaurants?search=${runId}`, { cookie: activeAdmin.cookie }),
    );
    expect(restosRes.status).toBe(200);
    const restosData = (await restosRes.json()) as { data: { restaurants: Array<{ id: string }> } };
    expect(restosData.data.restaurants.some((r) => r.id === restPremiumId)).toBe(true);

    const incRes = await adminIncidentsGet(
      req("/api/v1/admin/incidents", { cookie: activeAdmin.cookie }),
    );
    expect(incRes.status).toBe(200);
    const incData = (await incRes.json()) as { data: { policyNotice: string } };
    expect(incData.data.policyNotice).toContain("lecture seule");
  });
});
