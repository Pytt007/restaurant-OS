import { createHmac } from "node:crypto";
import { createPgPool } from "@ros/db";
import { betterAuth } from "better-auth";
import { getMigrations } from "better-auth/db/migration";
import { twoFactor } from "better-auth/plugins";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

/**
 * SPIKE B (Lot 0 — L00.5) : Exécution réelle Better Auth + TOTP + Codes de secours
 * sur PostgreSQL 16 Docker isolé (`restaurant_os_test`).
 *
 * Aucune table métier ou auth permanente n'est conservée : les tables techniques créées
 * pour le spike sont supprimées dans afterAll.
 */

const TEST_DB_URL =
  process.env.DATABASE_URL_TEST_MIGRATOR ??
  "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";

function base32Decode(input: string): Buffer {
  const alphabet = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";
  const cleaned = input.replace(/=+$/g, "").toUpperCase();
  let bits = 0;
  let value = 0;
  const bytes: number[] = [];

  for (const ch of cleaned) {
    const idx = alphabet.indexOf(ch);
    if (idx === -1) throw new Error(`Caractère Base32 invalide: ${ch}`);
    value = (value << 5) | idx;
    bits += 5;
    if (bits >= 8) {
      bytes.push((value >>> (bits - 8)) & 0xff);
      bits -= 8;
    }
  }
  return Buffer.from(bytes);
}

