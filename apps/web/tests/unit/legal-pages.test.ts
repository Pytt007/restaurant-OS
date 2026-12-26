import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getLegalEntityConfig } from "../../src/lib/legal-config";

const LEGAL_FILES = [
  "src/app/mentions-legales/page.tsx",
  "src/app/cgu/page.tsx",
  "src/app/confidentialite/page.tsx",
];

describe("Pages légales publiques pré-commercialisation (DEC-074..077)", () => {
  it("présentent toutes le bandeau provisoire et respectent l'interdiction de tarifs FCFA hypothétiques (DEC-076)", () => {
    const webRoot = path.resolve(import.meta.dirname, "../..");

    for (const rel of LEGAL_FILES) {
      const fullPath = path.join(webRoot, rel);
      expect(existsSync(fullPath)).toBe(true);
      const src = readFileSync(fullPath, "utf8");
      expect(src).toContain("LegalPageLayout");
      // DEC-076 : aucun montant FCFA hypothétique publié
      expect(src).not.toMatch(/15\s*000|39\s*000|79\s*000|\bFCFA\b/i);
      // Zéro URL fournisseur live
      expect(src).not.toMatch(/jeko\.africa|brevo\.com|paystack\.co|\.neon\.tech/i);
    }

    const layoutSrc = readFileSync(
      path.join(webRoot, "src/components/marketing/LegalPageLayout.tsx"),
      "utf8",
    );
    expect(layoutSrc).toContain("Document provisoire (pré-commercialisation)");
    expect(layoutSrc).toContain("/mentions-legales");
    expect(layoutSrc).toContain("/cgu");
    expect(layoutSrc).toContain("/confidentialite");
  });

  it("garde le mode provisoire en fail-closed tant que les 5 champs légaux ne sont pas complets", () => {
    expect(getLegalEntityConfig({}).isPublished).toBe(false);
    expect(
      getLegalEntityConfig({
        LEGAL_PUBLISHED: "true",
        LEGAL_COMPANY_NAME: "Restaurant OS CI SARL",
      }).isPublished,
    ).toBe(false);

    const published = getLegalEntityConfig({
      LEGAL_PUBLISHED: "true",
      LEGAL_COMPANY_NAME: "Restaurant OS CI SARL",
      LEGAL_ADDRESS: "Plateau, Abidjan, Côte d'Ivoire",
      LEGAL_RCCM_NCC: "CI-ABJ-2026-B-00001 / NCC 2600001A",
      LEGAL_DIRECTOR_NAME: "Direction Générale",
      LEGAL_CONTACT_EMAIL: "conformite@restaurant-os.example",
    });
    expect(published.isPublished).toBe(true);
    expect(published.companyName).toBe("Restaurant OS CI SARL");
  });
});
