import { describe, expect, it } from "vitest";
import {
  API_ERROR_CODES,
  isDelegableToCustomRole,
  PROTECTED_PERMISSION_CODES,
} from "../src/index";

describe("@ros/contracts — invariants RBAC et codes d'erreur V4.2", () => {
  it("empêche strictement la délégation des droits protégés (DEC-039) et de la portabilité (DEC-081)", () => {
    expect(isDelegableToCustomRole("ownership:transfer")).toBe(false);
    expect(isDelegableToCustomRole("billing:change")).toBe(false);
    expect(isDelegableToCustomRole("payment_method:manage")).toBe(false);
    expect(isDelegableToCustomRole("integration_secret:manage")).toBe(false);
    expect(isDelegableToCustomRole("protected_rights:admin")).toBe(false);
    expect(isDelegableToCustomRole("data:export")).toBe(false);
    expect(isDelegableToCustomRole("data:import:commit")).toBe(false);
  });

  it("sépare data:export (portabilité universelle protégée) de report:export (rapport analytique)", () => {
    expect(PROTECTED_PERMISSION_CODES.has("data:export")).toBe(true);
    expect(PROTECTED_PERMISSION_CODES.has("report:export")).toBe(false);
    expect(isDelegableToCustomRole("report:export")).toBe(true);
  });

  it("inclut les codes d'erreur socle V4.1 et portabilité V4.2", () => {
    expect(API_ERROR_CODES).toContain("CONFLICT");
    expect(API_ERROR_CODES).toContain("LINK_EXPIRED");
    expect(API_ERROR_CODES).toContain("STARTER_QUOTA_EXCEEDED");
    expect(API_ERROR_CODES).toContain("IMPORT_PREVIEW_STALE");
    expect(API_ERROR_CODES).toContain("DATA_PORTABILITY_FORBIDDEN");
  });
});