function generateTotpCode(base32Secret: string, timestampMs = Date.now()): string {
  const counter = Math.floor(timestampMs / 1000 / 30);
  const counterBuf = Buffer.alloc(8);
  counterBuf.writeBigUInt64BE(BigInt(counter));
  const key = base32Decode(base32Secret);
  const digest = createHmac("sha1", key).update(counterBuf).digest();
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

function mergeCookies(existing: string, next: string): string {
  const map = new Map<string, string>();
  for (const source of [existing, next]) {
    for (const part of source.split(";").map((s) => s.trim()).filter(Boolean)) {
      const eq = part.indexOf("=");
      if (eq > 0) {
        map.set(part.slice(0, eq), part.slice(eq + 1));
      }
    }
  }
  return [...map.entries()].map(([k, v]) => `${k}=${v}`).join("; ");
}

describe("SPIKE B — Exécution réelle Better Auth + TOTP + codes de secours (PostgreSQL 16)", () => {
  const pool = createPgPool(TEST_DB_URL, 5);

  const auth = betterAuth({
    appName: "Restaurant OS",
    baseURL: "http://localhost:3000",
    secret: "local-only-synthetic-secret-minimum-32-chars-0000",
    database: pool,
    emailAndPassword: { enabled: true },
    plugins: [
      twoFactor({
        issuer: "Restaurant OS",
        backupCodeOptions: {
          amount: 10,
          length: 10,
        },
      }),
    ],
    advanced: {
      ipAddress: {
        ipAddressHeaders: ["cf-connecting-ip", "x-forwarded-for"],
      },
    },
  });

  async function dropSpikeTables() {
    await pool.query(
      `DROP TABLE IF EXISTS "twoFactor", "verification", "account", "session", "user" CASCADE;`,
    );
  }

  beforeAll(async () => {
    await dropSpikeTables();
    const { runMigrations } = await getMigrations(auth.options);
    await runMigrations();
  });

  afterAll(async () => {
    await dropSpikeTables().catch(() => undefined);
    await pool.end();
  });

  async function callAuth(
    pathname: string,
    options: { method?: string; body?: unknown; cookie?: string } = {},
  ): Promise<Response> {
    const headers = new Headers({
      "cf-connecting-ip": "196.47.128.10",
    });
    if (options.body !== undefined) {
      headers.set("content-type", "application/json");
    }
    if (options.cookie) {
      headers.set("cookie", options.cookie);
    }
    return auth.handler(
      new Request(`http://localhost:3000${pathname}`, {
        method: options.method ?? "POST",
        headers,
        body: options.body !== undefined ? JSON.stringify(options.body) : null,
      }),
    );
  }

  it("exécute sign-up, activation 2FA, vérification TOTP RFC 6238, login 2FA par code de secours et rejet de rejeu", async () => {
    const email = "owner.spikeb@synthetic.test";
    const password = "StrongSyntheticPassword#2026";

    // 1. Inscription synthétique
    const signUpRes = await callAuth("/api/auth/sign-up/email", {
      body: { email, password, name: "Proprietaire SpikeB" },
    });
    expect(signUpRes.status).toBe(200);
    let cookie = extractCookies(signUpRes);
    expect(cookie.length).toBeGreaterThan(0);

    // 2. Activation 2FA (TOTP + 10 codes de secours)
    const enableRes = await callAuth("/api/auth/two-factor/enable", {
      body: { password },
      cookie,
    });
    expect(enableRes.status).toBe(200);
    const enableData = (await enableRes.json()) as {
      totpURI: string;
      backupCodes: string[];
    };
    expect(enableData.totpURI).toMatch(/^otpauth:\/\/totp\//);
    expect(enableData.backupCodes).toHaveLength(10);

    const parsedUri = new URL(enableData.totpURI);
    const secret = parsedUri.searchParams.get("secret");
    expect(secret).toBeTruthy();

    // 3. Rejet d'un code TOTP invalide puis validation du code TOTP RFC 6238 exact
    const badTotpRes = await callAuth("/api/auth/two-factor/verify-totp", {
      body: { code: "000000" },
      cookie,
    });
    expect(badTotpRes.status).toBeGreaterThanOrEqual(400);

    const validTotp = generateTotpCode(secret!);
    const okTotpRes = await callAuth("/api/auth/two-factor/verify-totp", {
      body: { code: validTotp },
      cookie,
    });
    expect(okTotpRes.status).toBe(200);
    cookie = mergeCookies(cookie, extractCookies(okTotpRes));

    // 4. Déconnexion puis reconnexion : exige le second facteur
    const signOutRes = await callAuth("/api/auth/sign-out", { body: {}, cookie });
    expect(signOutRes.status).toBe(200);

    const signInRes = await callAuth("/api/auth/sign-in/email", {
      body: { email, password },
    });
    expect(signInRes.status).toBe(200);
    const signInData = (await signInRes.json()) as { twoFactorRedirect?: boolean };
    expect(signInData.twoFactorRedirect).toBe(true);
    const pending2FaCookie = extractCookies(signInRes);
    expect(pending2FaCookie.length).toBeGreaterThan(0);

    // 5. Validation via code de secours à usage unique
    const firstBackupCode = enableData.backupCodes[0]!;
    const backupRes = await callAuth("/api/auth/two-factor/verify-backup-code", {
      body: { code: firstBackupCode },
      cookie: pending2FaCookie,
    });
    expect(backupRes.status).toBe(200);
    const verifiedSessionCookie = mergeCookies(pending2FaCookie, extractCookies(backupRes));

    // Vérifie la session active authentifiée
    const sessionRes = await callAuth("/api/auth/get-session", {
      method: "GET",
      cookie: verifiedSessionCookie,
    });
    expect(sessionRes.status).toBe(200);
    const sessionJson = (await sessionRes.json()) as {
      user?: { email: string; twoFactorEnabled: boolean };
    };
    expect(sessionJson.user?.email).toBe(email);
    expect(sessionJson.user?.twoFactorEnabled).toBe(true);

    // 6. Rejeu du même code de secours : doit être refusé
    const signInAgainRes = await callAuth("/api/auth/sign-in/email", {
      body: { email, password },
    });
    const pendingAgainCookie = extractCookies(signInAgainRes);
    const replayRes = await callAuth("/api/auth/two-factor/verify-backup-code", {
      body: { code: firstBackupCode },
      cookie: pendingAgainCookie,
    });
    expect(replayRes.status).toBeGreaterThanOrEqual(400);
  });
});
