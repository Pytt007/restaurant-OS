import { describe, expect, it } from "vitest";
import {
  assertSecureRemoteApiUrl,
  CLOUD_API_PRESETS,
  resolveRestaurantLogoUri,
} from "../src/lib/config";

describe("@ros/mobile — validation HTTPS API distante", () => {
  it("autorise https:// en production/staging et http:// uniquement sur hôtes locaux", () => {
    expect(assertSecureRemoteApiUrl(`${CLOUD_API_PRESETS.staging}/`)).toBe(
      CLOUD_API_PRESETS.staging,
    );
    expect(assertSecureRemoteApiUrl("http://10.0.2.2:3000")).toBe("http://10.0.2.2:3000");
    expect(assertSecureRemoteApiUrl("http://localhost:3000")).toBe("http://localhost:3000");
  });

  it("rejette http:// sur un domaine distant public en FR et EN", () => {
    expect(() => assertSecureRemoteApiUrl("http://api.restaurant-os.example")).toThrow(
      /HTTPS est obligatoire/i,
    );
    expect(() => assertSecureRemoteApiUrl("http://api.restaurant-os.example", "en")).toThrow(
      /HTTPS is required/i,
    );
  });

  it("résout les URLs de logo relatives et absolues", () => {
    expect(resolveRestaurantLogoUri(null, "https://api.dji.example")).toBeNull();
    expect(resolveRestaurantLogoUri("https://cdn.example/logo.png", "https://api.dji.example")).toBe(
      "https://cdn.example/logo.png",
    );
    expect(resolveRestaurantLogoUri("/api/v1/public/x/logo", "https://api.dji.example/")).toBe(
      "https://api.dji.example/api/v1/public/x/logo",
    );
  });
});
