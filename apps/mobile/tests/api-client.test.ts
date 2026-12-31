import { describe, expect, it } from "vitest";
import { ApiClientError, createRestaurantOsApiClient } from "../src/lib/api-client";

describe("@ros/mobile api-client", () => {
  it("extrait set-auth-token à la connexion et injecte Authorization Bearer + Idempotency-Key", async () => {
    const calls: Array<{ url: string; method: string; headers: Record<string, string> }> = [];
    let currentToken: string | null = null;

    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      const headers = new Headers(init?.headers);
      const headerRecord: Record<string, string> = {};
      headers.forEach((v, k) => {
        headerRecord[k.toLowerCase()] = v;
      });
      calls.push({ url, method, headers: headerRecord });

      if (url.endsWith("/api/auth/sign-in/email")) {
        return new Response(JSON.stringify({ user: { id: "u1" } }), {
          status: 200,
          headers: { "set-auth-token": "tok_bearer_123" },
        });
      }

      if (url.endsWith("/api/v1/restaurants/r1/reservations")) {
        return new Response(
          JSON.stringify({
            data: { reservation: { id: "res-1", publicReference: "ROS-123" } },
          }),
          { status: 201 },
        );
      }

      return new Response(JSON.stringify({ data: { ok: true } }), { status: 200 });
    };

    const client = createRestaurantOsApiClient({
      getBaseUrl: () => "http://10.0.2.2:3000",
      getToken: () => currentToken,
      fetchImpl: fakeFetch,
    });

    const signIn = await client.signInWithEmail("staff@ros.test", "StrongPassword#2026");
    expect(signIn.status).toBe("authenticated");
    expect(signIn.token).toBe("tok_bearer_123");
    currentToken = signIn.token;

    const created = await client.createStaffReservation("r1", {
      name: "Awa Koné",
      phone: "+2250701020304",
      startsAt: "2026-12-20T19:30:00.000Z",
      partySize: 4,
      source: "staff",
    });
    expect(created.reservation.id).toBe("res-1");

    const createCall = calls.find((c) => c.url.endsWith("/api/v1/restaurants/r1/reservations"));
    expect(createCall?.headers.authorization).toBe("Bearer tok_bearer_123");
    expect(createCall?.headers["idempotency-key"]).toMatch(/^mob-create-/);
  });

  it("gère la redirection 2FA et conserve le cookie de challenge jusqu'à verifyTwoFactorTotp", async () => {
    const fakeFetch: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);

      if (url.endsWith("/api/auth/sign-in/email")) {
        return new Response(JSON.stringify({ twoFactorRedirect: true }), {
          status: 200,
          headers: { "set-cookie": "better-auth.two_factor=chal123; Path=/; HttpOnly" },
        });
      }

      if (url.endsWith("/api/auth/two-factor/verify-totp")) {
        expect(headers.get("cookie")).toContain("better-auth.two_factor=chal123");
        return new Response(JSON.stringify({ status: true }), {
          status: 200,
          headers: { "set-auth-token": "tok_after_2fa" },
        });
      }

      return new Response("{}", { status: 404 });
    };

    const client = createRestaurantOsApiClient({
      getBaseUrl: () => "http://localhost:3000",
      getToken: () => null,
      fetchImpl: fakeFetch,
    });

    const outcome = await client.signInWithEmail("owner@ros.test", "StrongPassword#2026");
    expect(outcome.status).toBe("two_factor_required");
    expect(outcome.challengeCookie).toContain("better-auth.two_factor=chal123");

    const token = await client.verifyTwoFactorTotp("123456", outcome.challengeCookie);
    expect(token).toBe("tok_after_2fa");
  });

  it("mappe les enveloppes d'erreur /api/v1 vers ApiClientError", async () => {
    const fakeFetch: typeof fetch = async () =>
      new Response(
        JSON.stringify({
          error: { code: "CONFLICT", message: "Version obsolète, rechargez la fiche." },
        }),
        { status: 409 },
      );

    const client = createRestaurantOsApiClient({
      getBaseUrl: () => "http://localhost:3000",
      getToken: () => "tok_123",
      fetchImpl: fakeFetch,
    });

    await expect(
      client.runReservationAction("r1", "res-1", "confirm", { expectedVersion: 1 }),
    ).rejects.toMatchObject({
      name: "ApiClientError",
      status: 409,
      code: "CONFLICT",
    });

    try {
      await client.runReservationAction("r1", "res-1", "confirm", { expectedVersion: 1 });
    } catch (err) {
      expect(err).toBeInstanceOf(ApiClientError);
    }
  });

  it("appelle les endpoints mobiles Vagues 3 à 6 (Check-in QR, Walk-in, Addition POS, Rupture 86, Avis IA & Vue Groupe)", async () => {
    const calledPaths: Array<{ method: string; path: string }> = [];

    const fakeFetch: typeof fetch = async (input, init) => {
      const parsed = new URL(String(input));
      calledPaths.push({
        method: init?.method ?? "GET",
        path: `${parsed.pathname}${parsed.search}`,
      });
      return new Response(
        JSON.stringify({
          data: {
            kind: "event_ticket",
            code: "EVT-123456",
            guestName: "Awa Koné",
            partySize: 2,
            resultingState: "checked_in",
            message: "Billet validé ✓",
          },
        }),
        { status: 200 },
      );
    };

    const client = createRestaurantOsApiClient({
      getBaseUrl: () => "https://api.dji.example",
      getToken: () => "tok_mobile_v6",
      fetchImpl: fakeFetch,
    });

    const checkIn = await client.quickCheckInByCode("r1", {
      code: "EVT-123456",
      seatImmediately: true,
    });
    expect(checkIn.code).toBe("EVT-123456");

    await client.createWalkIn("r1", { partySize: 4, durationMinutes: 90 });
    await client.toggleMenuItemAvailability("r1", "item-1", false);
    const posOut = await client.recordPosBill("r1", {
      reservationId: "11111111-1111-4111-8111-111111111111",
      amountXof: 48000,
      paymentChannel: "mobile_money",
      completeReservation: true,
    });
    expect(posOut).toBeDefined();
    await client.actOnReview("r1", "rev-1", {
      action: "generate_ai_reply",
      locale: "fr",
    });
    await client.getGroupOverview("30d");
    await client.reassignReservation("r1", "res-1", {
      expectedVersion: 2,
      tableId: "tbl-4",
    });
    await client.setOnlineBookingPause("r1", { mode: "pause_60m" });

    expect(calledPaths).toEqual([
      { method: "POST", path: "/api/v1/restaurants/r1/live-service/check-in-code" },
      { method: "POST", path: "/api/v1/restaurants/r1/live-service/walk-in" },
      { method: "PATCH", path: "/api/v1/restaurants/r1/menu/items/item-1" },
      { method: "POST", path: "/api/v1/restaurants/r1/pos-bills" },
      { method: "POST", path: "/api/v1/restaurants/r1/reviews/rev-1" },
      { method: "GET", path: "/api/v1/group/overview?period=30d" },
      { method: "POST", path: "/api/v1/restaurants/r1/reservations/res-1/reassign" },
      { method: "POST", path: "/api/v1/restaurants/r1/live-service/online-pause" },
    ]);
  });

  it("déclenche onUnauthorized sur 401 authentifié et retourne billId pour recordPosBill", async () => {
    let unauthorizedCount = 0;
    const fakeFetch: typeof fetch = async (input) => {
      const url = String(input);
      if (url.endsWith("/api/v1/me")) {
        return new Response(
          JSON.stringify({ error: { code: "AUTH_REQUIRED", message: "Expiré" } }),
          { status: 401 },
        );
      }
      if (url.endsWith("/api/v1/restaurants/r1/pos-bills")) {
        return new Response(
          JSON.stringify({
            data: {
              billId: "bill-42",
              amountXof: 35000,
              customerId: "cust-1",
              reservationCompleted: true,
            },
          }),
          { status: 201 },
        );
      }
      return new Response("{}", { status: 404 });
    };

    const client = createRestaurantOsApiClient({
      getBaseUrl: () => "https://api.dji.example",
      getToken: () => "expired_tok",
      getLocale: () => "en",
      onUnauthorized: () => {
        unauthorizedCount += 1;
      },
      fetchImpl: fakeFetch,
    });

    await expect(client.getMe()).rejects.toMatchObject({ status: 401 });
    expect(unauthorizedCount).toBe(1);

    const bill = await client.recordPosBill("r1", {
      reservationId: "11111111-1111-4111-8111-111111111111",
      amountXof: 35000,
      paymentChannel: "cash",
      completeReservation: true,
    });
    expect(bill).toEqual({
      billId: "bill-42",
      amountXof: 35000,
      customerId: "cust-1",
      reservationCompleted: true,
    });
  });

  it("abandonne proprement une requête bloquée (timeout AbortController)", async () => {
    const fakeFetch: typeof fetch = async (_input, init) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          const abortErr = new Error("Aborted");
          abortErr.name = "AbortError";
          reject(abortErr);
        });
      });
    };

    const client = createRestaurantOsApiClient({
      getBaseUrl: () => "https://api.dji.example",
      getToken: () => "tok",
      timeoutMs: 25,
      fetchImpl: fakeFetch,
    });

    await expect(client.checkHealth()).rejects.toMatchObject({
      code: "NETWORK_TIMEOUT",
      status: 0,
    });
  });
});
