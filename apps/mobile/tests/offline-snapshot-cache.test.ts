import type { MeResponseData, OperationalReservationItem } from "@ros/contracts";
import { describe, expect, it } from "vitest";
import {
  clearOfflineSessionMemory,
  filterOfflineReservations,
  loadOfflineMeProfile,
  loadOfflineSnapshot,
  purgeAllOfflineSnapshots,
  saveOfflineMeProfile,
  saveOfflineSnapshot,
  splitIntoUtf8SafeChunks,
  utf8ByteLength,
} from "../src/lib/offline-snapshot-cache";
import type { SecureStorageAdapter } from "../src/lib/token-storage";

function makeSampleReservation(
  idx: number,
  state: OperationalReservationItem["state"] = "confirmed",
): OperationalReservationItem {
  return {
    id: `11111111-2222-4333-8444-${String(idx).padStart(12, "0")}`,
    publicReference: `ROS-TEST${String(idx).padStart(4, "0")}`,
    restaurantId: "99999999-2222-4333-8444-555555555555",
    customer: {
      id: `22222222-2222-4333-8444-${String(idx).padStart(12, "0")}`,
      name: idx === 1 ? "Koffi Yao" : `Invité Numéro ${idx}`,
      phone: "+2250701020304",
      email: null,
    },
    partySize: 4,
    serviceId: null,
    serviceName: "Dîner",
    startsAt: "2026-12-31T20:00:00.000Z",
    endsAt: "2026-12-31T21:30:00.000Z",
    durationMinutes: 90,
    state,
    confirmationMode: "auto",
    expiresAt: null,
    source: "public",
    notes: "Table vue lagune",
    canceledAt: null,
    cancelReason: null,
    version: 1,
    tableIds: [],
    tableLabels: idx === 1 ? ["T4"] : ["T8"],
    createdAt: "2026-12-31T12:00:00.000Z",
  };
}

