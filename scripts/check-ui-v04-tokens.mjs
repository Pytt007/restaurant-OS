#!/usr/bin/env node
/**
 * Restaurant OS — Vérificateur de non-régression des tokens Design System (Obsidian & Ambre)
 * Garantit que packages/ui/src/tokens.css préserve exactement les tokens officiels,
 * les @font-face locaux Plus Jakarta Sans et le respect de prefers-reduced-motion.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const EXPECTED_TOKENS = {
  "--ros-brand-primary": "#B45309",
  "--ros-brand-primary-hover": "#92400E",
  "--ros-brand-accent": "#F59E0B",
  "--ros-brand-gold": "#FBBF24",
  "--ros-action-primary-bg": "#181818",
  "--ros-action-primary-text": "#FBBF24",
  "--ros-shell-bg": "#0F0F10",
  "--ros-shell-frame": "#161617",
  "--ros-bg": "#F7F7F8",
  "--ros-surface": "#FFFFFF",
  "--ros-ink": "#111111",
  "--ros-text-muted": "#5E5E66",
  "--ros-border": "#E8E8EB",
  "--ros-success": "#14794B",
  "--ros-pending": "#965000",
  "--ros-danger": "#A9354C",
  "--ros-radius-card": "15px",
  "--ros-radius-control": "11px",
};

const tokensPath = path.join(process.cwd(), "packages", "ui", "src", "tokens.css");
const css = readFileSync(tokensPath, "utf8");

const errors = [];
for (const [token, expectedValue] of Object.entries(EXPECTED_TOKENS)) {
  const rx = new RegExp(`${token}\\s*:\\s*([^;]+);`, "i");
  const match = css.match(rx);
  if (!match) {
    errors.push(`Token manquant : ${token}`);
  } else if (match[1].trim().toLowerCase() !== expectedValue.toLowerCase()) {
    errors.push(`Token modifié ${token} : attendu ${expectedValue}, trouvé ${match[1].trim()}`);
  }
}

if (!css.includes("prefers-reduced-motion")) {
  errors.push("Règle prefers-reduced-motion absente de tokens.css");
}

if (!css.includes('font-family: "Plus Jakarta Sans"') || !css.includes("/fonts/plus-jakarta-sans-400.ttf")) {
  errors.push("Police locale Plus Jakarta Sans absente de tokens.css");
}

if (errors.length > 0) {
  console.error("ÉCHEC CONTRÔLE DESIGN SYSTEM :");
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(
  `OK — Design System Obsidian & Ambre préservé (${Object.keys(EXPECTED_TOKENS).length} tokens vérifiés + Plus Jakarta Sans locale).`,
);
