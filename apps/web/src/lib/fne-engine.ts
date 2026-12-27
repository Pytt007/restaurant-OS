import "server-only";

import {
  FneDgiApiError,
  FneDgiConfigError,
  type FneDgiClient,
  type FnePaymentMethod,
  type FneTaxRegime,
  isValidFneReference,
  isValidIvorianNcc,
  resolveFneDgiClientFromEnv,
} from "@ros/providers";
import type { PoolClient } from "@ros/db";

export class FneEngineError extends Error {
  constructor(
    public readonly status: number,
    public readonly code:
      | "INVALID_INPUT"
      | "NOT_FOUND"
      | "CONFLICT"
      | "BUSINESS_RULE"
      | "PROVIDER_UNAVAILABLE",
    message: string,
    public readonly details?: Array<{ field: string; reason: string }>,
  ) {
    super(message);
    this.name = "FneEngineError";
  }
}

export interface FneRuntimeStatusDto {
  readonly fneEnabled: boolean;
  readonly mode: "disabled" | "portal_manual" | "dgi_api";
  readonly dgiApiConfigured: boolean;
  readonly taxRegime: FneTaxRegime;
  readonly issuerNccConfigured: boolean;
  readonly issuerEstablishment: string;
}

export interface AdminBillingDocumentDto {
  readonly id: string;
  readonly restaurantId: string;
  readonly restaurantName: string;
  readonly restaurantSlug: string;
  readonly orderId: string;
  readonly orderReference: string;
  readonly planCode: string;
  readonly documentReference: string;
  readonly documentType: "subscription_receipt_pending_fne" | "fne_invoice";
  readonly amountMinor: number;
  readonly currency: "XOF";
  readonly fneReference: string | null;
  readonly status: "pending_fne_verification" | "issued" | "failed";
  readonly issuedAt: string | null;
  readonly createdAt: string;
  readonly legalMetadataSnapshot: Record<string, unknown>;
}

export function resolveFneRuntimeStatus(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
): FneRuntimeStatusDto {
  const fneEnabled = (rawEnv.FNE_ENABLED ?? "").trim().toLowerCase() === "true";
  const rawMode = (rawEnv.FNE_MODE ?? "disabled").trim().toLowerCase();
  const mode: "disabled" | "portal_manual" | "dgi_api" =
    rawMode === "portal_manual" || rawMode === "dgi_api" ? rawMode : "disabled";

  const rawRegime = (rawEnv.FNE_TAX_REGIME ?? "TEE").trim().toUpperCase();
  const taxRegime: FneTaxRegime =
    rawRegime === "RME" || rawRegime === "RSI" || rawRegime === "RNI" ? rawRegime : "TEE";

  const issuerNccConfigured = Boolean(
    rawEnv.FNE_ISSUER_NCC && isValidIvorianNcc(rawEnv.FNE_ISSUER_NCC),
  );
  const dgiApiConfigured = Boolean(
    fneEnabled &&
      mode === "dgi_api" &&
      rawEnv.FNE_API_BASE_URL?.trim().startsWith("https://") &&
      rawEnv.FNE_API_KEY?.trim() &&
      issuerNccConfigured,
  );

  return {
    fneEnabled,
    mode,
    dgiApiConfigured,
    taxRegime,
    issuerNccConfigured,
    issuerEstablishment: rawEnv.FNE_ESTABLISHMENT?.trim() || "CYBORGA AGENCY SARL",
  };
}

interface BillingDocumentListRow {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_slug: string;
  order_id: string;
  order_reference: string;
  plan_code: string;
  document_reference: string;
  document_type: "subscription_receipt_pending_fne" | "fne_invoice";
  amount_minor: number;
  currency: "XOF";
  fne_reference: string | null;
  status: "pending_fne_verification" | "issued" | "failed";
  issued_at: Date | string | null;
  created_at: Date | string;
  legal_metadata_snapshot: Record<string, unknown>;
}

