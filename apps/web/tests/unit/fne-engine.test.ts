import { describe, expect, it, vi } from "vitest";
import type { PoolClient } from "@ros/db";

vi.mock("server-only", () => ({}));

import { FneDgiClient } from "@ros/providers";
import {
  FneEngineError,
  certifyBillingDocumentFneInTx,
  resolveFneRuntimeStatus,
} from "../../src/lib/fne-engine";

function makeMockClient(initialDoc: Record<string, unknown> | null) {
  const queries: Array<{ sql: string; values: unknown[] }> = [];
  const client = {
    query: vi.fn(async (sql: string, values: unknown[] = []) => {
      queries.push({ sql, values });
      if (sql.includes("FROM billing_documents bd")) {
        return { rows: initialDoc ? [initialDoc] : [], rowCount: initialDoc ? 1 : 0 };
      }
      if (sql.includes("UPDATE billing_documents")) {
        return { rows: [{ issued_at: "2026-12-27T02:30:00.000Z" }], rowCount: 1 };
      }
      if (sql.includes("INSERT INTO order_events")) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [], rowCount: 0 };
    }),
  } as unknown as PoolClient;
  return { client, queries };
}

const SAMPLE_PENDING_DOC = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
  restaurant_id: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  restaurant_name: "Maquis Le Palmier",
  restaurant_slug: "maquis-le-palmier",
  order_id: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
  order_reference: "ORD-2026-0001",
  plan_code: "pro",
  period_starts_at: "2026-12-27T00:00:00.000Z",
  period_ends_at: "2027-01-27T00:00:00.000Z",
  document_reference: "DOC-2026-0001",
  document_type: "subscription_receipt_pending_fne",
  amount_minor: 39000,
  currency: "XOF",
  fne_reference: null,
  status: "pending_fne_verification",
  issued_at: null,
  created_at: "2026-12-27T01:00:00.000Z",
  legal_metadata_snapshot: { notAFiscalFneInvoice: true },
  owner_email: "owner@palmier.example",
};

describe("fne-engine — Certification FNE DGI Côte d'Ivoire (portail manuel & API)", () => {
  it("résout le statut runtime FNE sans jamais exposer de secret", () => {
    const manual = resolveFneRuntimeStatus({
      FNE_ENABLED: "true",
      FNE_MODE: "portal_manual",
      FNE_TAX_REGIME: "TEE",
      FNE_ESTABLISHMENT: "CYBORGA AGENCY SARL",
    });
    expect(manual).toEqual({
      fneEnabled: true,
      mode: "portal_manual",
      dgiApiConfigured: false,
      taxRegime: "TEE",
      issuerNccConfigured: false,
      issuerEstablishment: "CYBORGA AGENCY SARL",
    });

    const apiReady = resolveFneRuntimeStatus({
      FNE_ENABLED: "true",
      FNE_MODE: "dgi_api",
      FNE_API_BASE_URL: "https://fne-api.example.invalid",
      FNE_API_KEY: "secret-key-never-returned",
      FNE_ISSUER_NCC: "2200869X",
      FNE_TAX_REGIME: "TEE",
    });
    expect(apiReady.dgiApiConfigured).toBe(true);
    expect(apiReady.issuerNccConfigured).toBe(true);
    expect(JSON.stringify(apiReady)).not.toContain("secret-key-never-returned");
  });

  it("rattache une référence FNE officielle issue du portail web DGI (mode portal_manual)", async () => {
    const { client, queries } = makeMockClient(SAMPLE_PENDING_DOC);

    const certified = await certifyBillingDocumentFneInTx(client, {
      adminUserId: "admin-user-1",
      documentId: SAMPLE_PENDING_DOC.id,
      mode: "portal_manual",
      fneReference: "2200869X26000000042",
      fneVerificationUrl: "https://verify.example.invalid/fr/verification/xyz",
      notes: "Émise via portail FNE DGI",
      rawEnv: { FNE_ENABLED: "true", FNE_MODE: "portal_manual", FNE_TAX_REGIME: "TEE" },
    });

    expect(certified.documentType).toBe("fne_invoice");
    expect(certified.status).toBe("issued");
    expect(certified.fneReference).toBe("2200869X26000000042");
    expect(certified.issuedAt).toBeTruthy();
    expect(certified.legalMetadataSnapshot.notAFiscalFneInvoice).toBe(false);
    expect(certified.legalMetadataSnapshot.certificationMode).toBe("dgi_portal_manual");
    expect(queries.some((q) => q.sql.includes("INSERT INTO order_events"))).toBe(true);
  });

  it("certifie automatiquement via l'API FNE DGI (mode dgi_api) et refuse l'écrasement d'une facture déjà émise", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      return new Response(
        JSON.stringify({
          ncc: "2200869X",
          reference: "2200869X26000000099",
          token: "https://verify.example.invalid/fr/verification/99",
          balance_sticker: 250,
        }),
        { status: 201 },
      );
    });
    const fakeClient = new FneDgiClient({
      apiBaseUrl: "https://fne-api.example.invalid",
      apiKey: "synthetic-token",
      issuerNcc: "2200869X",
      pointOfSale: "Siège Abidjan",
      establishment: "CYBORGA AGENCY SARL",
      taxRegime: "TEE",
      fetchImpl: fetchMock,
    });

    const { client } = makeMockClient(SAMPLE_PENDING_DOC);
    const certified = await certifyBillingDocumentFneInTx(client, {
      adminUserId: "admin-user-1",
      documentId: SAMPLE_PENDING_DOC.id,
      mode: "dgi_api",
      fneClientOverride: fakeClient,
      rawEnv: { APP_ENV: "staging", FNE_ENABLED: "true", FNE_MODE: "dgi_api", FNE_TAX_REGIME: "TEE" },
    });

    expect(certified.documentType).toBe("fne_invoice");
    expect(certified.fneReference).toBe("2200869X26000000099");
    expect(certified.legalMetadataSnapshot.stickerBalance).toBe(250);

    // Immuabilité : une facture déjà émise -> 409 CONFLICT
    const { client: alreadyIssuedClient } = makeMockClient({
      ...SAMPLE_PENDING_DOC,
      document_type: "fne_invoice",
      status: "issued",
      fne_reference: "2200869X26000000099",
      issued_at: "2026-12-27T02:30:00.000Z",
    });

    await expect(
      certifyBillingDocumentFneInTx(alreadyIssuedClient, {
        adminUserId: "admin-user-1",
        documentId: SAMPLE_PENDING_DOC.id,
        mode: "portal_manual",
        fneReference: "2200869X26000000100",
      }),
    ).rejects.toMatchObject({ status: 409, code: "CONFLICT" });
  });

  it("refuse fail-closed (503) le mode dgi_api tant que l'API FNE n'est pas configurée", async () => {
    const { client } = makeMockClient(SAMPLE_PENDING_DOC);

    await expect(
      certifyBillingDocumentFneInTx(client, {
        adminUserId: "admin-user-1",
        documentId: SAMPLE_PENDING_DOC.id,
        mode: "dgi_api",
        rawEnv: { APP_ENV: "staging", FNE_ENABLED: "true", FNE_MODE: "portal_manual" },
      }),
    ).rejects.toBeInstanceOf(FneEngineError);
  });
});
