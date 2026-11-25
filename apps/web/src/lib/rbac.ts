import "server-only";
import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { PROTECTED_PERMISSION_CODES, type PermissionCode } from "@ros/contracts";
import type { Pool, PoolClient } from "@ros/db";
import { evaluateSeatQuota, type PlanCode, type SeatQuotaEvaluation } from "@ros/domain";
import { symmetricDecrypt, verifyPassword } from "better-auth/crypto";
import { resolveAuthSecret } from "./auth";
import { syncAndLoadRestaurantSubscriptionInTx } from "./subscription-engine";

export interface TenantActor {
  userId: string;
  restaurantId: string;
  membershipId: string;
  roleId: string;
  roleCode: "owner" | "manager" | "receptionist" | "custom";
  roleLabel: string;
  isSystemRole: boolean;
  isPrimaryOwner: boolean;
  planCode: PlanCode;
  permissions: ReadonlySet<PermissionCode>;
}

/**
 * Résout l'acteur autorisé côté serveur au sein d'une transaction verrouillée RLS (`withTenantTransaction`).
 * Aucune permission d'interface n'est jamais crue : toutes les capacités viennent de la base.
 */
export async function resolveTenantActor(
  client: PoolClient,
  restaurantId: string,
  userId: string,
): Promise<TenantActor | null> {
  const res = await client.query<{
    membership_id: string;
    role_id: string;
    role_code: "owner" | "manager" | "receptionist" | "custom";
    role_label: string;
    is_system: boolean;
    primary_owner_user_id: string;
    current_plan_code: PlanCode;
  }>(
    `SELECT m.id AS membership_id,
            m.role_id,
            m.role_code,
            ro.label AS role_label,
            ro.is_system,
            r.primary_owner_user_id,
            r.current_plan_code
     FROM memberships m
     INNER JOIN restaurants r ON r.id = m.restaurant_id
     INNER JOIN roles ro ON ro.id = m.role_id
     WHERE m.restaurant_id = $1
       AND m.user_id = $2
       AND m.status = 'active'`,
    [restaurantId, userId],
  );

  const row = res.rows[0];
  if (!row) return null;

  const isPrimaryOwner = row.primary_owner_user_id === userId && row.role_code === "owner";

  const permRes = await client.query<{ permission_code: PermissionCode }>(
    `SELECT permission_code FROM role_permissions WHERE role_id = $1`,
    [row.role_id],
  );

  const permissions = new Set<PermissionCode>();
  for (const p of permRes.rows) {
    // Défense en profondeur DEC-039 : même si un droit protégé apparaissait, seul le propriétaire principal le détient
    if (PROTECTED_PERMISSION_CODES.has(p.permission_code) && !isPrimaryOwner) {
      continue;
    }
    permissions.add(p.permission_code);
  }

  return {
    userId,
    restaurantId,
    membershipId: row.membership_id,
    roleId: row.role_id,
    roleCode: row.role_code,
    roleLabel: row.role_label,
    isSystemRole: row.is_system,
    isPrimaryOwner,
    planCode: row.current_plan_code,
    permissions,
  };
}

export function actorHasPermission(actor: TenantActor, permission: PermissionCode): boolean {
  if (PROTECTED_PERMISSION_CODES.has(permission)) {
    return actor.isPrimaryOwner && actor.permissions.has(permission);
  }
  return actor.permissions.has(permission);
}

/**
 * Verrouille la ligne `restaurants` (`FOR UPDATE`), expire inline les invitations échues (`expires_at <= now()`),
 * puis calcule le solde atomique des sièges (actifs + invitations pending, suspendus exclus — DEC-023).
 */
export async function lockAndEvaluateSeats(
  client: PoolClient,
  restaurantId: string,
): Promise<{
  restaurant: {
    id: string;
    name: string;
    currentPlanCode: PlanCode;
    primaryOwnerUserId: string;
  };
  seats: SeatQuotaEvaluation;
} | null> {
  const restRes = await client.query<{
    id: string;
    name: string;
    current_plan_code: PlanCode;
    primary_owner_user_id: string;
  }>(
    `SELECT id, name, current_plan_code, primary_owner_user_id
     FROM restaurants
     WHERE id = $1
     FOR UPDATE`,
    [restaurantId],
  );

  const rest = restRes.rows[0];
  if (!rest) return null;

  // Synchronisation inline de l'abonnement (DEC-052 : descente impayée appliquée dès la grâce 72h)
  const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, restaurantId, {
    lockRestaurant: false,
  });
  const effectivePlanCode = syncedSub?.effectivePlanCode ?? rest.current_plan_code;

  // Expiration inline déterministe (ne jamais dépendre uniquement du cron — 05_Machines_a_etats.md §10)
  await client.query(
    `UPDATE invitations
     SET status = 'expired', updated_at = now()
     WHERE restaurant_id = $1
       AND status = 'pending'
       AND expires_at <= now()`,
    [restaurantId],
  );

  const counts = await client.query<{
    active_members: number;
    pending_invitations: number;
  }>(
    `SELECT
       (SELECT count(*)::int FROM memberships WHERE restaurant_id = $1 AND status = 'active') AS active_members,
       (SELECT count(*)::int FROM invitations WHERE restaurant_id = $1 AND status = 'pending' AND expires_at > now()) AS pending_invitations`,
    [restaurantId],
  );

  const activeMembers = counts.rows[0]?.active_members ?? 0;
  const pendingInvitations = counts.rows[0]?.pending_invitations ?? 0;

  return {
    restaurant: {
      id: rest.id,
      name: rest.name,
      currentPlanCode: effectivePlanCode,
      primaryOwnerUserId: rest.primary_owner_user_id,
    },
    seats: evaluateSeatQuota(effectivePlanCode, activeMembers, pendingInvitations),
  };
}

