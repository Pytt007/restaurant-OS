import { describe, expect, it } from "vitest";
import {
  EmailProviderProductionBlockedError,
  EmailProviderUnavailableError,
  LocalEmailSimulator,
  assertLocalEmailSimulatorAllowed,
  assertRealEmailProviderBlocked,
} from "../src/email-simulator";

describe("@ros/providers — LocalEmailSimulator (Lot 10)", () => {
  it("autorise uniquement APP_ENV=local|test et bloque en fail-closed toute autre valeur", () => {
    expect(() => assertLocalEmailSimulatorAllowed({ APP_ENV: "local" })).not.toThrow();
    expect(() =>
      assertLocalEmailSimulatorAllowed({ APP_ENV: "test", EMAIL_PROVIDER_MODE: "local_email_simulator" }),
    ).not.toThrow();

    for (const badEnv of [
      {},
      { APP_ENV: "" },
      { APP_ENV: "staging" },
      { APP_ENV: "production" },
      { APP_ENV: "development" },
      { APP_ENV: "local", EMAIL_PROVIDER_MODE: "brevo_live" },
    ]) {
      expect(() => assertLocalEmailSimulatorAllowed(badEnv)).toThrow(
        EmailProviderProductionBlockedError,
      );
    }

    expect(() => assertRealEmailProviderBlocked()).toThrow(EmailProviderProductionBlockedError);
  });

  it("simule de manière déterministe delivered, failed_confirmed, uncertain_timeout et fetchMessageStatus", async () => {
    const sim = new LocalEmailSimulator(() => ({ APP_ENV: "test" }));

    const delivered = await sim.sendNotification({
      idempotencyKey: "k-delivered-1",
      to: "guest1@ros.test",
      subject: "Confirmation",
      textBody: "Confirmée",
      simulateOutcome: "delivered",
    });
    expect(delivered.deliveryOutcome).toBe("delivered");
    expect(delivered.status).toBe("accepted");
    expect(await sim.fetchMessageStatus(delivered.providerRef)).toMatchObject({
      providerRef: delivered.providerRef,
      status: "delivered",
    });

    const failed = await sim.sendNotification({
      idempotencyKey: "k-failed-1",
      to: "guest2@ros.test",
      subject: "Rappel",
      textBody: "Rappel",
      simulateOutcome: "failed_confirmed",
    });
    expect(failed.deliveryOutcome).toBe("failed_confirmed");
    expect(failed.status).toBe("failed");
    expect(failed.errorCode).toBe("SIM_DELIVERY_REJECTED");

    const uncertain = await sim.sendNotification({
      idempotencyKey: "k-uncertain-1",
      to: "guest3@ros.test",
      subject: "Rappel",
      textBody: "Rappel",
      simulateOutcome: "uncertain_timeout",
    });
    expect(uncertain.deliveryOutcome).toBe("uncertain_timeout");
    expect(uncertain.status).toBe("uncertain");
    expect(await sim.fetchMessageStatus(uncertain.providerRef)).toMatchObject({
      status: "uncertain",
    });

    // Rapprochement serveur positif après timeout incertain
    sim.setReconciliationOutcome(uncertain.providerRef, "delivered");
    expect(await sim.fetchMessageStatus(uncertain.providerRef)).toMatchObject({
      providerRef: uncertain.providerRef,
      status: "delivered",
    });

    // Simulation indisponibilité fournisseur (NOTIF-007)
    sim.setProviderUnavailable(true);
    await expect(
      sim.sendNotification({
        idempotencyKey: "k-down-1",
        to: "guest4@ros.test",
        subject: "Rappel",
        textBody: "Rappel",
      }),
    ).rejects.toThrow(EmailProviderUnavailableError);
    expect(await sim.fetchMessageStatus(uncertain.providerRef)).toMatchObject({
      status: "provider_unavailable",
    });

    sim.reset();
    expect(sim.getRecordedMessages()).toHaveLength(0);
  });

  it("refuse tout appel sendNotification ou fetchMessageStatus hors local|test", async () => {
    const prodSim = new LocalEmailSimulator(() => ({ APP_ENV: "production" }));
    await expect(
      prodSim.sendNotification({
        idempotencyKey: "k-prod",
        to: "guest@ros.test",
        subject: "Test",
        textBody: "Test",
      }),
    ).rejects.toThrow(EmailProviderProductionBlockedError);

    await expect(prodSim.fetchMessageStatus("sim-email-1234")).rejects.toThrow(
      EmailProviderProductionBlockedError,
    );
  });
});
