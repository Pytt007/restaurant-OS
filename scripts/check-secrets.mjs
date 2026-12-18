#!/usr/bin/env node
/**
 * Restaurant OS — Scanner anti-secrets léger (Lot 0)
 * Vérifie qu'aucune clé réelle, fichier .env non autorisé ou secret fournisseur n'est présent.
 * Usage :
 *   node scripts/check-secrets.mjs          (scan complet des fichiers suivis ou workspace)
 *   node scripts/check-secrets.mjs --staged (hook pre-commit sur les fichiers indexés)
 */
import { execSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";

const ROOT = process.cwd();
const STAGED_ONLY = process.argv.includes("--staged");

const IGNORED_DIRS = new Set([
  ".git",
  "node_modules",
  ".next",
  ".turbo",
  ".wrangler",
  "dist",
  "coverage",
  ".local-storage",
  "Restaurant_OS_PreDeveloppement_V4_2",
  "Restaurant_OS_ClickUp_UX_Design_System_V0_4",
]);

const FORBIDDEN_FILENAMES = [/^\.env(\..+)?$/i, /\.pem$/i, /\.key$/i, /^id_rsa$/i];
const ALLOWED_ENV_FILES = new Set([".env.example"]);

const SECRET_PATTERNS = [
  { name: "Private Key PEM", regex: /-----BEGIN (RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----/ },
  { name: "Brevo API Key", regex: /\bxkeysib-[a-zA-Z0-9-]{20,}\b/ },
  { name: "AWS Access Key", regex: /\bAKIA[0-9A-Z]{16}\b/ },
  { name: "Cloudflare API Token (probable)", regex: /CLOUDFLARE_API_TOKEN\s*=\s*(?!local|fake|replace|test)[A-Za-z0-9_-]{32,}/ },
  { name: "Neon Real Connection String", regex: /postgres(?:ql)?:\/\/[^:\s]+:[^@\s]+@[^/\s]+\.neon\.tech\b/i },
  { name: "Jeko Live Secret", regex: /\bjeko_live_[A-Za-z0-9_-]{16,}\b/i },
  { name: "Paystack Live Secret", regex: /\bsk_live_[A-Za-z0-9]{16,}\b/ },
  { name: "Stripe/Generic Live Secret", regex: /\b(rk_live|sk_live)_[A-Za-z0-9]{16,}\b/ },
  { name: "GitHub PAT", regex: /\bgh[pousr]_[A-Za-z0-9]{30,}\b/ },
];

function listFilesWalk(dir, acc = []) {
  for (const entry of readdirSync(dir)) {
    if (IGNORED_DIRS.has(entry)) continue;
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      listFilesWalk(full, acc);
    } else if (st.isFile()) {
      acc.push(path.relative(ROOT, full));
    }
  }
  return acc;
}

function isInsideGitWorkTree() {
  try {
    const out = execSync("git rev-parse --is-inside-work-tree", {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "ignore"],
    }).trim();
    return out === "true";
  } catch {
    return false;
  }
}

function getTargetFiles() {
  if (STAGED_ONLY) {
    const out = execSync("git diff --cached --name-only --diff-filter=ACMR", {
      encoding: "utf8",
    }).trim();
    return out ? out.split(/\r?\n/).filter(Boolean) : [];
  }
  if (isInsideGitWorkTree()) {
    const out = execSync("git ls-files -z --cached --others --exclude-standard", {
      encoding: "utf8",
    });
    return out
      .split("\u0000")
      .filter(Boolean)
      .filter((rel) => !rel.split(/[\\/]/).some((seg) => IGNORED_DIRS.has(seg)));
  }
  return listFilesWalk(ROOT);
}

const files = getTargetFiles();
const violations = [];

for (const rel of files) {
  const base = path.basename(rel);
  if (rel === "scripts/check-secrets.mjs" || rel === "scripts\\check-secrets.mjs") continue;

  if (!ALLOWED_ENV_FILES.has(base) && FORBIDDEN_FILENAMES.some((rx) => rx.test(base))) {
    violations.push({ file: rel, reason: `Fichier sensible interdit : ${base}` });
    continue;
  }

  const fullPath = path.join(ROOT, rel);
  if (!existsSync(fullPath)) continue;
  const st = statSync(fullPath);
  if (st.size > 1_000_000) continue; // skip >1MB binary/large files

  let content;
  try {
    content = readFileSync(fullPath, "utf8");
  } catch {
    continue;
  }
  if (content.includes("\u0000")) continue; // binary

  for (const rule of SECRET_PATTERNS) {
    if (rule.regex.test(content)) {
      violations.push({ file: rel, reason: `Motif secret détecté (${rule.name})` });
    }
  }
}

if (violations.length > 0) {
  console.error("ÉCHEC CONTRÔLE SECRETS :");
  for (const v of violations) {
    console.error(`  - ${v.file}: ${v.reason}`);
  }
  process.exit(1);
}

console.log(`OK — Contrôle anti-secrets passé (${files.length} fichier(s) vérifié(s)).`);
