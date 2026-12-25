import { describe, expect, it } from "vitest";
import { formatAuthErrorFr } from "../../src/lib/auth-errors";

describe("Traduction française des erreurs d'authentification (FIX-06)", () => {
  it("traduit HTTP 429 et TOO_MANY_REQUESTS en message clair en français", () => {
    expect(formatAuthErrorFr(429, { message: "Too many requests" }, "login")).toContain(
      "Trop de tentatives récentes",
    );
    expect(formatAuthErrorFr(400, { code: "TOO_MANY_REQUESTS" }, "signup")).toContain(
      "Trop de tentatives récentes",
    );
  });

  it("traduit INVALID_EMAIL_OR_PASSWORD et les messages anglais Better Auth", () => {
    expect(
      formatAuthErrorFr(401, { message: "Invalid email or password" }, "login"),
    ).toBe("Adresse e-mail ou mot de passe incorrect.");
    expect(
      formatAuthErrorFr(422, { code: "USER_ALREADY_EXISTS", message: "User already exists" }, "signup"),
    ).toBe("Un compte existe déjà avec cette adresse e-mail.");
    expect(
      formatAuthErrorFr(400, { code: "PASSWORD_TOO_SHORT", message: "Password too short" }, "signup"),
    ).toBe("Le mot de passe doit contenir au moins 10 caractères.");
  });

  it("traduit les erreurs TOTP et codes de secours", () => {
    expect(formatAuthErrorFr(400, { message: "Invalid code" }, "totp")).toContain(
      "6 chiffres invalide",
    );
    expect(formatAuthErrorFr(400, { message: "Invalid backup code" }, "backup")).toBe(
      "Code de secours invalide ou déjà utilisé.",
    );
  });

  it("traduit les erreurs de réinitialisation de mot de passe (jeton expiré / désactivé)", () => {
    expect(formatAuthErrorFr(400, { code: "INVALID_TOKEN" }, "reset")).toContain(
      "invalide ou a expiré",
    );
    expect(formatAuthErrorFr(400, { code: "RESET_PASSWORD_DISABLED" }, "forgot")).toContain(
      "n'est pas encore activée",
    );
  });
});
