import { describe, expect, it } from "vitest";
import { assertValidTenantId } from "../../src/index";

describe("@ros/db — validation stricte du tenantId", () => {
  it("accepte un UUID valide et rejette toute injection ou chaîne arbitraire", () => {
    const valid = "11111111-1111-4111-8111-111111111111";
    expect(assertValidTenantId(valid)).toBe(valid);
    expect(() => assertValidTenantId("'; DROP TABLE users; --")).toThrow();
    expect(() => assertValidTenantId("")).toThrow();
  });
});
