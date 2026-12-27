import "server-only";
import { randomUUID } from "node:crypto";
import { getActiveEmailProvider } from "@/lib/email-provider";
import { renderBrandedEmailHtml } from "@ros/domain";
import { createLogger } from "@ros/observability";
import type { NotificationEmailProviderPort } from "@ros/providers";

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

  const htmlBody = renderBrandedEmailHtml({
    brandTitle: "Restaurant OS",
    brandSubtitle: "Sécurité du compte",
    badgeText: "Mot de passe",
    badgeTone: "amber",
    headline: "Réinitialisez votre mot de passe",
    introLines: [
      `Bonjour ${safeName},`,
      "Une demande de réinitialisation de mot de passe a été effectuée pour votre compte Restaurant OS. Cliquez sur le bouton ci-dessous pour choisir un nouveau mot de passe.",
    ],
    ctaLabel: "Réinitialiser mon mot de passe →",
    ctaUrl: params.resetUrl,
    ctaStyle: "amber",
    note: "Ce lien privé est à usage unique et expire dans 1 heure. Si vous n'êtes pas à l'origine de cette demande, ignorez simplement cet e-mail.",
    footerLeft: "Sécurité du compte · Lien valable 1 heure",
    preheader: "Choisissez un nouveau mot de passe pour votre compte Restaurant OS.",
  });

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

  const htmlBody = renderBrandedEmailHtml({
    brandTitle: "Restaurant OS",
    brandSubtitle: "Activation du compte",
    badgeText: "Vérification",
    badgeTone: "success",
    headline: "Confirmez votre adresse e-mail",
    introLines: [
      `Bonjour ${safeName},`,
      "Merci de confirmer votre adresse e-mail pour activer et sécuriser votre espace Restaurant OS.",
    ],
    ctaLabel: "Confirmer mon adresse e-mail →",
    ctaUrl: params.verificationUrl,
    ctaStyle: "amber",
    note: "Ce lien privé expire dans 1 heure. Si vous n'avez pas créé de compte Restaurant OS, vous pouvez ignorer cet e-mail.",
    footerLeft: "Bienvenue sur Restaurant OS",
    preheader: "Confirmez votre adresse e-mail pour activer votre espace Restaurant OS.",
  });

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
