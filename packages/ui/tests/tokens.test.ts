import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ActionButton,
  ActionLink,
  AlertBanner,
  AppShell,
  Card,
  DataTable,
  EmptyState,
  FieldInput,
  FieldSelect,
  getActionButtonClassName,
  NeutralBadge,
  PageHeader,
  ProgressBar,
  ROS_TOKENS_V04,
  SegmentedTabs,
  StatCard,
  StatusBadge,
} from "../src/index";

describe("ROS_TOKENS_V04 & @ros/ui — fidélité Design System Figé V0.4", () => {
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

  it("synchronise tokens.ts avec tokens.css et exporte toutes les primitives P1", () => {
    const css = readFileSync(path.resolve(import.meta.dirname, "../src/tokens.css"), "utf8");
    const pairs: Array<[string, string]> = [
      ["--ros-brand-primary", ROS_TOKENS_V04.brand.primary],
      ["--ros-on-primary", ROS_TOKENS_V04.brand.onPrimary],
      ["--ros-bg", ROS_TOKENS_V04.surface.bg],
      ["--ros-success-border", ROS_TOKENS_V04.status.successBorder],
      ["--ros-pending-border", ROS_TOKENS_V04.status.pendingBorder],
      ["--ros-danger-border", ROS_TOKENS_V04.status.dangerBorder],
      ["--ros-neutral-active-border", ROS_TOKENS_V04.neutralBadge.activeBorder],
      ["--ros-radius-card", ROS_TOKENS_V04.radius.card],
      ["--ros-radius-control", ROS_TOKENS_V04.radius.control],
      ["--ros-radius-panel", ROS_TOKENS_V04.radius.panel],
    ];
    for (const [varName, value] of pairs) {
      expect(css).toContain(`${varName}: ${value};`);
    }

    for (const fn of [
      Card,
      StatusBadge,
      NeutralBadge,
      ActionButton,
      ActionLink,
      FieldInput,
      FieldSelect,
      AlertBanner,
      PageHeader,
      StatCard,
      DataTable,
      AppShell,
      SegmentedTabs,
      EmptyState,
      ProgressBar,
    ]) {
      expect(typeof fn).toBe("function");
    }
    expect(getActionButtonClassName("primary")).toContain("rounded-[var(--ros-radius-control)]");
  });
});
