import {
  buildAbsoluteRestaurantLogoUrl,
  buildRestaurantLogoPublicUrl,
  buildRestaurantLogoStaffUrl,
  detectLogoMimeFromMagicBytes,
  MAX_RESTAURANT_LOGO_BYTES,
  validateLogoBytes,
  validateLogoDataUrl,
} from "@/lib/restaurant-logo";
import { describe, expect, it } from "vitest";

const VALID_PNG_BYTES = new Uint8Array([
  0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44, 0x52,
]);
const VALID_JPEG_BYTES = new Uint8Array([
  0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46, 0x49, 0x46, 0x00, 0x01,
]);
const VALID_WEBP_BYTES = new Uint8Array([
  0x52, 0x49, 0x46, 0x46, 0x24, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50, 0x56, 0x50, 0x38, 0x20,
]);

describe("restaurant-logo — validation sécurisée par octets magiques et URLs", () => {
  it("détecte PNG, JPEG et WebP et rejette SVG/HTML/fichiers arbitraires", () => {
    expect(detectLogoMimeFromMagicBytes(VALID_PNG_BYTES)).toBe("image/png");
    expect(detectLogoMimeFromMagicBytes(VALID_JPEG_BYTES)).toBe("image/jpeg");
    expect(detectLogoMimeFromMagicBytes(VALID_WEBP_BYTES)).toBe("image/webp");

    const svgBytes = new TextEncoder().encode('<svg xmlns="http://www.w3.org/2000/svg"><script/></svg>');
    expect(detectLogoMimeFromMagicBytes(svgBytes)).toBeNull();
    expect(validateLogoBytes(svgBytes).ok).toBe(false);
  });

  it("refuse les fichiers dépassant 512 Ko", () => {
    const oversized = new Uint8Array(MAX_RESTAURANT_LOGO_BYTES + 16);
    oversized.set(VALID_PNG_BYTES, 0);
    const res = validateLogoBytes(oversized);
    expect(res.ok).toBe(false);
    if (!res.ok) expect(res.code).toBe("PAYLOAD_TOO_LARGE");
  });

  it("valide une data URL PNG légitime et rejette un faux en-tête MIME", () => {
    const b64Png = Buffer.from(VALID_PNG_BYTES).toString("base64");
    const ok = validateLogoDataUrl(`data:image/png;base64,${b64Png}`);
    expect(ok.ok).toBe(true);
    if (ok.ok) {
      expect(ok.data.mimeType).toBe("image/png");
      expect(ok.data.sizeBytes).toBe(VALID_PNG_BYTES.byteLength);
    }

    const fakePng = Buffer.from("<svg><script>alert(1)</script></svg>").toString("base64");
    expect(validateLogoDataUrl(`data:image/png;base64,${fakePng}`).ok).toBe(false);
  });

  it("construit les URLs publique, staff et absolue avec cache-busting", () => {
    const updatedAt = new Date("2026-12-28T12:00:00.000Z");
    expect(buildRestaurantLogoPublicUrl("la-table", updatedAt)).toBe(
      `/api/v1/public/restaurants/la-table/logo?v=${updatedAt.getTime()}`,
    );
    expect(buildRestaurantLogoStaffUrl("rest-123", updatedAt)).toBe(
      `/api/v1/restaurants/rest-123/logo?v=${updatedAt.getTime()}`,
    );
    expect(buildAbsoluteRestaurantLogoUrl("https://djidedi.ci/", "la-table", updatedAt)).toBe(
      `https://djidedi.ci/api/v1/public/restaurants/la-table/logo?v=${updatedAt.getTime()}`,
    );
    expect(buildRestaurantLogoPublicUrl("la-table", null)).toBeNull();
  });
});
