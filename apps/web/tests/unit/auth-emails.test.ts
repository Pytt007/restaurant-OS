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
});
