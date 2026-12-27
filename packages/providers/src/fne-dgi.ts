/**
 * Adaptateur officiel Facture Normalisée Électronique (FNE — DGI Côte d'Ivoire).
 *
 * Conformité stricte :
 * - Aucune URL DGI codée en dur (L14) : `FNE_API_BASE_URL` est injectée par secret/env serveur.
 * - Fail-closed : refuse toute certification API tant que `FNE_ENABLED=true`,
 *   `FNE_MODE=dgi_api`, `FNE_API_BASE_URL` (HTTPS), `FNE_API_KEY` et `FNE_ISSUER_NCC` ne sont pas valides.
 * - Valide le format officiel DGI du NCC (7 chiffres + 1 lettre majuscule) et des numéros
 *   ivoiriens à 10 chiffres (01/05/07/21/25/27).
 * - Gère le régime fiscal TEE (taxe exonérée `TVAD`) ainsi que les régimes TVA (`TVA`).
 */

export type FneTaxRegime = "TEE" | "RME" | "RSI" | "RNI";
export type FnePaymentMethod = "mobile-money" | "card" | "transfer" | "cash" | "check" | "deferred";
export type FneTaxCode = "TVA" | "TVAB" | "TVAC" | "TVAD";

export class FneDgiConfigError extends Error {
  public readonly code = "FNE_CONFIG_ERROR";
  constructor(message: string) {
    super(message);
    this.name = "FneDgiConfigError";
  }
}

export class FneDgiApiError extends Error {
  public readonly code = "FNE_API_ERROR";
  public readonly httpStatus: number;
  constructor(message: string, httpStatus = 502) {
    super(message);
    this.name = "FneDgiApiError";
    this.httpStatus = httpStatus;
  }
}

export interface FneDgiClientConfig {
  readonly apiBaseUrl: string;
  readonly apiKey: string;
  readonly issuerNcc: string;
  readonly pointOfSale: string;
  readonly establishment: string;
  readonly taxRegime: FneTaxRegime;
  readonly timeoutMs?: number | undefined;
  readonly fetchImpl?: typeof fetch | undefined;
}

export interface FneSignInvoiceInput {
  readonly orderReference: string;
  readonly documentReference: string;
  readonly amountXof: number;
  readonly planLabel: string;
  readonly periodLabel: string;
  readonly clientCompanyName: string;
  readonly clientEmail: string;
  readonly clientPhone?: string | null | undefined;
  readonly clientNcc?: string | null | undefined;
  readonly paymentMethod?: FnePaymentMethod | undefined;
  readonly commercialMessage?: string | undefined;
  readonly footer?: string | undefined;
}

export interface FneSignInvoiceResult {
  readonly reference: string;
  readonly ncc: string;
  readonly tokenUrl: string | null;
  readonly stickerBalance: number | null;
  readonly certifiedAtUtc: string;
  readonly invoiceTemplate: "B2B" | "B2C";
  readonly appliedTaxCode: FneTaxCode;
}

const IVORIAN_NCC_REGEX = /^[0-9]{7}[A-Z]$/;
const IVORIAN_PHONE_10_REGEX = /^(01|05|07|21|25|27)[0-9]{8}$/;
const FNE_REFERENCE_REGEX = /^[A-Za-z0-9][A-Za-z0-9._/-]{5,63}$/;

export function isValidIvorianNcc(ncc: string): boolean {
  return IVORIAN_NCC_REGEX.test(ncc.trim().toUpperCase());
}

export function isValidFneReference(reference: string): boolean {
  return FNE_REFERENCE_REGEX.test(reference.trim());
}

/**
 * Normalise un numéro de téléphone ivoirien au format strict DGI FNE à 10 chiffres
 * sans indicatif +225 / 00225 ni espaces (01/05/07/21/25/27XXXXXXXX).
 */
export function normalizeIvorianPhoneForFne(raw: string | null | undefined): string | null {
  if (!raw) return null;
  let digits = raw.replace(/[\s().-]+/g, "");
  if (digits.startsWith("+225")) {
    digits = digits.slice(4);
  } else if (digits.startsWith("00225")) {
    digits = digits.slice(5);
  } else if (digits.startsWith("225") && digits.length === 13) {
    digits = digits.slice(3);
  }
  return IVORIAN_PHONE_10_REGEX.test(digits) ? digits : null;
}

