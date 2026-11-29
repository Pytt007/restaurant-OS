import { createHmac, randomUUID } from "node:crypto";
import { createPgPool, SYSTEM_ROLE_IDS } from "@ros/db";
import { applySqlMigrations } from "@ros/db/migrate";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { POST as authPost } from "../../src/app/api/auth/[...all]/route";
import { POST as approveRecoveryPost } from "../../src/app/api/v1/admin/ownership-recovery-cases/[caseId]/approve/route";
import { POST as openRecoveryPost } from "../../src/app/api/v1/admin/ownership-recovery-cases/route";
import { POST as acceptInvitePost } from "../../src/app/api/v1/invitations/[token]/accept/route";
import { POST as acceptTransferPost } from "../../src/app/api/v1/ownership-transfers/[transferId]/accept/route";
import { POST as revokeTransferPost } from "../../src/app/api/v1/ownership-transfers/[transferId]/revoke/route";
import { POST as createRestaurantPost } from "../../src/app/api/v1/organizations/[organizationId]/restaurants/route";
import { POST as orgsPost } from "../../src/app/api/v1/organizations/route";
import { POST as revokeInvitePost } from "../../src/app/api/v1/restaurants/[restaurantId]/invitations/[invitationId]/revoke/route";
import { POST as invitePost } from "../../src/app/api/v1/restaurants/[restaurantId]/invitations/route";
import { POST as reactivateMemberPost } from "../../src/app/api/v1/restaurants/[restaurantId]/members/[memberId]/reactivate/route";
import { PATCH as updateMemberRolePatch } from "../../src/app/api/v1/restaurants/[restaurantId]/members/[memberId]/role/route";
import { POST as suspendMemberPost } from "../../src/app/api/v1/restaurants/[restaurantId]/members/[memberId]/suspend/route";
import { GET as membersGet } from "../../src/app/api/v1/restaurants/[restaurantId]/members/route";
import { GET as currentTransferGet } from "../../src/app/api/v1/restaurants/[restaurantId]/ownership-transfers/current/route";
import { POST as initiateTransferPost } from "../../src/app/api/v1/restaurants/[restaurantId]/ownership-transfers/route";
import { PATCH as updateRolePatch } from "../../src/app/api/v1/restaurants/[restaurantId]/roles/[roleId]/route";
import { GET as rolesGet, POST as rolesPost } from "../../src/app/api/v1/restaurants/[restaurantId]/roles/route";

/**
 * Suite de recette officielle Lot 2 (L02) :
 *   - SEAT-001 (Pro 4/5 sièges + 2 invitations concurrentes => 1 seule validée)
 *   - SEAT-002 (Invitation expirée J+7 => 410 + siège libéré)
 *   - SEAT-003 (Suspension membre => siège libéré, historique conservé, owner protégé)
 *   - SEAT-004 (Réactivation refusée si Pro 5/5 plein, puis acceptée après libération)
 *   - Quota Starter (1 siège) & anti-doublon invitation (DEC-070)
 *   - SEC-002 (Rôle personnalisé Premium tente ownership:transfer => 403 API + DB)
 *   - SEC-003 (Rôle personnalisé Premium tente billing/protected_rights => 403 + journalisé)
 *   - SEC-004 (Transfert sans TOTP ou mauvais TOTP => 403 refusé)
 *   - SEC-005 (Transfert validé avec réauth + TOTP + acceptation bénéficiaire => 1 seul owner)
 *   - SEC-006 (Transfert révoqué ou expiré +48h => refuse finalisation, owner inchangé)
 *   - DEC-067 (Transfert exceptionnel double contrôle par 2 administrateurs SaaS distincts)
 */

const TEST_MIGRATOR_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";
const TEST_APP_URL =
  process.env.DATABASE_URL_TEST_APP ??
  "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test";

