import { createDrizzleDb, createPgPool } from "@ros/db";
import { betterAuth } from "better-auth";
import { drizzleAdapter } from "better-auth/adapters/drizzle";
import { twoFactor } from "better-auth/plugins";
import { describe, expect, it } from "vitest";
import {
  buildSecurityHeaders,
  isPathCacheableByPwa,
  resolveClientIp,
} from "../../src/lib/security-headers";

describe("apps/web — sécurité HTTP, PWA et Spike B (Better Auth + TOTP)", () => {
  it("applique Referrer-Policy: no-referrer sur les routes privées /r/* et /api/*", () => {
    const privateHeaders = buildSecurityHeaders("/r/le-maquis", "req-1");
    expect(privateHeaders["Referrer-Policy"]).toBe("no-referrer");
    expect(privateHeaders["X-Content-Type-Options"]).toBe("nosniff");
    expect(privateHeaders["X-Frame-Options"]).toBe("DENY");
    expect(privateHeaders["X-Request-ID"]).toBe("req-1");

    const publicHeaders = buildSecurityHeaders("/", "req-2");
    expect(publicHeaders["Referrer-Policy"]).toBe("strict-origin-when-cross-origin");
    expect(publicHeaders["Content-Security-Policy"]).toBe("frame-ancestors 'none'");

    const manageHeaders = buildSecurityHeaders("/reservations/ROS-123456", "req-3");
    expect(manageHeaders["Referrer-Policy"]).toBe("no-referrer");
    expect(manageHeaders["X-Frame-Options"]).toBe("DENY");
    expect(manageHeaders["Content-Security-Policy"]).toBe("frame-ancestors 'none'");

    const inviteHeaders = buildSecurityHeaders("/invitations/rejoindre", "req-3b");
    expect(inviteHeaders["Referrer-Policy"]).toBe("no-referrer");
    expect(inviteHeaders["Cache-Control"]).toBe("no-store");
    expect(inviteHeaders["X-Frame-Options"]).toBe("DENY");
    expect(inviteHeaders["Content-Security-Policy"]).toBe("frame-ancestors 'none'");

    const resetHeaders = buildSecurityHeaders("/reinitialiser-mot-de-passe", "req-3c");
    expect(resetHeaders["Referrer-Policy"]).toBe("no-referrer");
    expect(resetHeaders["Cache-Control"]).toBe("no-store");
    expect(resetHeaders["X-Frame-Options"]).toBe("DENY");
    expect(resetHeaders["Content-Security-Policy"]).toBe("frame-ancestors 'none'");

    const verifyHeaders = buildSecurityHeaders("/verifier-email", "req-3d");
    expect(verifyHeaders["Referrer-Policy"]).toBe("no-referrer");
    expect(verifyHeaders["Cache-Control"]).toBe("no-store");
    expect(verifyHeaders["X-Frame-Options"]).toBe("DENY");

    const prevAppEnv = process.env.APP_ENV;
    try {
      process.env.APP_ENV = "production";
      const prodHeaders = buildSecurityHeaders("/app/reservations", "req-prod-csp");
      expect(prodHeaders["Content-Security-Policy"]).toContain("default-src 'self'");
      expect(prodHeaders["Content-Security-Policy"]).toContain("object-src 'none'");
      expect(prodHeaders["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
      expect(prodHeaders["Cross-Origin-Resource-Policy"]).toBe("same-origin");
    } finally {
      if (prevAppEnv === undefined) delete process.env.APP_ENV;
      else process.env.APP_ENV = prevAppEnv;
    }

    const widgetAllowedHeaders = buildSecurityHeaders("/widget/le-maquis", "req-4", {
      widgetFrameAncestors: "frame-ancestors 'self' https://lemaquis.ci",
    });
    expect(widgetAllowedHeaders["Referrer-Policy"]).toBe("no-referrer");
    expect(widgetAllowedHeaders["X-Frame-Options"]).toBeUndefined();
    expect(widgetAllowedHeaders["Content-Security-Policy"]).toContain(
      "frame-ancestors 'self' https://lemaquis.ci",
    );

    const widgetBlockedHeaders = buildSecurityHeaders("/widget/starter-resto", "req-5", {
      widgetBlocked: true,
    });
    expect(widgetBlockedHeaders["X-Frame-Options"]).toBe("DENY");
    expect(widgetBlockedHeaders["Content-Security-Policy"]).toContain("frame-ancestors 'none'");
  });

  it("interdit la mise en cache PWA sur /api/*, /r/*, /reservations/*, /widget/*, /app/* et /admin/*", () => {
    expect(isPathCacheableByPwa("/api/v1/health")).toBe(false);
    expect(isPathCacheableByPwa("/r/mon-resto")).toBe(false);
    expect(isPathCacheableByPwa("/reservations/ROS-ABC123")).toBe(false);
    expect(isPathCacheableByPwa("/invitations/rejoindre")).toBe(false);
    expect(isPathCacheableByPwa("/reinitialiser-mot-de-passe")).toBe(false);
    expect(isPathCacheableByPwa("/widget/mon-resto")).toBe(false);
    expect(isPathCacheableByPwa("/app/reservations")).toBe(false);
    expect(isPathCacheableByPwa("/admin/paiements")).toBe(false);
    expect(isPathCacheableByPwa("/icon.svg")).toBe(true);
  });

  it("priorise CF-Connecting-IP pour le rate limiting Cloudflare Workers", () => {
    const headers = new Headers({
      "cf-connecting-ip": "196.47.128.10",
      "x-forwarded-for": "10.0.0.1, 10.0.0.2",
    });
    expect(resolveClientIp(headers)).toBe("196.47.128.10");
  });

  it("SPIKE B — initialise Better Auth avec plugin twoFactor (TOTP + backup codes) et adaptateur Drizzle PG", () => {
    // Pool inactif (aucune connexion réseau ouverte durant le test d'instanciation)
    const pool = createPgPool(
      "postgresql://ros_app:local_app_dev_only@localhost:5433/restaurant_os_test",
    );
    const db = createDrizzleDb(pool);

    const auth = betterAuth({
      appName: "Restaurant OS",
      baseURL: "http://localhost:3000",
      secret: "local-only-synthetic-secret-minimum-32-chars-0000",
      database: drizzleAdapter(db, { provider: "pg" }),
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

    expect(auth).toBeDefined();
    expect(typeof auth.handler).toBe("function");
    expect(auth.options.plugins?.length).toBeGreaterThanOrEqual(1);
    return pool.end();
  });
});
