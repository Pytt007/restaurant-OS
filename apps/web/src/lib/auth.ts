import "server-only";
import { sendAuthPasswordResetEmail, sendAuthVerificationEmail } from "@/lib/auth-emails";
import { isEmailDeliveryAvailable } from "@/lib/email-provider";
import { betterAuthDrizzleSchema, createAuthDrizzleDb, type Pool } from "@ros/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { bearer, twoFactor } from "better-auth/plugins";

const DEFAULT_LOCAL_AUTH_SECRET = "local-only-synthetic-secret-minimum-32-chars-0000";

export function resolveAuthSecret(): string {
  const configured = process.env.BETTER_AUTH_SECRET?.trim();
  if (configured && configured.length >= 32) return configured;

  const appEnv = process.env.APP_ENV ?? "local";
  if (appEnv === "local" || appEnv === "test") {
    return DEFAULT_LOCAL_AUTH_SECRET;
  }
  throw new Error("BETTER_AUTH_SECRET (>= 32 caractères) est obligatoire hors local/test.");
}

function isLocalOrTestEnv(): boolean {
  const appEnv = process.env.APP_ENV?.trim().toLowerCase() ?? "local";
  return appEnv === "local" || appEnv === "test";
}

export function resolveBaseUrl(request?: Request): string {
  const configured = process.env.BETTER_AUTH_URL?.trim() || process.env.APP_URL?.trim();
  if (!isLocalOrTestEnv() && configured) {
    return configured;
  }
  if (request) {
    try {
      const origin = new URL(request.url).origin;
      if (origin && origin !== "null") return origin;
    } catch {
      // fallback
    }
  }
  return configured ?? "http://localhost:3000";
}

export function resolveTrustedAuthOrigins(baseURL: string): string[] {
  const localOrigins = isLocalOrTestEnv()
    ? [
        baseURL,
        "http://localhost:3000",
        "http://127.0.0.1:3000",
        "http://localhost:8788",
        "http://127.0.0.1:8788",
        "http://localhost:8081",
        "http://127.0.0.1:8081",
        "http://10.0.2.2:3000",
      ]
    : [];

  return Array.from(
    new Set(
      [process.env.BETTER_AUTH_URL?.trim(), process.env.APP_URL?.trim(), ...localOrigins].filter(
        (v): v is string => Boolean(v),
      ),
    ),
  );
}

export function createAuthForPool(pool: Pool, baseURL: string) {
  const db = createAuthDrizzleDb(pool);
  const trustedOrigins = resolveTrustedAuthOrigins(baseURL);
  const canSendAuthEmails = isEmailDeliveryAvailable();
  const requireEmailVerification =
    canSendAuthEmails &&
    process.env.REQUIRE_EMAIL_VERIFICATION?.trim().toLowerCase() === "true";

  return betterAuth({
    appName: "DJI'",
    baseURL,
    secret: resolveAuthSecret(),
    trustedOrigins,
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: betterAuthDrizzleSchema,
    }),
    emailAndPassword: {
      enabled: true,
      minPasswordLength: 10,
      autoSignIn: true,
      requireEmailVerification,
      resetPasswordTokenExpiresIn: 3600,
      ...(canSendAuthEmails
        ? {
            sendResetPassword: async ({ user, url }) => {
              await sendAuthPasswordResetEmail({
                to: user.email,
                userName: user.name,
                resetUrl: url,
              });
            },
          }
        : {}),
    },
    ...(canSendAuthEmails
      ? {
          emailVerification: {
            expiresIn: 3600,
            sendOnSignUp: requireEmailVerification,
            autoSignInAfterVerification: true,
            sendVerificationEmail: async ({ user, url }) => {
              await sendAuthVerificationEmail({
                to: user.email,
                userName: user.name,
                verificationUrl: url,
              });
            },
          },
        }
      : {}),
    plugins: [
      bearer(),
      twoFactor({
        issuer: "DJI'",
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
}

/**
 * Instance légère dédiée uniquement à la lecture de session (`getSession`) :
 * - N'instancie que les 5 tables `betterAuthDrizzleSchema`
 * - N'alloue ni les callbacks d'envoi d'e-mails ni `twoFactor` TOTP lors des lectures `/api/v1/*`.
 */
function createSessionReaderAuth(pool: Pool, baseURL: string) {
  const db = createAuthDrizzleDb(pool);
  return betterAuth({
    appName: "DJI'",
    baseURL,
    secret: resolveAuthSecret(),
    trustedOrigins: resolveTrustedAuthOrigins(baseURL),
    database: drizzleAdapter(db, {
      provider: "pg",
      schema: betterAuthDrizzleSchema,
    }),
    plugins: [bearer()],
  });
}

export interface AuthenticatedContext {
  user: {
    id: string;
    email: string;
    name: string;
    twoFactorEnabled: boolean;
  };
  session: {
    id: string;
    userId: string;
    expiresAt: Date;
  };
}

export function requestMayCarryAuthCredentials(headers: Headers): boolean {
  const authHeader = headers.get("authorization");
  if (authHeader && authHeader.trim().length > 0) {
    return true;
  }
  const cookieHeader = headers.get("cookie");
  if (cookieHeader && cookieHeader.includes("session_token")) {
    return true;
  }
  return false;
}

export async function getAuthenticatedContext(
  pool: Pool,
  request: Request,
): Promise<AuthenticatedContext | null> {
  if (!requestMayCarryAuthCredentials(request.headers)) {
    return null;
  }

  const auth = createSessionReaderAuth(pool, resolveBaseUrl(request));
  const result = await auth.api.getSession({ headers: request.headers });
  if (!result || !result.user || !result.session) {
    return null;
  }
  const rawUser = result.user as {
    id: string;
    email: string;
    name: string;
    twoFactorEnabled?: boolean | null;
  };
  return {
    user: {
      id: rawUser.id,
      email: rawUser.email,
      name: rawUser.name,
      twoFactorEnabled: Boolean(rawUser.twoFactorEnabled),
    },
    session: {
      id: result.session.id,
      userId: result.session.userId,
      expiresAt: new Date(result.session.expiresAt),
    },
  };
}
