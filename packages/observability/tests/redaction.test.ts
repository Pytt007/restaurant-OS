import { describe, expect, it } from "vitest";
import { createLogger, REDACTED_MARKER, redactPayload } from "../src/index";

describe("@ros/observability — redaction automatique des secrets et jetons", () => {
  it("expurge Authorization, cookies, Jeko-Signature, tokens privés, TOTP et codes de secours", () => {
    const sanitized = redactPayload({
      headers: {
        Authorization: "Bearer super-secret-jwt",
        Cookie: "ros_session=abc123",
        "Jeko-Signature": "hmac_sha256_full_hex_signature",
        "X-Request-ID": "req_001",
      },
      totpCode: "123456",
      backupCodes: ["CODE-1", "CODE-2"],
      privateLink: "https://restaurant-os.tld/r/demo#secret",
      nested: {
        password: "my-password",
        apiKey: "xkeysib-1234567890abcdef",
        safeField: "ok",
      },
    }) as Record<string, unknown>;

    const headers = sanitized.headers as Record<string, unknown>;
    expect(headers.Authorization).toBe(REDACTED_MARKER);
    expect(headers.Cookie).toBe(REDACTED_MARKER);
    expect(headers["Jeko-Signature"]).toBe(REDACTED_MARKER);
    expect(headers["X-Request-ID"]).toBe("req_001");
    expect(sanitized.totpCode).toBe(REDACTED_MARKER);
    expect(sanitized.backupCodes).toBe(REDACTED_MARKER);
    expect(sanitized.privateLink).toBe(REDACTED_MARKER);

    const nested = sanitized.nested as Record<string, unknown>;
    expect(nested.password).toBe(REDACTED_MARKER);
    expect(nested.apiKey).toBe(REDACTED_MARKER);
    expect(nested.safeField).toBe("ok");
  });

  it("émet du JSON structuré corrélé par requestId sans jamais exposer le secret", () => {
    const lines: string[] = [];
    const logger = createLogger((line) => lines.push(line));
    logger.info("Verification webhook", {
      requestId: "req-123",
      context: { "jeko-signature": "raw-hmac-value", status: "received" },
    });

    expect(lines).toHaveLength(1);
    const parsed = JSON.parse(lines[0] ?? "{}") as {
      requestId: string;
      context: Record<string, unknown>;
    };
    expect(parsed.requestId).toBe("req-123");
    expect(parsed.context["jeko-signature"]).toBe(REDACTED_MARKER);
    expect(parsed.context.status).toBe("received");
  });
});
