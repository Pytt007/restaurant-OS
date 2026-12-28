import "server-only";
import { createCipheriv, createDecipheriv, createHash, randomBytes } from "node:crypto";

const ENVELOPE_PREFIX = "enc:v1:";

function deriveKeyFromEnvSecret(rawSecret?: string): Buffer {
  const secret = (rawSecret ?? process.env.BETTER_AUTH_SECRET ?? "").trim();
  if (secret.length < 16) {
    throw new Error("BETTER_AUTH_SECRET manquant ou trop court pour chiffrer les secrets marchands.");
  }
  return createHash("sha256").update(`ros-merchant-secret-v1:${secret}`, "utf8").digest();
}

/**
 * Chiffre un secret marchand (clé API Jèko / secret webhook) en AES-256-GCM authentifié
 * avant stockage dans PostgreSQL. Jamais exposé en clair dans les réponses GET ni dans les logs.
 */
export function encryptMerchantSecret(plaintext: string, envSecret?: string): string {
  const key = deriveKeyFromEnvSecret(envSecret);
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, iv);
  const encrypted = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return `${ENVELOPE_PREFIX}${iv.toString("base64url")}.${tag.toString("base64url")}.${encrypted.toString("base64url")}`;
}

export function decryptMerchantSecret(envelope: string, envSecret?: string): string {
  if (!envelope.startsWith(ENVELOPE_PREFIX)) {
    throw new Error("Format de secret chiffré invalide.");
  }
  const parts = envelope.slice(ENVELOPE_PREFIX.length).split(".");
  if (parts.length !== 3) {
    throw new Error("Enveloppe AES-256-GCM malformée.");
  }
  const [ivB64, tagB64, dataB64] = parts;
  const iv = Buffer.from(ivB64!, "base64url");
  const tag = Buffer.from(tagB64!, "base64url");
  const data = Buffer.from(dataB64!, "base64url");
  if (iv.length !== 12 || tag.length !== 16) {
    throw new Error("Paramètres AES-256-GCM invalides.");
  }
  const key = deriveKeyFromEnvSecret(envSecret);
  const decipher = createDecipheriv("aes-256-gcm", key, iv);
  decipher.setAuthTag(tag);
  const decrypted = Buffer.concat([decipher.update(data), decipher.final()]);
  return decrypted.toString("utf8");
}

export function maskMerchantIdentifier(value: string | null | undefined): string | null {
  const trimmed = value?.trim() ?? "";
  if (!trimmed) return null;
  if (trimmed.length <= 6) return `${trimmed.slice(0, 2)}***`;
  return `${trimmed.slice(0, 4)}***${trimmed.slice(-3)}`;
}
