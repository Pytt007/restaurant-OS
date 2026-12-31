import { describe, expect, it } from "vitest";
import { extractCheckInCodeFromQrPayload } from "../../src/components/CameraQrScannerModal";

describe("Pack Ergonomie UX — Décodage des payloads QR Code d'accueil", () => {
  it("extrait les références ROS-, EVT- et PASS- depuis un code brut ou une URL privée complète", () => {
    expect(extractCheckInCodeFromQrPayload("ros-3ht3dat4")).toBe("ROS-3HT3DAT4");
    expect(extractCheckInCodeFromQrPayload("EVT-D2S2HVYS")).toBe("EVT-D2S2HVYS");
    expect(extractCheckInCodeFromQrPayload("PASS-9M4K2P")).toBe("PASS-9M4K2P");
    expect(
      extractCheckInCodeFromQrPayload(
        "https://restaurant-os-web-prod.cyborgaagence.workers.dev/reservations/ROS-3HT3DAT4#token=e1989365beb4",
      ),
    ).toBe("ROS-3HT3DAT4");
    expect(
      extractCheckInCodeFromQrPayload("https://example.com/checkin?ticket=evt-77ab"),
    ).toBe("EVT-77AB");
    expect(extractCheckInCodeFromQrPayload("   ")).toBeNull();
  });
});
