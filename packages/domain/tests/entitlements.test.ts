import { describe, expect, it } from "vitest";
import { PLAN_ENTITLEMENTS_V42 } from "../src/index";

describe("@ros/domain — fidélité stricte de la matrice Starter / Pro / Premium (V4.2)", () => {
  it("respecte exactement les quotas Starter (100 résa, 1 siège, 1 zone) et Pro (5 sièges)", () => {
    expect(PLAN_ENTITLEMENTS_V42.starter.maxReservationsPerCycle).toBe(100);
    expect(PLAN_ENTITLEMENTS_V42.starter.maxSeats).toBe(1);
    expect(PLAN_ENTITLEMENTS_V42.starter.maxActiveZones).toBe(1);
    expect(PLAN_ENTITLEMENTS_V42.starter.floorPlan2D).toBe(false);
    expect(PLAN_ENTITLEMENTS_V42.starter.publicWidget).toBe(false);

    expect(PLAN_ENTITLEMENTS_V42.pro.maxSeats).toBe(5);
    expect(PLAN_ENTITLEMENTS_V42.pro.floorPlan2D).toBe(true);
    expect(PLAN_ENTITLEMENTS_V42.pro.publicWidget).toBe(true);
    expect(PLAN_ENTITLEMENTS_V42.pro.customRolesPremium).toBe(false);

    expect(PLAN_ENTITLEMENTS_V42.premium.customRolesPremium).toBe(true);
    expect(PLAN_ENTITLEMENTS_V42.premium.savedAndSharedReports).toBe(true);
    expect(PLAN_ENTITLEMENTS_V42.premium.activityDashboardAndAuditLog).toBe(true);
  });

  it("garantit la portabilité propriétaire sur les trois plans (DEC-081)", () => {
    expect(PLAN_ENTITLEMENTS_V42.starter.ownerDataPortability).toBe(true);
    expect(PLAN_ENTITLEMENTS_V42.pro.ownerDataPortability).toBe(true);
    expect(PLAN_ENTITLEMENTS_V42.premium.ownerDataPortability).toBe(true);
  });
});
