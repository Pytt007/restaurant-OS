import { describe, expect, it } from "vitest";
import {
  EmailProviderProductionBlockedError,
  FixedClock,
  LocalEmailSimulator,
} from "@ros/providers";
import {
  runNotificationOutboxWorkerTick,
  runWorkerHealthTick,
} from "../src/index";

describe("@ros/worker — Lot 0 & Lot 10 outbox local", () => {
  it("exécute un tick déterministe sans effet de bord métier (Lot 0)", async () => {
    const clock = new FixedClock(new Date("2026-11-24T15:00:00.000Z"));
    const result = await runWorkerHealthTick(clock);
    expect(result).toEqual({
      status: "idle",
      tickAtUtc: "2026-11-24T15:00:00.000Z",
      processedJobs: 0,
    });
  });

  it("traite un lot outbox local via LocalEmailSimulator sans aucun appel réseau externe (Lot 10)", async () => {
    const clock = new FixedClock(new Date("2026-11-28T18:00:00.000Z"));
    const simulator = new LocalEmailSimulator(() => ({ APP_ENV: "test" }));

    const tick = await runNotificationOutboxWorkerTick({
      clock,
      env: { APP_ENV: "test" },
      workerLeaseOwner: "worker-l10-unit",
      emailProvider: simulator,
      processBatch: async ({ emailProvider }) => {
        const res = await emailProvider.sendNotification({
          idempotencyKey: "worker-test-1",
          to: "client@ros.test",
          subject: "Rappel réservation",
          textBody: "Rappel unique",
        });
        expect(res.deliveryOutcome).toBe("delivered");
        return {
          processedCount: 1,
          deliveredCount: 1,
          retryScheduledCount: 0,
          uncertainCount: 0,
          failedExhaustedCount: 0,
          canceledOrSkippedCount: 0,
          reconciledCount: 0,
        };
      },
    });

    expect(tick.status).toBe("processed");
    expect(tick.providerMode).toBe("local_email_simulator");
    expect(tick.summary.deliveredCount).toBe(1);
    expect(simulator.getRecordedMessages()).toHaveLength(1);
  });

  it("bloque en fail-closed l'exécution worker hors APP_ENV=local|test", async () => {
    const clock = new FixedClock(new Date("2026-11-28T18:00:00.000Z"));
    await expect(
      runNotificationOutboxWorkerTick({
        clock,
        env: { APP_ENV: "production" },
        processBatch: async () => ({
          processedCount: 0,
          deliveredCount: 0,
          retryScheduledCount: 0,
          uncertainCount: 0,
          failedExhaustedCount: 0,
          canceledOrSkippedCount: 0,
          reconciledCount: 0,
        }),
      }),
    ).rejects.toThrow(EmailProviderProductionBlockedError);
  });
});
