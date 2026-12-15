import { createLogger } from "@ros/observability";
import {
  LocalEmailSimulator,
  assertLocalEmailSimulatorAllowed,
  type ClockPort,
  type LocalEmailProviderPort,
} from "@ros/providers";

export interface WorkerTickResult {
  status: "idle";
  tickAtUtc: string;
  processedJobs: 0;
}

export interface LocalOutboxBatchSummary {
  processedCount: number;
  deliveredCount: number;
  retryScheduledCount: number;
  uncertainCount: number;
  failedExhaustedCount: number;
  canceledOrSkippedCount: number;
  reconciledCount: number;
}

export interface NotificationOutboxWorkerTickResult {
  status: "processed" | "idle";
  tickAtUtc: string;
  workerLeaseOwner: string;
  providerMode: "local_email_simulator";
  summary: LocalOutboxBatchSummary;
}

/**
 * Squelette technique d'exécuteur asynchrone (Lot 0 — conservé compatible).
 */
export async function runWorkerHealthTick(clock: ClockPort): Promise<WorkerTickResult> {
  const logger = createLogger();
  const tickAtUtc = clock.nowUtc().toISOString();
  logger.info("Worker Lot 0 tick idle", { context: { tickAtUtc, processedJobs: 0 } });
  return { status: "idle", tickAtUtc, processedJobs: 0 };
}

/**
 * Exécuteur local d'outbox notifications (Lot 10 — DEC-054..056, DEC-071, DEC-079).
 * - Strictement confiné à `APP_ENV=local|test` (fail-closed sinon) ; ZERO appel réseau externe
 *   Brevo, SMS ou WhatsApp.
 * - Délègue le leasing PostgreSQL `FOR UPDATE SKIP LOCKED` et le rapprochement fournisseur au
 *   processeur injecté `processBatch`, en lui fournissant un `LocalEmailSimulator` déterministe.
 */
export async function runNotificationOutboxWorkerTick(params: {
  clock: ClockPort;
  workerLeaseOwner?: string;
  env?: Readonly<Record<string, string | undefined>>;
  emailProvider?: LocalEmailProviderPort;
  processBatch: (ctx: {
    nowUtc: Date;
    workerLeaseOwner: string;
    emailProvider: LocalEmailProviderPort;
  }) => Promise<LocalOutboxBatchSummary>;
}): Promise<NotificationOutboxWorkerTickResult> {
  const env = params.env ?? process.env;
  assertLocalEmailSimulatorAllowed(env);

  const logger = createLogger();
  const nowUtc = params.clock.nowUtc();
  const tickAtUtc = nowUtc.toISOString();
  const workerLeaseOwner = params.workerLeaseOwner?.trim() || "ros-local-worker";
  const emailProvider = params.emailProvider ?? new LocalEmailSimulator(() => env);

  const summary = await params.processBatch({
    nowUtc,
    workerLeaseOwner,
    emailProvider,
  });

  logger.info("Worker L10 outbox tick terminé (simulateur local sans appel externe)", {
    context: {
      tickAtUtc,
      workerLeaseOwner,
      processedCount: summary.processedCount,
      deliveredCount: summary.deliveredCount,
      uncertainCount: summary.uncertainCount,
      reconciledCount: summary.reconciledCount,
    },
  });

  return {
    status: summary.processedCount > 0 ? "processed" : "idle",
    tickAtUtc,
    workerLeaseOwner,
    providerMode: "local_email_simulator",
    summary,
  };
}

export * from "./cron-runner";
