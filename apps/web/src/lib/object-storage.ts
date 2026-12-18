import "server-only";
import {
  ObjectStorageConfigError,
  resolveObjectStorage,
  type ObjectStoragePort,
  type R2BucketLike,
} from "@ros/providers";

function isCloudflareWorkersRuntime(): boolean {
  const g = globalThis as unknown as {
    WebSocketPair?: unknown;
    navigator?: { userAgent?: string };
  };
  return (
    g.navigator?.userAgent === "Cloudflare-Workers" || typeof g.WebSocketPair !== "undefined"
  );
}

async function resolveR2BucketBinding(
  bindingName: string,
  explicitBucket?: R2BucketLike | null,
): Promise<R2BucketLike | null> {
  if (explicitBucket) {
    return explicitBucket;
  }

  const globalBucket = (globalThis as Record<string, unknown>)[bindingName];
  if (globalBucket && typeof globalBucket === "object") {
    return globalBucket as R2BucketLike;
  }

  if (isCloudflareWorkersRuntime()) {
    try {
      const modName = "cloudflare:workers";
      const cf = (await import(/* webpackIgnore: true */ modName)) as {
        env?: Record<string, unknown>;
      };
      const workerBucket = cf?.env?.[bindingName];
      if (workerBucket && typeof workerBucket === "object") {
        return workerBucket as R2BucketLike;
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * Résout le stockage objet externe pour les archives d'export L11 (`ADR-013`).
 * - Lorsque `OBJECT_STORAGE_PROVIDER=r2` : exige un binding Cloudflare R2 actif (fail-closed)
 *   et retourne `CloudflareR2ObjectStorage`.
 * - En mode local/test (`OBJECT_STORAGE_PROVIDER=local` par défaut) : retourne `null` afin de
 *   conserver le stockage transactionnel `export_artifacts.archive_bytes` (compatible `workerd`
 *   local sans système de fichiers et tests PG16 `MIG-023`).
 */
export async function resolvePortabilityObjectStorage(options?: {
  env?: Readonly<Record<string, string | undefined>>;
  r2Bucket?: R2BucketLike | null;
}): Promise<ObjectStoragePort | null> {
  const env = options?.env ?? process.env;
  const provider = (env.OBJECT_STORAGE_PROVIDER ?? "local").trim().toLowerCase();

  if (provider === "r2") {
    const bindingName = env.R2_BUCKET_BINDING?.trim() || "ROS_PORTABILITY_BUCKET";
    const bucket = await resolveR2BucketBinding(bindingName, options?.r2Bucket);
    if (!bucket) {
      throw new ObjectStorageConfigError(
        `OBJECT_STORAGE_PROVIDER=r2 exige un binding Cloudflare R2 actif (${bindingName}).`,
      );
    }
    return resolveObjectStorage({
      provider: "r2",
      r2Bucket: bucket,
    });
  }

  return null;
}
