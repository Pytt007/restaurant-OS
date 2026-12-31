import { describe, expect, it } from "vitest";
import {
  extractCheckInCodeFromQrPayload,
  formatXofMobile,
  MAX_POS_BILL_XOF,
  parseStrictXofAmount,
} from "../src/lib/qr-code-parser";

describe("@ros/mobile — QR & Ticket Check-in Parser + Montants FCFA stricts", () => {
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

  it("rejette les QR codes tiers non-DJI' (Wi-Fi, codes promos, numéros bruts)", () => {
    expect(extractCheckInCodeFromQrPayload("WIFI:S:LaguneGuest;T:WPA;P:12345678;;")).toBeNull();
    expect(extractCheckInCodeFromQrPayload("WIFI2026")).toBeNull();
    expect(extractCheckInCodeFromQrPayload("1234567890")).toBeNull();
    expect(
      extractCheckInCodeFromQrPayload("https://autre-site.ci/promo?code=WELCOME2026"),
    ).toBeNull();
  });

  it("parse strictement les montants FCFA entiers et rejette les décimales ou saisies ambiguës", () => {
    expect(parseStrictXofAmount("0")).toBe(0);
    expect(parseStrictXofAmount("45000")).toBe(45000);
    expect(parseStrictXofAmount(" 45 000 ")).toBe(45000);
    expect(parseStrictXofAmount("45\u00A0000")).toBe(45000);
    expect(parseStrictXofAmount("45.000")).toBe(45000);
    expect(parseStrictXofAmount("45,000")).toBe(45000);
    expect(parseStrictXofAmount("1.250.000")).toBe(1250000);

    // Rejets de sécurité (évite la corruption 45.5 -> 455 FCFA)
    expect(parseStrictXofAmount("")).toBeNull();
    expect(parseStrictXofAmount("45.5")).toBeNull();
    expect(parseStrictXofAmount("45,50")).toBeNull();
    expect(parseStrictXofAmount("1,250.000")).toBeNull();
    expect(parseStrictXofAmount("45000 FCFA")).toBeNull();
    expect(parseStrictXofAmount("-5000")).toBeNull();
    expect(parseStrictXofAmount(String(MAX_POS_BILL_XOF + 1))).toBeNull();
  });

  it("formate les montants FCFA pour mobile en FR et EN", () => {
    expect(formatXofMobile(45000, "fr")).toBe("45 000 FCFA");
    expect(formatXofMobile(1250000, "en")).toBe("1,250,000 FCFA");
  });
});
