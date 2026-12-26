import { timingSafeEqual } from "node:crypto";
import { NextResponse } from "next/server";
import { z } from "zod";
import { withAppPool } from "@/lib/db-request";
import { getRequestId } from "@/lib/api-response";
import { isEmailDeliveryAvailable } from "@/lib/email-provider";
import { processDueNotificationOutbox } from "@/lib/notification-engine";
import { resolvePortabilityObjectStorage } from "@/lib/object-storage";
import { purgeExpiredExportsInlineInTx } from "@/lib/portability-engine";
import { cleanupExpiredPendingReservationsInTx } from "@/lib/reservation-engine";
import { syncAndLoadRestaurantSubscriptionInTx } from "@/lib/subscription-engine";
import { withTenantTransaction } from "@ros/db";
import { createLogger } from "@ros/observability";
import type { ObjectStoragePort } from "@ros/providers";

const cronMaintenanceBodySchema = z
  .object({
    restaurantIds: z.array(z.string().uuid()).max(100).optional(),
    afterRestaurantId: z.string().uuid().optional(),
    batchSize: z.number().int().min(1).max(100).optional(),
  })
  .strict();

function secureResponseHeaders(requestId: string): Record<string, string> {
  return {
    "X-Request-ID": requestId,
    "Cache-Control": "no-store, no-cache, must-revalidate",
    "Referrer-Policy": "no-referrer",
  };
}

function verifyBearerTokenConstantTime(headerValue: string | null, expectedSecret: string): boolean {
  if (!headerValue) return false;
  const match = /^Bearer\s+(.+)$/i.exec(headerValue.trim());
  if (!match?.[1]) return false;

  const providedBuf = Buffer.from(match[1].trim(), "utf8");
  const expectedBuf = Buffer.from(expectedSecret, "utf8");
  if (providedBuf.length !== expectedBuf.length) return false;
  return timingSafeEqual(providedBuf, expectedBuf);
}

/**
 * Point d'entrée interne de maintenance planifiée (Cloudflare Cron Trigger).
 * Protégé par secret partagé `CRON_SHARED_SECRET` (>= 32 chars) en temps constant.
 * Fail-closed HTTP 503 si `CRON_SHARED_SECRET` n'est pas configuré.
 */
