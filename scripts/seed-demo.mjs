#!/usr/bin/env node
/**
 * Restaurant OS — Script idempotent de provisionnement démo commerciale (local/test uniquement).
 *
 * Prépare 2 établissements réalistes prêts à présenter en démonstration :
 *   1. "La Table des Lagunes" (slug: la-table-des-lagunes, formule Premium)
 *      - Plan de salle 2D complet (Grande Salle + Terrasse Panoramique avec tables 2D & décor)
 *      - 6 fiches clients, 4 réservations futures (aujourd'hui/demain), 1 rapport Premium sauvegardé
 *      - Propriétaire : demo.premium@restaurant-os.local + Manager : demo.manager@restaurant-os.local
 *   2. "Le Maquis du Plateau" (slug: le-maquis-du-plateau, formule Starter)
 *      - 1 zone (Salle Principale), 4 tables, 2 réservations confirmées
 *      - Propriétaire : demo.starter@restaurant-os.local
 *
 * Garde-fous :
 *   - Strictement confiné à localhost / 127.0.0.1 et APP_ENV local|test.
 *   - Zéro secret réel, zéro appel fournisseur externe.
 *
 * Usage :
 *   pnpm run db:seed:demo
 *   BASE_URL=http://localhost:3000 pnpm run db:seed:demo
 */
import { createRequire } from "node:module";

const require = createRequire(new URL("../packages/db/package.json", import.meta.url));
const { Pool } = require("pg");

const BASE_URL = (process.env.BASE_URL ?? "http://localhost:3000").replace(/\/+$/, "");
const APP_ENV = (process.env.APP_ENV ?? "local").trim().toLowerCase();
const MIGRATOR_URL =
  process.env.DATABASE_URL_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_local";

const DEMO_PASSWORD = "DemoRestaurant#2026!";

const PLAN_VERSION_IDS = {
  starter: "11000000-0000-4000-8000-000000000001",
  pro: "11000000-0000-4000-8000-000000000002",
  premium: "11000000-0000-4000-8000-000000000003",
};
const MANAGER_ROLE_ID = "00000000-0000-4000-8000-000000000002";

function assertSafeLocalTarget() {
  if (APP_ENV !== "local" && APP_ENV !== "test") {
    console.error(`Refusé : db:seed:demo est strictement réservé à APP_ENV=local|test (reçu: ${APP_ENV}).`);
    process.exit(1);
  }
  const parsed = new URL(BASE_URL);
  if (parsed.hostname !== "localhost" && parsed.hostname !== "127.0.0.1") {
    console.error(`Refusé : BASE_URL doit cibler localhost ou 127.0.0.1 (reçu: ${BASE_URL}).`);
    process.exit(1);
  }
}

