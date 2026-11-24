import { describe, expect, it } from "vitest";
import { ROS_TOKENS_V04 } from "../src/tokens";

describe("ROS_TOKENS_V04 — fidélité Design System Figé V0.4", () => {
  it("conserve strictement la palette et les statuts métier distincts V0.4", () => {
    expect(ROS_TOKENS_V04.brand.primary).toBe("#6647F0");
    expect(ROS_TOKENS_V04.brand.primaryHover).toBe("#5639DF");
    expect(ROS_TOKENS_V04.surface.bg).toBe("#F8F9FD");
    expect(ROS_TOKENS_V04.surface.textMuted).toBe("#62697F");
    expect(ROS_TOKENS_V04.status.success).toBe("#14794B");
    expect(ROS_TOKENS_V04.status.pending).toBe("#965000");
    expect(ROS_TOKENS_V04.status.danger).toBe("#A9354C");
    // Séparation stricte marque vs erreur/attente
    expect(ROS_TOKENS_V04.brand.magenta).not.toBe(ROS_TOKENS_V04.status.danger);
    expect(ROS_TOKENS_V04.brand.orange).not.toBe(ROS_TOKENS_V04.status.pending);
  });
});
