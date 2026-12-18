import { describe, expect, it } from "vitest";
import { getDefaultApiBaseUrl, normalizeApiBaseUrl } from "../src/lib/config";
import {
  RESERVATION_STATE_META,
  TABLE_STATUS_META,
  addDaysToIsoDate,
  canRescheduleReservation,
  getAvailableReservationActions,
} from "../src/lib/reservation-helpers";

describe("@ros/mobile helpers & config", () => {
  it("normalise les URLs API valides et rejette les protocoles non HTTP(S)", () => {
    expect(normalizeApiBaseUrl("http://10.0.2.2:3000///")).toBe("http://10.0.2.2:3000");
    expect(normalizeApiBaseUrl("https://staging.restaurant-os.ci/")).toBe(
      "https://staging.restaurant-os.ci",
    );
    expect(() => normalizeApiBaseUrl("")).toThrow();
    expect(() => normalizeApiBaseUrl("ftp://example.com")).toThrow();
    expect(getDefaultApiBaseUrl("android")).toBe("http://10.0.2.2:3000");
    expect(getDefaultApiBaseUrl("ios")).toBe("http://localhost:3000");
  });

  it("filtre les transitions de réservation selon l'état et les permissions RBAC", () => {
    const managerPerms = [
      "reservation:confirm",
      "reservation:check_in",
      "reservation:seat",
      "reservation:complete",
      "reservation:no_show",
      "reservation:cancel",
      "reservation:update",
    ];
    expect(getAvailableReservationActions("pending", managerPerms).map((a) => a.action)).toEqual([
      "confirm",
      "reject",
      "cancel",
    ]);
    expect(getAvailableReservationActions("confirmed", managerPerms).map((a) => a.action)).toEqual([
      "check-in",
      "seat",
      "no-show",
      "cancel",
    ]);
    expect(getAvailableReservationActions("seated", managerPerms).map((a) => a.action)).toEqual([
      "complete",
    ]);
    expect(getAvailableReservationActions("completed", managerPerms)).toEqual([]);

    // Lecture seule -> aucune action
    expect(getAvailableReservationActions("confirmed", ["reservation:read"])).toEqual([]);

    expect(canRescheduleReservation("confirmed", managerPerms)).toBe(true);
    expect(canRescheduleReservation("seated", managerPerms)).toBe(false);
    expect(canRescheduleReservation("confirmed", ["reservation:read"])).toBe(false);
  });

  it("calcule les dates ISO et expose les métadonnées visuelles de tous les états", () => {
    expect(addDaysToIsoDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToIsoDate("2026-03-01", -1)).toBe("2026-02-28");
    expect(Object.keys(RESERVATION_STATE_META)).toHaveLength(9);
    expect(Object.keys(TABLE_STATUS_META)).toHaveLength(5);
  });
});
