import { validatePhoneInputFr } from "@/lib/phone-validation";

const SIMPLE_EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export interface StaffWaitlistDraftValidation {
  valid: boolean;
  normalizedPhone: string | null;
  normalizedEmail: string | null;
  nameError: string | null;
  phoneError: string | null;
  phoneSuggestion: string | null;
  emailError: string | null;
  formError: string | null;
}

/**
 * Valide côté client le formulaire d'inscription en liste d'attente staff avant appel API,
 * en cohérence stricte avec `createStaffWaitlistBodySchema` (`@ros/contracts`) :
 * - `name` obligatoire
 * - au moins un contact (`phone` E.164 ou `email`) obligatoire pour pouvoir notifier le client
 * - champs `preferredTimeLabel` et `notes` optionnels.
 */
export function validateStaffWaitlistDraft(input: {
  name: string;
  phone: string;
  email: string;
  isEn?: boolean;
}): StaffWaitlistDraftValidation {
  const isEn = Boolean(input.isEn);
  const trimmedName = input.name.trim();
  const trimmedPhone = input.phone.trim();
  const trimmedEmail = input.email.trim();

  if (!trimmedName) {
    const msg = isEn ? "Guest name is required." : "Le nom du client est requis.";
    return {
      valid: false,
      normalizedPhone: null,
      normalizedEmail: null,
      nameError: msg,
      phoneError: null,
      phoneSuggestion: null,
      emailError: null,
      formError: msg,
    };
  }

  if (!trimmedPhone && !trimmedEmail) {
    const contactMsg = isEn
      ? "Provide at least a phone number (+225…) or an email address so the guest can be notified."
      : "Indiquez au moins un numéro de téléphone (+225…) ou une adresse e-mail pour pouvoir prévenir le client.";
    return {
      valid: false,
      normalizedPhone: null,
      normalizedEmail: null,
      nameError: null,
      phoneError: contactMsg,
      phoneSuggestion: null,
      emailError: null,
      formError: contactMsg,
    };
  }

  let normalizedPhone: string | null = null;
  if (trimmedPhone) {
    const check = validatePhoneInputFr(trimmedPhone);
    if (!check.valid) {
      return {
        valid: false,
        normalizedPhone: null,
        normalizedEmail: null,
        nameError: null,
        phoneError: check.message,
        phoneSuggestion: check.suggestion ?? null,
        emailError: null,
        formError: check.message,
      };
    }
    normalizedPhone = check.normalized;
  }

  let normalizedEmail: string | null = null;
  if (trimmedEmail) {
    if (!SIMPLE_EMAIL_REGEX.test(trimmedEmail)) {
      const emailMsg = isEn
        ? "Enter a valid email address (e.g. guest@example.com)."
        : "Saisissez une adresse e-mail valide (ex. client@exemple.ci).";
      return {
        valid: false,
        normalizedPhone,
        normalizedEmail: null,
        nameError: null,
        phoneError: null,
        phoneSuggestion: null,
        emailError: emailMsg,
        formError: emailMsg,
      };
    }
    normalizedEmail = trimmedEmail;
  }

  return {
    valid: true,
    normalizedPhone,
    normalizedEmail,
    nameError: null,
    phoneError: null,
    phoneSuggestion: null,
    emailError: null,
    formError: null,
  };
}
