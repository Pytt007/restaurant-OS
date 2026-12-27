import { describe, expect, it } from "vitest";
import {
  EmailProviderProductionBlockedError,
  FixedClock,
  LocalEmailSimulator,
} from "@ros/providers";
import {
  runNotificationOutboxWorkerTick,
  runScheduledMaintenanceTick,
  runWorkerHealthTick,
} from "../src/index";
import { runCloudflareCronSweep } from "../src/cloudflare-cron";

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

  it("orchestre un tick cron de maintenance et isole les erreurs par sous-tâche", async () => {
    const clock = new FixedClock(new Date("2026-12-01T02:00:00.000Z"));

    const okReport = await runScheduledMaintenanceTick({
      clock,
      expirePendingReservations: async () => 4,
      purgeExpiredExports: async () => 2,
      processNotificationOutbox: async () => 7,
    });
    expect(okReport.status).toBe("ok");
    expect(okReport.expiredReservationsCount).toBe(4);
    expect(okReport.purgedExportsCount).toBe(2);
    expect(okReport.notificationsProcessedCount).toBe(7);
    expect(okReport.errors).toEqual([]);

    const partialReport = await runScheduledMaintenanceTick({
      clock,
      expirePendingReservations: async () => {
        throw new Error("DB timeout isolé");
      },
      purgeExpiredExports: async () => 3,
    });
    expect(partialReport.status).toBe("partial_error");
    expect(partialReport.expiredReservationsCount).toBe(0);
    expect(partialReport.purgedExportsCount).toBe(3);
    expect(partialReport.errors).toEqual([
      { task: "expirePendingReservations", message: "DB timeout isolé" },
    ]);
  });

  it("pagine /api/internal/cron/maintenance sur plusieurs pages via nextCursor dans le Cron Worker Cloudflare", async () => {
    const badCfg = await runCloudflareCronSweep({ APP_ENV: "staging" });
    expect(badCfg.status).toBe("misconfigured");

    const receivedBodies: Array<Record<string, unknown>> = [];
    const responses = [
      new Response(
        JSON.stringify({
          data: {
            restaurantCount: 100,
            expiredReservationsCount: 3,
            purgedExportsCount: 1,
            subscriptionsSyncedCount: 100,
            notificationsProcessedCount: 12,
            hasMore: true,
            nextCursor: "11111111-1111-4111-8111-111111111111",
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
      new Response(
        JSON.stringify({
          data: {
            restaurantCount: 25,
            expiredReservationsCount: 1,
            purgedExportsCount: 0,
            subscriptionsSyncedCount: 25,
            notificationsProcessedCount: 4,
            hasMore: false,
            nextCursor: null,
          },
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    ];

    let idx = 0;
    const sweep = await runCloudflareCronSweep(
      {
        APP_ENV: "staging",
        APP_URL: "https://staging.restaurant-os.example",
        CRON_SHARED_SECRET: "synthetic-cron-secret-with-at-least-32-chars",
      },
      {
        fetchImpl: async (_url, init) => {
          receivedBodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
          return responses[idx++]!;
        },
      },
    );

    expect(sweep).toEqual({
      status: "ok",
      pagesProcessed: 2,
      totalRestaurants: 125,
      totalExpiredReservations: 4,
      totalPurgedExports: 1,
      totalSubscriptionsSynced: 125,
      totalNotificationsProcessed: 16,
      lastHttpStatus: 200,
    });
    expect(receivedBodies).toEqual([
      {},
      { afterRestaurantId: "11111111-1111-4111-8111-111111111111" },
    ]);
  });

  it("utilise en priorité le Service Binding Cloudflare WEB_APP lorsqu'il est présent", async () => {
    const calledUrls: string[] = [];
    const sweep = await runCloudflareCronSweep({
      APP_ENV: "production",
      APP_URL: "https://prod.restaurant-os.example",
      CRON_SHARED_SECRET: "synthetic-cron-secret-with-at-least-32-chars",
      WEB_APP: {
        fetch: async (url) => {
          calledUrls.push(url);
          return new Response(
            JSON.stringify({
              data: {
                restaurantCount: 1,
                expiredReservationsCount: 0,
                purgedExportsCount: 0,
                subscriptionsSyncedCount: 1,
                notificationsProcessedCount: 2,
                hasMore: false,
                nextCursor: null,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        },
      },
    });

    expect(calledUrls).toEqual(["https://prod.restaurant-os.example/api/internal/cron/maintenance"]);
    expect(sweep.status).toBe("ok");
    expect(sweep.totalNotificationsProcessed).toBe(2);
    expect(sweep.lastHttpStatus).toBe(200);
  });
});
