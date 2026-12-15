import { LocalObjectStorage, type ObjectStoragePort } from "./index";

/**
 * Interface minimale compatible avec un binding Cloudflare Workers R2 (`R2Bucket`)
 * sans introduire de dépendance runtime lourde.
 */
export interface R2ObjectBodyLike {
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface R2PutOptionsLike {
  httpMetadata?: {
    contentType?: string;
    contentDisposition?: string;
  };
  customMetadata?: Record<string, string>;
}

export interface R2BucketLike {
  put(
    key: string,
    value: Uint8Array | ArrayBuffer | string,
    options?: R2PutOptionsLike,
  ): Promise<unknown>;
  get(key: string): Promise<R2ObjectBodyLike | null>;
  delete(key: string): Promise<void>;
}

export class ObjectStorageConfigError extends Error {
  readonly code = "OBJECT_STORAGE_CONFIG_ERROR" as const;

  constructor(message: string) {
    super(message);
    this.name = "ObjectStorageConfigError";
  }
}

function validatePrivateObjectKey(key: string): string {
  const trimmed = key.trim();
  if (trimmed.length < 3 || trimmed.length > 255) {
    throw new Error("Clé de stockage invalide (longueur attendue entre 3 et 255 caractères).");
  }
  if (trimmed.startsWith("/") || trimmed.includes("\\") || trimmed.includes("\u0000")) {
    throw new Error("Clé de stockage invalide (préfixe '/' ou caractère interdit).");
  }
  const segments = trimmed.split("/");
  if (segments.some((s) => s === "" || s === "." || s === "..")) {
    throw new Error("Clé de stockage invalide (traversée de chemin interdite).");
  }
  return trimmed;
}

/**
 * Adaptateur Cloudflare R2 pour artefacts temporaires privés (portabilité L11, ADR-013).
 * La purge <= 24h s'appuie à la fois sur le métadonnée de rétention et le cron applicatif.
 */
export class CloudflareR2ObjectStorage implements ObjectStoragePort {
  constructor(private readonly bucket: R2BucketLike) {}

  async putPrivateObject(key: string, data: Uint8Array): Promise<{ key: string; byteSize: number }> {
    const safeKey = validatePrivateObjectKey(key);
    await this.bucket.put(safeKey, data, {
      httpMetadata: {
        contentType: "application/zip",
      },
      customMetadata: {
        retentionMaxHours: "24",
      },
    });
    return { key: safeKey, byteSize: data.byteLength };
  }

  async getPrivateObject(key: string): Promise<Uint8Array | null> {
    const safeKey = validatePrivateObjectKey(key);
    const obj = await this.bucket.get(safeKey);
    if (!obj) return null;
    const buf = await obj.arrayBuffer();
    return new Uint8Array(buf);
  }

  async deletePrivateObject(key: string): Promise<void> {
    const safeKey = validatePrivateObjectKey(key);
    await this.bucket.delete(safeKey);
  }
}

/**
 * Résout le port ObjectStoragePort selon `OBJECT_STORAGE_PROVIDER` (`local` vs `r2`).
 * Fail-closed si `provider === "r2"` sans binding R2 fourni.
 */
export function resolveObjectStorage(options: {
  provider?: string;
  localDir?: string;
  r2Bucket?: R2BucketLike | null;
}): ObjectStoragePort {
  const provider = (options.provider ?? "local").trim().toLowerCase();
  if (provider === "r2") {
    if (!options.r2Bucket) {
      throw new ObjectStorageConfigError(
        "OBJECT_STORAGE_PROVIDER=r2 exige un binding Cloudflare R2 actif.",
      );
    }
    return new CloudflareR2ObjectStorage(options.r2Bucket);
  }
  return new LocalObjectStorage(options.localDir ?? ".local-storage");
}
