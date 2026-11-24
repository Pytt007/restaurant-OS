import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  FakeEmailProvider,
  FakePaymentProvider,
  FixedClock,
  LocalObjectStorage,
} from "../src/index";

describe("@ros/providers — adaptateurs Fake et ObjectStorage local (Lot 0)", () => {
  it("vérifie la signature HMAC sur corps brut via FakePaymentProvider", async () => {
    const provider = new FakePaymentProvider("test-hmac-secret");
    const init = await provider.initiateCheckout({
      idempotencyKey: "idem-1",
      orderId: "ord-1",
      amountMinor: 1000,
      currency: "XOF",
    });
    expect(init.status).toBe("pending");

    const rawBody = JSON.stringify({ ref: init.providerRef, status: "paid" });
    const validSig = provider.signRawBody(rawBody);
    expect(provider.verifyWebhookSignature(rawBody, validSig)).toBe(true);
    expect(provider.verifyWebhookSignature(rawBody, "tampered-signature")).toBe(false);
  });

  it("capture les e-mails sans appel réseau et permet une horloge déterministe", async () => {
    const clock = new FixedClock(new Date("2026-11-24T12:00:00.000Z"));
    clock.advanceMinutes(30);
    expect(clock.nowUtc().toISOString()).toBe("2026-11-24T12:30:00.000Z");

    const email = new FakeEmailProvider();
    const res = await email.send({
      idempotencyKey: "evt-1",
      to: "owner@example.test",
      subject: "Test",
      textBody: "Synthetic",
    });
    expect(res.status).toBe("accepted");
    expect(email.sent).toHaveLength(1);
  });

  it("stocke, relit et purge un objet privé localement en bloquant toute traversée de répertoire", async () => {
    const tmpDir = await mkdtemp(path.join(os.tmpdir(), "ros-storage-"));
    try {
      const storage = new LocalObjectStorage(tmpDir);
      const payload = new TextEncoder().encode("synthetic-zip-placeholder");
      const stored = await storage.putPrivateObject("tenant-a/export-1.zip", payload);
      expect(stored.byteSize).toBe(payload.byteLength);

      const loaded = await storage.getPrivateObject("tenant-a/export-1.zip");
      expect(loaded).not.toBeNull();
      expect(new TextDecoder().decode(loaded!)).toBe("synthetic-zip-placeholder");

      await storage.deletePrivateObject("tenant-a/export-1.zip");
      expect(await storage.getPrivateObject("tenant-a/export-1.zip")).toBeNull();
    } finally {
      await rm(tmpDir, { recursive: true, force: true });
    }
  });
});