export function resolveFneTaxCode(regime: FneTaxRegime): FneTaxCode {
  // Régime TEE / RME non assujetti TVA -> TVAD (exonéré / hors TVA) ; RSI / RNI -> TVA normale 18 %
  return regime === "TEE" || regime === "RME" ? "TVAD" : "TVA";
}

export class FneDgiClient {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly issuerNcc: string;
  private readonly pointOfSale: string;
  private readonly establishment: string;
  private readonly taxRegime: FneTaxRegime;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: FneDgiClientConfig) {
    const trimmedBase = config.apiBaseUrl.trim().replace(/\/+$/, "");
    if (!trimmedBase.startsWith("https://")) {
      throw new FneDgiConfigError("FNE_API_BASE_URL doit utiliser le protocole HTTPS.");
    }
    const trimmedKey = config.apiKey.trim();
    if (!trimmedKey) {
      throw new FneDgiConfigError("FNE_API_KEY est requis pour la certification FNE.");
    }
    const normalizedNcc = config.issuerNcc.trim().toUpperCase();
    if (!isValidIvorianNcc(normalizedNcc)) {
      throw new FneDgiConfigError(
        "FNE_ISSUER_NCC invalide (format DGI attendu : 7 chiffres suivis d'une lettre majuscule).",
      );
    }

    this.baseUrl = trimmedBase;
    this.apiKey = trimmedKey;
    this.issuerNcc = normalizedNcc;
    this.pointOfSale = config.pointOfSale.trim() || "Siège Abidjan";
    this.establishment = config.establishment.trim() || "CYBORGA AGENCY SARL";
    this.taxRegime = config.taxRegime;
    this.timeoutMs = config.timeoutMs ?? 15_000;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  async signSubscriptionInvoice(input: FneSignInvoiceInput): Promise<FneSignInvoiceResult> {
    if (!Number.isInteger(input.amountXof) || input.amountXof <= 0) {
      throw new FneDgiApiError("Le montant XOF de la facture FNE doit être un entier positif.", 422);
    }

    const normalizedClientNcc = input.clientNcc?.trim().toUpperCase() || null;
    if (normalizedClientNcc && !isValidIvorianNcc(normalizedClientNcc)) {
      throw new FneDgiApiError("Le NCC client fourni n'est pas au format DGI (7 chiffres + 1 lettre).", 422);
    }

    const normalizedPhone = normalizeIvorianPhoneForFne(input.clientPhone);
    const invoiceTemplate: "B2B" | "B2C" = normalizedClientNcc ? "B2B" : "B2C";
    if (invoiceTemplate === "B2B" && !normalizedPhone) {
      throw new FneDgiApiError(
        "Un numéro de téléphone ivoirien valide à 10 chiffres est obligatoire pour une facture FNE B2B.",
        422,
      );
    }

    const appliedTaxCode = resolveFneTaxCode(this.taxRegime);
    const payload = {
      invoiceType: "sale",
      paymentMethod: input.paymentMethod ?? "mobile-money",
      template: invoiceTemplate,
      isRne: false,
      clientNcc: normalizedClientNcc ?? undefined,
      clientCompanyName: input.clientCompanyName.trim(),
      clientPhone: normalizedPhone ?? undefined,
      clientEmail: input.clientEmail.trim(),
      pointOfSale: this.pointOfSale,
      establishment: this.establishment,
      commercialMessage:
        input.commercialMessage?.trim() ||
        `Restaurant OS — Commande ${input.orderReference}`,
      footer:
        input.footer?.trim() ||
        `${this.establishment} — Reçu interne ${input.documentReference}`,
      items: [
        {
          reference: input.documentReference,
          description: `Abonnement Restaurant OS (${input.planLabel}) — ${input.periodLabel}`,
          quantity: 1,
          amount: input.amountXof,
          taxes: [appliedTaxCode],
        },
      ],
    };

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);

    try {
      const response = await this.fetchImpl(`${this.baseUrl}/external/invoices/sign`, {
        method: "POST",
        headers: {
          Authorization: `Bearer ${this.apiKey}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify(payload),
        signal: controller.signal,
      });

      const rawText = await response.text();
      let parsed: Record<string, unknown> = {};
      if (rawText) {
        try {
          parsed = JSON.parse(rawText) as Record<string, unknown>;
        } catch {
          parsed = {};
        }
      }

      if (!response.ok) {
        const msg =
          typeof parsed.message === "string"
            ? parsed.message
            : `Rejet API FNE DGI (HTTP ${response.status}).`;
        throw new FneDgiApiError(msg, response.status);
      }

      const invoiceObj =
        parsed.invoice && typeof parsed.invoice === "object"
          ? (parsed.invoice as Record<string, unknown>)
          : parsed;

      const referenceRaw =
        (typeof parsed.reference === "string" && parsed.reference.trim()) ||
        (typeof invoiceObj.reference === "string" && invoiceObj.reference.trim()) ||
        "";

      if (!referenceRaw || !isValidFneReference(referenceRaw)) {
        throw new FneDgiApiError(
          "Réponse FNE DGI incomplète : aucune référence normalisée valide retournée.",
          502,
        );
      }

      const tokenUrl =
        (typeof parsed.token === "string" && parsed.token.trim()) ||
        (typeof invoiceObj.token === "string" && invoiceObj.token.trim()) ||
        null;

      const ncc =
        (typeof parsed.ncc === "string" && parsed.ncc.trim()) ||
        (typeof invoiceObj.ncc === "string" && invoiceObj.ncc.trim()) ||
        this.issuerNcc;

      const balanceRaw = parsed.balance_sticker ?? invoiceObj.balance_sticker;
      const stickerBalance =
        typeof balanceRaw === "number" && Number.isFinite(balanceRaw) ? balanceRaw : null;

      return {
        reference: referenceRaw,
        ncc,
        tokenUrl,
        stickerBalance,
        certifiedAtUtc: new Date().toISOString(),
        invoiceTemplate,
        appliedTaxCode,
      };
    } catch (error) {
      if (error instanceof FneDgiApiError || error instanceof FneDgiConfigError) {
        throw error;
      }
      if (error instanceof Error && error.name === "AbortError") {
        throw new FneDgiApiError("Délai d'attente dépassé lors de l'appel à l'API FNE DGI.", 504);
      }
      throw new FneDgiApiError("Impossible de joindre le service FNE DGI.", 502);
    } finally {
      clearTimeout(timer);
    }
  }
}

export function resolveFneDgiClientFromEnv(
  rawEnv: Readonly<Record<string, string | undefined>> = process.env,
  fetchImpl?: typeof fetch,
): FneDgiClient | null {
  const enabled = (rawEnv.FNE_ENABLED ?? "").trim().toLowerCase() === "true";
  const mode = (rawEnv.FNE_MODE ?? "disabled").trim().toLowerCase();

  if (!enabled || mode !== "dgi_api") {
    return null;
  }

  const appEnv = (rawEnv.APP_ENV ?? "local").trim().toLowerCase();
  if (appEnv === "local" || appEnv === "test") {
    throw new FneDgiConfigError("L'API FNE DGI réelle est strictement interdite en environnement local/test.");
  }

  const taxRegimeRaw = (rawEnv.FNE_TAX_REGIME ?? "TEE").trim().toUpperCase();
  const taxRegime: FneTaxRegime =
    taxRegimeRaw === "RME" || taxRegimeRaw === "RSI" || taxRegimeRaw === "RNI"
      ? taxRegimeRaw
      : "TEE";

  return new FneDgiClient({
    apiBaseUrl: rawEnv.FNE_API_BASE_URL ?? "",
    apiKey: rawEnv.FNE_API_KEY ?? "",
    issuerNcc: rawEnv.FNE_ISSUER_NCC ?? "",
    pointOfSale: rawEnv.FNE_POINT_OF_SALE ?? "Siège Abidjan",
    establishment: rawEnv.FNE_ESTABLISHMENT ?? "CYBORGA AGENCY SARL",
    taxRegime,
    fetchImpl,
  });
}
