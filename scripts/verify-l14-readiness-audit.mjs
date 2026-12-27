#!/usr/bin/env node
/**
 * Restaurant OS — Audit automatisé de conformité & préparation pré-production (Lot 14 / L14)
 *
 * Vérifie de manière factuelle et non destructive :
 *   1. Intégrité 90/90 décisions DEC-001..090 dans le référentiel V4.2.
 *   2. Intégrité 15/15 tokens figés Design System ClickUp V0.4 (+ prefers-reduced-motion).
 *   3. Catalogue `plan_versions` en DB strictement à `price_approved = false` et `price_amount IS NULL` (DEC-076),
 *      plus flags commerciaux désactivés dans `.env.example` et `apps/web/wrangler.jsonc`.
 *   4. Zéro URL d'API live Jèko / Brevo / WhatsApp / Paystack / FNE / Neon appelée dans
 *      `apps/web/src` ou `packages/providers/src`.
 *   5. Confinement fail-closed du simulateur (`assertJekoSimulatorAllowed` présent, branché et testé).
 *   6. Zéro document `billing_documents` émis en `fne_invoice` sans référence FNE (ni `issued` sans `fne_reference`),
 *      plus contrôle contrainte DB `bd_fne_issued_consistency` et privilèges minimaux `ros_app`.
 *   7. Présence des livrables L14 (`docs/compliance/*`, `docs/ops/*`) et marquage explicite
 *      `BLOCKED_EXTERNAL_PROOF_REQUIRED` pour chaque gate externe.
 *
 * Usage :
 *   node scripts/verify-l14-readiness-audit.mjs
 *   node scripts/verify-l14-readiness-audit.mjs --skip-db
 */
