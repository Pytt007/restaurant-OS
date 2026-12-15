import { describe, expect, it } from "vitest";
import {
  CloudflareR2ObjectStorage,
  LocalObjectStorage,
  ObjectStorageConfigError,
  resolveObjectStorage,
  type R2BucketLike,
} from "../src";

function createInMemoryR2Bucket(): R2BucketLike & {
  metaByKey: Map<string, { contentType?: string | undefined; retentionMaxHours?: string | undefined }>;
} {
  const objects = new Map<string, Uint8Array>();
  const metaByKey = new Map<
    string,
    { contentType?: string | undefined; retentionMaxHours?: string | undefined }
  >();

  return {
    metaByKey,
    async put(key, value, options) {
      const bytes =
        value instanceof Uint8Array
          ? value
          : typeof value === "string"
            ? new TextEncoder().encode(value)
            : new Uint8Array(value);
      objects.set(key, bytes);
      metaByKey.set(key, {
        contentType: options?.httpMetadata?.contentType,
        retentionMaxHours: options?.customMetadata?.retentionMaxHours,
      });
    },
    async get(key) {
      const found = objects.get(key);
      if (!found) return null;
      return {
        async arrayBuffer() {
          const copy = new Uint8Array(found.byteLength);
          copy.set(found);
          return copy.buffer;
        },
      };
    },
    async delete(key) {
      objects.delete(key);
      metaByKey.delete(key);
    },
  };
}

describe("CloudflareR2ObjectStorage & resolveObjectStorage (ADR-013)", () => {
  it("écrit, relit et supprime un artefact ZIP privé dans R2 avec métadonnées 24h", async () => {
    const bucket = createInMemoryR2Bucket();
    const storage = new CloudflareR2ObjectStorage(bucket);
    const payload = new Uint8Array([0x50, 0x4b, 0x03, 0x04]);

    const putRes = await storage.putPrivateObject("exports/rest-1/job-1/archive.zip", payload);
    expect(putRes).toEqual({ key: "exports/rest-1/job-1/archive.zip", byteSize: 4 });
    expect(bucket.metaByKey.get("exports/rest-1/job-1/archive.zip")).toEqual({
      contentType: "application/zip",
      retentionMaxHours: "24",
    });

    const loaded = await storage.getPrivateObject("exports/rest-1/job-1/archive.zip");
    expect(loaded).toEqual(payload);

    await storage.deletePrivateObject("exports/rest-1/job-1/archive.zip");
    expect(await storage.getPrivateObject("exports/rest-1/job-1/archive.zip")).toBeNull();
  });

  it("rejette les clés avec traversée de chemin ou préfixe '/'", async () => {
    const storage = new CloudflareR2ObjectStorage(createInMemoryR2Bucket());
    await expect(storage.putPrivateObject("../secret.zip", new Uint8Array([1]))).rejects.toThrow(
      /traversée de chemin/i,
    );
    await expect(storage.getPrivateObject("/etc/passwd")).rejects.toThrow(/préfixe/i);
  });

  it("résout LocalObjectStorage par défaut et échoue en fail-closed si provider=r2 sans binding", () => {
    expect(resolveObjectStorage({ provider: "local", localDir: ".local-storage" })).toBeInstanceOf(
      LocalObjectStorage,
    );

    const r2Storage = resolveObjectStorage({
      provider: "r2",
      r2Bucket: createInMemoryR2Bucket(),
    });
    expect(r2Storage).toBeInstanceOf(CloudflareR2ObjectStorage);

    expect(() => resolveObjectStorage({ provider: "r2", r2Bucket: null })).toThrow(
      ObjectStorageConfigError,
    );
  });
});
