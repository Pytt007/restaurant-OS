import { describe, expect, it } from "vitest";
import { assertSecureRemoteApiUrl } from "../src/lib/config";

describe("@ros/mobile — validation HTTPS API distante", () => {
  it("autorise https:// en production/staging et http:// uniquement sur hôtes locaux", () => {
    expect(
      assertSecureRemoteApiUrl("https://restaurant-os-web-staging.cyborgaagence.workers.dev/"),
    ).toBe("https://restaurant-os-web-staging.cyborgaagence.workers.dev");
    expect(assertSecureRemoteApiUrl("http://10.0.2.2:3000")).toBe("http://10.0.2.2:3000");
    expect(assertSecureRemoteApiUrl("http://localhost:3000")).toBe("http://localhost:3000");
  });

  it("rejette http:// sur un domaine distant public", () => {
    expect(() => assertSecureRemoteApiUrl("http://api.restaurant-os.example")).toThrow(
      /HTTPS est obligatoire/i,
    );
  });
});