import { execSync } from "node:child_process";
import { existsSync, readFileSync, readdirSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const DEFAULT_ROOT = path.resolve(__dirname, "..");

const EXPECTED_V04_TOKENS = {
  "--ros-brand-primary": "#B45309",
  "--ros-brand-primary-hover": "#92400E",
  "--ros-brand-accent": "#F59E0B",
  "--ros-brand-gold": "#FBBF24",
  "--ros-action-primary-bg": "#181818",
  "--ros-shell-bg": "#0F0F10",
  "--ros-bg": "#F7F7F8",
  "--ros-surface": "#FFFFFF",
  "--ros-ink": "#111111",
  "--ros-text-muted": "#5E5E66",
  "--ros-border": "#E8E8EB",
  "--ros-success": "#14794B",
  "--ros-pending": "#965000",
  "--ros-danger": "#A9354C",
  "--ros-radius-card": "15px",
};

const LIVE_PROVIDER_URL_RULES = [
  { provider: "Jeko", regex: /https?:\/\/[^\s"'`]*jeko\.africa\b/i },
  { provider: "Brevo", regex: /https?:\/\/[^\s"'`]*(?:brevo\.com|sendinblue\.com)\b/i },
  { provider: "WhatsApp", regex: /https?:\/\/[^\s"'`]*(?:graph\.facebook\.com|whatsapp\.com)\b/i },
  { provider: "Paystack", regex: /https?:\/\/[^\s"'`]*paystack\.co\b/i },
  { provider: "FNE_DGI", regex: /https?:\/\/[^\s"'`]*fne\.dgi\.gouv\.ci\b/i },
  { provider: "Neon", regex: /(?:https?|postgres(?:ql)?):\/\/[^\s"'`]*\.neon\.tech\b/i },
];

const EXTERNAL_GATES_INVENTORY = [
  {
    id: "EXT-01",
    domain: "Jèko — Contrat marchand, sandbox/prod, format webhook HMAC, convention amountCents XOF, frais & TVA",
    decisions: ["DEC-060"],
    status: "BLOCKED_EXTERNAL_PROOF_REQUIRED",
    blockingCommercialLaunch: true,
  },
  {
    id: "EXT-02",
    domain: "FNE DGI Côte d'Ivoire — Régime fiscal, inscription DGI, voie d'intégration FNE officielle",
    decisions: ["DEC-077"],
    status: "BLOCKED_EXTERNAL_PROOF_REQUIRED",
    blockingCommercialLaunch: true,
  },
  {
    id: "EXT-03",
    domain: "Protection des données CI (Loi n° 2013-450 ARTCI) — Qualification, registre, transferts hors CI, durées de conservation, droits",
    decisions: ["DEC-074", "DEC-077"],
    status: "BLOCKED_EXTERNAL_PROOF_REQUIRED",
    blockingCommercialLaunch: true,
  },
  {
    id: "EXT-04",
    domain: "Tarifs commerciaux officiels XOF, CGU/CGV/DPA et lancement simultané Starter/Pro/Premium",
    decisions: ["DEC-010", "DEC-075", "DEC-076"],
    status: "BLOCKED_EXTERNAL_PROOF_REQUIRED",
    blockingCommercialLaunch: true,
  },
  {
    id: "EXT-05",
    domain: "Brevo (SPF/DKIM/DMARC, quotas >300/j), WhatsApp opt-in, Neon quotas/PITR, Cloudflare Workers/R2 & budget réel (> 20 000 FCFA non prouvé)",
    decisions: ["DEC-061", "DEC-071"],
    status: "BLOCKED_EXTERNAL_PROOF_REQUIRED",
    blockingCommercialLaunch: true,
  },
  {
    id: "EXT-06",
    domain: "Continuité RPO <= 24h / RTO <= 4h mesurée sur cible Neon (exercice local L13 = 2.75 s ; cible cloud non exécutée) et >= 2 admins SaaS réels habilités (DEC-067)",
    decisions: ["DEC-067", "DEC-078"],
    status: "BLOCKED_EXTERNAL_PROOF_REQUIRED",
    blockingCommercialLaunch: true,
  },
  {
    id: "EXT-07",
    domain: "Portabilité V4.2 (L11 implémenté et testé localement MIG-001..030) — Validation sur cible Cloudflare Workers/R2 128 Mo, coûts cloud réels et validation juridique ARTCI des transferts",
    decisions: ["DEC-081", "DEC-082", "DEC-083", "DEC-084", "DEC-085", "DEC-086", "DEC-087", "DEC-088", "DEC-089", "DEC-090"],
    status: "BLOCKED_EXTERNAL_PROOF_REQUIRED",
    blockingCommercialLaunch: true,
  },
];

function safeGitExec(cmd, cwd) {
  try {
    return execSync(cmd, { cwd, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim();
  } catch {
    return null;
  }
}

function resolveDecRegistryPath(root) {
  const candidates = [];
  if (process.env.ROS_PREDEV_DIR) {
    candidates.push(path.join(process.env.ROS_PREDEV_DIR, "12_Registre_DEC_001_090.csv"));
  }
  candidates.push(path.join(root, "Restaurant_OS_PreDeveloppement_V4_2", "12_Registre_DEC_001_090.csv"));

  const commonDir = safeGitExec("git rev-parse --git-common-dir", root);
  if (commonDir) {
    const resolvedCommon = path.isAbsolute(commonDir) ? commonDir : path.resolve(root, commonDir);
    const mainRepoRoot = path.dirname(resolvedCommon);
    candidates.push(
      path.join(mainRepoRoot, "Restaurant_OS_PreDeveloppement_V4_2", "12_Registre_DEC_001_090.csv"),
    );
  }

  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function checkDecisionsRegistry(root = DEFAULT_ROOT, options = {}) {
  const requireRegistry = Boolean(options.requireDecisionsRegistry);
  const csvPath = resolveDecRegistryPath(root);
  if (!csvPath) {
    if (!requireRegistry) {
      return {
        status: "SKIPPED",
        foundCount: 0,
        expectedCount: 90,
        reason:
          "Archive externe gitignorée Restaurant_OS_PreDeveloppement_V4_2/12_Registre_DEC_001_090.csv absente de ce clone (définir ROS_PREDEV_DIR ou --require-decisions-registry pour exiger ce contrôle).",
      };
    }
    return {
      status: "FAIL",
      foundCount: 0,
      expectedCount: 90,
      error: "Fichier 12_Registre_DEC_001_090.csv introuvable (workspace ni dépôt principal).",
    };
  }

  const raw = readFileSync(csvPath, "utf8");
  const lines = raw
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);

  const header = lines[0] ?? "";
  const seen = new Set();
  const duplicates = [];
  const malformedRows = [];

  for (let i = 1; i < lines.length; i += 1) {
    const line = lines[i];
    const match = /^(DEC-\d{3}),([^,]+),([^,]+),/.exec(line);
    if (!match) {
      malformedRows.push({ lineNumber: i + 1, sample: line.slice(0, 60) });
      continue;
    }
    const id = match[1];
    if (seen.has(id)) {
      duplicates.push(id);
    }
    seen.add(id);
  }

  const missing = [];
  for (let num = 1; num <= 90; num += 1) {
    const expectedId = `DEC-${String(num).padStart(3, "0")}`;
    if (!seen.has(expectedId)) {
      missing.push(expectedId);
    }
  }

  const passed =
    header.startsWith("id,statut,mode_validation,regle") &&
    seen.size === 90 &&
    missing.length === 0 &&
    duplicates.length === 0 &&
    malformedRows.length === 0;

  return {
    status: passed ? "PASS" : "FAIL",
    registryFile: path.basename(csvPath),
    foundCount: seen.size,
    expectedCount: 90,
    missing,
    duplicates,
    malformedRows,
  };
}

export function checkDesignTokensV04(root = DEFAULT_ROOT) {
  const tokensPath = path.join(root, "packages", "ui", "src", "tokens.css");
  if (!existsSync(tokensPath)) {
    return {
      status: "FAIL",
      verifiedCount: 0,
      expectedCount: Object.keys(EXPECTED_V04_TOKENS).length,
      errors: ["packages/ui/src/tokens.css introuvable."],
    };
  }

  const css = readFileSync(tokensPath, "utf8");
  const errors = [];
  let verifiedCount = 0;

  for (const [token, expectedValue] of Object.entries(EXPECTED_V04_TOKENS)) {
    const rx = new RegExp(`${token}\\s*:\\s*([^;]+);`, "i");
    const match = css.match(rx);
    if (!match) {
      errors.push(`Token manquant : ${token}`);
    } else if (match[1].trim().toLowerCase() !== expectedValue.toLowerCase()) {
      errors.push(`Token modifié ${token} : attendu ${expectedValue}, trouvé ${match[1].trim()}`);
    } else {
      verifiedCount += 1;
    }
  }

  const reducedMotionPresent = css.includes("prefers-reduced-motion");
  if (!reducedMotionPresent) {
    errors.push("Règle prefers-reduced-motion absente de tokens.css");
  }

  return {
    status: errors.length === 0 ? "PASS" : "FAIL",
    verifiedCount,
    expectedCount: Object.keys(EXPECTED_V04_TOKENS).length,
    reducedMotionPresent,
    errors,
  };
}

function listSourceFiles(dir, acc = []) {
  if (!existsSync(dir)) return acc;
  for (const entry of readdirSync(dir)) {
    const full = path.join(dir, entry);
    const st = statSync(full);
    if (st.isDirectory()) {
      listSourceFiles(full, acc);
    } else if (st.isFile() && /\.(ts|tsx|js|jsx|mjs|cjs)$/.test(entry)) {
      acc.push(full);
    }
  }
  return acc;
}

export function checkZeroLiveProviderUrls(root = DEFAULT_ROOT) {
  const targetDirs = [
    path.join(root, "apps", "web", "src"),
    path.join(root, "apps", "worker", "src"),
    path.join(root, "packages", "providers", "src"),
  ];

  const scannedFiles = [];
  const violations = [];

  for (const dir of targetDirs) {
    for (const fullPath of listSourceFiles(dir)) {
      const rel = path.relative(root, fullPath).replace(/\\/g, "/");
      scannedFiles.push(rel);
      const content = readFileSync(fullPath, "utf8");
      const lines = content.split(/\r?\n/);

      for (let i = 0; i < lines.length; i += 1) {
        const line = lines[i];
        for (const rule of LIVE_PROVIDER_URL_RULES) {
          if (rule.regex.test(line)) {
            violations.push({
              file: rel,
              line: i + 1,
              provider: rule.provider,
              excerpt: line.trim().slice(0, 120),
            });
          }
        }
      }
    }
  }

  return {
    status: violations.length === 0 ? "PASS" : "FAIL",
    scannedFileCount: scannedFiles.length,
    violationCount: violations.length,
    violations,
  };
}

export function checkSimulatorFailClosed(root = DEFAULT_ROOT) {
  const providerFile = path.join(root, "apps", "web", "src", "lib", "payment-provider.ts");
  const billingEngineFile = path.join(root, "apps", "web", "src", "lib", "billing-engine.ts");
  const routeFiles = [
    "apps/web/src/app/api/v1/restaurants/[restaurantId]/subscription/renewal-order/route.ts",
    "apps/web/src/app/api/v1/restaurants/[restaurantId]/subscription/upgrade-order/route.ts",
    "apps/web/src/app/api/v1/restaurants/[restaurantId]/subscription/regularization-order/route.ts",
  ];
  const testFiles = [
    "apps/web/tests/integration/l08-orders-payments-webhooks-billing.integration.test.ts",
    "apps/web/tests/unit/l14-readiness-audit.test.ts",
    "packages/providers/tests/jeko-simulator.test.ts",
  ];

  const errors = [];

  if (!existsSync(providerFile)) {
    errors.push("apps/web/src/lib/payment-provider.ts introuvable.");
  } else {
    const src = readFileSync(providerFile, "utf8");
    if (!src.includes("export function assertJekoSimulatorAllowed")) {
      errors.push("export function assertJekoSimulatorAllowed absent de payment-provider.ts");
    }
    if (!src.includes('new Set(["local", "test"])')) {
      errors.push("Liste blanche APP_ENV local/test absente de payment-provider.ts");
    }
    if (!src.includes('new Set(["", "jeko_simulator"])')) {
      errors.push("Liste blanche PAYMENT_PROVIDER_MODE absente de payment-provider.ts");
    }
    if (!src.includes("assertRealJekoBlocked()")) {
      errors.push("Appel fail-closed assertRealJekoBlocked() absent de payment-provider.ts");
    }
  }

  if (!existsSync(billingEngineFile) || !readFileSync(billingEngineFile, "utf8").includes("assertJekoSimulatorAllowed")) {
    errors.push("assertJekoSimulatorAllowed absent de apps/web/src/lib/billing-engine.ts");
  }

  for (const rel of routeFiles) {
    const full = path.join(root, rel);
    if (!existsSync(full) || !readFileSync(full, "utf8").includes("assertJekoSimulatorAllowed")) {
      errors.push(`assertJekoSimulatorAllowed absent de ${rel}`);
    }
  }

  const verifiedTests = [];
  for (const rel of testFiles) {
    const full = path.join(root, rel);
    if (!existsSync(full)) {
      errors.push(`Fichier de test fail-closed introuvable : ${rel}`);
      continue;
    }
    const content = readFileSync(full, "utf8");
    if (
      content.includes("assertJekoSimulatorAllowed") ||
      content.includes("PAYMENT_PROVIDER_MODE") ||
      content.includes("assertRealJekoBlocked")
    ) {
      verifiedTests.push(rel);
    } else {
      errors.push(`Couverture fail-closed introuvable dans ${rel}`);
    }
  }

  return {
    status: errors.length === 0 ? "PASS" : "FAIL",
    guardedRoutesChecked: routeFiles.length + 1,
    verifiedTestFiles: verifiedTests,
    errors,
  };
}

export function checkCommercialFlagsDisabledInConfig(root = DEFAULT_ROOT) {
  const errors = [];
  const envExamplePath = path.join(root, ".env.example");
  const wranglerPath = path.join(root, "apps", "web", "wrangler.jsonc");

  if (!existsSync(envExamplePath)) {
    errors.push(".env.example introuvable.");
  } else {
    const envContent = readFileSync(envExamplePath, "utf8");
    for (const flag of ["PRICING_PUBLIC_ENABLED=false", "REAL_PAYMENTS_ENABLED=false", "WHATSAPP_ENABLED=false"]) {
      if (!envContent.includes(flag)) {
        errors.push(`Garde-fou manquant dans .env.example : ${flag}`);
      }
    }
  }

  if (!existsSync(wranglerPath)) {
    errors.push("apps/web/wrangler.jsonc introuvable.");
  } else {
    const wranglerContent = readFileSync(wranglerPath, "utf8");
    for (const pattern of [
      /"APP_ENV"\s*:\s*"local"/,
      /"PRICING_PUBLIC_ENABLED"\s*:\s*"false"/,
      /"REAL_PAYMENTS_ENABLED"\s*:\s*"false"/,
      /"WHATSAPP_ENABLED"\s*:\s*"false"/,
    ]) {
      if (!pattern.test(wranglerContent)) {
        errors.push(`Garde-fou manquant dans apps/web/wrangler.jsonc : ${pattern}`);
      }
    }
  }

  return {
    status: errors.length === 0 ? "PASS" : "FAIL",
    errors,
  };
}

export function checkL14Deliverables(root = DEFAULT_ROOT) {
  const requiredDocs = [
    "docs/compliance/L14_COMPLIANCE_AND_EXTERNAL_GATES.md",
    "docs/ops/L14_OPERATIONS_AND_INCIDENT_RUNBOOK.md",
    "docs/ops/L14_ENVIRONMENT_CONFIG_MATRIX.md",
  ];

  const missing = [];
  const present = [];
  const errors = [];

  for (const rel of requiredDocs) {
    const full = path.join(root, rel);
    if (!existsSync(full)) {
      missing.push(rel);
      continue;
    }
    const content = readFileSync(full, "utf8");
    if (content.trim().length < 500) {
      errors.push(`Livrable L14 trop court ou incomplet : ${rel}`);
    } else {
      present.push(rel);
    }
  }

  const compliancePath = path.join(root, "docs/compliance/L14_COMPLIANCE_AND_EXTERNAL_GATES.md");
  if (existsSync(compliancePath)) {
    const complianceContent = readFileSync(compliancePath, "utf8");
    const requiredMarkers = [
      "BLOCKED_EXTERNAL_PROOF_REQUIRED",
      "DEC-060",
      "DEC-074",
      "DEC-076",
      "DEC-077",
      "DEC-078",
      "2013-450",
      "pending_fne_verification",
      "amountCents",
      "R01",
      "R14",
    ];
    for (const marker of requiredMarkers) {
      if (!complianceContent.includes(marker)) {
        errors.push(`Marqueur obligatoire absent de L14_COMPLIANCE_AND_EXTERNAL_GATES.md : ${marker}`);
      }
    }
  }

  return {
    status: missing.length === 0 && errors.length === 0 ? "PASS" : "FAIL",
    present,
    missing,
    errors,
  };
}

function loadPgModule(root) {
  const req = createRequire(import.meta.url);
  const candidates = [
    path.join(root, "packages", "db", "node_modules", "pg"),
    path.join(root, "node_modules", "pg"),
    "pg",
  ];
  for (const candidate of candidates) {
    try {
      return req(candidate);
    } catch {
      // try next
    }
  }
  throw new Error("Module PostgreSQL 'pg' introuvable. Exécutez pnpm install.");
}

export async function checkDatabaseCompliance(root = DEFAULT_ROOT, connectionString) {
  const dbUrl =
    connectionString ??
    process.env.DATABASE_URL_TEST_MIGRATOR ??
    "postgresql://ros_migrator:local_migrator_dev_only@localhost:5433/restaurant_os_test";

  const pg = loadPgModule(root);
  const client = new pg.Client({ connectionString: dbUrl, connectionTimeoutMillis: 5000 });
  await client.connect();

  try {
    // 1. Catalogue plan_versions (DEC-010 & DEC-076)
    // - v1 historique reste strictement immuable (price_approved = false, price_amount IS NULL, currency = 'XOF')
    // - toute version ultérieure (ex. v2 officielle approuvée par le propriétaire) respecte la cohérence stricte XOF
    //   et couvre simultanément les 3 offres Starter / Pro / Premium (DEC-010).
    const pvRes = await client.query(`
      SELECT plan_code, version, price_approved, price_amount, currency
      FROM plan_versions
      ORDER BY plan_code ASC, version ASC
    `);
    const v1Rows = pvRes.rows.filter((r) => Number(r.version) === 1);
    const v1PlanCodes = new Set(v1Rows.map((r) => r.plan_code));
    const missingPlans = ["starter", "pro", "premium"].filter((code) => !v1PlanCodes.has(code));
    const v1Violations = v1Rows.filter(
      (r) => r.price_approved !== false || r.price_amount !== null || r.currency !== "XOF",
    );
    const invalidPriceRows = pvRes.rows.filter((r) => {
      if (r.currency !== "XOF") return true;
      if (r.price_approved === false) return r.price_amount !== null;
      return r.price_amount === null || !Number.isInteger(Number(r.price_amount)) || Number(r.price_amount) <= 0;
    });
    const approvedRows = pvRes.rows.filter((r) => r.price_approved === true);
    const approvedPlanCodes = new Set(approvedRows.map((r) => r.plan_code));
    const incompleteApprovedSet =
      approvedRows.length > 0 &&
      ["starter", "pro", "premium"].some((code) => !approvedPlanCodes.has(code));
    const approvedViolations = [...v1Violations, ...invalidPriceRows];
    const planVersionsCheck = {
      status:
        missingPlans.length === 0 &&
        approvedViolations.length === 0 &&
        !incompleteApprovedSet
          ? "PASS"
          : "FAIL",
      rowCount: pvRes.rows.length,
      approvedVersionsCount: approvedRows.length,
      missingPlans,
      incompleteApprovedSet,
      approvedViolations,
    };

    // 2. Documents billing_documents (DEC-077 / 08_Paiement §3)
    const bdRes = await client.query(`
      SELECT
        count(*)::int AS total_documents,
        count(*) FILTER (
          WHERE document_type = 'fne_invoice'
            AND (fne_reference IS NULL OR trim(fne_reference) = '')
        )::int AS fne_invoice_without_reference,
        count(*) FILTER (
          WHERE status = 'issued'
            AND (fne_reference IS NULL OR trim(fne_reference) = '' OR issued_at IS NULL)
        )::int AS issued_without_fne_proof
      FROM billing_documents
    `);
    const bdConstraintRes = await client.query(`
      SELECT conname
      FROM pg_constraint
      WHERE conname = 'bd_fne_issued_consistency'
    `);
    const bdRow = bdRes.rows[0] ?? {
      total_documents: 0,
      fne_invoice_without_reference: 0,
      issued_without_fne_proof: 0,
    };
    const billingDocumentsCheck = {
      status:
        bdRow.fne_invoice_without_reference === 0 &&
        bdRow.issued_without_fne_proof === 0 &&
        bdConstraintRes.rows.length === 1
          ? "PASS"
          : "FAIL",
      totalDocuments: bdRow.total_documents,
      fneInvoiceWithoutReference: bdRow.fne_invoice_without_reference,
      issuedWithoutFneProof: bdRow.issued_without_fne_proof,
      dbConstraintPresent: bdConstraintRes.rows.length === 1,
    };

    // 3. Privilèges minimaux ros_app & FORCE RLS dynamique sur 100 % des tables multi-tenant
    const ALLOWED_GLOBAL_NON_RLS_TABLES = new Set([
      "_ros_migrations",
      "auth_user",
      "auth_session",
      "auth_account",
      "auth_verification",
      "auth_two_factor",
      "permission_catalog",
      "plans",
      "plan_versions",
      "saas_admins",
    ]);
    const roleRes = await client.query(`
      SELECT rolname, rolsuper, rolbypassrls
      FROM pg_roles
      WHERE rolname = 'ros_app'
    `);
    const allTablesRes = await client.query(`
      SELECT c.relname AS table_name,
             c.relrowsecurity AS rls_enabled,
             c.relforcerowsecurity AS force_rls
      FROM pg_class c
      JOIN pg_namespace n ON n.oid = c.relnamespace
      WHERE n.nspname = 'public'
        AND c.relkind = 'r'
      ORDER BY c.relname
    `);
    const migPrivRes = await client.query(`
      SELECT count(*)::int AS cnt
      FROM information_schema.role_table_grants
      WHERE table_schema = 'public'
        AND table_name = '_ros_migrations'
        AND grantee = 'ros_app'
    `);
    const rosApp = roleRes.rows[0];
    const tenantTables = allTablesRes.rows.filter(
      (r) => !ALLOWED_GLOBAL_NON_RLS_TABLES.has(r.table_name),
    );
    const missingForceRlsTables = tenantTables
      .filter((r) => !r.rls_enabled || !r.force_rls)
      .map((r) => r.table_name);
    const rosAppMigrationsPrivCount = migPrivRes.rows[0]?.cnt ?? 0;
    const securityBaselineCheck = {
      status:
        Boolean(rosApp) &&
        rosApp.rolsuper === false &&
        rosApp.rolbypassrls === false &&
        tenantTables.length > 0 &&
        missingForceRlsTables.length === 0 &&
        rosAppMigrationsPrivCount === 0
          ? "PASS"
          : "FAIL",
      rosAppPresent: Boolean(rosApp),
      rosAppSuperuser: rosApp?.rolsuper ?? null,
      rosAppBypassRls: rosApp?.rolbypassrls ?? null,
      totalPublicTables: allTablesRes.rows.length,
      forcedRlsTables: tenantTables.length - missingForceRlsTables.length,
      missingForceRlsTables,
      rosAppMigrationsPrivCount,
    };

    return {
      databaseName: new URL(dbUrl).pathname.replace(/^\//, ""),
      planVersionsDec076: planVersionsCheck,
      billingDocumentsFne: billingDocumentsCheck,
      databaseSecurityBaseline: securityBaselineCheck,
    };
  } finally {
    await client.end().catch(() => undefined);
  }
}

export async function runL14ReadinessAudit(options = {}) {
  const root = options.root ?? DEFAULT_ROOT;
  const skipDb = Boolean(options.skipDb);
  const requireDecisionsRegistry = Boolean(options.requireDecisionsRegistry);

  const decisionsRegistry = checkDecisionsRegistry(root, { requireDecisionsRegistry });
  const designTokensV04 = checkDesignTokensV04(root);
  const zeroLiveProviderUrls = checkZeroLiveProviderUrls(root);
  const simulatorFailClosed = checkSimulatorFailClosed(root);
  const commercialFlagsDisabled = checkCommercialFlagsDisabledInConfig(root);
  const l14Deliverables = checkL14Deliverables(root);

  let dbResults = null;
  let dbError = null;
  if (!skipDb) {
    try {
      dbResults = await checkDatabaseCompliance(root, options.connectionString);
    } catch (err) {
      dbError = err instanceof Error ? err.message : String(err);
    }
  }

  const checks = {
    decisionsRegistry90of90: decisionsRegistry,
    designTokensV0415of15: designTokensV04,
    planVersionsDec076: skipDb
      ? { status: "SKIPPED", reason: "--skip-db" }
      : dbResults
        ? dbResults.planVersionsDec076
        : { status: "FAIL", error: dbError },
    commercialFlagsDisabled,
    zeroLiveProviderUrls,
    simulatorFailClosed,
    billingDocumentsFne: skipDb
      ? { status: "SKIPPED", reason: "--skip-db" }
      : dbResults
        ? dbResults.billingDocumentsFne
        : { status: "FAIL", error: dbError },
    databaseSecurityBaseline: skipDb
      ? { status: "SKIPPED", reason: "--skip-db" }
      : dbResults
        ? dbResults.databaseSecurityBaseline
        : { status: "FAIL", error: dbError },
    l14Deliverables,
  };

  const failingChecks = Object.entries(checks)
    .filter(([, result]) => result.status === "FAIL")
    .map(([name]) => name);

  const allTechnicalLocalPassed = failingChecks.length === 0;

  return {
    audit: "restaurant-os-l14-readiness-audit",
    auditedAtUtc: new Date().toISOString(),
    gitCommit: safeGitExec("git rev-parse --short HEAD", root) ?? "unknown",
    gitBranch: safeGitExec("git rev-parse --abbrev-ref HEAD", root) ?? "unknown",
    databaseChecked: skipDb ? null : dbResults?.databaseName ?? "connection_failed",
    checks,
    externalGates: EXTERNAL_GATES_INVENTORY,
    verdict: {
      technicalLocalReadiness: allTechnicalLocalPassed
        ? "TECHNICAL_LOCAL_READY"
        : "TECHNICAL_LOCAL_FAILED",
      commercialLaunchStatus: "EXTERNAL_GATES_PENDING (NO-GO COMMERCIALISATION)",
      commercialLaunchAllowed: false,
      failingTechnicalChecks: failingChecks,
      blockedExternalGateCount: EXTERNAL_GATES_INVENTORY.length,
      integratedScopeVerifiedLocally: "L00-L14",
      externalPreconditionsPending: [
        "EXT-01 (Jèko marchand/sandbox)",
        "EXT-02 (FNE DGI CI)",
        "EXT-03 (ARTCI Loi 2013-450)",
        "EXT-04 (Tarifs DEC-076 & CGU/CGV)",
        "EXT-05 (Brevo/Neon/Cloudflare/R2 & budget)",
        "EXT-06 (RPO/RTO cible Neon & >= 2 admins réels)",
        "EXT-07 (Portabilité Workers/R2 128 Mo & juridique)",
      ],
    },
  };
}

const isCliInvocation =
  process.argv[1] && path.resolve(process.argv[1]) === path.resolve(__filename);

if (isCliInvocation) {
  const skipDb = process.argv.includes("--skip-db");
  const requireDecisionsRegistry = process.argv.includes("--require-decisions-registry");
  const report = await runL14ReadinessAudit({ skipDb, requireDecisionsRegistry });
  console.log(JSON.stringify(report, null, 2));
  if (report.verdict.technicalLocalReadiness !== "TECHNICAL_LOCAL_READY") {
    process.exit(1);
  }
}
