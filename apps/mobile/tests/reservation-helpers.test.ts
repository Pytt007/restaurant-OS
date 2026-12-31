import { describe, expect, it } from "vitest";
import { getDefaultApiBaseUrl, normalizeApiBaseUrl } from "../src/lib/config";
import {
  addDaysToIsoDate,
  canAccessQrScanner,
  canActOnWhatsApp,
  canClosePosBill,
  canManageDeposit,
  canRescheduleReservation,
  formatDepositMethodLabel,
  formatReservationEventLabel,
  formatRoleLabel,
  getAvailableReservationActions,
  getDepositStateMeta,
  getReservationStateMeta,
  normalizeStaffPhoneInput,
  type ReservationState,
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
      "reservation:reject",
      "reservation:checkin",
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

    // Propriétaire principal -> accès complet même sans liste explicite
    expect(
      getAvailableReservationActions("pending", [], "fr", true).map((a) => a.action),
    ).toEqual(["confirm", "reject", "cancel"]);
    expect(canRescheduleReservation("confirmed", [], true)).toBe(true);

    expect(canRescheduleReservation("confirmed", managerPerms)).toBe(true);
    expect(canRescheduleReservation("seated", managerPerms)).toBe(false);
    expect(canRescheduleReservation("confirmed", ["reservation:read"])).toBe(false);
  });

  it("calcule les dates ISO et expose les métadonnées visuelles de tous les états", () => {
    expect(addDaysToIsoDate("2026-12-31", 1)).toBe("2027-01-01");
    expect(addDaysToIsoDate("2026-03-01", -1)).toBe("2026-02-28");
    const states: ReservationState[] = [
      "pending",
      "confirmed",
      "checked_in",
      "seated",
      "completed",
      "canceled",
      "rejected",
      "expired",
      "no_show",
    ];
    for (const s of states) {
      expect(getReservationStateMeta(s, undefined, "fr").label.length).toBeGreaterThan(0);
      expect(getReservationStateMeta(s, undefined, "en").label.length).toBeGreaterThan(0);
    }
  });

  it("normalise les numéros de téléphone saisis par l'équipe vers E.164", () => {
    expect(normalizeStaffPhoneInput("")).toBeUndefined();
    expect(normalizeStaffPhoneInput("+225")).toBeUndefined();
    expect(normalizeStaffPhoneInput("07 01 02 03 04")).toBe("+2250701020304");
    expect(normalizeStaffPhoneInput("2250501020304")).toBe("+2250501020304");
    expect(normalizeStaffPhoneInput("00225 01 02 03 04 05")).toBe("+2250102030405");
    expect(normalizeStaffPhoneInput("+33 6 12 34 56 78")).toBe("+33612345678");
  });

  it("formate les libellés d'historique de réservation backend en FR et EN", () => {
    expect(
      formatReservationEventLabel("reservation_confirmed", "pending", "confirmed", "staff", "fr"),
    ).toEqual({
      title: "Réservation confirmée (En attente → Confirmée)",
      actorLabel: "Équipe",
    });
    expect(
      formatReservationEventLabel("reservation_seated", "confirmed", "seated", "staff", "en"),
    ).toEqual({
      title: "Guest seated at table (Confirmed → Seated)",
      actorLabel: "Staff",
    });
    expect(
      formatReservationEventLabel(
        "reservation_created_pending",
        null,
        "pending",
        "guest",
        "fr",
      ).title,
    ).toBe("Demande créée (en attente)");
    expect(
      formatReservationEventLabel("pending_expired_inline", "pending", "expired", "system", "en")
        .title,
    ).toContain("Confirmation window expired");
  });

  it("applique les gardes RBAC mobiles alignées sur le backend et formate acomptes/rôles", () => {
    expect(canAccessQrScanner(["reservation:read"])).toBe(false);
    expect(canAccessQrScanner(["reservation:checkin"])).toBe(true);
    expect(canAccessQrScanner([], true)).toBe(true);

    expect(canClosePosBill(["reservation:read"])).toBe(false);
    expect(canClosePosBill(["reservation:complete"])).toBe(true);
    expect(canClosePosBill(["customer:write"])).toBe(true);

    expect(canManageDeposit(["reservation:read"])).toBe(false);
    expect(canManageDeposit(["reservation:confirm"])).toBe(true);
    expect(canManageDeposit(["payment_method:manage"])).toBe(true);

    expect(canActOnWhatsApp(["reservation:read"])).toBe(false);
    expect(canActOnWhatsApp(["reservation:create"])).toBe(true);

    expect(getDepositStateMeta("paid", undefined, "fr").label).toBe("Payé");
    expect(getDepositStateMeta("authorized_hold", undefined, "fr").label).toBe("Empreinte active");
    expect(getDepositStateMeta("waived", undefined, "en").label).toBe("Waived");
    expect(formatDepositMethodLabel("orange", "fr")).toBe("Orange Money");
    expect(formatRoleLabel("owner", "fr")).toBe("Propriétaire");
    expect(formatRoleLabel("host", "en")).toBe("Host");
  });
});
