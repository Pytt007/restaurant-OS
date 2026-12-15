import { describe, expect, it } from "vitest";
import {
  buildPortabilityExportZip,
  buildZipArchive,
  computeImportRowFingerprint,
  detectFileFormatFromNameAndBytes,
  evaluateMarketingConsentImport,
  extractZipArchive,
  isSensitiveNote,
  mapFutureReservationState,
  mapHistoricalReservationState,
  neutralizeCsvCell,
  normalizeImportFloorElementKind,
  normalizeImportPhone,
  normalizeImportTableShape,
  parseCsvContent,
  parseImportDateTime,
  parseNeutralizedNumber,
  parseStrictBooleanFlag,
  parseXlsxBuffer,
  PORTABILITY_LIMITS_V42,
  PortabilityFormatError,
  sanitizeImportNote,
  serializeCsv,
  validateImportMapping,
} from "../src/portability";

function buildMinimalValidXlsx(sheetXml: string, extraEntries?: Array<{ name: string; data: string }>): Uint8Array {
  const entries = [
    {
      name: "[Content_Types].xml",
      data: `<?xml version="1.0" encoding="UTF-8"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="xml" ContentType="application/xml"/></Types>`,
    },
    {
      name: "xl/worksheets/sheet1.xml",
      data: sheetXml,
    },
    ...(extraEntries ?? []),
  ];
  return buildZipArchive(entries);
}

