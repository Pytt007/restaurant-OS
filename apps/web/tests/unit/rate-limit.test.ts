import { beforeEach, describe, expect, it } from "vitest";
import {
  buildRateLimitHeaders,
  evaluateRateLimit,
  isRateLimitingEnabled,
  matchRateLimitRule,
  resetRateLimitStore,
} from "../../src/lib/rate-limit";

describe("rate-limit — protection périmétrique API (429 RATE_LIMITED)", () => {
  beforeEach(() => {
    resetRateLimitStore();
  });

  it("active le rate-limiting par défaut en staging/production et le désactive en test/VITEST", () => {
    expect(isRateLimitingEnabled({ APP_ENV: "production" })).toBe(true);
    expect(isRateLimitingEnabled({ APP_ENV: "staging" })).toBe(true);
    expect(isRateLimitingEnabled({ APP_ENV: "local" })).toBe(false);
    expect(isRateLimitingEnabled({ APP_ENV: "test" })).toBe(false);
    expect(isRateLimitingEnabled({ APP_ENV: "production", VITEST: "true" })).toBe(false);
    expect(isRateLimitingEnabled({ APP_ENV: "test", RATE_LIMIT_ENABLED: "true" })).toBe(true);
  });

  it("associe les bonnes règles aux routes critiques et ignore les routes statiques/OPTIONS", () => {
    expect(matchRateLimitRule("/api/auth/sign-in/email", "POST")?.bucket).toBe("auth_write");
    expect(matchRateLimitRule("/api/v1/public/restaurants/demo/reservations", "POST")?.bucket).toBe(
      "public_write",
    );
    expect(matchRateLimitRule("/api/v1/public/restaurants/demo/availability", "GET")?.bucket).toBe(
      "public_read",
    );
    expect(matchRateLimitRule("/api/v1/invitations/preview", "POST")?.bucket).toBe("invitations");
    expect(matchRateLimitRule("/api/v1/providers/jeko/webhook", "POST")?.bucket).toBe("webhooks");
    expect(matchRateLimitRule("/api/auth/sign-in/email", "OPTIONS")).toBeNull();
    expect(matchRateLimitRule("/", "GET")).toBeNull();
  });

  it("bloque au-delà du plafond avec Retry-After et réinitialise après expiration de la fenêtre", () => {
    const rule = { bucket: "auth_write", limit: 2, windowMs: 60_000 };
    const t0 = 1_700_000_000_000;

    const r1 = evaluateRateLimit({ clientIp: "196.47.128.10", rule, nowMs: t0 });
    expect(r1.allowed).toBe(true);
    expect(r1.remaining).toBe(1);

    const r2 = evaluateRateLimit({ clientIp: "196.47.128.10", rule, nowMs: t0 + 1000 });
    expect(r2.allowed).toBe(true);
    expect(r2.remaining).toBe(0);

    const r3 = evaluateRateLimit({ clientIp: "196.47.128.10", rule, nowMs: t0 + 2000 });
    expect(r3.allowed).toBe(false);
    expect(r3.remaining).toBe(0);
    const headers = buildRateLimitHeaders(r3);
    expect(headers["X-RateLimit-Limit"]).toBe("2");
    expect(headers["X-RateLimit-Remaining"]).toBe("0");
    expect(Number(headers["Retry-After"])).toBeGreaterThanOrEqual(58);

    // Une autre IP reste autorisée
    const otherIp = evaluateRateLimit({ clientIp: "196.47.128.11", rule, nowMs: t0 + 2000 });
    expect(otherIp.allowed).toBe(true);

    // Après expiration de la fenêtre, le compteur repart à zéro
    const afterWindow = evaluateRateLimit({
      clientIp: "196.47.128.10",
      rule,
      nowMs: t0 + 61_000,
    });
    expect(afterWindow.allowed).toBe(true);
    expect(afterWindow.remaining).toBe(1);
  });
});
