import { createLogger } from "@ros/observability";

export interface ServiceFetcherLike {
  fetch(input: string, init?: RequestInit): Promise<Response>;
}

export interface CloudflareCronWorkerEnv {
  readonly APP_ENV?: string;
  readonly APP_URL?: string;
  readonly CRON_SHARED_SECRET?: string;
  /** Cloudflare Service Binding vers le Worker Web (évite le routage boucle 404 entre workers.dev). */
  readonly WEB_APP?: ServiceFetcherLike;
}

export interface ScheduledControllerLike {
  readonly cron?: string;
  readonly scheduledTime?: number;
}

export interface ExecutionContextLike {
  waitUntil(promise: Promise<unknown>): void;
}

export interface CronSweepReport {
  readonly status: "ok" | "misconfigured" | "error";
  readonly pagesProcessed: number;
  readonly totalRestaurants: number;
  readonly totalExpiredReservations: number;
  readonly totalPurgedExports: number;
  readonly totalSubscriptionsSynced: number;
  readonly totalNotificationsProcessed: number;
  readonly lastHttpStatus: number | null;
}

const MAX_PAGES_PER_SWEEP = 50;

/**
 * Balaye l'ensemble des restaurants actifs en paginant `POST /api/internal/cron/maintenance`
 * via `afterRestaurantId` / `nextCursor`. Ne journalise jamais `CRON_SHARED_SECRET`.
 */
export async function runCloudflareCronSweep(
  env: CloudflareCronWorkerEnv,
  options?: {
    fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
    maxPages?: number;
  },
): Promise<CronSweepReport> {
  const logger = createLogger();
  const appUrl = env.APP_URL?.trim().replace(/\/+$/, "") ?? "";
  const secret = env.CRON_SHARED_SECRET?.trim() ?? "";

  if (!appUrl || secret.length < 32) {
    logger.warn("Cron Cloudflare inactif : APP_URL ou CRON_SHARED_SECRET (>= 32 chars) manquant.");
    return {
      status: "misconfigured",
      pagesProcessed: 0,
      totalRestaurants: 0,
      totalExpiredReservations: 0,
      totalPurgedExports: 0,
      totalSubscriptionsSynced: 0,
      totalNotificationsProcessed: 0,
      lastHttpStatus: null,
    };
  }

  const fetchFn: (input: string, init?: RequestInit) => Promise<Response> =
    options?.fetchImpl ??
    (env.WEB_APP
      ? (input, init) => env.WEB_APP!.fetch(input, init)
      : (input, init) => fetch(input, init));
  const maxPages = Math.max(1, Math.min(MAX_PAGES_PER_SWEEP, options?.maxPages ?? MAX_PAGES_PER_SWEEP));

  let afterRestaurantId: string | undefined;
  let pagesProcessed = 0;
  let totalRestaurants = 0;
  let totalExpiredReservations = 0;
  let totalPurgedExports = 0;
  let totalSubscriptionsSynced = 0;
  let totalNotificationsProcessed = 0;
  let lastHttpStatus: number | null = null;
  let hadError = false;

  while (pagesProcessed < maxPages) {
    pagesProcessed += 1;
    let res: Response;
    try {
      res = await fetchFn(`${appUrl}/api/internal/cron/maintenance`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${secret}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(afterRestaurantId ? { afterRestaurantId } : {}),
      });
    } catch (err) {
      hadError = true;
      logger.error("Échec réseau lors de l'appel cron maintenance", {
        context: {
          page: pagesProcessed,
          message: err instanceof Error ? err.message : String(err),
        },
      });
      break;
    }

    lastHttpStatus = res.status;
    if (!res.ok) {
      hadError = true;
      logger.error("Endpoint cron maintenance a retourné une erreur HTTP", {
        context: { page: pagesProcessed, status: res.status },
      });
      break;
    }

    let parsed: {
      data?: {
        restaurantCount?: number;
        expiredReservationsCount?: number;
        purgedExportsCount?: number;
        subscriptionsSyncedCount?: number;
        notificationsProcessedCount?: number;
        hasMore?: boolean;
        nextCursor?: string | null;
      };
    } = {};
    try {
      parsed = (await res.json()) as typeof parsed;
    } catch {
      hadError = true;
      break;
    }

    const d = parsed.data ?? {};
    totalRestaurants += Number(d.restaurantCount ?? 0);
    totalExpiredReservations += Number(d.expiredReservationsCount ?? 0);
    totalPurgedExports += Number(d.purgedExportsCount ?? 0);
    totalSubscriptionsSynced += Number(d.subscriptionsSyncedCount ?? 0);
    totalNotificationsProcessed += Number(d.notificationsProcessedCount ?? 0);

    if (!d.hasMore || typeof d.nextCursor !== "string" || !d.nextCursor) {
      break;
    }
    afterRestaurantId = d.nextCursor;
  }

  logger.info("Balayage cron Cloudflare terminé", {
    context: {
      appEnv: env.APP_ENV ?? "unknown",
      status: hadError ? "error" : "ok",
      pagesProcessed,
      totalRestaurants,
      totalExpiredReservations,
      totalPurgedExports,
      totalSubscriptionsSynced,
      totalNotificationsProcessed,
      lastHttpStatus,
    },
  });

  return {
    status: hadError ? "error" : "ok",
    pagesProcessed,
    totalRestaurants,
    totalExpiredReservations,
    totalPurgedExports,
    totalSubscriptionsSynced,
    totalNotificationsProcessed,
    lastHttpStatus,
  };
}

const workerHandler = {
  async fetch(): Promise<Response> {
    return new Response("Not Found", {
      status: 404,
      headers: { "cache-control": "no-store", "x-content-type-options": "nosniff" },
    });
  },

  async scheduled(
    _controller: ScheduledControllerLike,
    env: CloudflareCronWorkerEnv,
    ctx: ExecutionContextLike,
  ): Promise<void> {
    ctx.waitUntil(runCloudflareCronSweep(env));
  },
};

export default workerHandler;
