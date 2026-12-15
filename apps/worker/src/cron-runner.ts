import { createLogger } from "@ros/observability";
import type { ClockPort } from "@ros/providers";

export interface CronTaskError {
  readonly task: string;
  readonly message: string;
}

export interface CronMaintenanceTickReport {
  readonly tickAtUtc: string;
  readonly durationMs: number;
  readonly status: "ok" | "partial_error";
  readonly expiredReservationsCount: number;
  readonly purgedExportsCount: number;
  readonly notificationsProcessedCount: number;
  readonly errors: readonly CronTaskError[];
}

/**
 * Orchestrateur de maintenance planifiée (Cloudflare Cron Trigger / Worker).
 * Exécute chaque tâche indépendamment afin qu'une erreur isolée n'interrompe pas
 * l'expiration des réservations `pending` ni la purge des exports <= 24 h.
 */
export async function runScheduledMaintenanceTick(params: {
  clock: ClockPort;
  expirePendingReservations: (nowUtc: Date) => Promise<number>;
  purgeExpiredExports: (nowUtc: Date) => Promise<number>;
  processNotificationOutbox?: (nowUtc: Date) => Promise<number>;
}): Promise<CronMaintenanceTickReport> {
  const logger = createLogger();
  const startedAtMs = Date.now();
  const nowUtc = params.clock.nowUtc();
  const tickAtUtc = nowUtc.toISOString();
  const errors: CronTaskError[] = [];

  let expiredReservationsCount = 0;
  let purgedExportsCount = 0;
  let notificationsProcessedCount = 0;

  try {
    expiredReservationsCount = await params.expirePendingReservations(nowUtc);
  } catch (err) {
    errors.push({
      task: "expirePendingReservations",
      message: err instanceof Error ? err.message : "Erreur inconnue",
    });
  }

  try {
    purgedExportsCount = await params.purgeExpiredExports(nowUtc);
  } catch (err) {
    errors.push({
      task: "purgeExpiredExports",
      message: err instanceof Error ? err.message : "Erreur inconnue",
    });
  }

  if (params.processNotificationOutbox) {
    try {
      notificationsProcessedCount = await params.processNotificationOutbox(nowUtc);
    } catch (err) {
      errors.push({
        task: "processNotificationOutbox",
        message: err instanceof Error ? err.message : "Erreur inconnue",
      });
    }
  }

  const durationMs = Math.max(0, Date.now() - startedAtMs);
  const status = errors.length === 0 ? "ok" : "partial_error";

  logger.info("Tick cron maintenance exécuté", {
    context: {
      tickAtUtc,
      durationMs,
      status,
      expiredReservationsCount,
      purgedExportsCount,
      notificationsProcessedCount,
      errorCount: errors.length,
    },
  });

  return {
    tickAtUtc,
    durationMs,
    status,
    expiredReservationsCount,
    purgedExportsCount,
    notificationsProcessedCount,
    errors,
  };
}