function extractCookies(response) {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

async function apiJson(pathname, { method = "GET", cookie, body, headers = {} } = {}) {
  const res = await fetch(`${BASE_URL}${pathname}`, {
    method,
    headers: {
      origin: BASE_URL,
      ...(cookie ? { cookie } : {}),
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
      ...headers,
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const text = await res.text();
  let json = null;
  try {
    json = text ? JSON.parse(text) : null;
  } catch {
    json = { raw: text };
  }
  return { status: res.status, ok: res.ok, json, response: res };
}

async function ensureUserSession({ email, password, name }) {
  const signIn = await apiJson("/api/auth/sign-in/email", {
    method: "POST",
    body: { email, password },
  });
  if (signIn.ok) {
    return {
      userId: signIn.json?.user?.id,
      email,
      cookie: extractCookies(signIn.response),
      created: false,
    };
  }

  const signUp = await apiJson("/api/auth/sign-up/email", {
    method: "POST",
    body: { email, password, name },
  });
  if (!signUp.ok) {
    throw new Error(
      `Échec authentification/création pour ${email} (${signUp.status}): ${JSON.stringify(signUp.json)}`,
    );
  }
  return {
    userId: signUp.json?.user?.id,
    email,
    cookie: extractCookies(signUp.response),
    created: true,
  };
}

function buildDemoSchedules() {
  const days = [0, 1, 2, 3, 4, 5, 6];
  const services = [];
  for (const weekday of days) {
    services.push({
      weekday,
      serviceName: "Déjeuner",
      localStart: "12:00",
      localEnd: "15:00",
      durationMinutes: 90,
      slotStepMinutes: 15,
      isActive: true,
    });
    services.push({
      weekday,
      serviceName: "Dîner",
      localStart: "19:00",
      localEnd: "23:30",
      durationMinutes: 120,
      slotStepMinutes: 15,
      isActive: true,
    });
  }
  return services;
}

function nextFutureServiceIso(daysAhead, hour, minute) {
  const now = new Date();
  const target = new Date(
    Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + daysAhead, hour, minute, 0),
  );
  if (target.getTime() <= now.getTime() + 45 * 60 * 1000) {
    target.setUTCDate(target.getUTCDate() + 1);
  }
  return target.toISOString();
}

async function ensureOrganization(cookie, orgName) {
  const orgsRes = await apiJson("/api/v1/organizations", { cookie });
  if (!orgsRes.ok) {
    throw new Error(`Impossible de lister les organisations (${orgsRes.status})`);
  }
  const existing = (orgsRes.json?.data?.organizations ?? []).find((o) => o.name === orgName);
  if (existing) return existing.id;

  const created = await apiJson("/api/v1/organizations", {
    method: "POST",
    cookie,
    body: { name: orgName },
  });
  if (!created.ok) {
    throw new Error(`Création organisation "${orgName}" échouée (${created.status})`);
  }
  return created.json.data.id;
}

async function ensureRestaurant({ cookie, organizationId, name, slug }) {
  const meRes = await apiJson("/api/v1/me", { cookie });
  if (!meRes.ok) {
    throw new Error(`GET /api/v1/me échoué (${meRes.status})`);
  }
  const existing = (meRes.json?.data?.restaurants ?? []).find((r) => r.slug === slug);
  if (existing) {
    return { restaurantId: existing.id, status: existing.status };
  }

  const created = await apiJson(`/api/v1/organizations/${organizationId}/restaurants`, {
    method: "POST",
    cookie,
    body: {
      name,
      slug,
      timezone: "Africa/Abidjan",
      publicDescription: `${name} — Établissement de démonstration Restaurant OS à Abidjan.`,
    },
  });
  if (!created.ok) {
    throw new Error(
      `Création restaurant "${slug}" échouée (${created.status}): ${JSON.stringify(created.json)}`,
    );
  }
  const restaurantId = created.json.data.id;

  const schedRes = await apiJson(`/api/v1/restaurants/${restaurantId}/schedules`, {
    method: "PUT",
    cookie,
    body: {
      timezone: "Africa/Abidjan",
      confirmationMode: "auto",
      pendingTtlMinutes: 30,
      selfCancelCutoffHours: 2,
      services: buildDemoSchedules(),
      exceptions: [],
    },
  });
  if (!schedRes.ok) {
    throw new Error(`Configuration horaires "${slug}" échouée (${schedRes.status})`);
  }

  return { restaurantId, status: "draft" };
}

async function activateRestaurantIfDraft(cookie, restaurantId, slug) {
  const meRes = await apiJson("/api/v1/me", { cookie });
  const current = (meRes.json?.data?.restaurants ?? []).find((r) => r.id === restaurantId);
  if (current && current.status !== "draft") {
    return;
  }
  const activateRes = await apiJson(`/api/v1/restaurants/${restaurantId}/activate`, {
    method: "POST",
    cookie,
    body: {},
  });
  if (!activateRes.ok) {
    throw new Error(
      `Activation "${slug}" échouée (${activateRes.status}): ${JSON.stringify(activateRes.json)}`,
    );
  }
}

async function applyPlanAndTeamInDb(pool, { restaurantId, planCode, managerUserId }) {
  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    await client.query(`SELECT set_config('app.tenant_id', $1, true)`, [restaurantId]);
    await client.query(`UPDATE restaurants SET current_plan_code = $2 WHERE id = $1`, [
      restaurantId,
      planCode,
    ]);
    await client.query(
      `UPDATE subscriptions
       SET current_plan_code = $2,
           current_plan_version_id = $3,
           state = 'active',
           payment_status = 'paid',
           trial_started_at = NULL,
           trial_ends_at = NULL,
           updated_at = now()
       WHERE restaurant_id = $1`,
      [restaurantId, planCode, PLAN_VERSION_IDS[planCode]],
    );

    if (managerUserId) {
      await client.query(
        `INSERT INTO memberships (restaurant_id, user_id, role_code, role_id, status)
         VALUES ($1, $2, 'manager', $3, 'active')
         ON CONFLICT (restaurant_id, user_id) DO UPDATE
           SET role_code = 'manager', role_id = $3, status = 'active', updated_at = now()`,
        [restaurantId, managerUserId, MANAGER_ROLE_ID],
      );
    }
    await client.query("COMMIT");
  } catch (err) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

async function seedPremiumFloor(cookie, restaurantId) {
  const floorRes = await apiJson(`/api/v1/restaurants/${restaurantId}/zones`, { cookie });
  if (!floorRes.ok) {
    throw new Error(`Lecture floor Premium échouée (${floorRes.status})`);
  }
  const existingZones = floorRes.json?.data?.zones ?? [];
  if (existingZones.length > 0) return;

  const z1Res = await apiJson(`/api/v1/restaurants/${restaurantId}/zones`, {
    method: "POST",
    cookie,
    body: { name: "Grande Salle", sortOrder: 0, isActive: true },
  });
  if (!z1Res.ok) throw new Error(`Création zone Grande Salle échouée (${z1Res.status})`);
  const z1Id = z1Res.json.data.id;

  const layout1Res = await apiJson(
    `/api/v1/restaurants/${restaurantId}/zones/${z1Id}/floor-layout`,
    {
      method: "PUT",
      cookie,
      body: {
        expectedLayoutVersion: 1,
        planWidth: 1000,
        planHeight: 580,
        deletedTableIds: [],
        tables: [
          {
            label: "S01",
            minCapacity: 2,
            maxCapacity: 2,
            isActive: true,
            shape: "round",
            posX: 160,
            posY: 160,
            width: 84,
            height: 84,
            rotation: 0,
            isLocked: false,
          },
          {
            label: "S02",
            minCapacity: 2,
            maxCapacity: 4,
            isActive: true,
            shape: "square",
            posX: 330,
            posY: 160,
            width: 96,
            height: 96,
            rotation: 0,
            isLocked: false,
          },
          {
            label: "S03",
            minCapacity: 2,
            maxCapacity: 4,
            isActive: true,
            shape: "square",
            posX: 510,
            posY: 160,
            width: 96,
            height: 96,
            rotation: 0,
            isLocked: false,
          },
          {
            label: "S04",
            minCapacity: 4,
            maxCapacity: 6,
            isActive: true,
            shape: "rectangle",
            posX: 240,
            posY: 360,
            width: 150,
            height: 92,
            rotation: 0,
            isLocked: false,
          },
          {
            label: "S05",
            minCapacity: 4,
            maxCapacity: 8,
            isActive: true,
            shape: "rectangle",
            posX: 490,
            posY: 360,
            width: 170,
            height: 96,
            rotation: 0,
            isLocked: false,
          },
          {
            label: "VIP1",
            minCapacity: 6,
            maxCapacity: 10,
            isActive: true,
            shape: "round",
            posX: 780,
            posY: 360,
            width: 132,
            height: 132,
            rotation: 0,
            isLocked: true,
          },
        ],
        elements: [
          {
            kind: "counter",
            label: "Bar & Accueil",
            posX: 780,
            posY: 110,
            width: 210,
            height: 54,
            rotation: 0,
            isLocked: true,
            zIndex: 1,
          },
          {
            kind: "window",
            label: "Baie Lagune",
            posX: 460,
            posY: 26,
            width: 340,
            height: 16,
            rotation: 0,
            isLocked: true,
            zIndex: 0,
          },
          {
            kind: "plant",
            label: "Palmier Entrée",
            posX: 68,
            posY: 74,
            width: 44,
            height: 44,
            rotation: 0,
            isLocked: false,
            zIndex: 2,
          },
          {
            kind: "partition",
            label: "Séparation VIP",
            posX: 650,
            posY: 360,
            width: 16,
            height: 190,
            rotation: 0,
            isLocked: true,
            zIndex: 1,
          },
        ],
      },
    },
  );
  if (!layout1Res.ok) {
    throw new Error(
      `Enregistrement plan 2D Grande Salle échoué (${layout1Res.status}): ${JSON.stringify(layout1Res.json)}`,
    );
  }

  const z2Res = await apiJson(`/api/v1/restaurants/${restaurantId}/zones`, {
    method: "POST",
    cookie,
    body: { name: "Terrasse Panoramique", sortOrder: 1, isActive: true },
  });
  if (!z2Res.ok) throw new Error(`Création zone Terrasse échouée (${z2Res.status})`);
  const z2Id = z2Res.json.data.id;

  const layout2Res = await apiJson(
    `/api/v1/restaurants/${restaurantId}/zones/${z2Id}/floor-layout`,
    {
      method: "PUT",
      cookie,
      body: {
        expectedLayoutVersion: 1,
        planWidth: 1000,
        planHeight: 580,
        deletedTableIds: [],
        tables: [
          {
            label: "T01",
            minCapacity: 2,
            maxCapacity: 4,
            isActive: true,
            shape: "round",
            posX: 200,
            posY: 200,
            width: 96,
            height: 96,
            rotation: 0,
            isLocked: false,
          },
          {
            label: "T02",
            minCapacity: 2,
            maxCapacity: 4,
            isActive: true,
            shape: "round",
            posX: 430,
            posY: 200,
            width: 96,
            height: 96,
            rotation: 0,
            isLocked: false,
          },
          {
            label: "T03",
            minCapacity: 4,
            maxCapacity: 6,
            isActive: true,
            shape: "rectangle",
            posX: 690,
            posY: 200,
            width: 150,
            height: 90,
            rotation: -15,
            isLocked: false,
          },
          {
            label: "T04",
            minCapacity: 2,
            maxCapacity: 4,
            isActive: true,
            shape: "square",
            posX: 320,
            posY: 390,
            width: 96,
            height: 96,
            rotation: 0,
            isLocked: false,
          },
        ],
        elements: [
          {
            kind: "plant",
            label: "Jardinière Nord",
            posX: 80,
            posY: 90,
            width: 52,
            height: 52,
            rotation: 0,
            isLocked: false,
            zIndex: 1,
          },
          {
            kind: "lighting",
            label: "Guirlande Ambre",
            posX: 480,
            posY: 60,
            width: 360,
            height: 18,
            rotation: 0,
            isLocked: true,
            zIndex: 0,
          },
        ],
      },
    },
  );
  if (!layout2Res.ok) {
    throw new Error(`Enregistrement plan 2D Terrasse échoué (${layout2Res.status})`);
  }
}

async function seedPremiumOperationalData(cookie, restaurantId) {

  // Clients CRM (idempotent si déjà présents)
  const existingCustRes = await apiJson(`/api/v1/restaurants/${restaurantId}/customers`, { cookie });
  const existingPhones = new Set(
    (existingCustRes.json?.data?.customers ?? []).map((c) => c.phoneE164).filter(Boolean),
  );
  const demoCustomers = [
    {
      name: "Awa Koné",
      phoneE164: "+2250701112233",
      email: "awa.kone@demo.local",
      notesRedacted: "Préfère la vue sur la lagune",
    },
    {
      name: "Kouamé Yao",
      phoneE164: "+2250702223344",
      email: "kouame.yao@demo.local",
      notesRedacted: "Client régulier déjeuner d'affaires",
    },
    {
      name: "Mariam Diallo",
      phoneE164: "+2250503334455",
      email: "mariam.diallo@demo.local",
      notesRedacted: null,
    },
    {
      name: "Sébastien Kouadio",
      phoneE164: "+2250104445566",
      email: "sebastien.k@demo.local",
      notesRedacted: "Dîner d'équipe mensuel",
    },
  ];
  for (const cust of demoCustomers) {
    if (existingPhones.has(cust.phoneE164)) continue;
    await apiJson(`/api/v1/restaurants/${restaurantId}/customers`, {
      method: "POST",
      cookie,
      body: cust,
    });
  }

  // Réservations futures (si aucune réservation présente)
  const resList = await apiJson(`/api/v1/restaurants/${restaurantId}/reservations`, { cookie });
  if ((resList.json?.data?.reservations ?? []).length === 0) {
    const demoBookings = [
      {
        key: "demo-res-1",
        name: "Awa Koné",
        phone: "+2250701112233",
        email: "awa.kone@demo.local",
        startsAt: nextFutureServiceIso(0, 19, 30),
        partySize: 2,
        notes: "Table au calme près de la baie",
      },
      {
        key: "demo-res-2",
        name: "Kouamé Yao",
        phone: "+2250702223344",
        email: "kouame.yao@demo.local",
        startsAt: nextFutureServiceIso(0, 20, 30),
        partySize: 4,
        notes: "Déjeuner ou dîner partenaire",
      },
      {
        key: "demo-res-3",
        name: "Mariam Diallo",
        phone: "+2250503334455",
        email: "mariam.diallo@demo.local",
        startsAt: nextFutureServiceIso(1, 12, 30),
        partySize: 4,
        notes: "Terrasse souhaitée",
      },
      {
        key: "demo-res-4",
        name: "Sébastien Kouadio",
        phone: "+2250104445566",
        email: "sebastien.k@demo.local",
        startsAt: nextFutureServiceIso(1, 20, 0),
        partySize: 8,
        notes: "Table VIP groupe",
      },
    ];
    for (const b of demoBookings) {
      const createdRes = await apiJson(`/api/v1/restaurants/${restaurantId}/reservations`, {
        method: "POST",
        cookie,
        headers: { "Idempotency-Key": `${b.key}-${restaurantId.slice(0, 8)}` },
        body: {
          name: b.name,
          phone: b.phone,
          email: b.email,
          startsAt: b.startsAt,
          partySize: b.partySize,
          source: "staff",
          notes: b.notes,
        },
      });
      if (!createdRes.ok) {
        throw new Error(
          `Création réservation démo "${b.name}" échouée (${createdRes.status}): ${JSON.stringify(createdRes.json)}`,
        );
      }
    }
  }

  // Rapport Premium sauvegardé
  const reportsRes = await apiJson(`/api/v1/restaurants/${restaurantId}/reports`, { cookie });
  if ((reportsRes.json?.data?.reports ?? []).length === 0) {
    await apiJson(`/api/v1/restaurants/${restaurantId}/reports`, {
      method: "POST",
      cookie,
      body: {
        title: "Fréquentation hebdomadaire — Démo",
        config: {
          periodDays: 30,
          stateFilter: "all",
          groupBy: "service",
        },
      },
    });
  }
}

async function seedStarterFloor(cookie, restaurantId) {
  const floorRes = await apiJson(`/api/v1/restaurants/${restaurantId}/zones`, { cookie });
  if (!floorRes.ok) throw new Error(`Lecture floor Starter échouée (${floorRes.status})`);
  if ((floorRes.json?.data?.zones ?? []).length === 0) {
    const zRes = await apiJson(`/api/v1/restaurants/${restaurantId}/zones`, {
      method: "POST",
      cookie,
      body: { name: "Salle Principale", sortOrder: 0, isActive: true },
    });
    if (!zRes.ok) throw new Error(`Création zone Starter échouée (${zRes.status})`);
    const zoneId = zRes.json.data.id;

    for (const [label, minCapacity, maxCapacity] of [
      ["M01", 1, 2],
      ["M02", 2, 4],
      ["M03", 2, 4],
      ["M04", 4, 6],
    ]) {
      const tRes = await apiJson(`/api/v1/restaurants/${restaurantId}/tables`, {
        method: "POST",
        cookie,
        body: { zoneId, label, minCapacity, maxCapacity, isActive: true },
      });
      if (!tRes.ok) throw new Error(`Création table ${label} échouée (${tRes.status})`);
    }
  }
}

async function seedStarterOperationalData(cookie, restaurantId) {

  const resList = await apiJson(`/api/v1/restaurants/${restaurantId}/reservations`, { cookie });
  if ((resList.json?.data?.reservations ?? []).length === 0) {
    for (const [idx, item] of [
      {
        name: "Jean-Luc Touré",
        phone: "+2250705556677",
        startsAt: nextFutureServiceIso(0, 19, 45),
        partySize: 2,
      },
      {
        name: "Nadia Ouattara",
        phone: "+2250506667788",
        startsAt: nextFutureServiceIso(1, 13, 0),
        partySize: 4,
      },
    ].entries()) {
      const r = await apiJson(`/api/v1/restaurants/${restaurantId}/reservations`, {
        method: "POST",
        cookie,
        headers: { "Idempotency-Key": `starter-demo-${idx}-${restaurantId.slice(0, 8)}` },
        body: {
          name: item.name,
          phone: item.phone,
          startsAt: item.startsAt,
          partySize: item.partySize,
          source: "staff",
        },
      });
      if (!r.ok) {
        throw new Error(`Création réservation Starter échouée (${r.status})`);
      }
    }
  }
}

async function main() {
  assertSafeLocalTarget();

  const pool = new Pool({ connectionString: MIGRATOR_URL, max: 2 });
  try {
    const premiumOwner = await ensureUserSession({
      email: "demo.premium@restaurant-os.local",
      password: DEMO_PASSWORD,
      name: "Amadou Traoré (Démo Premium)",
    });
    const managerUser = await ensureUserSession({
      email: "demo.manager@restaurant-os.local",
      password: DEMO_PASSWORD,
      name: "Fatou Bamba (Manager Démo)",
    });
    const starterOwner = await ensureUserSession({
      email: "demo.starter@restaurant-os.local",
      password: DEMO_PASSWORD,
      name: "Koffi Mensah (Démo Starter)",
    });

    const orgPremiumId = await ensureOrganization(premiumOwner.cookie, "Groupe Lagunes Démo");
    const { restaurantId: restPremiumId } = await ensureRestaurant({
      cookie: premiumOwner.cookie,
      organizationId: orgPremiumId,
      name: "La Table des Lagunes",
      slug: "la-table-des-lagunes",
    });

    await seedPremiumFloor(premiumOwner.cookie, restPremiumId);
    await activateRestaurantIfDraft(premiumOwner.cookie, restPremiumId, "la-table-des-lagunes");
    await applyPlanAndTeamInDb(pool, {
      restaurantId: restPremiumId,
      planCode: "premium",
      managerUserId: managerUser.userId,
    });
    await seedPremiumOperationalData(premiumOwner.cookie, restPremiumId);

    const orgStarterId = await ensureOrganization(starterOwner.cookie, "Maquis Plateau Démo");
    const { restaurantId: restStarterId } = await ensureRestaurant({
      cookie: starterOwner.cookie,
      organizationId: orgStarterId,
      name: "Le Maquis du Plateau",
      slug: "le-maquis-du-plateau",
    });

    await seedStarterFloor(starterOwner.cookie, restStarterId);
    await activateRestaurantIfDraft(starterOwner.cookie, restStarterId, "le-maquis-du-plateau");
    await applyPlanAndTeamInDb(pool, {
      restaurantId: restStarterId,
      planCode: "starter",
    });
    await seedStarterOperationalData(starterOwner.cookie, restStarterId);

    console.log("\n=== Restaurant OS — Données de démonstration prêtes ===");
    console.log(`Serveur cible : ${BASE_URL}`);
    console.log("");
    console.log("1) Établissement PREMIUM : La Table des Lagunes");
    console.log(`   - Connexion Propriétaire : demo.premium@restaurant-os.local / ${DEMO_PASSWORD}`);
    console.log(`   - Connexion Manager      : demo.manager@restaurant-os.local / ${DEMO_PASSWORD}`);
    console.log(`   - Page publique client   : ${BASE_URL}/r/la-table-des-lagunes`);
    console.log(`   - Back-office            : ${BASE_URL}/app/salle`);
    console.log("");
    console.log("2) Établissement STARTER : Le Maquis du Plateau");
    console.log(`   - Connexion Propriétaire : demo.starter@restaurant-os.local / ${DEMO_PASSWORD}`);
    console.log(`   - Page publique client   : ${BASE_URL}/r/le-maquis-du-plateau`);
    console.log(`   - Back-office            : ${BASE_URL}/app/reservations`);
    console.log("");
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error("Erreur seed démo :", err);
  process.exit(1);
});
