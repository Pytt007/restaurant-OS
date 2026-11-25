import { describe, expect, it } from "vitest";
import {
  commitImportJobBodySchema,
  createExportJobBodySchema,
  createImportJobBodySchema,
  putImportMappingBodySchema,
  uploadImportSourceJsonBodySchema,
} from "../src/l11";

describe("L11 Portability Contracts (04_Contrats §K)", () => {
  it("validates import job creation and source upload payloads", () => {
    expect(
      createImportJobBodySchema.safeParse({
        sourceLabel: "Export Ancien Logiciel",
        entityKind: "customers",
        sourceTimezone: "Africa/Abidjan",
      }).success,
    ).toBe(true);

    expect(
      uploadImportSourceJsonBodySchema.safeParse({
        filename: "clients.csv",
        mimeType: "text/csv",
        encoding: "utf8",
        content: "name,phone\nKouamé,+2250701020304",
      }).success,
    ).toBe(true);
  });

  it("validates mapping and commit payloads requiring explicit owner confirmations", () => {
    expect(
      putImportMappingBodySchema.safeParse({
        entityKind: "reservations_future",
        sourceTimezone: "Africa/Abidjan",
        includeOrdinaryNotes: false,
        mappings: [
          { sourceColumn: "nom", targetField: "customer_name" },
          { sourceColumn: "debut", targetField: "starts_at" },
          { sourceColumn: "couverts", targetField: "party_size" },
        ],
      }).success,
    ).toBe(true);

    // Commit exige previewVersion SHA-256 + confirmations explicites
    const badCommit = commitImportJobBodySchema.safeParse({
      previewVersion: "short",
      selectedRowNumbers: [1],
      confirmNoNotifications: false,
      confirmOwnerResponsibility: true,
    });
    expect(badCommit.success).toBe(false);

    const okCommit = commitImportJobBodySchema.safeParse({
      previewVersion: "a".repeat(64),
      selectedRowNumbers: [1, 2],
      confirmNoNotifications: true,
      confirmOwnerResponsibility: true,
    });
    expect(okCommit.success).toBe(true);

    expect(createExportJobBodySchema.safeParse({ label: "Archive complète" }).success).toBe(true);
  });
});
