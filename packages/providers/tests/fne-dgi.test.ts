import { describe, expect, it, vi } from "vitest";
import {
  FneDgiApiError,
  FneDgiClient,
  FneDgiConfigError,
  isValidFneReference,
  isValidIvorianNcc,
  normalizeIvorianPhoneForFne,
  resolveFneDgiClientFromEnv,
  resolveFneTaxCode,
} from "../src/fne-dgi";

describe("FNE DGI Côte d'Ivoire — adaptateur officiel fail-closed", () => {
  it("valide les formats NCC DGI (7 chiffres + 1 lettre) et téléphones ivoiriens 10 chiffres", () => {
    expect(isValidIvorianNcc("2200869X")).toBe(true);
    expect(isValidIvorianNcc("2200869x")).toBe(true);
    expect(isValidIvorianNcc("CI-2022-0028698 X")).toBe(false);
    expect(isValidIvorianNcc("123456A")).toBe(false);

    expect(normalizeIvorianPhoneForFne("+225 07 08 09 10 11")).toBe("0708091011");
    expect(normalizeIvorianPhoneForFne("00225 05-12-34-56-78")).toBe("0512345678");
    expect(normalizeIvorianPhoneForFne("0102030405")).toBe("0102030405");
    expect(normalizeIvorianPhoneForFne("9900112233")).toBeNull();
    expect(normalizeIvorianPhoneForFne("070809")).toBeNull();

    expect(isValidFneReference("9606123E25000000019")).toBe(true);
    expect(isValidFneReference("FNE-2026-000042")).toBe(true);
    expect(isValidFneReference("bad")).toBe(false);
    expect(isValidFneReference("FNE 2026 001")).toBe(false);

    expect(resolveFneTaxCode("TEE")).toBe("TVAD");
    expect(resolveFneTaxCode("RME")).toBe("TVAD");
    expect(resolveFneTaxCode("RSI")).toBe("TVA");
    expect(resolveFneTaxCode("RNI")).toBe("TVA");
  });

  it("refuse fail-closed en local/test ou si les secrets DGI manquent", () => {
    expect(resolveFneDgiClientFromEnv({ APP_ENV: "staging" })).toBeNull();
    expect(
      resolveFneDgiClientFromEnv({ APP_ENV: "staging", FNE_ENABLED: "true", FNE_MODE: "portal_manual" }),
    ).toBeNull();

    expect(() =>
      resolveFneDgiClientFromEnv({
        APP_ENV: "local",
        FNE_ENABLED: "true",
        FNE_MODE: "dgi_api",
        FNE_API_BASE_URL: "https://fne-sandbox.example.invalid",
        FNE_API_KEY: "test-token-value",
        FNE_ISSUER_NCC: "2200869X",
      }),
    ).toThrow(FneDgiConfigError);

    expect(() =>
      resolveFneDgiClientFromEnv({
        APP_ENV: "production",
        FNE_ENABLED: "true",
        FNE_MODE: "dgi_api",
        FNE_API_BASE_URL: "http://insecure.example.invalid",
        FNE_API_KEY: "test-token-value",
        FNE_ISSUER_NCC: "2200869X",
      }),
    ).toThrow(FneDgiConfigError);
  });

  it("certifie une facture B2C/TEE sur POST /external/invoices/sign et retourne la référence DGI", async () => {
    const fetchMock = vi.fn<typeof fetch>(async (url, init) => {
      expect(String(url)).toBe("https://fne-api.example.invalid/ws/external/invoices/sign");
      expect(init?.method).toBe("POST");
      const headers = init?.headers as Record<string, string>;
      expect(headers.Authorization).toBe("Bearer synthetic-fne-token");

      const body = JSON.parse(String(init?.body)) as {
        invoiceType: string;
        template: string;
        paymentMethod: string;
        items: Array<{ amount: number; taxes: string[] }>;
      };
      expect(body.invoiceType).toBe("sale");
      expect(body.template).toBe("B2C");
      expect(body.paymentMethod).toBe("mobile-money");
      expect(body.items[0]?.amount).toBe(39000);
      expect(body.items[0]?.taxes).toEqual(["TVAD"]);

      return new Response(
        JSON.stringify({
          ncc: "2200869X",
          reference: "2200869X26000000001",
          token: "https://verify.example.invalid/fr/verification/abc123",
          balance_sticker: 499,
        }),
        { status: 201, headers: { "Content-Type": "application/json" } },
      );
    });

    const client = new FneDgiClient({
      apiBaseUrl: "https://fne-api.example.invalid/ws/",
      apiKey: "synthetic-fne-token",
      issuerNcc: "2200869X",
      pointOfSale: "Siège Abidjan",
      establishment: "CYBORGA AGENCY SARL",
      taxRegime: "TEE",
      fetchImpl: fetchMock,
    });

    const result = await client.signSubscriptionInvoice({
      orderReference: "ORD-2026-0001",
      documentReference: "DOC-2026-0001",
      amountXof: 39000,
      planLabel: "Pro",
      periodLabel: "2026-12-27 au 2027-01-27",
      clientCompanyName: "Maquis Le Palmier",
      clientEmail: "contact@palmier.example",
      clientPhone: "+225 07 08 09 10 11",
    });

    expect(result.reference).toBe("2200869X26000000001");
    expect(result.ncc).toBe("2200869X");
    expect(result.tokenUrl).toBe("https://verify.example.invalid/fr/verification/abc123");
    expect(result.stickerBalance).toBe(499);
    expect(result.invoiceTemplate).toBe("B2C");
    expect(result.appliedTaxCode).toBe("TVAD");
  });

  it("rejette fail-closed si la réponse DGI ne contient pas de référence normalisée valide", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(JSON.stringify({ status: "ok" }), { status: 200 });
    });

    const client = new FneDgiClient({
      apiBaseUrl: "https://fne-api.example.invalid/ws",
      apiKey: "synthetic-fne-token",
      issuerNcc: "2200869X",
      pointOfSale: "Siège Abidjan",
      establishment: "CYBORGA AGENCY SARL",
      taxRegime: "TEE",
      fetchImpl: fetchMock,
    });

    await expect(
      client.signSubscriptionInvoice({
        orderReference: "ORD-2026-0002",
        documentReference: "DOC-2026-0002",
        amountXof: 15000,
        planLabel: "Starter",
        periodLabel: "2026-12-27 au 2027-01-27",
        clientCompanyName: "Bistro Cocody",
        clientEmail: "bistro@example.test",
      }),
    ).rejects.toThrow(FneDgiApiError);
  });
});
