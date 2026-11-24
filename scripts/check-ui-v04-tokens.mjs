#!/usr/bin/env node
/**
 * Restaurant OS — Vérificateur de non-régression des tokens Design System V0.4
 * Garantit que packages/ui/src/tokens.css préserve exactement les valeurs figées de
 * Restaurant_OS_ClickUp_UX_Design_System_V0_4/assets/design-freeze-v04.css.
 */
import { readFileSync } from "node:fs";
import path from "node:path";

const EXPECTED_TOKENS = {
  "--ros-brand-primary": "#6647F0",
  "--ros-brand-primary-hover": "#5639DF",
  "--ros-brand-blue": "#0091FF",
  "--ros-brand-magenta": "#FF02F0",
  "--ros-brand-orange": "#FC6D2D",
  "--ros-bg": "#F8F9FD",
  "--ros-surface": "#FFFFFF",
  "--ros-ink": "#20213C",
  "--ros-text-muted": "#62697F",
  "--ros-border": "#EAEBF4",
  "--ros-success": "#14794B",
  "--ros-pending": "#965000",
  "--ros-danger": "#A9354C",
  "--ros-radius-card": "17px",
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

if (errors.length > 0) {
  console.error("ÉCHEC CONTRÔLE DESIGN SYSTEM V0.4 :");
  for (const e of errors) console.error(`  - ${e}`);
  process.exit(1);
}

console.log(
  `OK — Design System V0.4 préservé (${Object.keys(EXPECTED_TOKENS).length} tokens figés vérifiés).`,
);
