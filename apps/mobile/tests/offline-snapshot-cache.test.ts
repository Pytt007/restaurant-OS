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
  it("fragmente un snapshot volumineux (> 2 Ko) en segments compatibles SecureStore et le relit après vidage mémoire", async () => {
    const rawMap = new Map<string, string>();
    const fakeSecureStore: SecureStorageAdapter = {
      async getItem(k) {
        return rawMap.get(k) ?? null;
      },
      async setItem(k, v) {
        expect(v.length).toBeLessThanOrEqual(2048);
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
        expect(v.length).toBeLessThanOrEqual(2048);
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
    expect((regRaw ?? "").length).toBeLessThanOrEqual(1750);

    await purgeAllOfflineSnapshots(fakeSecureStore);
    expect(rawMap.size).toBe(0);
  });
});
