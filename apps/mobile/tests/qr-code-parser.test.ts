import { describe, expect, it } from "vitest";
import {
  extractCheckInCodeFromQrPayload,
  formatXofMobile,
} from "../src/lib/qr-code-parser";

describe("@ros/mobile — QR & Ticket Check-in Parser (Vagues 4 à 6)", () => {
  it("extrait ROS-…, EVT-… et PASS-… depuis un code brut comme depuis une URL complète", () => {
    expect(extractCheckInCodeFromQrPayload("ros-ab12cd34")).toBe("ROS-AB12CD34");
    expect(extractCheckInCodeFromQrPayload("  EVT-99K4M2  ")).toBe("EVT-99K4M2");
    expect(extractCheckInCodeFromQrPayload("PASS-7P2Q8W")).toBe("PASS-7P2Q8W");

    expect(
      extractCheckInCodeFromQrPayload(
        "https://restaurant-os-web-prod.cyborgaagence.workers.dev/reservations/ROS-8K4P9W2Q?token=secret",
      ),
    ).toBe("ROS-8K4P9W2Q");

    expect(
      extractCheckInCodeFromQrPayload(
        "https://exemple.ci/checkin?ticket=evt-778899",
      ),
    ).toBe("EVT-778899");

    expect(extractCheckInCodeFromQrPayload("   ")).toBeNull();
  });

  it("formate les montants FCFA pour mobile en FR et EN", () => {
    expect(formatXofMobile(45000, "fr")).toBe("45 000 FCFA");
    expect(formatXofMobile(1250000, "en")).toBe("1,250,000 FCFA");
  });
});
