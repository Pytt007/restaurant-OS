import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import {
  ActionButton,
  ActionLink,
  AlertBanner,
  AnimatedCounter,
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
  ROS_TOKENS,
  ROS_TOKENS_V04,
  SegmentedTabs,
  StatCard,
  StatusBadge,
} from "../src/index";

describe("ROS_TOKENS & @ros/ui — Design System Obsidian & Ambre", () => {
  it("conserve strictement la palette DJI'DÈDI (Obsidian & Orange #FF8604) et les statuts métier distincts", () => {
    expect(ROS_TOKENS.brand.primary).toBe("#D96B00");
    expect(ROS_TOKENS.brand.accent).toBe("#FF8604");
    expect(ROS_TOKENS.brand.gold).toBe("#FFA33A");
    expect(ROS_TOKENS.action.primaryBg).toBe("#181818");
    expect(ROS_TOKENS.action.primaryText).toBe("#FFA33A");
    expect(ROS_TOKENS.shell.bg).toBe("#0F0F10");
    expect(ROS_TOKENS.surface.bg).toBe("#F7F7F8");
    expect(ROS_TOKENS.surface.ink).toBe("#111111");
    expect(ROS_TOKENS.surface.textMuted).toBe("#5E5E66");
    expect(ROS_TOKENS.status.success).toBe("#14794B");
    expect(ROS_TOKENS.status.pending).toBe("#965000");
    expect(ROS_TOKENS.status.danger).toBe("#A9354C");
    // Séparation stricte marque vs statuts métier
    expect(ROS_TOKENS.brand.accent).not.toBe(ROS_TOKENS.status.pending);
    expect(ROS_TOKENS.brand.primary).not.toBe(ROS_TOKENS.status.danger);
    expect(ROS_TOKENS_V04).toBe(ROS_TOKENS);
  });

  it("synchronise tokens.ts avec tokens.css, déclare Plus Jakarta Sans local et exporte toutes les primitives", () => {
    const css = readFileSync(path.resolve(import.meta.dirname, "../src/tokens.css"), "utf8");
    const pairs: Array<[string, string]> = [
      ["--ros-brand-primary", ROS_TOKENS.brand.primary],
      ["--ros-brand-accent", ROS_TOKENS.brand.accent],
      ["--ros-brand-gold", ROS_TOKENS.brand.gold],
      ["--ros-action-primary-bg", ROS_TOKENS.action.primaryBg],
      ["--ros-action-primary-text", ROS_TOKENS.action.primaryText],
      ["--ros-shell-bg", ROS_TOKENS.shell.bg],
      ["--ros-bg", ROS_TOKENS.surface.bg],
      ["--ros-surface", ROS_TOKENS.surface.card],
      ["--ros-ink", ROS_TOKENS.surface.ink],
      ["--ros-text-muted", ROS_TOKENS.surface.textMuted],
      ["--ros-border", ROS_TOKENS.surface.border],
      ["--ros-success", ROS_TOKENS.status.success],
      ["--ros-pending", ROS_TOKENS.status.pending],
      ["--ros-danger", ROS_TOKENS.status.danger],
      ["--ros-radius-card", ROS_TOKENS.radius.card],
      ["--ros-radius-control", ROS_TOKENS.radius.control],
      ["--ros-radius-panel", ROS_TOKENS.radius.panel],
    ];
    for (const [varName, value] of pairs) {
      expect(css).toContain(`${varName}: ${value};`);
    }
    expect(css).toContain('font-family: "Plus Jakarta Sans"');
    expect(css).toContain("/fonts/plus-jakarta-sans-400.ttf");
    expect(css).toContain("prefers-reduced-motion");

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
      AnimatedCounter,
    ]) {
      expect(typeof fn).toBe("function");
    }
    for (const animClass of [
      ".ros-anim-route",
      ".ros-anim-header",
      ".ros-anim-card",
      ".ros-anim-table",
      ".ros-anim-modal",
      ".ros-anim-backdrop",
      ".ros-anim-line-draw",
      ".ros-anim-donut-ring",
      ".ros-anim-slide-left",
      ".ros-anim-slide-right",
      ".ros-anim-bar-grow",
    ]) {
      expect(css).toContain(animClass);
    }
    expect(getActionButtonClassName("primary")).toContain("rounded-[var(--ros-radius-control)]");
    expect(getActionButtonClassName("accent")).toContain("bg-[var(--ros-brand-accent)]");
  });
});
