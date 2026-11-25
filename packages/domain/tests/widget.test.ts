import { describe, expect, it } from "vitest";
import {
  buildWidgetFrameAncestorsDirective,
  isOriginAllowedForWidget,
  isSafeFrameAncestorsDirective,
  isWidgetEnabledForPlan,
  normalizeAndValidateWidgetOrigin,
} from "../src/widget";

describe("@ros/domain — règles Lot 5 widget, CSP & CORS", () => {
  it("interdit le widget sur Starter et l'autorise sur Pro et Premium (DEC-009)", () => {
    expect(isWidgetEnabledForPlan("starter")).toBe(false);
    expect(isWidgetEnabledForPlan("pro")).toBe(true);
    expect(isWidgetEnabledForPlan("premium")).toBe(true);
  });

  it("valide strictement les origines HTTPS et rejette wildcards, chemins et HTTP non local", () => {
    expect(normalizeAndValidateWidgetOrigin("https://LeMaquis.CI/")).toBe("https://lemaquis.ci");
    expect(normalizeAndValidateWidgetOrigin("https://booking.resto.ci:8443")).toBe(
      "https://booking.resto.ci:8443",
    );
    expect(
      normalizeAndValidateWidgetOrigin("http://127.0.0.1:4100", { allowLocalhost: true }),
    ).toBe("http://127.0.0.1:4100");

    expect(() => normalizeAndValidateWidgetOrigin("*")).toThrow();
    expect(() => normalizeAndValidateWidgetOrigin("https://*.resto.ci")).toThrow();
    expect(() => normalizeAndValidateWidgetOrigin("http://resto.ci")).toThrow();
    expect(() => normalizeAndValidateWidgetOrigin("https://resto.ci/reserver")).toThrow();
    expect(() => normalizeAndValidateWidgetOrigin("javascript:alert(1)")).toThrow();
  });

  it("construit CSP frame-ancestors fail-closed pour Starter et liste blanche stricte pour Pro/Premium", () => {
    expect(buildWidgetFrameAncestorsDirective("starter", ["https://resto.ci"])).toBe(
      "frame-ancestors 'none'",
    );
    expect(buildWidgetFrameAncestorsDirective("pro", [])).toBe("frame-ancestors 'self'");
    expect(
      buildWidgetFrameAncestorsDirective("pro", ["https://resto.ci", "https://*.bad.ci"]),
    ).toBe("frame-ancestors 'self' https://resto.ci");
  });

  it("applique CORS strict sans wildcard ni contournement Starter", () => {
    expect(
      isOriginAllowedForWidget({
        requestOrigin: "https://resto.ci",
        planCode: "starter",
        allowedOrigins: ["https://resto.ci"],
        sameOrigin: "https://app.restaurant-os.ci",
      }),
    ).toBe(false);

    expect(
      isOriginAllowedForWidget({
        requestOrigin: "https://resto.ci",
        planCode: "pro",
        allowedOrigins: ["https://resto.ci"],
        sameOrigin: "https://app.restaurant-os.ci",
      }),
    ).toBe(true);

    expect(
      isOriginAllowedForWidget({
        requestOrigin: "https://evil.example",
        planCode: "premium",
        allowedOrigins: ["https://resto.ci"],
        sameOrigin: "https://app.restaurant-os.ci",
      }),
    ).toBe(false);

    expect(
      isOriginAllowedForWidget({
        requestOrigin: "null",
        planCode: "pro",
        allowedOrigins: ["https://resto.ci"],
      }),
    ).toBe(false);
  });

  it("valide strictement la directive CSP frame-ancestors en fail-closed (bloque ; et *)", () => {
    expect(isSafeFrameAncestorsDirective("frame-ancestors 'none'")).toBe(true);
    expect(isSafeFrameAncestorsDirective("frame-ancestors 'self'")).toBe(true);
    expect(isSafeFrameAncestorsDirective("frame-ancestors 'self' https://resto.ci")).toBe(true);
    expect(isSafeFrameAncestorsDirective("frame-ancestors *")).toBe(false);
    expect(isSafeFrameAncestorsDirective("frame-ancestors 'self' *")).toBe(false);
    expect(
      isSafeFrameAncestorsDirective("frame-ancestors 'self' https://resto.ci; script-src *"),
    ).toBe(false);
    expect(isSafeFrameAncestorsDirective("frame-ancestors 'self' http://evil.example")).toBe(false);
  });
});
