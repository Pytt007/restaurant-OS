import "server-only";
import { sendAuthPasswordResetEmail, sendAuthVerificationEmail } from "@/lib/auth-emails";
import { isEmailDeliveryAvailable } from "@/lib/email-provider";
import { betterAuthDrizzleSchema, createDrizzleDb, type Pool } from "@ros/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { twoFactor, bearer } from "better-auth/plugins";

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
  const db = createDrizzleDb(pool);
  const trustedOrigins = resolveTrustedAuthOrigins(baseURL);
  const canSendAuthEmails = isEmailDeliveryAvailable();
  const requireEmailVerification =
    canSendAuthEmails &&
    process.env.REQUIRE_EMAIL_VERIFICATION?.trim().toLowerCase() === "true";

  return betterAuth({
    appName: "Restaurant OS",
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

export async function getAuthenticatedContext(
  pool: Pool,
  request: Request,
): Promise<AuthenticatedContext | null> {
  const auth = createAuthForPool(pool, resolveBaseUrl(request));
  const result = await auth.api.getSession({ headers: request.headers });
  if (!result || !result.user || !result.session) {
    return null;
  }
  return {
    user: {
      id: result.user.id,
      email: result.user.email,
      name: result.user.name,
      twoFactorEnabled: Boolean(result.user.twoFactorEnabled),
    },
    session: {
      id: result.session.id,
      userId: result.session.userId,
      expiresAt: new Date(result.session.expiresAt),
    },
  };
}
