import { describe, expect, it } from "vitest";
import {
  computeInvitationExpiresAt,
  computeOwnershipTransferExpiresAt,
  evaluateExceptionalApproval,
  evaluateSeatQuota,
  isExpiredAtExclusive,
  normalizeInvitationRecipient,
  validateCustomRolePermissions,
} from "../src/index";

describe("@ros/domain — règles pures L02 (sièges, invitations J+7, rôles Premium, transferts 48h)", () => {
  it("calcule les quotas de sièges Starter (1), Pro (5) et Premium (illimité) — DEC-023", () => {
    const starterFull = evaluateSeatQuota("starter", 1, 0);
    expect(starterFull.maxSeats).toBe(1);
    expect(starterFull.canConsumeAdditionalSeat).toBe(false);

    const pro4Of5 = evaluateSeatQuota("pro", 3, 1);
    expect(pro4Of5.usedSeats).toBe(4);
    expect(pro4Of5.remainingSeats).toBe(1);
    expect(pro4Of5.canConsumeAdditionalSeat).toBe(true);

    const pro5Of5 = evaluateSeatQuota("pro", 4, 1);
    expect(pro5Of5.remainingSeats).toBe(0);
    expect(pro5Of5.canConsumeAdditionalSeat).toBe(false);

    const premium = evaluateSeatQuota("premium", 18, 4);
    expect(premium.maxSeats).toBeNull();
    expect(premium.canConsumeAdditionalSeat).toBe(true);
  });

  it("applique les fenêtres strictes J+7 (invitations) et 48h (transferts) avec borne exclusive — DEC-034, DEC-046", () => {
    const base = new Date("2026-11-24T12:00:00.000Z");
    const invExp = computeInvitationExpiresAt(base);
    expect(invExp.toISOString()).toBe("2026-12-01T12:00:00.000Z");
    expect(isExpiredAtExclusive(invExp, new Date("2026-12-01T11:59:59.999Z"))).toBe(false);
    expect(isExpiredAtExclusive(invExp, invExp)).toBe(true);

    const trExp = computeOwnershipTransferExpiresAt(base);
    expect(trExp.toISOString()).toBe("2026-11-26T12:00:00.000Z");
    expect(isExpiredAtExclusive(trExp, trExp)).toBe(true);
  });

  it("normalise les destinataires d'invitation pour bloquer les doublons — DEC-070", () => {
    expect(normalizeInvitationRecipient("  Manager.B@Exemple.TEST ")).toBe("manager.b@exemple.test");
    expect(normalizeInvitationRecipient("+225 07 01 02 03 04")).toBe("+2250701020304");
  });

  it("bloque les rôles personnalisés hors Premium et interdit toute délégation DEC-039", () => {
    expect(validateCustomRolePermissions("pro", ["reservation:read"])).toEqual({
      ok: false,
      reason: "PLAN_NOT_PREMIUM",
      offending: [],
    });

    const sec003 = validateCustomRolePermissions("premium", [
      "reservation:read",
      "billing:change",
      "ownership:transfer",
      "protected_rights:admin",
    ]);
    expect(sec003).toEqual({
      ok: false,
      reason: "PROTECTED_PERMISSION",
      offending: ["billing:change", "ownership:transfer", "protected_rights:admin"],
    });

    const valid = validateCustomRolePermissions("premium", ["reservation:read", "table:read"]);
    expect(valid).toEqual({
      ok: true,
      normalizedPermissions: ["reservation:read", "table:read"],
    });
  });

  it("impose deux administrateurs SaaS distincts pour le transfert exceptionnel — DEC-067", () => {
    expect(
      evaluateExceptionalApproval({
        state: "open",
        firstApproverAdminId: null,
        actingAdminId: "admin-1",
      }),
    ).toEqual({ ok: true, nextState: "first_approved" });

    const sameAdmin = evaluateExceptionalApproval({
      state: "first_approved",
      firstApproverAdminId: "admin-1",
      actingAdminId: "admin-1",
    });
    expect(sameAdmin.ok).toBe(false);

    expect(
      evaluateExceptionalApproval({
        state: "first_approved",
        firstApproverAdminId: "admin-1",
        actingAdminId: "admin-2",
      }),
    ).toEqual({ ok: true, nextState: "completed" });
  });
});
