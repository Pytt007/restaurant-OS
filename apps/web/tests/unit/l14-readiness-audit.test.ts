import { execFileSync } from "node:child_process";
import path from "node:path";
import { JekoProductionBlockedError } from "@ros/providers";
import { describe, expect, it } from "vitest";
import { assertJekoSimulatorAllowed } from "../../src/lib/payment-provider";

const REPO_ROOT = path.resolve(import.meta.dirname, "../../../..");
const AUDIT_SCRIPT_PATH = path.join(REPO_ROOT, "scripts", "verify-l14-readiness-audit.mjs");

interface AuditCheckResult {
  status: "PASS" | "FAIL" | "SKIPPED";
  [key: string]: unknown;
}

interface L14AuditReport {
  audit: string;
  checks: Record<string, AuditCheckResult>;
  externalGates: Array<{
    id: string;
    status: string;
    blockingCommercialLaunch: boolean;
  }>;
  verdict: {
    technicalLocalReadiness: string;
    commercialLaunchStatus: string;
    commercialLaunchAllowed: boolean;
    failingTechnicalChecks: string[];
    blockedExternalGateCount: number;
  };
}

describe("L14 — Conformité, confinement fail-closed et audit de préparation pré-production", () => {
  it("confinement fail-closed strict de assertJekoSimulatorAllowed (liste blanche local/test uniquement)", () => {
    // Cas explicitement autorisés
    expect(() => assertJekoSimulatorAllowed({ APP_ENV: "local" })).not.toThrow();
    expect(() =>
      assertJekoSimulatorAllowed({ APP_ENV: "local", PAYMENT_PROVIDER_MODE: "" }),
    ).not.toThrow();
    expect(() =>
      assertJekoSimulatorAllowed({ APP_ENV: "test", PAYMENT_PROVIDER_MODE: "jeko_simulator" }),
    ).not.toThrow();

    // Cas impérativement rejetés en fail-closed
    const forbiddenEnvs: Array<Record<string, string | undefined>> = [
      {},
      { APP_ENV: "" },
      { APP_ENV: "staging" },
      { APP_ENV: "production" },
      { APP_ENV: "development" },
      { APP_ENV: "preview" },
      { APP_ENV: "local", PAYMENT_PROVIDER_MODE: "jeko_live" },
      { APP_ENV: "test", PAYMENT_PROVIDER_MODE: "paystack" },
      { APP_ENV: "production", PAYMENT_PROVIDER_MODE: "jeko_simulator" },
    ];

    for (const env of forbiddenEnvs) {
      expect(() => assertJekoSimulatorAllowed(env)).toThrow(JekoProductionBlockedError);
    }
  });

  it("exécute scripts/verify-l14-readiness-audit.mjs (--skip-db) et distingue TECHNICAL_LOCAL_READY vs NO-GO COMMERCIALISATION", () => {
    const stdout = execFileSync(process.execPath, [AUDIT_SCRIPT_PATH, "--skip-db"], {
      cwd: REPO_ROOT,
      encoding: "utf8",
    });

    const report = JSON.parse(stdout) as L14AuditReport;

    expect(report.audit).toBe("restaurant-os-l14-readiness-audit");
    if (report.checks.decisionsRegistry90of90?.status === "PASS") {
      expect(report.checks.decisionsRegistry90of90?.foundCount).toBe(90);
    } else {
      // Sur un clone Git propre (ex. CI), l'archive externe gitignorée V4.2 est absente
      expect(report.checks.decisionsRegistry90of90?.status).toBe("SKIPPED");
    }
    expect(report.checks.designTokensV0415of15?.status).toBe("PASS");
    expect(report.checks.designTokensV0415of15?.verifiedCount).toBe(15);
    expect(report.checks.zeroLiveProviderUrls?.status).toBe("PASS");
    expect(report.checks.zeroLiveProviderUrls?.violationCount).toBe(0);
    expect(report.checks.simulatorFailClosed?.status).toBe("PASS");
    expect(report.checks.commercialFlagsDisabled?.status).toBe("PASS");
    expect(report.checks.l14Deliverables?.status).toBe("PASS");

    // Tous les gates externes doivent rester explicitement bloqués sans preuve externe réelle
    expect(report.externalGates.length).toBeGreaterThanOrEqual(7);
    for (const gate of report.externalGates) {
      expect(gate.status).toBe("BLOCKED_EXTERNAL_PROOF_REQUIRED");
      expect(gate.blockingCommercialLaunch).toBe(true);
    }

    expect(report.verdict.technicalLocalReadiness).toBe("TECHNICAL_LOCAL_READY");
    expect(report.verdict.commercialLaunchStatus).toBe(
      "EXTERNAL_GATES_PENDING (NO-GO COMMERCIALISATION)",
    );
    expect(report.verdict.commercialLaunchAllowed).toBe(false);
    expect(report.verdict.failingTechnicalChecks).toEqual([]);
  });
});
