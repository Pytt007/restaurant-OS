import { describe, expect, it } from "vitest";
import {
  auditQuerySchema,
  createCrmCustomerBodySchema,
  createSavedReportBodySchema,
  shareReportBodySchema,
  updateSavedReportBodySchema,
} from "../src";

describe("Contrats Zod Lot 12 (L12) — CRM, Rapports Premium, Audit & Admin", () => {
  it("valide une fiche client CRM avec téléphone ou e-mail et refuse l'absence totale de contact", () => {
    expect(
      createCrmCustomerBodySchema.safeParse({
        name: "Awa Koné",
        phoneE164: "+2250700000001",
      }).success,
    ).toBe(true);

    expect(
      createCrmCustomerBodySchema.safeParse({
        name: "Nom Seul Sans Contact",
      }).success,
    ).toBe(false);
  });

  it("valide les contrats de rapports sauvegardés, modifications et partages", () => {
    const created = createSavedReportBodySchema.safeParse({
      title: "Activité du week-end",
      config: { periodDays: 7, stateFilter: "all", groupBy: "day" },
    });
    expect(created.success).toBe(true);

    expect(
      updateSavedReportBodySchema.safeParse({
        title: "Activité soir",
        expectedVersion: 1,
      }).success,
    ).toBe(true);

    expect(
      updateSavedReportBodySchema.safeParse({
        expectedVersion: 1,
      }).success,
    ).toBe(false);

    expect(
      shareReportBodySchema.safeParse({
        recipientMembershipId: "00000000-0000-4000-8000-000000000099",
      }).success,
    ).toBe(true);
  });

  it("borne strictement la pagination du journal d'audit Premium", () => {
    const valid = auditQuerySchema.safeParse({ family: "permissions", limit: 50 });
    expect(valid.success).toBe(true);
    expect(auditQuerySchema.safeParse({ limit: 500 }).success).toBe(false);
  });
});
