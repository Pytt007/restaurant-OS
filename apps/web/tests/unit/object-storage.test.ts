import { describe, expect, it } from "vitest";
import { resolvePortabilityObjectStorage } from "../../src/lib/object-storage";
import { mapPortabilityError } from "../../src/lib/portability-route-helpers";
import { ObjectStorageConfigError, type R2BucketLike } from "@ros/providers";

describe("resolvePortabilityObjectStorage & mapPortabilityError", () => {
  it("retourne null par défaut en mode local/test pour conserver archive_bytes en base", async () => {
    const storage = await resolvePortabilityObjectStorage({
      env: { OBJECT_STORAGE_PROVIDER: "local" },
    });
    expect(storage).toBeNull();

    const defaultStorage = await resolvePortabilityObjectStorage({ env: {} });
    expect(defaultStorage).toBeNull();
  });

  it("échoue fermé (ObjectStorageConfigError -> HTTP 503) en mode r2 sans binding actif", async () => {
    let captured: unknown = null;
    try {
      await resolvePortabilityObjectStorage({
        env: { OBJECT_STORAGE_PROVIDER: "r2", R2_BUCKET_BINDING: "ROS_PORTABILITY_BUCKET" },
      });
    } catch (err) {
      captured = err;
    }

    expect(captured).toBeInstanceOf(ObjectStorageConfigError);
    const res = mapPortabilityError(captured, "req-r2-missing", "GET /data/exports");
    expect(res.status).toBe(503);
    const json = (await res.json()) as { error: { code: string } };
    expect(json.error.code).toBe("PROVIDER_UNAVAILABLE");
  });

  it("retourne CloudflareR2ObjectStorage fonctionnel lorsque le binding R2 est fourni", async () => {
    const store = new Map<string, Uint8Array>();
    const fakeBucket: R2BucketLike = {
      async put(key, value) {
        const bytes =
          value instanceof Uint8Array
            ? value
            : typeof value === "string"
              ? new TextEncoder().encode(value)
              : new Uint8Array(value);
        store.set(key, bytes);
      },
      async get(key) {
        const found = store.get(key);
        if (!found) return null;
        return {
          async arrayBuffer() {
            return found.slice().buffer;
          },
        };
      },
      async delete(key) {
        store.delete(key);
      },
    };

    const storage = await resolvePortabilityObjectStorage({
      env: { OBJECT_STORAGE_PROVIDER: "r2" },
      r2Bucket: fakeBucket,
    });
    expect(storage).not.toBeNull();

    const payload = new TextEncoder().encode("PK-test-zip");
    const putRes = await storage!.putPrivateObject("exports/rest-1/job-1/test.zip", payload);
    expect(putRes.byteSize).toBe(payload.byteLength);

    const readBack = await storage!.getPrivateObject("exports/rest-1/job-1/test.zip");
    expect(readBack).toEqual(payload);

    await storage!.deletePrivateObject("exports/rest-1/job-1/test.zip");
    expect(await storage!.getPrivateObject("exports/rest-1/job-1/test.zip")).toBeNull();
  });
});
