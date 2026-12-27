import { describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));

import { LocalEmailSimulator } from "@ros/providers";
import {
  sendAuthPasswordResetEmail,
  sendAuthVerificationEmail,
} from "../../src/lib/auth-emails";

describe("auth-emails — sécurité & échappement HTML (reset & vérification)", () => {
  it("envoie le lien de réinitialisation via le fournisseur injecté en échappant le nom utilisateur", async () => {
    const sim = new LocalEmailSimulator(() => ({ APP_ENV: "test" }));
    const res = await sendAuthPasswordResetEmail({
      to: "Owner@Restaurant.Test ",
      userName: `<script>alert("xss")</script>`,
      resetUrl: "https://app.restaurant-os.example/api/auth/reset-password/secret-token-123",
      emailProvider: sim,
    });

    expect(res).toEqual({
      providerName: "local_email_simulator",
      deliveryOutcome: "delivered",
    });

    const recorded = sim.getRecordedMessages();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.to).toBe("owner@restaurant.test");
    expect(recorded[0]?.subject).toContain("Réinitialisation");
  });

  it("envoie le lien de vérification d'adresse e-mail via le fournisseur injecté", async () => {
    const sim = new LocalEmailSimulator(() => ({ APP_ENV: "test" }));
    const res = await sendAuthVerificationEmail({
      to: "Staff@Restaurant.Test",
      userName: "Awa & Co",
      verificationUrl: "https://app.restaurant-os.example/api/auth/verify-email?token=verify-tok",
      emailProvider: sim,
    });

    expect(res).toEqual({
      providerName: "local_email_simulator",
      deliveryOutcome: "delivered",
    });

    const recorded = sim.getRecordedMessages();
    expect(recorded).toHaveLength(1);
    expect(recorded[0]?.to).toBe("staff@restaurant.test");
    expect(recorded[0]?.subject).toContain("Confirmez votre adresse e-mail");
  });

  it("fournit un corps HTML Obsidian & Ambre échappé contre XSS au fournisseur e-mail", async () => {
    let capturedHtml = "";
    const spyProvider = {
      providerName: "local_email_simulator" as const,
      isSimulator: true as const,
      async send(message: { to: string; subject: string; textBody: string; htmlBody?: string }) {
        capturedHtml = message.htmlBody ?? "";
        return { status: "accepted" as const, providerRef: "spy-1" };
      },
      async sendNotification(req: { htmlBody?: string }) {
        capturedHtml = req.htmlBody ?? "";
        return {
          status: "accepted" as const,
          providerRef: "spy-1",
          deliveryOutcome: "delivered" as const,
        };
      },
      async fetchMessageStatus(ref: string) {
        return { providerRef: ref, status: "delivered" as const };
      },
    };

    await sendAuthPasswordResetEmail({
      to: "owner@restaurant.test",
      userName: `<img src=x onerror=alert(1)>`,
      resetUrl: "https://app.restaurant-os.example/reset?token=abc",
      emailProvider: spyProvider,
    });

    expect(capturedHtml).toContain("<!DOCTYPE html>");
    expect(capturedHtml).toContain("#181411");
    expect(capturedHtml).toContain("#F59E0B");
    expect(capturedHtml).toContain("&lt;img src=x onerror=alert(1)&gt;");
    expect(capturedHtml).not.toContain("<img src=x");
  });
});