export async function POST(request: Request) {
  const requestId = getRequestId(request);
  const headers = secureResponseHeaders(requestId);
  const cronSecret = process.env.CRON_SHARED_SECRET?.trim() ?? "";

  if (cronSecret.length < 32) {
    return NextResponse.json(
      {
        error: {
          code: "SERVICE_UNAVAILABLE",
          message: "CRON_SHARED_SECRET (>= 32 caractères) non configuré.",
        },
        meta: { requestId },
      },
      { status: 503, headers },
    );
  }

  if (!verifyBearerTokenConstantTime(request.headers.get("authorization"), cronSecret)) {
    return NextResponse.json(
      {
        error: {
          code: "AUTH_REQUIRED",
          message: "Jeton d'autorisation cron invalide.",
        },
        meta: { requestId },
      },
      { status: 401, headers },
    );
  }

  let parsedBody: z.infer<typeof cronMaintenanceBodySchema> = {};
  const rawBody = await request.text();
  if (rawBody.trim().length > 0) {
    let jsonUnknown: unknown;
    try {
      jsonUnknown = JSON.parse(rawBody);
    } catch {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_INPUT",
            message: "Corps JSON invalide.",
          },
          meta: { requestId },
        },
        { status: 400, headers },
      );
    }
    const parsed = cronMaintenanceBodySchema.safeParse(jsonUnknown);
    if (!parsed.success) {
      return NextResponse.json(
        {
          error: {
            code: "INVALID_INPUT",
            message: "Paramètres cron invalides (restaurantIds doit contenir au plus 100 UUID).",
          },
          meta: { requestId },
        },
        { status: 400, headers },
      );
    }
    parsedBody = parsed.data;
  }

  const startedAtMs = Date.now();
  const nowUtc = new Date();
  const tickAtUtc = nowUtc.toISOString();
  const logger = createLogger();

  let targetRestaurantIds = parsedBody.restaurantIds ?? [];
  let hasMore = false;
  let nextCursor: string | null = null;
  if (parsedBody.restaurantIds === undefined) {
    const adminUserId = process.env.CRON_SAAS_ADMIN_USER_ID?.trim();
    const batchSize = parsedBody.batchSize ?? 100;
    const afterRestaurantId = parsedBody.afterRestaurantId ?? null;
    if (adminUserId) {
      const page = await withAppPool(async (pool) => {
        const client = await pool.connect();
        try {
          await client.query("BEGIN");
          await client.query(`SELECT set_config('app.saas_admin_id', $1, true)`, [adminUserId]);
          const res = afterRestaurantId
            ? await client.query<{ id: string }>(
                `SELECT id
                 FROM restaurants
                 WHERE status = 'active' AND id > $1::uuid
                 ORDER BY id ASC
                 LIMIT $2`,
                [afterRestaurantId, batchSize + 1],
              )
            : await client.query<{ id: string }>(
                `SELECT id
                 FROM restaurants
                 WHERE status = 'active'
                 ORDER BY id ASC
                 LIMIT $1`,
                [batchSize + 1],
              );
          await client.query("COMMIT");
          return res.rows.map((r) => r.id);
        } catch (err) {
          await client.query("ROLLBACK").catch(() => undefined);
          throw err;
        } finally {
          client.release();
        }
      });
      hasMore = page.length > batchSize;
      targetRestaurantIds = hasMore ? page.slice(0, batchSize) : page;
      nextCursor = hasMore ? (targetRestaurantIds[targetRestaurantIds.length - 1] ?? null) : null;
    }
  }

  if (targetRestaurantIds.length === 0) {
    return NextResponse.json(
      {
        data: {
          tickAtUtc,
          durationMs: Math.max(0, Date.now() - startedAtMs),
          status: "ok",
          restaurantCount: 0,
          expiredReservationsCount: 0,
          purgedExportsCount: 0,
          subscriptionsSyncedCount: 0,
          notificationsProcessedCount: 0,
          errorCount: 0,
          hasMore: false,
          nextCursor: null,
        },
        meta: { requestId },
      },
      { status: 200, headers },
    );
  }

  let expiredReservationsCount = 0;
  let purgedExportsCount = 0;
  let subscriptionsSyncedCount = 0;
  let notificationsProcessedCount = 0;
  let errorCount = 0;

  await withAppPool(async (pool) => {
    const canProcessOutbox = isEmailDeliveryAvailable(process.env);
    let storage: ObjectStoragePort | null = null;
    let storageConfigError = false;
    try {
      storage = await resolvePortabilityObjectStorage();
    } catch {
      storageConfigError = true;
      errorCount += 1;
    }

    for (const restaurantId of targetRestaurantIds) {
      try {
        await withTenantTransaction(pool, restaurantId, async (client) => {
          expiredReservationsCount += await cleanupExpiredPendingReservationsInTx(
            client,
            restaurantId,
            nowUtc,
          );
          if (!storageConfigError) {
            purgedExportsCount += await purgeExpiredExportsInlineInTx(
              client,
              restaurantId,
              nowUtc,
              storage,
            );
          }
          const synced = await syncAndLoadRestaurantSubscriptionInTx(client, restaurantId, {
            nowUtc,
          });
          if (synced) {
            subscriptionsSyncedCount += 1;
          }
        });
      } catch {
        errorCount += 1;
      }

      if (canProcessOutbox) {
        try {
          const outboxRes = await processDueNotificationOutbox(pool, {
            restaurantId,
            nowUtc,
            workerLeaseOwner: "cron-maintenance",
          });
          notificationsProcessedCount += outboxRes.processedCount;
        } catch {
          errorCount += 1;
        }
      }
    }
  });

  const durationMs = Math.max(0, Date.now() - startedAtMs);
  const status = errorCount === 0 ? "ok" : "partial_error";

  logger.info("Route cron maintenance exécutée", {
    context: {
      tickAtUtc,
      durationMs,
      status,
      restaurantCount: targetRestaurantIds.length,
      expiredReservationsCount,
      purgedExportsCount,
      subscriptionsSyncedCount,
      notificationsProcessedCount,
      errorCount,
      hasMore,
      nextCursor,
    },
  });

  return NextResponse.json(
    {
      data: {
        tickAtUtc,
        durationMs,
        status,
        restaurantCount: targetRestaurantIds.length,
        expiredReservationsCount,
        purgedExportsCount,
        subscriptionsSyncedCount,
        notificationsProcessedCount,
        errorCount,
        hasMore,
        nextCursor,
      },
      meta: { requestId },
    },
    { status: 200, headers },
  );
}
