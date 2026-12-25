import { describe, expect, it } from "vitest";
import {
  BrevoEmailProvider,
  resolveBrevoEmailProviderFromEnv,
} from "../src/brevo";
import {
  EmailProviderProductionBlockedError,
  EmailProviderUnavailableError,
} from "../src/email-simulator";

const MOCK_BREVO_URL = "https://mail-gateway.example.invalid/v3";
const SYNTHETIC_KEY = "synthetic-unit-test-brevo-token-not-real";

describe("@ros/providers — BrevoEmailProvider (Phase 2A fail-closed)", () => {
  it("refuse toute configuration incomplète ou non HTTPS en fail-closed", () => {
    expect(
      () =>
        new BrevoEmailProvider({
          apiKey: "",
          apiBaseUrl: MOCK_BREVO_URL,
          senderEmail: "no-reply@restaurant-os.example",
        }),
    ).toThrow(EmailProviderProductionBlockedError);

    expect(
      () =>
        new BrevoEmailProvider({
          apiKey: SYNTHETIC_KEY,
          apiBaseUrl: "http://insecure.example.invalid/v3",
          senderEmail: "no-reply@restaurant-os.example",
        }),
    ).toThrow(EmailProviderProductionBlockedError);

    expect(
      () =>
        new BrevoEmailProvider({
          apiKey: SYNTHETIC_KEY,
          apiBaseUrl: MOCK_BREVO_URL,
          senderEmail: "invalid-email",
        }),
    ).toThrow(EmailProviderProductionBlockedError);

    expect(() =>
      resolveBrevoEmailProviderFromEnv({
        APP_ENV: "local",
        EMAIL_PROVIDER: "brevo",
        BREVO_API_KEY: SYNTHETIC_KEY,
        BREVO_API_BASE_URL: MOCK_BREVO_URL,
        BREVO_SENDER_EMAIL: "no-reply@restaurant-os.example",
      }),
    ).toThrow(EmailProviderProductionBlockedError);
  });

  it("envoie un e-mail transactionnel et retourne le messageId Brevo sur HTTP 201", async () => {
    let capturedUrl = "";
    let capturedHeaders: Record<string, string> = {};
    let capturedBody: Record<string, unknown> = {};

    const provider = resolveBrevoEmailProviderFromEnv(
      {
        APP_ENV: "staging",
        EMAIL_PROVIDER: "brevo",
        BREVO_API_KEY: SYNTHETIC_KEY,
        BREVO_API_BASE_URL: MOCK_BREVO_URL,
        BREVO_SENDER_EMAIL: "no-reply@restaurant-os.example",
        BREVO_SENDER_NAME: "Restaurant OS Staging",
      },
      {
        fetchImpl: async (url, init) => {
          capturedUrl = url;
          capturedHeaders = (init?.headers as Record<string, string>) ?? {};
          capturedBody = JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>;
          return new Response(JSON.stringify({ messageId: "<msg-brevo-001@example.invalid>" }), {
            status: 201,
            headers: { "content-type": "application/json" },
          });
        },
      },
    );

    const res = await provider.sendNotification({
      idempotencyKey: "res-1:confirm:attempt:1",
      to: "client@example.test",
      subject: "Confirmation de réservation",
      textBody: "Votre table est confirmée.",
      htmlBody: "<p>Votre table est confirmée.</p>",
    });

    expect(provider.providerName).toBe("brevo");
    expect(provider.isSimulator).toBe(false);
    expect(capturedUrl).toBe(`${MOCK_BREVO_URL}/smtp/email`);
    expect(capturedHeaders["api-key"]).toBe(SYNTHETIC_KEY);
    expect(capturedBody.sender).toEqual({
      email: "no-reply@restaurant-os.example",
      name: "Restaurant OS Staging",
    });
    expect(res).toEqual({
      status: "accepted",
      deliveryOutcome: "delivered",
      providerRef: "<msg-brevo-001@example.invalid>",
    });
  });

  it("classe 4xx en failed_confirmed, 429/5xx en EmailProviderUnavailableError et timeout en uncertain_timeout", async () => {
    const provider400 = new BrevoEmailProvider({
      apiKey: SYNTHETIC_KEY,
      apiBaseUrl: MOCK_BREVO_URL,
      senderEmail: "no-reply@restaurant-os.example",
      fetchImpl: async () =>
        new Response(JSON.stringify({ code: "invalid_parameter" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
    });

    const failed = await provider400.sendNotification({
      idempotencyKey: "k-400",
      to: "bad@example.test",
      subject: "Test",
      textBody: "Corps",
    });
    expect(failed.status).toBe("failed");
    expect(failed.deliveryOutcome).toBe("failed_confirmed");
    expect(failed.errorCode).toBe("BREVO_INVALID_PARAMETER");

    const provider503 = new BrevoEmailProvider({
      apiKey: SYNTHETIC_KEY,
      apiBaseUrl: MOCK_BREVO_URL,
      senderEmail: "no-reply@restaurant-os.example",
      fetchImpl: async () => new Response("rate limited", { status: 429 }),
    });

    await expect(
      provider503.sendNotification({
        idempotencyKey: "k-429",
        to: "guest@example.test",
        subject: "Test",
        textBody: "Corps",
      }),
    ).rejects.toThrow(EmailProviderUnavailableError);

    const providerTimeout = new BrevoEmailProvider({
      apiKey: SYNTHETIC_KEY,
      apiBaseUrl: MOCK_BREVO_URL,
      senderEmail: "no-reply@restaurant-os.example",
      fetchImpl: async () => {
        const err = new Error("aborted");
        err.name = "TimeoutError";
        throw err;
      },
    });

    const uncertain = await providerTimeout.sendNotification({
      idempotencyKey: "k-timeout",
      to: "guest@example.test",
      subject: "Test",
      textBody: "Corps",
    });
    expect(uncertain.status).toBe("uncertain");
    expect(uncertain.deliveryOutcome).toBe("uncertain_timeout");
    expect(uncertain.errorCode).toBe("BREVO_TIMEOUT_UNCERTAIN");
  });

  it("rapproche l'état d'un message via GET /smtp/statistics/events (delivered, bounce, pending, indisponible)", async () => {
    const responses = [
      new Response(JSON.stringify({ events: [{ event: "delivered" }] }), { status: 200 }),
      new Response(JSON.stringify({ events: [{ event: "hardBounces" }] }), { status: 200 }),
      new Response(JSON.stringify({ events: [{ event: "requests" }] }), { status: 200 }),
      new Response("down", { status: 502 }),
    ];
    let idx = 0;

    const provider = new BrevoEmailProvider({
      apiKey: SYNTHETIC_KEY,
      apiBaseUrl: MOCK_BREVO_URL,
      senderEmail: "no-reply@restaurant-os.example",
      fetchImpl: async () => responses[idx++]!,
    });

    expect(await provider.fetchMessageStatus("<msg-1@example.invalid>")).toEqual({
      providerRef: "<msg-1@example.invalid>",
      status: "delivered",
    });
    expect(await provider.fetchMessageStatus("<msg-2@example.invalid>")).toEqual({
      providerRef: "<msg-2@example.invalid>",
      status: "failed_confirmed",
      errorCode: "BREVO_HARDBOUNCES",
    });
    expect(await provider.fetchMessageStatus("<msg-3@example.invalid>")).toEqual({
      providerRef: "<msg-3@example.invalid>",
      status: "uncertain",
      errorCode: "BREVO_DELIVERY_PENDING",
    });
    expect(await provider.fetchMessageStatus("<msg-4@example.invalid>")).toEqual({
      providerRef: "<msg-4@example.invalid>",
      status: "provider_unavailable",
      errorCode: "EMAIL_PROVIDER_UNAVAILABLE",
    });
  });
});
