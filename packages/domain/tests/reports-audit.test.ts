import { describe, expect, it } from "vitest";
import {
  canAccessAdvancedReportsAndExport,
  canAccessPremiumAuditLog,
  canAccessSavedAndSharedReports,
  evaluateSavedReportAccess,
  evaluateShareRecipientEligibility,
  maskEmailForDisplay,
  maskPhoneForDisplay,
  neutralizeCsvCell,
  normalizeCrmEmail,
  normalizeCrmPhoneE164,
  redactAuditDiff,
  serializeSafeCsv,
  shouldRevokeReportShare,
} from "../src";

describe("Lot 12 (L12) — Domaine pur : Rapports Premium, CSV sécurisé, CRM & Audit", () => {
  it("applique la matrice stricte des plans Starter / Pro / Premium", () => {
    expect(canAccessAdvancedReportsAndExport("starter")).toBe(false);
    expect(canAccessSavedAndSharedReports("starter")).toBe(false);
    expect(canAccessPremiumAuditLog("starter")).toBe(false);

    expect(canAccessAdvancedReportsAndExport("pro")).toBe(true);
    expect(canAccessSavedAndSharedReports("pro")).toBe(false);
    expect(canAccessPremiumAuditLog("pro")).toBe(false);

    expect(canAccessAdvancedReportsAndExport("premium")).toBe(true);
    expect(canAccessSavedAndSharedReports("premium")).toBe(true);
    expect(canAccessPremiumAuditLog("premium")).toBe(true);
  });

  it("REPORT-001 (DEC-040) : un rapport Premium est privé par défaut pour tout autre collaborateur", () => {
    const ownerViewingOtherActive = evaluateSavedReportAccess({
      planCode: "premium",
      actorUserId: "owner-1",
      actorMembershipStatus: "active",
      actorIsPrimaryOwner: true,
      actorPermissions: new Set(["report:read", "report:create", "report:edit_own", "report:share", "report:export"]),
      reportCreatorUserId: "manager-1",
      creatorMembershipStatus: "active",
      storedHistoricalReadonly: false,
      hasActiveShareForActor: false,
    });
    expect(ownerViewingOtherActive.canRead).toBe(false);
    expect(ownerViewingOtherActive.canEdit).toBe(false);
    expect(ownerViewingOtherActive.reason).toBe("denied_private");
  });

  it("REPORT-002 & REPORT-003 (DEC-045) : destinataire partagé lit mais ne peut JAMAIS modifier l'original", () => {
    const sharedAccess = evaluateSavedReportAccess({
      planCode: "premium",
      actorUserId: "reception-1",
      actorMembershipStatus: "active",
      actorIsPrimaryOwner: false,
      actorPermissions: new Set(["report:read", "report:edit_own", "report:share", "report:export"]),
      reportCreatorUserId: "manager-1",
      creatorMembershipStatus: "active",
      storedHistoricalReadonly: false,
      hasActiveShareForActor: true,
    });
    expect(sharedAccess.canRead).toBe(true);
    expect(sharedAccess.canEdit).toBe(false);
    expect(sharedAccess.canShare).toBe(false);
    expect(sharedAccess.canExport).toBe(true);
    expect(sharedAccess.reason).toBe("shared_recipient_readonly");
  });

  it("REPORT-004 (DEC-047) : si le créateur quitte ou est suspendu, l'original est readonly et seul le propriétaire peut copier", () => {
    const ownerAccess = evaluateSavedReportAccess({
      planCode: "premium",
      actorUserId: "owner-1",
      actorMembershipStatus: "active",
      actorIsPrimaryOwner: true,
      actorPermissions: new Set(["report:read", "report:create", "report:edit_own", "report:export"]),
      reportCreatorUserId: "manager-departed",
      creatorMembershipStatus: "suspended",
      storedHistoricalReadonly: false,
      hasActiveShareForActor: false,
    });
    expect(ownerAccess.isHistoricalReadonly).toBe(true);
    expect(ownerAccess.canRead).toBe(true);
    expect(ownerAccess.canEdit).toBe(false);
    expect(ownerAccess.canCopy).toBe(true);
    expect(ownerAccess.reason).toBe("owner_historical_readonly");

    const managerAccess = evaluateSavedReportAccess({
      planCode: "premium",
      actorUserId: "manager-other",
      actorMembershipStatus: "active",
      actorIsPrimaryOwner: false,
      actorPermissions: new Set(["report:read", "report:create", "report:edit_own"]),
      reportCreatorUserId: "manager-departed",
      creatorMembershipStatus: "left",
      storedHistoricalReadonly: true,
      hasActiveShareForActor: true,
    });
    expect(managerAccess.canRead).toBe(true);
    expect(managerAccess.canEdit).toBe(false);
    expect(managerAccess.canCopy).toBe(false);
  });

  it("REPORT-005 (DEC-050) : perte du rôle ou de report:read révoque immédiatement l'accès au partage", () => {
    const lostRole = evaluateSavedReportAccess({
      planCode: "premium",
      actorUserId: "staff-1",
      actorMembershipStatus: "active",
      actorIsPrimaryOwner: false,
      actorPermissions: new Set(["dashboard:read"]),
      reportCreatorUserId: "manager-1",
      creatorMembershipStatus: "active",
      storedHistoricalReadonly: false,
      hasActiveShareForActor: true,
    });
    expect(lostRole.canRead).toBe(false);
    expect(lostRole.mustRevokeActorShare).toBe(true);
    expect(lostRole.reason).toBe("denied_share_revoked_or_role_lost");

    expect(
      shouldRevokeReportShare({
        recipientMembershipStatus: "active",
        recipientPermissions: new Set(["dashboard:read"]),
      }),
    ).toBe(true);
    expect(
      shouldRevokeReportShare({
        recipientMembershipStatus: "suspended",
        recipientPermissions: new Set(["report:read"]),
      }),
    ).toBe(true);
    expect(
      shouldRevokeReportShare({
        recipientMembershipStatus: "active",
        recipientPermissions: new Set(["report:read"]),
      }),
    ).toBe(false);

    expect(
      evaluateShareRecipientEligibility({
        recipientUserId: "u2",
        creatorUserId: "u1",
        recipientMembershipStatus: "active",
        recipientPermissions: new Set(["dashboard:read"]),
      }),
    ).toEqual({ eligible: false, reason: "recipient_lacks_report_read" });
  });

  it("neutralise systématiquement les injections de formules tableur sur report:export (CSV UTF-8)", () => {
    expect(neutralizeCsvCell("=HYPERLINK(\"http://evil.test\",\"clic\")")).toBe(
      `"'=HYPERLINK(""http://evil.test"",""clic"")"`,
    );
    expect(neutralizeCsvCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(neutralizeCsvCell("-2+3")).toBe("'-2+3");
    expect(neutralizeCsvCell("@SUM(A1:A2)")).toBe("'@SUM(A1:A2)");
    expect(neutralizeCsvCell("  =1+1")).toBe("'  =1+1");

    const csv = serializeSafeCsv(
      ["Client", "Formule"],
      [["Awa Koné", "=SUM(1,2)"]],
      { includeBom: true, delimiter: ";" },
    );
    expect(csv.startsWith("\uFEFF")).toBe(true);
    expect(csv).toContain("\"'=SUM(1,2)\"");
  });

  it("expurge les secrets dans audit_events.diff_redacted et normalise/masque le CRM", () => {
    const redacted = redactAuditDiff({
      action: "role_updated",
      password: "super-secret-password",
      tokenHash: "abcdef",
      nested: {
        totpSecret: "BASE32SECRET",
        privateLink: "https://app.test/r/secret",
        safeField: "ok",
      },
    });
    expect(redacted.password).toBe("[REDACTED]");
    expect(redacted.tokenHash).toBe("[REDACTED]");
    expect((redacted.nested as Record<string, unknown>).totpSecret).toBe("[REDACTED]");
    expect((redacted.nested as Record<string, unknown>).privateLink).toBe("[REDACTED]");
    expect((redacted.nested as Record<string, unknown>).safeField).toBe("ok");

    expect(normalizeCrmPhoneE164("+225 07 00 00 00 01")).toBe("+2250700000001");
    expect(normalizeCrmPhoneE164("0700")).toBeNull();
    expect(normalizeCrmEmail("  AWA@Exemple.CI ")).toBe("awa@exemple.ci");
    expect(maskPhoneForDisplay("+2250700000001")).toBe("+225 •••• 01");
    expect(maskEmailForDisplay("awa@exemple.ci")).toBe("aw•••@exemple.ci");
  });
});
