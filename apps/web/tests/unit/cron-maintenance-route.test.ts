import { afterEach, describe, expect, it } from "vitest";
import { POST as cronPost } from "../../src/app/api/internal/cron/maintenance/route";

describe("POST /api/internal/cron/maintenance — garde-fous fail-closed", () => {
  const originalSecret = process.env.CRON_SHARED_SECRET;

  afterEach(() => {
    if (originalSecret === undefined) {
      delete process.env.CRON_SHARED_SECRET;
    } else {
      process.env.CRON_SHARED_SECRET = originalSecret;
    }
  });

  it("retourne 503 SERVICE_UNAVAILABLE si CRON_SHARED_SECRET est absent ou trop court", async () => {
    delete process.env.CRON_SHARED_SECRET;
    const resMissing = await cronPost(
      new Request("http://localhost:3000/api/internal/cron/maintenance", {
        method: "POST",
      }),
    );
    expect(resMissing.status).toBe(503);

    process.env.CRON_SHARED_SECRET = "too-short";
    const resShort = await cronPost(
      new Request("http://localhost:3000/api/internal/cron/maintenance", {
        method: "POST",
      }),
    );
    expect(resShort.status).toBe(503);
  });

  it("retourne 401 AUTH_REQUIRED si le jeton Bearer est absent ou erroné", async () => {
    process.env.CRON_SHARED_SECRET = "cron-secret-with-at-least-32-chars-ok";

    const resNoAuth = await cronPost(
      new Request("http://localhost:3000/api/internal/cron/maintenance", {
        method: "POST",
      }),
    );
    expect(resNoAuth.status).toBe(401);

    const resWrongAuth = await cronPost(
      new Request("http://localhost:3000/api/internal/cron/maintenance", {
        method: "POST",
        headers: { authorization: "Bearer wrong-token-00000000000000000000" },
      }),
    );
    expect(resWrongAuth.status).toBe(401);
  });

  it("retourne 400 INVALID_INPUT si restaurantIds contient un non-UUID", async () => {
    process.env.CRON_SHARED_SECRET = "cron-secret-with-at-least-32-chars-ok";

    const resBad = await cronPost(
      new Request("http://localhost:3000/api/internal/cron/maintenance", {
        method: "POST",
        headers: {
          authorization: "Bearer cron-secret-with-at-least-32-chars-ok",
          "content-type": "application/json",
        },
        body: JSON.stringify({ restaurantIds: ["not-a-uuid"] }),
      }),
    );
    expect(resBad.status).toBe(400);
  });

  it("retourne 200 avec compteurs à 0 quand restaurantIds est vide", async () => {
    process.env.CRON_SHARED_SECRET = "cron-secret-with-at-least-32-chars-ok";

    const resOk = await cronPost(
      new Request("http://localhost:3000/api/internal/cron/maintenance", {
        method: "POST",
        headers: {
          authorization: "Bearer cron-secret-with-at-least-32-chars-ok",
          "content-type": "application/json",
        },
        body: JSON.stringify({ restaurantIds: [] }),
      }),
    );
    expect(resOk.status).toBe(200);
    expect(resOk.headers.get("cache-control")).toContain("no-store");
    expect(resOk.headers.get("referrer-policy")).toBe("no-referrer");

    const json = (await resOk.json()) as {
      data: {
        status: string;
        restaurantCount: number;
        expiredReservationsCount: number;
        purgedExportsCount: number;
        hasMore: boolean;
        nextCursor: string | null;
      };
    };
    expect(json.data.status).toBe("ok");
    expect(json.data.restaurantCount).toBe(0);
    expect(json.data.expiredReservationsCount).toBe(0);
    expect(json.data.purgedExportsCount).toBe(0);
    expect(json.data.hasMore).toBe(false);
    expect(json.data.nextCursor).toBeNull();
  });

  it("rejette un curseur afterRestaurantId ou batchSize invalide (400 INVALID_INPUT)", async () => {
    process.env.CRON_SHARED_SECRET = "cron-secret-with-at-least-32-chars-ok";

    const resBadCursor = await cronPost(
      new Request("http://localhost:3000/api/internal/cron/maintenance", {
        method: "POST",
        headers: {
          authorization: "Bearer cron-secret-with-at-least-32-chars-ok",
          "content-type": "application/json",
        },
        body: JSON.stringify({ afterRestaurantId: "invalid-cursor" }),
      }),
    );
    expect(resBadCursor.status).toBe(400);

    const resBadBatch = await cronPost(
      new Request("http://localhost:3000/api/internal/cron/maintenance", {
        method: "POST",
        headers: {
          authorization: "Bearer cron-secret-with-at-least-32-chars-ok",
          "content-type": "application/json",
        },
        body: JSON.stringify({ batchSize: 500 }),
      }),
    );
    expect(resBadBatch.status).toBe(400);
  });
});
