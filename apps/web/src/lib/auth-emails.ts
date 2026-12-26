import "server-only";
import { randomUUID } from "node:crypto";
import { getActiveEmailProvider } from "@/lib/email-provider";
import { createLogger } from "@ros/observability";
import type { NotificationEmailProviderPort } from "@ros/providers";

function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export interface SendPasswordResetEmailParams {
  readonly to: string;
  readonly userName?: string | null;
  readonly resetUrl: string;
  readonly emailProvider?: NotificationEmailProviderPort;
}

/**
 * Envoie l'e-mail transactionnel de réinitialisation de mot de passe (valable 1 heure).
 * GARDE-FOU SÉCURITÉ : ne journalise JAMAIS le lien ni le jeton de réinitialisation.
 */
export async function sendAuthPasswordResetEmail(
  params: SendPasswordResetEmailParams,
): Promise<{
  providerName: "local_email_simulator" | "brevo";
  deliveryOutcome: "delivered" | "failed_confirmed" | "uncertain_timeout";
}> {
  const provider = params.emailProvider ?? getActiveEmailProvider();
  const logger = createLogger();
  const safeName = params.userName?.trim() || "Utilisateur";
  const escapedName = escapeHtml(safeName);
  const escapedUrl = escapeHtml(params.resetUrl);

  const subject = "Réinitialisation de votre mot de passe — Restaurant OS";
  const textBody = [
    `Bonjour ${safeName},`,
    "",
    "Une demande de réinitialisation de mot de passe a été effectuée pour votre compte Restaurant OS.",
    "Cliquez sur le lien ci-dessous pour choisir un nouveau mot de passe (valable 1 heure) :",
    params.resetUrl,
    "",
    "Si vous n'êtes pas à l'origine de cette demande, vous pouvez ignorer cet e-mail en toute sécurité : votre mot de passe actuel reste inchangé.",
    "",
    "— L'équipe Restaurant OS",
  ].join("\n");

  const htmlBody = [
    `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111111;max-width:560px;margin:0 auto;line-height:1.55;">`,
    `  <p style="font-size:15px;">Bonjour ${escapedName},</p>`,
    `  <p style="font-size:15px;">Une demande de réinitialisation de mot de passe a été effectuée pour votre compte <strong>Restaurant OS</strong>.</p>`,
    `  <p style="margin:24px 0;">`,
    `    <a href="${escapedUrl}" style="display:inline-block;background:#181818;color:#FFFFFF;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px;">Réinitialiser mon mot de passe</a>`,
    `  </p>`,
    `  <p style="font-size:13px;color:#5E5E66;">Ce lien privé est à usage unique et expire dans 1 heure. Si vous n'êtes pas à l'origine de cette demande, ignorez simplement cet e-mail.</p>`,
    `</div>`,
  ].join("\n");

  const result = await provider.sendNotification({
    idempotencyKey: `auth-password-reset:${randomUUID()}`,
    to: params.to.trim().toLowerCase(),
    subject,
    textBody,
    htmlBody,
  });

  logger.info("E-mail de réinitialisation de mot de passe traité", {
    context: {
      providerName: provider.providerName,
      deliveryOutcome: result.deliveryOutcome,
    },
  });

  return {
    providerName: provider.providerName,
    deliveryOutcome: result.deliveryOutcome,
  };
}

export interface SendVerificationEmailParams {
  readonly to: string;
  readonly userName?: string | null;
  readonly verificationUrl: string;
  readonly emailProvider?: NotificationEmailProviderPort;
}

/**
 * Envoie l'e-mail transactionnel de vérification d'adresse e-mail (valable 1 heure).
 * GARDE-FOU SÉCURITÉ : ne journalise JAMAIS le lien ni le jeton de vérification.
 */
export async function sendAuthVerificationEmail(
  params: SendVerificationEmailParams,
): Promise<{
  providerName: "local_email_simulator" | "brevo";
  deliveryOutcome: "delivered" | "failed_confirmed" | "uncertain_timeout";
}> {
  const provider = params.emailProvider ?? getActiveEmailProvider();
  const logger = createLogger();
  const safeName = params.userName?.trim() || "Utilisateur";
  const escapedName = escapeHtml(safeName);
  const escapedUrl = escapeHtml(params.verificationUrl);

  const subject = "Confirmez votre adresse e-mail — Restaurant OS";
  const textBody = [
    `Bonjour ${safeName},`,
    "",
    "Merci de confirmer votre adresse e-mail pour sécuriser votre compte Restaurant OS.",
    "Cliquez sur le lien ci-dessous (valable 1 heure) :",
    params.verificationUrl,
    "",
    "Si vous n'avez pas créé de compte Restaurant OS, vous pouvez ignorer cet e-mail.",
    "",
    "— L'équipe Restaurant OS",
  ].join("\n");

  const htmlBody = [
    `<div style="font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#111111;max-width:560px;margin:0 auto;line-height:1.55;">`,
    `  <p style="font-size:15px;">Bonjour ${escapedName},</p>`,
    `  <p style="font-size:15px;">Merci de confirmer votre adresse e-mail pour activer et sécuriser votre espace <strong>Restaurant OS</strong>.</p>`,
    `  <p style="margin:24px 0;">`,
    `    <a href="${escapedUrl}" style="display:inline-block;background:#181818;color:#FFFFFF;text-decoration:none;font-weight:600;padding:12px 20px;border-radius:10px;">Confirmer mon adresse e-mail</a>`,
    `  </p>`,
    `  <p style="font-size:13px;color:#5E5E66;">Ce lien privé expire dans 1 heure. Si vous n'êtes pas à l'origine de cette inscription, ignorez cet e-mail.</p>`,
    `</div>`,
  ].join("\n");

  const result = await provider.sendNotification({
    idempotencyKey: `auth-email-verify:${randomUUID()}`,
    to: params.to.trim().toLowerCase(),
    subject,
    textBody,
    htmlBody,
  });

  logger.info("E-mail de vérification de compte traité", {
    context: {
      providerName: provider.providerName,
      deliveryOutcome: result.deliveryOutcome,
    },
  });

  return {
    providerName: provider.providerName,
    deliveryOutcome: result.deliveryOutcome,
  };
}