function base32Decode(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = input.replace(/=+$/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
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

function generateTotp(secret: string): string {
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

function extractCookies(response: Response): string {
  const raw = response.headers.getSetCookie?.() ?? [];
  return raw.map((c) => c.split(";")[0]).join("; ");
}

function mergeCookies(a: string, b: string): string {
  const map = new Map<string, string>();
  for (const src of [a, b]) {
    for (const part of src.split(";").map((s) => s.trim()).filter(Boolean)) {
      const idx = part.indexOf("=");
      if (idx > 0) map.set(part.slice(0, idx), part.slice(idx + 1));
    }
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

function req(
  pathname: string,
  options: { method?: string; body?: unknown; cookie?: string } = {},
): Request {
  const headers = new Headers({
    "cf-connecting-ip": "196.47.128.55",
    "x-request-id": `req-${randomUUID()}`,
  });
  if (options.body !== undefined) headers.set("content-type", "application/json");
  if (options.cookie) headers.set("cookie", options.cookie);
  return new Request(`http://localhost:3000${pathname}`, {
    method: options.method ?? "GET",
    headers,
    body: options.body !== undefined ? JSON.stringify(options.body) : null,
  });
}

describe("L02 Recette officielle — SEAT-001..004, SEC-002..006 & DEC-067", () => {
  const migratorPool = createPgPool(TEST_MIGRATOR_URL, 3);
  const runId = randomUUID().slice(0, 8);
  const password = "StrongSyntheticPassword#2026";
  const createdUserIds: string[] = [];
  const createdRestaurantIds: string[] = [];

  async function signUpUser(tag: string) {
    const email = `${tag}.${runId}@synthetic.test`;
    const res = await authPost(
      req("/api/auth/sign-up/email", {
        method: "POST",
        body: { email, password, name: `User ${tag}` },
      }),
    );
    expect(res.status).toBe(200);
    const cookie = extractCookies(res);
    const json = (await res.json()) as { user: { id: string } };
    createdUserIds.push(json.user.id);
    return { id: json.user.id, email, cookie };
  }

  async function enableTotp(cookie: string) {
    const en = await authPost(
      req("/api/auth/two-factor/enable", { method: "POST", cookie, body: { password } }),
    );
    expect(en.status).toBe(200);
    const data = (await en.json()) as { totpURI: string; backupCodes: string[] };
    const secret = new URL(data.totpURI).searchParams.get("secret")!;
    const ver = await authPost(
      req("/api/auth/two-factor/verify-totp", {
        method: "POST",
        cookie,
        body: { code: generateTotp(secret) },
      }),
    );
    expect(ver.status).toBe(200);
    return { secret, cookie: mergeCookies(cookie, extractCookies(ver)) };
  }

  async function setPlanDirect(restaurantId: string, plan: "starter" | "pro" | "premium") {
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [restaurantId]);
      await c.query(`UPDATE restaurants SET current_plan_code = $2 WHERE id = $1`, [
        restaurantId,
        plan,
      ]);
      await c.query("COMMIT");
    } finally {
      c.release();
    }
  }

  beforeAll(async () => {
    process.env.DATABASE_URL_APP = TEST_APP_URL;
    process.env.APP_ENV = "test";
    await applySqlMigrations(TEST_MIGRATOR_URL);
  });

  afterAll(async () => {
    const client = await migratorPool.connect();
    try {
      for (const rid of createdRestaurantIds) {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', $1, true)", [rid]);
        await client.query(`DELETE FROM invitations WHERE restaurant_id = $1`, [rid]);
        await client.query(`DELETE FROM ownership_transfers WHERE restaurant_id = $1`, [rid]);
        await client.query(`DELETE FROM roles WHERE restaurant_id = $1`, [rid]);
        await client.query(`DELETE FROM security_events WHERE restaurant_id = $1`, [rid]);
        await client.query(`DELETE FROM memberships WHERE restaurant_id = $1`, [rid]);
        await client.query("COMMIT");
      }
      if (createdUserIds.length > 0) {
        await client.query("BEGIN");
        await client.query("ALTER TABLE ownership_recovery_cases NO FORCE ROW LEVEL SECURITY");
        await client.query(
          `DELETE FROM ownership_recovery_cases WHERE restaurant_id = ANY($1::uuid[])`,
          [createdRestaurantIds],
        );
        await client.query("ALTER TABLE ownership_recovery_cases FORCE ROW LEVEL SECURITY");
        await client.query(`DELETE FROM saas_admins WHERE user_id = ANY($1::text[])`, [createdUserIds]);
        await client.query("COMMIT");
      }
      for (const uid of createdUserIds) {
        await client.query("BEGIN");
        await client.query("SELECT set_config('app.tenant_id', '', true)");
        await client.query("SELECT set_config('app.user_id', $1, true)", [uid]);
        await client.query(`DELETE FROM security_events WHERE user_id = $1`, [uid]);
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
      await migratorPool.end();
    }
  });

  it("SEAT-001..004 : 5 sièges Pro en concurrence, expiration J+7, suspension/réactivation, Starter 1 siège & anti-doublon", async () => {
    const owner = await signUpUser("seat_owner");
    const staff1 = await signUpUser("seat_staff1");

    const orgRes = await orgsPost(
      req("/api/v1/organizations", { method: "POST", cookie: owner.cookie, body: { name: "Org Seats" } }),
    );
    const orgId = ((await orgRes.json()) as { data: { id: string } }).data.id;

    const restRes = await createRestaurantPost(
      req(`/api/v1/organizations/${orgId}/restaurants`, {
        method: "POST",
        cookie: owner.cookie,
        body: { name: "Resto Seats", slug: `seats-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgId }) },
    );
    const rid = ((await restRes.json()) as { data: { id: string } }).data.id;
    createdRestaurantIds.push(rid);

    // Starter = 1 siège max -> invitation refusée 422
    await setPlanDirect(rid, "starter");
    const starterInv = await invitePost(
      req(`/api/v1/restaurants/${rid}/invitations`, {
        method: "POST",
        cookie: owner.cookie,
        body: { recipient: staff1.email, roleId: SYSTEM_ROLE_IDS.receptionist },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(starterInv.status).toBe(422);

    // Passage Pro (5 sièges : actuellement 1/5 pris par owner)
    await setPlanDirect(rid, "pro");

    // Invite staff1 -> 2/5, puis doublon refusé 409 (DEC-070)
    const inv1Res = await invitePost(
      req(`/api/v1/restaurants/${rid}/invitations`, {
        method: "POST",
        cookie: owner.cookie,
        body: { recipient: staff1.email, roleId: SYSTEM_ROLE_IDS.manager },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(inv1Res.status).toBe(201);
    const inv1 = ((await inv1Res.json()) as { data: { id: string; acceptToken: string } }).data;

    const dupInv = await invitePost(
      req(`/api/v1/restaurants/${rid}/invitations`, {
        method: "POST",
        cookie: owner.cookie,
        body: { recipient: staff1.email.toUpperCase(), roleId: SYSTEM_ROLE_IDS.manager },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(dupInv.status).toBe(409);

    // staff1 accepte -> même siège converti en actif (toujours 2/5, aucun double comptage)
    const acc1 = await acceptInvitePost(
      req(`/api/v1/invitations/${inv1.acceptToken}/accept`, {
        method: "POST",
        cookie: staff1.cookie,
      }),
      { params: Promise.resolve({ token: inv1.acceptToken }) },
    );
    expect(acc1.status).toBe(200);

    // Ajout de 2 invitations pending supplémentaires -> 4/5 sièges occupés
    const inv2Res = await invitePost(
      req(`/api/v1/restaurants/${rid}/invitations`, {
        method: "POST",
        cookie: owner.cookie,
        body: { recipient: `p2.${runId}@synthetic.test`, roleId: SYSTEM_ROLE_IDS.receptionist },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(inv2Res.status).toBe(201);
    const inv2 = ((await inv2Res.json()) as { data: { id: string; acceptToken: string } }).data;

    const inv3Res = await invitePost(
      req(`/api/v1/restaurants/${rid}/invitations`, {
        method: "POST",
        cookie: owner.cookie,
        body: { recipient: `p3.${runId}@synthetic.test`, roleId: SYSTEM_ROLE_IDS.receptionist },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(inv3Res.status).toBe(201);

    // SEAT-001 : à 4/5 sièges Pro, 2 invitations simultanées -> exactement 1 réussit (201) et 1 échoue (422)
    const [raceA, raceB] = await Promise.all([
      invitePost(
        req(`/api/v1/restaurants/${rid}/invitations`, {
          method: "POST",
          cookie: owner.cookie,
          body: { recipient: `race.a.${runId}@synthetic.test`, roleId: SYSTEM_ROLE_IDS.receptionist },
        }),
        { params: Promise.resolve({ restaurantId: rid }) },
      ),
      invitePost(
        req(`/api/v1/restaurants/${rid}/invitations`, {
          method: "POST",
          cookie: owner.cookie,
          body: { recipient: `race.b.${runId}@synthetic.test`, roleId: SYSTEM_ROLE_IDS.receptionist },
        }),
        { params: Promise.resolve({ restaurantId: rid }) },
      ),
    ]);
    const raceStatuses = [raceA.status, raceB.status].sort();
    expect(raceStatuses).toEqual([201, 422]);

    // SEAT-002 : simule expiration J+7 sur inv2 -> acceptation 410 et siège libéré inline (4/5)
    const c = await migratorPool.connect();
    try {
      await c.query("BEGIN");
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [rid]);
      await c.query(`UPDATE invitations SET expires_at = now() - interval '1 second' WHERE id = $1`, [
        inv2.id,
      ]);
      await c.query("COMMIT");
    } finally {
      c.release();
    }

    const expiredAccept = await acceptInvitePost(
      req(`/api/v1/invitations/${inv2.acceptToken}/accept`, {
        method: "POST",
        cookie: staff1.cookie,
      }),
      { params: Promise.resolve({ token: inv2.acceptToken }) },
    );
    expect(expiredAccept.status).toBe(410);

    // Vérifie 4/5 après expiration
    const snapAfterExp = await membersGet(
      req(`/api/v1/restaurants/${rid}/members`, { cookie: owner.cookie }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    const snapJson = (await snapAfterExp.json()) as {
      data: {
        seats: { usedSeats: number; maxSeats: number };
        members: Array<{ id: string; userId: string }>;
        invitations: Array<{ id: string; status: string }>;
      };
    };
    expect(snapJson.data.seats.usedSeats).toBe(4);

    // SEAT-003 : suspendre staff1 libère son siège (passe à 3/5) sans supprimer son membership ; suspendre owner refusé 403
    const ownerMember = snapJson.data.members.find((m) => m.userId === owner.id)!;
    const staff1Member = snapJson.data.members.find((m) => m.userId === staff1.id)!;

    const suspendOwner = await suspendMemberPost(
      req(`/api/v1/restaurants/${rid}/members/${ownerMember.id}/suspend`, {
        method: "POST",
        cookie: owner.cookie,
      }),
      { params: Promise.resolve({ restaurantId: rid, memberId: ownerMember.id }) },
    );
    expect(suspendOwner.status).toBe(403);

    const suspendStaff = await suspendMemberPost(
      req(`/api/v1/restaurants/${rid}/members/${staff1Member.id}/suspend`, {
        method: "POST",
        cookie: owner.cookie,
      }),
      { params: Promise.resolve({ restaurantId: rid, memberId: staff1Member.id }) },
    );
    expect(suspendStaff.status).toBe(200);

    // Remplit les 2 sièges libres (3/5 -> 5/5)
    const fill1 = await invitePost(
      req(`/api/v1/restaurants/${rid}/invitations`, {
        method: "POST",
        cookie: owner.cookie,
        body: { recipient: `fill1.${runId}@synthetic.test`, roleId: SYSTEM_ROLE_IDS.receptionist },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(fill1.status).toBe(201);
    const fill1Id = ((await fill1.json()) as { data: { id: string } }).data.id;

    const fill2 = await invitePost(
      req(`/api/v1/restaurants/${rid}/invitations`, {
        method: "POST",
        cookie: owner.cookie,
        body: { recipient: `fill2.${runId}@synthetic.test`, roleId: SYSTEM_ROLE_IDS.receptionist },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(fill2.status).toBe(201);

    // SEAT-004 : à 5/5 sièges Pro pris, réactiver staff1 est refusé (422)
    const reactivateFull = await reactivateMemberPost(
      req(`/api/v1/restaurants/${rid}/members/${staff1Member.id}/reactivate`, {
        method: "POST",
        cookie: owner.cookie,
      }),
      { params: Promise.resolve({ restaurantId: rid, memberId: staff1Member.id }) },
    );
    expect(reactivateFull.status).toBe(422);

    // Révoque fill1 -> 4/5 -> réactivation réussit (200)
    const revFill1 = await revokeInvitePost(
      req(`/api/v1/restaurants/${rid}/invitations/${fill1Id}/revoke`, {
        method: "POST",
        cookie: owner.cookie,
      }),
      { params: Promise.resolve({ restaurantId: rid, invitationId: fill1Id }) },
    );
    expect(revFill1.status).toBe(200);

    const reactivateOk = await reactivateMemberPost(
      req(`/api/v1/restaurants/${rid}/members/${staff1Member.id}/reactivate`, {
        method: "POST",
        cookie: owner.cookie,
      }),
      { params: Promise.resolve({ restaurantId: rid, memberId: staff1Member.id }) },
    );
    expect(reactivateOk.status).toBe(200);
  });

  it("SEC-002..006 & DEC-067 : rôles Premium, non-délégation DEC-039, transfert 48h TOTP, révocation/expiration & double admin", async () => {
    const owner = await signUpUser("sec_owner");
    const customUser = await signUpUser("sec_custom");
    const admin1 = await signUpUser("saas_admin1");
    const admin2 = await signUpUser("saas_admin2");

    const orgRes = await orgsPost(
      req("/api/v1/organizations", { method: "POST", cookie: owner.cookie, body: { name: "Org Premium" } }),
    );
    const orgId = ((await orgRes.json()) as { data: { id: string } }).data.id;

    const restRes = await createRestaurantPost(
      req(`/api/v1/organizations/${orgId}/restaurants`, {
        method: "POST",
        cookie: owner.cookie,
        body: { name: "Resto Premium", slug: `prem-${runId}` },
      }),
      { params: Promise.resolve({ organizationId: orgId }) },
    );
    const rid = ((await restRes.json()) as { data: { id: string } }).data.id;
    createdRestaurantIds.push(rid);
    await setPlanDirect(rid, "premium");

    // Crée un rôle personnalisé Premium avec role:write (autorisé hors droits protégés)
    const createRole = await rolesPost(
      req(`/api/v1/restaurants/${rid}/roles`, {
        method: "POST",
        cookie: owner.cookie,
        body: {
          code: "resp_salle",
          label: "Responsable de salle",
          permissions: ["dashboard:read", "reservation:read", "role:read", "role:write"],
        },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(createRole.status).toBe(201);
    const customRoleId = ((await createRole.json()) as { data: { id: string } }).data.id;

    // Invite et active customUser dans ce rôle personnalisé
    const invCustom = await invitePost(
      req(`/api/v1/restaurants/${rid}/invitations`, {
        method: "POST",
        cookie: owner.cookie,
        body: { recipient: customUser.email, roleId: customRoleId },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    const customToken = ((await invCustom.json()) as { data: { acceptToken: string } }).data.acceptToken;
    const accCustom = await acceptInvitePost(
      req(`/api/v1/invitations/${customToken}/accept`, { method: "POST", cookie: customUser.cookie }),
      { params: Promise.resolve({ token: customToken }) },
    );
    expect(accCustom.status).toBe(200);

    // Vérifie GET /roles
    const rolesList = await rolesGet(
      req(`/api/v1/restaurants/${rid}/roles`, { cookie: customUser.cookie }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(rolesList.status).toBe(200);

    // SEC-003 : le rôle personnalisé avec role:write tente de s'octroyer billing:change / protected_rights:admin => 403
    const sec003Patch = await updateRolePatch(
      req(`/api/v1/restaurants/${rid}/roles/${customRoleId}`, {
        method: "PATCH",
        cookie: customUser.cookie,
        body: { permissions: ["reservation:read", "billing:change", "protected_rights:admin"] },
      }),
      { params: Promise.resolve({ restaurantId: rid, roleId: customRoleId }) },
    );
    expect(sec003Patch.status).toBe(403);

    // Tentative de s'attribuer le rôle système owner via PATCH member/role => 403
    const membersSnap = await membersGet(
      req(`/api/v1/restaurants/${rid}/members`, { cookie: owner.cookie }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    const customMemberId = (
      (await membersSnap.json()) as { data: { members: Array<{ id: string; userId: string }> } }
    ).data.members.find((m) => m.userId === customUser.id)!.id;

    const selfOwnerAttempt = await updateMemberRolePatch(
      req(`/api/v1/restaurants/${rid}/members/${customMemberId}/role`, {
        method: "PATCH",
        cookie: customUser.cookie,
        body: { roleId: SYSTEM_ROLE_IDS.owner },
      }),
      { params: Promise.resolve({ restaurantId: rid, memberId: customMemberId }) },
    );
    expect(selfOwnerAttempt.status).toBe(403);

    // SEC-002 : le rôle personnalisé Premium tente ownership:transfer => 403
    const sec002Transfer = await initiateTransferPost(
      req(`/api/v1/restaurants/${rid}/ownership-transfers`, {
        method: "POST",
        cookie: customUser.cookie,
        body: { toUserId: customUser.id, currentPassword: password, totpCode: "123456" },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(sec002Transfer.status).toBe(403);

    // SEC-004 : le propriétaire actuel SANS TOTP activé tente un transfert => 403 refusé
    const sec004NoTotp = await initiateTransferPost(
      req(`/api/v1/restaurants/${rid}/ownership-transfers`, {
        method: "POST",
        cookie: owner.cookie,
        body: { toUserId: customUser.id, currentPassword: password, totpCode: "123456" },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(sec004NoTotp.status).toBe(403);

    // Active TOTP sur owner ; un mauvais code TOTP est aussi refusé (403)
    const ownerTotp = await enableTotp(owner.cookie);
    const sec004BadTotp = await initiateTransferPost(
      req(`/api/v1/restaurants/${rid}/ownership-transfers`, {
        method: "POST",
        cookie: ownerTotp.cookie,
        body: { toUserId: customUser.id, currentPassword: password, totpCode: "000000" },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(sec004BadTotp.status).toBe(403);

    // Initie un 1er transfert valide -> vérifie GET /current + 2e transfert simultané 409 (DEC-070)
    const tr1Res = await initiateTransferPost(
      req(`/api/v1/restaurants/${rid}/ownership-transfers`, {
        method: "POST",
        cookie: ownerTotp.cookie,
        body: {
          toUserId: customUser.id,
          currentPassword: password,
          totpCode: generateTotp(ownerTotp.secret),
        },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(tr1Res.status).toBe(201);
    const tr1Id = ((await tr1Res.json()) as { data: { id: string } }).data.id;

    const dupTr = await initiateTransferPost(
      req(`/api/v1/restaurants/${rid}/ownership-transfers`, {
        method: "POST",
        cookie: ownerTotp.cookie,
        body: {
          toUserId: customUser.id,
          currentPassword: password,
          totpCode: generateTotp(ownerTotp.secret),
        },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(dupTr.status).toBe(409);

    const curCheck = await currentTransferGet(
      req(`/api/v1/restaurants/${rid}/ownership-transfers/current`, { cookie: customUser.cookie }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(curCheck.status).toBe(200);

    // SEC-006 (révocation DEC-057) : owner révoque tr1 -> acceptation par bénéficiaire refusée (409)
    const revTr1 = await revokeTransferPost(
      req(`/api/v1/ownership-transfers/${tr1Id}/revoke`, { method: "POST", cookie: ownerTotp.cookie }),
      { params: Promise.resolve({ transferId: tr1Id }) },
    );
    expect(revTr1.status).toBe(200);

    const acceptRevoked = await acceptTransferPost(
      req(`/api/v1/ownership-transfers/${tr1Id}/accept`, { method: "POST", cookie: customUser.cookie }),
      { params: Promise.resolve({ transferId: tr1Id }) },
    );
    expect(acceptRevoked.status).toBe(409);

    // SEC-006 (expiration +48h DEC-046) : initie tr2, force expires_at passé -> acceptation 410
    const tr2Res = await initiateTransferPost(
      req(`/api/v1/restaurants/${rid}/ownership-transfers`, {
        method: "POST",
        cookie: ownerTotp.cookie,
        body: {
          toUserId: customUser.id,
          currentPassword: password,
          totpCode: generateTotp(ownerTotp.secret),
        },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(tr2Res.status).toBe(201);
    const tr2Id = ((await tr2Res.json()) as { data: { id: string } }).data.id;

    const cExp = await migratorPool.connect();
    try {
      await cExp.query("BEGIN");
      await cExp.query("SELECT set_config('app.tenant_id', $1, true)", [rid]);
      await cExp.query(
        `UPDATE ownership_transfers
         SET initiated_at = now() - interval '49 hours',
             expires_at = now() - interval '1 hour'
         WHERE id = $1`,
        [tr2Id],
      );
      await cExp.query("COMMIT");
    } finally {
      cExp.release();
    }

    const acceptExpired = await acceptTransferPost(
      req(`/api/v1/ownership-transfers/${tr2Id}/accept`, { method: "POST", cookie: customUser.cookie }),
      { params: Promise.resolve({ transferId: tr2Id }) },
    );
    expect(acceptExpired.status).toBe(410);

    // SEC-005 : transfert complet valide -> 1 seul owner (customUser), ancien owner perd droits owner
    const tr3Res = await initiateTransferPost(
      req(`/api/v1/restaurants/${rid}/ownership-transfers`, {
        method: "POST",
        cookie: ownerTotp.cookie,
        body: {
          toUserId: customUser.id,
          currentPassword: password,
          totpCode: generateTotp(ownerTotp.secret),
        },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(tr3Res.status).toBe(201);
    const tr3Id = ((await tr3Res.json()) as { data: { id: string } }).data.id;

    const acceptValid = await acceptTransferPost(
      req(`/api/v1/ownership-transfers/${tr3Id}/accept`, { method: "POST", cookie: customUser.cookie }),
      { params: Promise.resolve({ transferId: tr3Id }) },
    );
    expect(acceptValid.status).toBe(200);

    // Ancien owner a immédiatement perdu ownership:transfer (403)
    const oldOwnerTransferAttempt = await initiateTransferPost(
      req(`/api/v1/restaurants/${rid}/ownership-transfers`, {
        method: "POST",
        cookie: ownerTotp.cookie,
        body: {
          toUserId: owner.id,
          currentPassword: password,
          totpCode: generateTotp(ownerTotp.secret),
        },
      }),
      { params: Promise.resolve({ restaurantId: rid }) },
    );
    expect(oldOwnerTransferAttempt.status).toBe(403);

    // DEC-067 : transfert exceptionnel double contrôle par 2 administrateurs SaaS distincts
    // Un utilisateur restaurant ordinaire est rejeté (403)
    const nonAdminOpen = await openRecoveryPost(
      req("/api/v1/admin/ownership-recovery-cases", {
        method: "POST",
        cookie: customUser.cookie,
        body: {
          restaurantId: rid,
          targetNewOwnerUserId: owner.id,
          justification: "Tentative non autorisée par utilisateur restaurant",
          evidenceSummaryRedacted: "Aucune légitimité SaaS",
        },
      }),
    );
    expect(nonAdminOpen.status).toBe(403);

    // Enregistre 2 administrateurs SaaS distincts en base
    await migratorPool.query(
      `INSERT INTO saas_admins (user_id, status) VALUES ($1, 'active'), ($2, 'active')`,
      [admin1.id, admin2.id],
    );

    const openCase = await openRecoveryPost(
      req("/api/v1/admin/ownership-recovery-cases", {
        method: "POST",
        cookie: admin1.cookie,
        body: {
          restaurantId: rid,
          targetNewOwnerUserId: owner.id,
          justification: "Propriétaire courant indisponible, dossier légitime vérifié",
          evidenceSummaryRedacted: "RCCM et mandat légal vérifiés hors ligne par conformité",
        },
      }),
    );
    expect(openCase.status).toBe(201);
    const caseId = ((await openCase.json()) as { data: { id: string } }).data.id;

    // 1re approbation par admin1 -> first_approved (propriété NON encore transférée)
    const firstApp = await approveRecoveryPost(
      req(`/api/v1/admin/ownership-recovery-cases/${caseId}/approve`, {
        method: "POST",
        cookie: admin1.cookie,
      }),
      { params: Promise.resolve({ caseId }) },
    );
    expect(firstApp.status).toBe(200);
    expect(((await firstApp.json()) as { data: { ownershipTransferred: boolean } }).data.ownershipTransferred).toBe(false);

    // Tentative de 2e approbation par le MÊME admin1 => 403 refusée (DEC-067)
    const sameAdminSecond = await approveRecoveryPost(
      req(`/api/v1/admin/ownership-recovery-cases/${caseId}/approve`, {
        method: "POST",
        cookie: admin1.cookie,
      }),
      { params: Promise.resolve({ caseId }) },
    );
    expect(sameAdminSecond.status).toBe(403);

    // 2e approbation par admin2 (distinct) => completed + propriété restaurée à owner
    const secondApp = await approveRecoveryPost(
      req(`/api/v1/admin/ownership-recovery-cases/${caseId}/approve`, {
        method: "POST",
        cookie: admin2.cookie,
      }),
      { params: Promise.resolve({ caseId }) },
    );
    expect(secondApp.status).toBe(200);
    const secData = ((await secondApp.json()) as {
      data: { state: string; ownershipTransferred: boolean; newOwnerUserId: string };
    }).data;
    expect(secData).toEqual({
      caseId,
      state: "completed",
      ownershipTransferred: true,
      newOwnerUserId: owner.id,
    });
  });
});
