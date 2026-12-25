import { createLogger } from "@ros/observability";

const logger = createLogger();
const cronSecret = process.env.CRON_SHARED_SECRET?.trim() ?? "";

if (cronSecret.length < 32) {
  logger.warn("CRON_SHARED_SECRET (>= 32 caractères) absent : arrêt du worker cron local.");
  console.error(
    "Définissez CRON_SHARED_SECRET (>= 32 caractères) et éventuellement APP_URL (défaut http://127.0.0.1:3000) pour exécuter la boucle cron locale.",
  );
  process.exit(1);
}

const appUrl = (process.env.APP_URL?.trim() || "http://127.0.0.1:3000").replace(/\/+$/, "");
const parsedInterval = Number.parseInt(process.env.WORKER_INTERVAL_MS ?? "60000", 10);
const intervalMs = Number.isFinite(parsedInterval) && parsedInterval >= 5000 ? parsedInterval : 60000;

let running = false;
let stopping = false;

const MAX_PAGES_PER_TICK = 50;

async function triggerTick(): Promise<void> {
  if (running || stopping) return;
  running = true;
  try {
    let afterRestaurantId: string | undefined;
    let pages = 0;

    while (pages < MAX_PAGES_PER_TICK && !stopping) {
      pages += 1;
      const res = await fetch(`${appUrl}/api/internal/cron/maintenance`, {
        method: "POST",
        headers: {
          authorization: `Bearer ${cronSecret}`,
          "content-type": "application/json",
        },
        body: JSON.stringify(afterRestaurantId ? { afterRestaurantId } : {}),
      });
      const text = await res.text();
      let hasMore = false;
      let nextCursor: string | null = null;
      try {
        const parsed = JSON.parse(text) as {
          data?: { hasMore?: boolean; nextCursor?: string | null };
        };
        hasMore = Boolean(parsed.data?.hasMore);
        nextCursor = typeof parsed.data?.nextCursor === "string" ? parsed.data.nextCursor : null;
      } catch {
        // Réponse non-JSON — arrêter la pagination
      }

      logger.info("Tick cron maintenance local terminé", {
        context: { page: pages, status: res.status, bodyLength: text.length, hasMore },
      });

      if (!res.ok || !hasMore || !nextCursor) {
        break;
      }
      afterRestaurantId = nextCursor;
    }
  } catch (error) {
    logger.error("Échec de l'appel au endpoint cron maintenance", {
      context: { message: error instanceof Error ? error.message : String(error) },
    });
  } finally {
    running = false;
  }
}

logger.info("Boucle cron locale @ros/worker démarrée", {
  context: { appUrl, intervalMs },
});

void triggerTick();
const timer = setInterval(() => {
  void triggerTick();
}, intervalMs);

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    stopping = true;
    clearInterval(timer);
    logger.info("Arrêt propre de la boucle cron locale", { context: { signal } });
    process.exit(0);
  });
}