export function generateOpaqueToken(): { rawToken: string; tokenHash: string } {
  const rawToken = randomBytes(32).toString("hex");
  const tokenHash = hashToken(rawToken);
  return { rawToken, tokenHash };
}

export function hashToken(rawToken: string): string {
  return createHash("sha256").update(rawToken, "utf8").digest("hex");
}

const BASE32_PREFIX = "base32:";

function base32Decode(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = input.replace(/=+$/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];
  for (const ch of cleaned) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) throw new Error("Secret TOTP Base32 invalide.");
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

/**
 * Compatibilité stricte avec Better Auth twoFactor :
 * - secrets importés : préfixés `base32:<secret>` -> décodés Base32
 * - secrets générés par Better Auth : octets UTF-8 bruts utilisés comme clé HMAC-SHA1
 */
function resolveTotpKeyBytes(decryptedSecret: string): Buffer {
  if (decryptedSecret.startsWith(BASE32_PREFIX)) {
    return base32Decode(decryptedSecret.slice(BASE32_PREFIX.length).toUpperCase());
  }
  return Buffer.from(decryptedSecret, "utf8");
}

function computeTotpAtCounter(keyBytes: Buffer, counter: number): string {
  const buf = Buffer.alloc(8);
  buf.writeBigUInt64BE(BigInt(counter));
  const digest = createHmac("sha1", keyBytes).update(buf).digest();
  const offset = (digest[digest.length - 1] ?? 0) & 0x0f;
  const code =
    (((digest[offset] ?? 0) & 0x7f) << 24) |
    (((digest[offset + 1] ?? 0) & 0xff) << 16) |
    (((digest[offset + 2] ?? 0) & 0xff) << 8) |
    ((digest[offset + 3] ?? 0) & 0xff);
  return String(code % 1_000_000).padStart(6, "0");
}

function verifyTotpCode(decryptedSecret: string, providedCode: string): boolean {
  if (!/^\d{6}$/.test(providedCode)) return false;
  const keyBytes = resolveTotpKeyBytes(decryptedSecret);
  const nowCounter = Math.floor(Date.now() / 1000 / 30);
  const providedBuf = Buffer.from(providedCode, "utf8");
  for (const delta of [-1, 0, 1]) {
    const expected = computeTotpAtCounter(keyBytes, nowCounter + delta);
    const expectedBuf = Buffer.from(expected, "utf8");
    if (timingSafeEqual(expectedBuf, providedBuf)) {
      return true;
    }
  }
  return false;
}

/**
 * Contrôle renforcé obligatoire pour initier un transfert de propriété (DEC-037, DEC-043, DEC-066, SEC-004) :
 *   1. Réauthentification par mot de passe actuel (`verifyPassword` Better Auth)
 *   2. Vérification que le 2FA TOTP est activé sur le compte propriétaire
 *   3. Vérification cryptographique du code TOTP 6 chiffres RFC 6238
 */
export async function verifyOwnerReauthAndTotp(
  pool: Pool,
  userId: string,
  currentPassword: string,
  totpCode: string,
): Promise<
  | { ok: true; verifiedAt: Date }
  | { ok: false; reason: "INVALID_PASSWORD" | "TOTP_NOT_ENABLED" | "INVALID_TOTP" }
> {
  const accountRes = await pool.query<{ password: string | null }>(
    `SELECT password FROM auth_account WHERE user_id = $1 AND provider_id = 'credential' LIMIT 1`,
    [userId],
  );
  const storedHash = accountRes.rows[0]?.password;
  if (!storedHash) {
    return { ok: false, reason: "INVALID_PASSWORD" };
  }

  const passwordValid = await verifyPassword({ hash: storedHash, password: currentPassword });
  if (!passwordValid) {
    return { ok: false, reason: "INVALID_PASSWORD" };
  }

  const twoFaRes = await pool.query<{
    two_factor_enabled: boolean;
    secret: string | null;
    verified: boolean | null;
  }>(
    `SELECT u.two_factor_enabled, tf.secret, tf.verified
     FROM auth_user u
     LEFT JOIN auth_two_factor tf ON tf.user_id = u.id
     WHERE u.id = $1
     LIMIT 1`,
    [userId],
  );

  const row = twoFaRes.rows[0];
  if (!row || !row.two_factor_enabled || !row.secret || row.verified === false) {
    return { ok: false, reason: "TOTP_NOT_ENABLED" };
  }

  let plainSecret = row.secret;
  try {
    plainSecret = await symmetricDecrypt({
      key: resolveAuthSecret(),
      data: row.secret,
    });
  } catch {
    // Fallback uniquement si stocké non chiffré en config spécifique
    plainSecret = row.secret;
  }

  if (!verifyTotpCode(plainSecret, totpCode)) {
    return { ok: false, reason: "INVALID_TOTP" };
  }

  return { ok: true, verifiedAt: new Date() };
}