describe("DJI' Équipe Mobile — Cache hors-ligne multi-segments & recherche locale", () => {
  it("fragmente un snapshot volumineux (> 2 Ko) en segments <= 2048 octets UTF-8 et le relit après vidage mémoire", async () => {
    const rawMap = new Map<string, string>();
    const fakeSecureStore: SecureStorageAdapter = {
      async getItem(k) {
        return rawMap.get(k) ?? null;
      },
      async setItem(k, v) {
        expect(Buffer.byteLength(v, "utf8")).toBeLessThanOrEqual(2048);
        rawMap.set(k, v);
      },
      async removeItem(k) {
        rawMap.delete(k);
      },
    };

    const bigList = Array.from({ length: 18 }, (_, idx) =>
      makeSampleReservation(idx + 1, idx % 3 === 0 ? "seated" : "confirmed"),
    );

    await saveOfflineSnapshot(
      "reservations_base",
      "rest_2026-12-31",
      bigList,
      fakeSecureStore,
      new Date("2026-12-31T19:45:00.000Z"),
    );

    // Simule un redémarrage d'application (vide le cache mémoire)
    clearOfflineSessionMemory();

    const restored = await loadOfflineSnapshot<OperationalReservationItem[]>(
      "reservations_base",
      "rest_2026-12-31",
      fakeSecureStore,
    );

    expect(restored).not.toBeNull();
    expect(restored?.cachedAtIso).toBe("2026-12-31T19:45:00.000Z");
    expect(restored?.payload).toHaveLength(18);
    expect(restored?.payload[0]?.customer.name).toBe("Koffi Yao");
  });

  it("élimine toute collision de clés sur les filtres ${uuid}_${date}_${stateFilter} (> 48 caractères)", async () => {
    const rawMap = new Map<string, string>();
    const fakeSecureStore: SecureStorageAdapter = {
      async getItem(k) {
        return rawMap.get(k) ?? null;
      },
      async setItem(k, v) {
        rawMap.set(k, v);
      },
      async removeItem(k) {
        rawMap.delete(k);
      },
    };

    const uuid = "99999999-2222-4333-8444-555555555555";
    const activeKey = `${uuid}_2026-12-31_active`;
    const pendingKey = `${uuid}_2026-12-31_pending`;

    await saveOfflineSnapshot(
      "reservations",
      activeKey,
      [makeSampleReservation(1, "confirmed")],
      fakeSecureStore,
    );
    await saveOfflineSnapshot(
      "reservations",
      pendingKey,
      [makeSampleReservation(2, "pending")],
      fakeSecureStore,
    );

    clearOfflineSessionMemory();

    const loadedActive = await loadOfflineSnapshot<OperationalReservationItem[]>(
      "reservations",
      activeKey,
      fakeSecureStore,
    );
    const loadedPending = await loadOfflineSnapshot<OperationalReservationItem[]>(
      "reservations",
      pendingKey,
      fakeSecureStore,
    );

    expect(loadedActive?.payload[0]?.state).toBe("confirmed");
    expect(loadedPending?.payload[0]?.state).toBe("pending");
  });

  it("découpe les chaînes UTF-8 multi-octets (accents & emojis) sans casser les paires de substitution et sérialise les écritures concurrentes", async () => {
    const rawMap = new Map<string, string>();
    const fakeSecureStore: SecureStorageAdapter = {
      async getItem(k) {
        return rawMap.get(k) ?? null;
      },
      async setItem(k, v) {
        expect(Buffer.byteLength(v, "utf8")).toBeLessThanOrEqual(1750);
        rawMap.set(k, v);
      },
      async removeItem(k) {
        rawMap.delete(k);
      },
    };

    const richUtf8Notes = "Réveillon gastronomique à Abidjan 🍽️🥂🇨🇮✨ — Table privilégiée lagune ".repeat(
      45,
    );
    expect(utf8ByteLength(richUtf8Notes)).toBe(Buffer.byteLength(richUtf8Notes, "utf8"));

    const chunks = splitIntoUtf8SafeChunks(richUtf8Notes, 200);
    for (const chunk of chunks) {
      expect(Buffer.byteLength(chunk, "utf8")).toBeLessThanOrEqual(200);
    }
    expect(chunks.join("")).toBe(richUtf8Notes);

    await Promise.all([
      saveOfflineSnapshot("dashboard", "concurrent_a", { notes: richUtf8Notes }, fakeSecureStore),
      saveOfflineSnapshot("reviews", "concurrent_b", { count: 42 }, fakeSecureStore),
    ]);

    const reg = JSON.parse(rawMap.get("ros_off_registry_v1") ?? "{}") as Record<string, number>;
    expect(Object.keys(reg)).toContain("ros_off_dashboard_concurrent_a");
    expect(Object.keys(reg)).toContain("ros_off_reviews_concurrent_b");

    clearOfflineSessionMemory();
    const restoredA = await loadOfflineSnapshot<{ notes: string }>(
      "dashboard",
      "concurrent_a",
      fakeSecureStore,
    );
    expect(restoredA?.payload.notes).toBe(richUtf8Notes);

    await purgeAllOfflineSnapshots(fakeSecureStore);
    expect(rawMap.size).toBe(0);
  });

  it("filtre localement les réservations hors-ligne par statut et texte (nom, ROS- ou table)", () => {
    const items = [
      makeSampleReservation(1, "confirmed"),
      makeSampleReservation(2, "seated"),
      makeSampleReservation(3, "canceled"),
    ];

    const activeOnly = filterOfflineReservations(items, {
      stateFilter: "active",
      searchText: "",
    });
    expect(activeOnly).toHaveLength(2);

    const byGuest = filterOfflineReservations(items, {
      stateFilter: "active",
      searchText: "koffi",
    });
    expect(byGuest).toHaveLength(1);
    expect(byGuest[0]?.publicReference).toBe("ROS-TEST0001");

    const byTable = filterOfflineReservations(items, {
      stateFilter: "all",
      searchText: "T4",
    });
    expect(byTable).toHaveLength(1);
  });

  it("sauvegarde puis purge intégralement le profil /me et tous les snapshots lors de la déconnexion", async () => {
    const rawMap = new Map<string, string>();
    const fakeSecureStore: SecureStorageAdapter = {
      async getItem(k) {
        return rawMap.get(k) ?? null;
      },
      async setItem(k, v) {
        rawMap.set(k, v);
      },
      async removeItem(k) {
        rawMap.delete(k);
      },
    };

    const sampleMe = {
      user: {
        id: "u1",
        email: "owner@dji.test",
        name: "Chef Test",
        twoFactorEnabled: false,
      },
      activeRestaurantId: "r1",
      restaurants: [],
    } as unknown as MeResponseData;

    await saveOfflineMeProfile(sampleMe, fakeSecureStore);
    await saveOfflineSnapshot("dashboard", "r1_2026-12-31", { ok: true }, fakeSecureStore);
    expect(rawMap.size).toBeGreaterThan(0);

    clearOfflineSessionMemory();
    const restoredMe = await loadOfflineMeProfile(fakeSecureStore);
    expect(restoredMe?.payload.user.email).toBe("owner@dji.test");

    await purgeAllOfflineSnapshots(fakeSecureStore);
    expect(rawMap.size).toBe(0);
    expect(await loadOfflineMeProfile(fakeSecureStore)).toBeNull();
  });

  it("maintient le registre sous la limite de 2 Ko SecureStore et évince les anciennes entrées", async () => {
    const rawMap = new Map<string, string>();
    const fakeSecureStore: SecureStorageAdapter = {
      async getItem(k) {
        return rawMap.get(k) ?? null;
      },
      async setItem(k, v) {
        expect(Buffer.byteLength(v, "utf8")).toBeLessThanOrEqual(2048);
        rawMap.set(k, v);
      },
      async removeItem(k) {
        rawMap.delete(k);
      },
    };

    for (let i = 0; i < 30; i += 1) {
      await saveOfflineSnapshot("reservations", `rest_${i}_2026-12-31`, { i }, fakeSecureStore);
    }

    const regRaw = rawMap.get("ros_off_registry_v1");
    expect(regRaw).toBeDefined();
    expect(Buffer.byteLength(regRaw ?? "", "utf8")).toBeLessThanOrEqual(1750);

    await purgeAllOfflineSnapshots(fakeSecureStore);
    expect(rawMap.size).toBe(0);
  });
});
