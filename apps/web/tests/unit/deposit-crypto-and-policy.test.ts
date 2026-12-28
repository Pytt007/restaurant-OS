import { describe, expect, it } from "vitest";
import { computeRequiredDepositAmountXof } from "../../src/lib/deposit-policy-db";
import {
  decryptMerchantSecret,
  encryptMerchantSecret,
  maskMerchantIdentifier,
} from "../../src/lib/merchant-secret-crypto";

describe("Vague 2 — Acompte anti no-show Mobile Money & Chiffrement AES-256-GCM", () => {
  const testEnvSecret = "unit-test-better-auth-secret-32-chars-minimum";

  it("chiffre et déchiffre une clé marchande Jèko en AES-256-GCM et rejette toute altération", () => {
    const rawKey = "sample-merchant-credential-value-01";
    const encrypted = encryptMerchantSecret(rawKey, testEnvSecret);

    expect(encrypted.startsWith("enc:v1:")).toBe(true);
    expect(encrypted).not.toContain(rawKey);
    expect(decryptMerchantSecret(encrypted, testEnvSecret)).toBe(rawKey);

    // Altération d'un caractère du ciphertext -> rejet cryptographique GCM
    const tampered = `${encrypted.slice(0, -2)}AA`;
    expect(() => decryptMerchantSecret(tampered, testEnvSecret)).toThrow();
  });

  it("masque proprement les identifiants publics Store ID et API Key ID", () => {
    expect(maskMerchantIdentifier("store_abidjan_cocody_99")).toBe("stor***_99");
    expect(maskMerchantIdentifier("ab12")).toBe("ab***");
    expect(maskMerchantIdentifier("")).toBeNull();
  });

  it("calcule le montant d'acompte en FCFA selon le seuil de couverts et le mode (par convive vs forfait)", () => {
    const perGuestPolicy = {
      enabled: true,
      minPartySize: 6,
      mode: "per_guest" as const,
      amountXof: 5000,
    };
    expect(computeRequiredDepositAmountXof(perGuestPolicy, 4)).toBe(0);
    expect(computeRequiredDepositAmountXof(perGuestPolicy, 6)).toBe(30000);
    expect(computeRequiredDepositAmountXof(perGuestPolicy, 8)).toBe(40000);

    const flatPolicy = {
      enabled: true,
      minPartySize: 6,
      mode: "flat" as const,
      amountXof: 15000,
    };
    expect(computeRequiredDepositAmountXof(flatPolicy, 5)).toBe(0);
    expect(computeRequiredDepositAmountXof(flatPolicy, 6)).toBe(15000);
    expect(computeRequiredDepositAmountXof(flatPolicy, 12)).toBe(15000);

    expect(computeRequiredDepositAmountXof({ ...flatPolicy, enabled: false }, 10)).toBe(0);
  });
});