function mapBillingDocRow(row: BillingDocumentListRow): AdminBillingDocumentDto {
  return {
    id: row.id,
    restaurantId: row.restaurant_id,
    restaurantName: row.restaurant_name,
    restaurantSlug: row.restaurant_slug,
    orderId: row.order_id,
    orderReference: row.order_reference,
    planCode: row.plan_code,
    documentReference: row.document_reference,
    documentType: row.document_type,
    amountMinor: Number(row.amount_minor),
    currency: row.currency,
    fneReference: row.fne_reference,
    status: row.status,
    issuedAt: row.issued_at ? new Date(row.issued_at).toISOString() : null,
    createdAt: new Date(row.created_at).toISOString(),
    legalMetadataSnapshot: row.legal_metadata_snapshot ?? {},
  };
}

export async function listAdminBillingDocumentsInTx(
  client: PoolClient,
  options: {
    status?: "pending_fne_verification" | "issued" | "failed" | undefined;
    limit?: number | undefined;
  } = {},
): Promise<{
  documents: AdminBillingDocumentDto[];
  fneRuntime: FneRuntimeStatusDto;
}> {
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const values: unknown[] = [];
  const whereClauses: string[] = [];

  if (options.status) {
    values.push(options.status);
    whereClauses.push(`bd.status = $${values.length}`);
  }
  values.push(limit);

  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(" AND ")}` : "";
  const res = await client.query<BillingDocumentListRow>(
    `SELECT
       bd.id,
       bd.restaurant_id,
       r.name AS restaurant_name,
       r.slug AS restaurant_slug,
       bd.order_id,
       o.order_reference,
       o.plan_code,
       bd.document_reference,
       bd.document_type,
       bd.amount_minor,
       bd.currency,
       bd.fne_reference,
       bd.status,
       bd.issued_at,
       bd.created_at,
       bd.legal_metadata_snapshot
     FROM billing_documents bd
     INNER JOIN restaurants r ON r.id = bd.restaurant_id
     INNER JOIN orders o ON o.restaurant_id = bd.restaurant_id AND o.id = bd.order_id
     ${whereSql}
     ORDER BY bd.created_at DESC
     LIMIT $${values.length}`,
    values,
  );

  return {
    documents: res.rows.map(mapBillingDocRow),
    fneRuntime: resolveFneRuntimeStatus(),
  };
}

export type CertifyFneParams =
  | {
      readonly adminUserId: string;
      readonly documentId: string;
      readonly mode: "portal_manual";
      readonly fneReference: string;
      readonly fneVerificationUrl?: string | null | undefined;
      readonly notes?: string | null | undefined;
      readonly rawEnv?: Readonly<Record<string, string | undefined>> | undefined;
    }
  | {
      readonly adminUserId: string;
      readonly documentId: string;
      readonly mode: "dgi_api";
      readonly clientCompanyName?: string | null | undefined;
      readonly clientEmail?: string | null | undefined;
      readonly clientPhone?: string | null | undefined;
      readonly clientNcc?: string | null | undefined;
      readonly paymentMethod?: FnePaymentMethod | undefined;
      readonly rawEnv?: Readonly<Record<string, string | undefined>> | undefined;
      readonly fneClientOverride?: FneDgiClient | undefined;
    };

interface LockedBillingDocRow {
  id: string;
  restaurant_id: string;
  restaurant_name: string;
  restaurant_slug: string;
  order_id: string;
  order_reference: string;
  plan_code: string;
  period_starts_at: Date | string;
  period_ends_at: Date | string;
  document_reference: string;
  document_type: "subscription_receipt_pending_fne" | "fne_invoice";
  amount_minor: number;
  currency: "XOF";
  fne_reference: string | null;
  status: "pending_fne_verification" | "issued" | "failed";
  issued_at: Date | string | null;
  created_at: Date | string;
  legal_metadata_snapshot: Record<string, unknown>;
  owner_email: string | null;
}

/**
 * Certifie un document de facturation payé en facture normalisée FNE DGI Côte d'Ivoire :
 * - Mode `portal_manual` : rattache une référence officielle générée sur le portail FNE DGI (régime TEE / portail).
 * - Mode `dgi_api` : appelle l'API officielle `POST /external/invoices/sign` et stocke la référence + QR token.
 * Respecte strictement la contrainte SQL `bd_fne_issued_consistency` et l'immuabilité d'une facture déjà émise.
 */
export async function certifyBillingDocumentFneInTx(
  client: PoolClient,
  params: CertifyFneParams,
): Promise<AdminBillingDocumentDto> {
  const rawEnv = params.rawEnv ?? process.env;
  const runtime = resolveFneRuntimeStatus(rawEnv);

  const lockRes = await client.query<LockedBillingDocRow>(
    `SELECT
       bd.id,
       bd.restaurant_id,
       r.name AS restaurant_name,
       r.slug AS restaurant_slug,
       bd.order_id,
       o.order_reference,
       o.plan_code,
       o.period_starts_at,
       o.period_ends_at,
       bd.document_reference,
       bd.document_type,
       bd.amount_minor,
       bd.currency,
       bd.fne_reference,
       bd.status,
       bd.issued_at,
       bd.created_at,
       bd.legal_metadata_snapshot,
       (
         SELECT u.email
         FROM memberships m
         INNER JOIN auth_user u ON u.id = m.user_id
         WHERE m.restaurant_id = bd.restaurant_id
           AND m.is_primary_owner = true
           AND m.status = 'active'
         LIMIT 1
       ) AS owner_email
     FROM billing_documents bd
     INNER JOIN restaurants r ON r.id = bd.restaurant_id
     INNER JOIN orders o ON o.restaurant_id = bd.restaurant_id AND o.id = bd.order_id
     WHERE bd.id = $1
     FOR UPDATE OF bd`,
    [params.documentId],
  );

  const doc = lockRes.rows[0];
  if (!doc) {
    throw new FneEngineError(404, "NOT_FOUND", "Document de facturation introuvable.");
  }

  if (doc.status === "issued" || (doc.document_type === "fne_invoice" && doc.fne_reference)) {
    throw new FneEngineError(
      409,
      "CONFLICT",
      "Ce document est déjà certifié FNE DGI : une facture normalisée émise est strictement immuable.",
      doc.fne_reference ? [{ field: "fneReference", reason: doc.fne_reference }] : undefined,
    );
  }

  const nowIso = new Date().toISOString();
  let fneReference: string;
  let extraSnapshot: Record<string, unknown>;
  let eventType: string;

  if (params.mode === "portal_manual") {
    const trimmedRef = params.fneReference.trim();
    if (!isValidFneReference(trimmedRef)) {
      throw new FneEngineError(
        422,
        "INVALID_INPUT",
        "Référence FNE invalide (6 à 64 caractères alphanumériques sans espace requis).",
      );
    }
    const verificationUrl = params.fneVerificationUrl?.trim() || null;
    if (verificationUrl && !verificationUrl.startsWith("https://")) {
      throw new FneEngineError(
        422,
        "INVALID_INPUT",
        "L'URL de vérification FNE doit utiliser le protocole HTTPS.",
      );
    }

    fneReference = trimmedRef;
    eventType = "fne_invoice_certified_portal_manual";
    extraSnapshot = {
      notAFiscalFneInvoice: false,
      certificationMode: "dgi_portal_manual",
      fneReference: trimmedRef,
      fneVerificationUrl: verificationUrl,
      certifiedByAdminUserId: params.adminUserId,
      certifiedAtUtc: nowIso,
      issuerEstablishment: runtime.issuerEstablishment,
      issuerRccm: "CI-ABJ-03-2022-B13-06118",
      issuerIdu: "CI-2022-0028698 X",
      taxRegime: runtime.taxRegime,
      operatorNotes: params.notes?.trim() || null,
    };
  } else {
    let fneClient: FneDgiClient | null;
    try {
      fneClient = params.fneClientOverride ?? resolveFneDgiClientFromEnv(rawEnv);
    } catch (error) {
      if (error instanceof FneDgiConfigError) {
        throw new FneEngineError(503, "PROVIDER_UNAVAILABLE", error.message);
      }
      throw error;
    }

    if (!fneClient) {
      throw new FneEngineError(
        503,
        "PROVIDER_UNAVAILABLE",
        "La certification automatique par API FNE DGI n'est pas activée (configurer FNE_ENABLED=true, FNE_MODE=dgi_api et les secrets DGI, ou utiliser le mode portal_manual).",
      );
    }

    const clientEmail = params.clientEmail?.trim() || doc.owner_email || "";
    if (!clientEmail) {
      throw new FneEngineError(
        422,
        "INVALID_INPUT",
        "Une adresse e-mail client est requise pour la certification FNE DGI.",
      );
    }

    const planLabel =
      doc.plan_code === "starter"
        ? "Starter"
        : doc.plan_code === "pro"
          ? "Pro"
          : "Premium";
    const periodLabel = `${new Date(doc.period_starts_at).toISOString().slice(0, 10)} au ${new Date(doc.period_ends_at).toISOString().slice(0, 10)}`;

    try {
      const signed = await fneClient.signSubscriptionInvoice({
        orderReference: doc.order_reference,
        documentReference: doc.document_reference,
        amountXof: Number(doc.amount_minor),
        planLabel,
        periodLabel,
        clientCompanyName: params.clientCompanyName?.trim() || doc.restaurant_name,
        clientEmail,
        clientPhone: params.clientPhone ?? null,
        clientNcc: params.clientNcc ?? null,
        paymentMethod: params.paymentMethod ?? "mobile-money",
      });

      fneReference = signed.reference;
      eventType = "fne_invoice_certified_dgi_api";
      extraSnapshot = {
        notAFiscalFneInvoice: false,
        certificationMode: "dgi_api",
        fneReference: signed.reference,
        fneTokenUrl: signed.tokenUrl,
        issuerNcc: signed.ncc,
        stickerBalance: signed.stickerBalance,
        invoiceTemplate: signed.invoiceTemplate,
        appliedTaxCode: signed.appliedTaxCode,
        taxRegime: runtime.taxRegime,
        issuerEstablishment: runtime.issuerEstablishment,
        issuerRccm: "CI-ABJ-03-2022-B13-06118",
        issuerIdu: "CI-2022-0028698 X",
        certifiedByAdminUserId: params.adminUserId,
        certifiedAtUtc: signed.certifiedAtUtc,
      };
    } catch (error) {
      if (error instanceof FneDgiApiError) {
        throw new FneEngineError(
          error.httpStatus >= 400 && error.httpStatus < 500 ? 422 : 502,
          error.httpStatus >= 400 && error.httpStatus < 500 ? "INVALID_INPUT" : "PROVIDER_UNAVAILABLE",
          error.message,
        );
      }
      throw error;
    }
  }

  const mergedSnapshot = {
    ...(doc.legal_metadata_snapshot ?? {}),
    ...extraSnapshot,
  };

  const updRes = await client.query<{ issued_at: Date | string }>(
    `UPDATE billing_documents
     SET document_type = 'fne_invoice',
         status = 'issued',
         fne_reference = $3,
         issued_at = $4::timestamptz,
         legal_metadata_snapshot = $5::jsonb,
         updated_at = now()
     WHERE restaurant_id = $1 AND id = $2
     RETURNING issued_at`,
    [doc.restaurant_id, doc.id, fneReference, nowIso, JSON.stringify(mergedSnapshot)],
  );

  await client.query(
    `INSERT INTO order_events (
       restaurant_id, order_id, actor_user_id, actor_kind, from_state, to_state, event_type, metadata_redacted
     )
     VALUES ($1, $2, $3, 'saas_admin', 'verified_paid', 'verified_paid', $4, $5::jsonb)`,
    [
      doc.restaurant_id,
      doc.order_id,
      params.adminUserId,
      eventType,
      JSON.stringify({
        billingDocumentId: doc.id,
        documentReference: doc.document_reference,
        fneReference,
        mode: params.mode,
      }),
    ],
  );

  return {
    id: doc.id,
    restaurantId: doc.restaurant_id,
    restaurantName: doc.restaurant_name,
    restaurantSlug: doc.restaurant_slug,
    orderId: doc.order_id,
    orderReference: doc.order_reference,
    planCode: doc.plan_code,
    documentReference: doc.document_reference,
    documentType: "fne_invoice",
    amountMinor: Number(doc.amount_minor),
    currency: doc.currency,
    fneReference,
    status: "issued",
    issuedAt: new Date(updRes.rows[0]?.issued_at ?? nowIso).toISOString(),
    createdAt: new Date(doc.created_at).toISOString(),
    legalMetadataSnapshot: mergedSnapshot,
  };
}
