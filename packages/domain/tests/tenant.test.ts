import { describe, expect, it } from "vitest";
import {
  canStartAutomaticTrial,
  DEFAULT_RESTAURANT_TIMEZONE,
  isValidIanaTimezone,
  isValidRestaurantSlug,
  normalizeRestaurantSlug,
} from "../src/index";

describe("@ros/domain — règles pures L01 (slug, fuseau IANA, invariant essai)", () => {
  it("normalise et valide les slugs de restaurant sans accents ni caractères spéciaux", () => {
    expect(normalizeRestaurantSlug("  Le Maquis Étoile — Cocody ! ")).toBe(
      "le-maquis-etoile-cocody",
    );
    expect(isValidRestaurantSlug("le-maquis-etoile")).toBe(true);
    expect(isValidRestaurantSlug("ab")).toBe(false);
    expect(isValidRestaurantSlug("Bad_Slug")).toBe(false);
  });

  it("valide les fuseaux horaires IANA dont Africa/Abidjan par défaut (DEC-064)", () => {
    expect(DEFAULT_RESTAURANT_TIMEZONE).toBe("Africa/Abidjan");
    expect(isValidIanaTimezone("Africa/Abidjan")).toBe(true);
    expect(isValidIanaTimezone("Europe/Paris")).toBe(true);
    expect(isValidIanaTimezone("Invalid/Zone_XYZ")).toBe(false);
  });

  it("garantit qu'un essai Pro ne démarre pas sur un restaurant draft ni une deuxième fois pour la même organisation (DEC-013, DEC-016)", () => {
    expect(
      canStartAutomaticTrial({ organizationTrialClaimedAt: null, restaurantStatus: "draft" }),
    ).toBe(false);
    expect(
      canStartAutomaticTrial({ organizationTrialClaimedAt: null, restaurantStatus: "active" }),
    ).toBe(true);
    expect(
      canStartAutomaticTrial({
        organizationTrialClaimedAt: new Date("2026-11-24T10:00:00Z"),
        restaurantStatus: "active",
      }),
    ).toBe(false);
  });
});