describe("L11 Portability pure domain (DEC-081..090, MIG-003..028)", () => {
  it("MIG-003: parses UTF-8 CSV with BOM, accents, semicolon/comma, and preserves +225 phones as text", () => {
    const csvText = "\uFEFFnom;telephone;email\r\nKouamé Yao;+2250701020304;kouame@example.ci\r\nAminata Bâ;+225 05 04 03 02 01;\r\n";
    const parsed = parseCsvContent(new TextEncoder().encode(csvText));
    expect(parsed.format).toBe("csv");
    expect(parsed.headers).toEqual(["nom", "telephone", "email"]);
    expect(parsed.totalRows).toBe(2);
    expect(parsed.rows[0]?.values.nom).toBe("Kouamé Yao");
    expect(parsed.rows[0]?.values.telephone).toBe("+2250701020304");

    const p1 = normalizeImportPhone(parsed.rows[0]?.values.telephone);
    const p2 = normalizeImportPhone(parsed.rows[1]?.values.telephone);
    expect(p1).toEqual({ ok: true, phoneE164: "+2250701020304" });
    expect(p2).toEqual({ ok: true, phoneE164: "+2250504030201" });

    // Rejette notation flottante Excel
    const badFloat = normalizeImportPhone("2.2507E+11");
    expect(badFloat.ok).toBe(false);
    expect(badFloat.errorCode).toBe("PHONE_FLOAT_CORRUPTED");

    // Accepte téléphone neutralisé '+225... lors d'un réimport (MIG-021)
    expect(normalizeImportPhone("'+2250701020304")).toEqual({
      ok: true,
      phoneE164: "+2250701020304",
    });
  });

  it("MIG-020 / DEC-089: neutralizes CSV/Excel formula injection prefixes (=, +, -, @, tab, CR)", () => {
    expect(neutralizeCsvCell("=HYPERLINK(\"http://evil.test\",\"click\")")).toBe(
      "'=HYPERLINK(\"http://evil.test\",\"click\")",
    );
    expect(neutralizeCsvCell("+cmd|' /C calc'!A0")).toBe("'+cmd|' /C calc'!A0");
    expect(neutralizeCsvCell("-2+3")).toBe("'-2+3");
    expect(neutralizeCsvCell("@SUM(A1:A10)")).toBe("'@SUM(A1:A10)");
    expect(neutralizeCsvCell("\t=1+1")).toBe("'\t=1+1");
    expect(neutralizeCsvCell("\r=1+1")).toBe("'\r=1+1");
    expect(neutralizeCsvCell("Client normal")).toBe("Client normal");

    const csv = serializeCsv(["name", "note"], [["Client A", '=HYPERLINK("https://x.test","x")']]);
    expect(csv).toContain(`"'=HYPERLINK(""https://x.test"",""x"")"`);
  });

  it("MIG-004: rejects .xlsm, vbaProject.bin macros, nested archives, XXE, and Excel <f> formulas", () => {
    expect(() =>
      detectFileFormatFromNameAndBytes("clients.xlsm", new Uint8Array([0x50, 0x4b, 0x03, 0x04])),
    ).toThrowError(PortabilityFormatError);

    const validSheet = `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>name</t></is></c></row><row r="2"><c r="A2" t="inlineStr"><is><t>Awa</t></is></c></row></sheetData></worksheet>`;
    const okXlsx = buildMinimalValidXlsx(validSheet);
    const parsed = parseXlsxBuffer(okXlsx);
    expect(parsed.format).toBe("xlsx");
    expect(parsed.headers).toEqual(["name"]);
    expect(parsed.rows[0]?.values.name).toBe("Awa");

    // Macro vbaProject.bin cachée dans un .xlsx
    const macroXlsx = buildMinimalValidXlsx(validSheet, [
      { name: "xl/vbaProject.bin", data: "macro-binary" },
    ]);
    expect(() => parseXlsxBuffer(macroXlsx)).toThrowError(/macros/i);

    // Archive imbriquée .zip
    const nestedZip = buildMinimalValidXlsx(validSheet, [
      { name: "xl/nested.zip", data: "PK\x03\x04" },
    ]);
    expect(() => parseXlsxBuffer(nestedZip)).toThrowError(/Contenu interdit/i);

    // Formule Excel <f>
    const formulaSheet = `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>name</t></is></c></row><row r="2"><c r="A2"><f>HYPERLINK("http://evil.test")</f><v>click</v></c></row></sheetData></worksheet>`;
    expect(() => parseXlsxBuffer(buildMinimalValidXlsx(formulaSheet))).toThrowError(/formules/i);

    // XXE DOCTYPE
    const xxeSheet = `<?xml version="1.0"?><!DOCTYPE foo [<!ENTITY xxe "boom">]><worksheet><sheetData/></worksheet>`;
    expect(() => parseXlsxBuffer(buildMinimalValidXlsx(xxeSheet))).toThrowError(/XXE|DOCTYPE/i);
  });

  it("MIG-028 / DEC-089: enforces 10 Mo file size limit, 20 000 rows limit, and anti zip-bomb ratio", () => {
    const oversized = new Uint8Array(PORTABILITY_LIMITS_V42.maxFileSizeBytes + 1);
    oversized[0] = 0x61;
    try {
      detectFileFormatFromNameAndBytes("huge.csv", oversized);
      expect.unreachable("Should throw FILE_TOO_LARGE");
    } catch (err) {
      expect(err).toBeInstanceOf(PortabilityFormatError);
      expect((err as PortabilityFormatError).code).toBe("FILE_TOO_LARGE");
      expect((err as PortabilityFormatError).status).toBe(413);
    }

    // 20 001 lignes CSV -> 413 FILE_TOO_LARGE
    const lines = ["name"];
    for (let i = 0; i < PORTABILITY_LIMITS_V42.maxRows + 1; i += 1) {
      lines.push(`Client ${i}`);
    }
    try {
      parseCsvContent(lines.join("\n"));
      expect.unreachable("Should throw FILE_TOO_LARGE");
    } catch (err) {
      expect(err).toBeInstanceOf(PortabilityFormatError);
      expect((err as PortabilityFormatError).code).toBe("FILE_TOO_LARGE");
      expect((err as PortabilityFormatError).status).toBe(413);
    }

    // Zip-bomb simulé (en-tête central directory déclarant 50 Mo décompressé pour 100 octets compressés)
    const validXlsx = buildMinimalValidXlsx(
      `<?xml version="1.0"?><worksheet><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>a</t></is></c></row></sheetData></worksheet>`,
    );
    const bomb = new Uint8Array(validXlsx);
    const view = new DataView(bomb.buffer);
    // Cherche la 1re entrée du central directory (0x02014b50) et falsifie uncompressedSize à 50 Mo
    for (let i = 0; i < bomb.length - 46; i += 1) {
      if (view.getUint32(i, true) === 0x02014b50) {
        view.setUint32(i + 24, 50 * 1024 * 1024, true);
        break;
      }
    }
    try {
      parseXlsxBuffer(bomb);
      expect.unreachable("Should reject zip bomb");
    } catch (err) {
      expect(err).toBeInstanceOf(PortabilityFormatError);
      expect((err as PortabilityFormatError).code).toBe("FILE_TOO_LARGE");
    }
  });

  it("MIG-005: validates whitelisted mapping and rejects forbidden secret/system fields", () => {
    const bad = validateImportMapping("customers", ["nom", "secret_col"], [
      { sourceColumn: "nom", targetField: "name" },
      { sourceColumn: "secret_col", targetField: "password_hash" },
    ]);
    expect(bad.valid).toBe(false);
    expect(bad.errors[0]?.field).toBe("password_hash");

    const missingRequired = validateImportMapping("customers", ["tel"], [
      { sourceColumn: "tel", targetField: "phone" },
    ]);
    expect(missingRequired.valid).toBe(false);
    expect(missingRequired.errors.some((e) => e.field === "name")).toBe(true);

    const ok = validateImportMapping("customers", ["Nom complet", "Tél"], [
      { sourceColumn: "Nom complet", targetField: "name" },
      { sourceColumn: "Tél", targetField: "phone" },
    ]);
    expect(ok.valid).toBe(true);
  });

  it("MIG-014: detects Excel serial dates, ambiguous slash dates, and timezone mismatch without silent rewrite", () => {
    const serial = parseImportDateTime("46250.75", "Africa/Abidjan", "Africa/Abidjan");
    expect(serial.ok).toBe(false);
    expect(serial.errorCode).toBe("EXCEL_SERIAL_DATE");

    const slash = parseImportDateTime("03/04/2026 20:00", "Africa/Abidjan", "Africa/Abidjan");
    expect(slash.ok).toBe(false);
    expect(slash.errorCode).toBe("AMBIGUOUS_DATE_FORMAT");

    const wrongOffset = parseImportDateTime("2026-12-20T20:00:00+02:00", "Africa/Abidjan", "Africa/Abidjan");
    expect(wrongOffset.ok).toBe(false);
    expect(wrongOffset.errorCode).toBe("TIMEZONE_MISMATCH");

    const wrongZoneNaive = parseImportDateTime("2026-12-20 20:00", "Europe/Paris", "Africa/Abidjan");
    expect(wrongZoneNaive.ok).toBe(false);
    expect(wrongZoneNaive.errorCode).toBe("TIMEZONE_MISMATCH");

    const ok = parseImportDateTime("2026-12-20 20:00", "Africa/Abidjan", "Africa/Abidjan");
    expect(ok.ok).toBe(true);
    expect(ok.utcDate?.toISOString()).toBe("2026-12-20T20:00:00.000Z");
  });

  it("MIG-016 / MIG-017 / DEC-087: never infers marketing opt-in without proof and excludes sensitive notes by default", () => {
    const noProof = evaluateMarketingConsentImport("oui", "");
    expect(noProof.marketingOptInVerified).toBe(false);
    expect(noProof.warning).toBe("CONSENT_PROOF_MISSING");

    const withProof = evaluateMarketingConsentImport("true", "Formulaire papier signé 2026-10-01");
    expect(withProof.marketingOptInVerified).toBe(true);

    expect(isSensitiveNote("Client diabète type 1")).toBe(true);
    expect(isSensitiveNote("Carte bancaire 4532 1234 5678 9012")).toBe(true);
    expect(isSensitiveNote("Préfère la terrasse calme")).toBe(false);

    expect(sanitizeImportNote("Préfère la terrasse", false)).toEqual({
      storedNote: null,
      excludedSensitive: false,
      excludedByDefault: true,
    });
    expect(sanitizeImportNote("Préfère la terrasse", true)).toEqual({
      storedNote: "Préfère la terrasse",
      excludedSensitive: false,
      excludedByDefault: false,
    });
    expect(sanitizeImportNote("CNI 1234567890", true)).toEqual({
      storedNote: null,
      excludedSensitive: true,
      excludedByDefault: false,
    });
  });

  it("DEC-088 / MIG-020 / MIG-021 / RES-01: builds valid ZIP with manifest.json + 9 UTF-8 CSVs (including 2D geometry and zone_floor_elements), neutralized formulas, and 0 secrets", () => {
    const { zipBytes, zipSha256, manifest } = buildPortabilityExportZip({
      exportedAtUtc: "2026-11-25T12:00:00.000Z",
      restaurant: {
        id: "11111111-1111-4111-8111-111111111111",
        organizationId: "22222222-2222-4222-8222-222222222222",
        name: "Maquis Ébène",
        slug: "maquis-ebene",
        timezone: "Africa/Abidjan",
        status: "active",
        currentPlanCode: "starter",
        confirmationMode: "auto",
        pendingTtlMinutes: 30,
        selfCancelCutoffHours: 2,
        createdAt: "2026-11-01T00:00:00.000Z",
      },
      customers: [
        {
          id: "33333333-3333-4333-8333-333333333333",
          name: '=HYPERLINK("http://evil.test","Pwn")',
          phoneE164: "+2250701020304",
          emailNormalized: "client@example.ci",
          notesRedacted: null,
          consentMetadata: { marketingOptInVerified: false },
          sourceImportJobId: null,
          createdAt: "2026-11-02T00:00:00.000Z",
        },
      ],
      reservations: [],
      zones: [
        {
          id: "44444444-4444-4444-8444-444444444444",
          name: "Salle",
          isActive: true,
          sortOrder: 0,
          planWidth: 1200,
          planHeight: 740,
          layoutVersion: 3,
          createdAt: "2026-11-01T00:00:00.000Z",
        },
      ],
      tables: [
        {
          id: "55555555-5555-4555-8555-555555555555",
          zoneId: "44444444-4444-4444-8444-444444444444",
          label: "T1",
          minCapacity: 1,
          maxCapacity: 4,
          isActive: true,
          shape: "round",
          posX: 240,
          posY: 180,
          width: 96,
          height: 96,
          rotation: -45,
          isLocked: true,
          createdAt: "2026-11-01T00:00:00.000Z",
        },
      ],
      zoneFloorElements: [
        {
          id: "66666666-6666-4666-8666-666666666666",
          zoneId: "44444444-4444-4444-8444-444444444444",
          kind: "counter",
          label: "Comptoir principal",
          posX: 780,
          posY: 120,
          width: 210,
          height: 54,
          rotation: -15,
          isLocked: true,
          zIndex: 2,
          createdAt: "2026-11-01T00:00:00.000Z",
        },
      ],
      allocations: [],
      services: [],
      billingDocuments: [],
    });

    expect(zipSha256).toMatch(/^[a-f0-9]{64}$/);
    expect(manifest.files.map((f) => f.filename)).toEqual([
      "restaurant.csv",
      "customers.csv",
      "reservations.csv",
      "zones.csv",
      "tables.csv",
      "zone_floor_elements.csv",
      "allocations.csv",
      "services.csv",
      "billing_documents.csv",
    ]);

    const extracted = extractZipArchive(zipBytes);
    expect(extracted.has("manifest.json")).toBe(true);
    expect(extracted.has("customers.csv")).toBe(true);
    expect(extracted.has("zone_floor_elements.csv")).toBe(true);
    const customersCsv = new TextDecoder().decode(extracted.get("customers.csv")!);
    expect(customersCsv).toContain("'=HYPERLINK");
    expect(customersCsv).toContain("'+2250701020304");

    const zonesCsv = new TextDecoder().decode(extracted.get("zones.csv")!);
    expect(zonesCsv).toContain("plan_width,plan_height,layout_version");
    expect(zonesCsv).toContain("1200,740,3");

    const tablesCsv = new TextDecoder().decode(extracted.get("tables.csv")!);
    expect(tablesCsv).toContain("zone_name,label,min_capacity,max_capacity,is_active,shape,pos_x,pos_y,width,height,rotation,is_locked");
    expect(tablesCsv).toContain("Salle,T1,1,4,true,round,240,180,96,96,'-45,true");

    const floorElsCsv = new TextDecoder().decode(extracted.get("zone_floor_elements.csv")!);
    expect(floorElsCsv).toContain("Comptoir principal");
    expect(floorElsCsv).toContain("'-15");

    // RES-01 : parsing de nombres neutralisés et validation mapping 2D
    expect(parseNeutralizedNumber("'-45")).toBe(-45);
    expect(parseNeutralizedNumber("")).toBeNull();
    expect(normalizeImportTableShape("Rond")).toBe("round");
    expect(normalizeImportFloorElementKind("counter")).toBe("counter");
    expect(parseStrictBooleanFlag("oui", false)).toEqual({ ok: true, value: true });
    expect(parseStrictBooleanFlag("invalide", false)).toEqual({ ok: false });

    const zones2dMapping = validateImportMapping(
      "zones_tables",
      ["zone_name", "label", "min_capacity", "max_capacity", "shape", "pos_x", "pos_y", "rotation", "plan_width"],
      [
        { sourceColumn: "zone_name", targetField: "zone_name" },
        { sourceColumn: "label", targetField: "table_label" },
        { sourceColumn: "min_capacity", targetField: "min_capacity" },
        { sourceColumn: "max_capacity", targetField: "max_capacity" },
        { sourceColumn: "shape", targetField: "shape" },
        { sourceColumn: "pos_x", targetField: "pos_x" },
        { sourceColumn: "pos_y", targetField: "pos_y" },
        { sourceColumn: "rotation", targetField: "rotation" },
        { sourceColumn: "plan_width", targetField: "plan_width" },
      ],
    );
    expect(zones2dMapping.valid).toBe(true);

    const floorElMapping = validateImportMapping(
      "zone_floor_elements",
      ["zone_name", "kind", "label", "pos_x", "pos_y", "width", "height", "rotation"],
      [
        { sourceColumn: "zone_name", targetField: "zone_name" },
        { sourceColumn: "kind", targetField: "kind" },
        { sourceColumn: "label", targetField: "label" },
        { sourceColumn: "pos_x", targetField: "pos_x" },
        { sourceColumn: "pos_y", targetField: "pos_y" },
        { sourceColumn: "width", targetField: "width" },
        { sourceColumn: "height", targetField: "height" },
        { sourceColumn: "rotation", targetField: "rotation" },
      ],
    );
    expect(floorElMapping.valid).toBe(true);

    // Vérification états historiques/futurs & empreinte déterministe
    expect(mapHistoricalReservationState("Terminée")).toBe("completed");
    expect(mapFutureReservationState("pending").state).toBe("to_review");
    const fp1 = computeImportRowFingerprint({
      restaurantId: "11111111-1111-4111-8111-111111111111",
      entityKind: "customers",
      phoneE164: "+2250701020304",
    });
    expect(fp1).toMatch(/^[a-f0-9]{64}$/);
  });
});
