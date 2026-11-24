import { createLogger } from "@ros/observability";
import type { ClockPort } from "@ros/providers";

export interface WorkerTickResult {
  status: "idle";
  tickAtUtc: string;
  processedJobs: 0;
}

/**
 * Squelette technique d'exécuteur asynchrone (Lot 0 — zéro logique métier).
 * Les consommateurs outbox/expirations/rappels (L10) et jobs import/export (M1..M3)
 * seront enregistrés dans les lots dédiés.
 */
export async function runWorkerHealthTick(clock: ClockPort): Promise<WorkerTickResult> {
  const logger = createLogger();
  const tickAtUtc = clock.nowUtc().toISOString();
  logger.info("Worker Lot 0 tick idle", { context: { tickAtUtc, processedJobs: 0 } });
  return { status: "idle", tickAtUtc, processedJobs: 0 };
}
