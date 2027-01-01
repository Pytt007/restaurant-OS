import { readFileSync } from "node:fs";
import path from "node:path";
import { createStaffWaitlistBodySchema } from "@ros/contracts";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ApiClientError,
  apiRequest,
  createStaffReservation,
  fetchDashboard,
  fetchReservationsList,
} from "../../src/lib/api-client";
import { requestMayCarryAuthCredentials } from "../../src/lib/auth";
import { resolveOwnerPreviewForSlug } from "../../src/lib/public-owner-preview";
import { formatUnpublishedVenueNotice } from "../../src/lib/publication-status-copy";
import { validateStaffWaitlistDraft } from "../../src/lib/waitlist-form-validation";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
  vi.restoreAllMocks();
});

describe("Audit UX/UI Staging — Tests de fumée P1 & P2 (503/1102, Dashboard, Réservations, Liste d'attente, WhatsApp, Pages publiques & Shell)", () => {
  describe("P1 — Résilience 503 / Cloudflare 1102 sur Tableau de bord, Réservations et WhatsApp", () => {
    it("réessaie automatiquement une lecture GET après un 503 HTML Cloudflare 1102 et réussit au 2e essai", async () => {
      let calls = 0;
      globalThis.fetch = vi.fn(async () => {
        calls += 1;
        if (calls === 1) {
          return new Response("<html>Error 1102 Worker exceeded resource limits</html>", {
            status: 503,
            headers: { "content-type": "text/html" },
          });
        }
        return new Response(
          JSON.stringify({
            data: {
              restaurant: { id: "r1", name: "Maquis Pytt", timezone: "Africa/Abidjan", planCode: "pro" },
              kpis: { reservationsTotal: 0, expectedCovers: 0, pendingCount: 0, canceledCount: 0 },
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }) as unknown as typeof fetch;

      const dashboard = await fetchDashboard("11111111-1111-4111-8111-111111111111", {
        range: "day",
      });
      expect(calls).toBe(2);
      expect(dashboard.restaurant.name).toBe("Maquis Pytt");
    });

    it("remonte une erreur 503 explicite et exploitable lorsque la surcharge persiste sur /reservations ou /whatsapp-settings", async () => {
      let calls = 0;
      globalThis.fetch = vi.fn(async () => {
        calls += 1;
        return new Response("Worker exceeded resource limits", {
          status: 503,
          headers: { "content-type": "text/plain" },
        });
      }) as unknown as typeof fetch;

      await expect(
        fetchReservationsList("11111111-1111-4111-8111-111111111111", { limit: 50 }),
      ).rejects.toMatchObject({
        name: "ApiClientError",
        status: 503,
      });
      expect(calls).toBe(2);

      try {
        await apiRequest("/api/v1/restaurants/11111111-1111-4111-8111-111111111111/whatsapp-settings");
      } catch (err) {
        expect(err).toBeInstanceOf(ApiClientError);
        expect((err as ApiClientError).message).toContain("503");
        expect((err as ApiClientError).message).toContain("réessayer");
      }
    });

    it("ne duplique jamais un POST non-idempotent sur 503 mais autorise le réessai d'une création idempotente", async () => {
      let nonIdempotentCalls = 0;
      globalThis.fetch = vi.fn(async () => {
        nonIdempotentCalls += 1;
        return new Response("Service Unavailable", { status: 503 });
      }) as unknown as typeof fetch;

      await expect(
        apiRequest("/api/v1/restaurants/r1/waitlist", {
          method: "POST",
          body: { name: "Test" },
        }),
      ).rejects.toBeInstanceOf(ApiClientError);
      expect(nonIdempotentCalls).toBe(1);

      let idempotentCalls = 0;
      globalThis.fetch = vi.fn(async () => {
        idempotentCalls += 1;
        if (idempotentCalls === 1) {
          return new Response("Worker 1102", { status: 503 });
        }
        return new Response(
          JSON.stringify({
            data: {
              reservation: {
                id: "res-1",
                publicReference: "ROS-OK2027",
                state: "confirmed",
                tableLabels: ["T01"],
              },
            },
          }),
          { status: 201 },
        );
      }) as unknown as typeof fetch;

      const created = await createStaffReservation("r1", {
        name: "Awa Koné",
        phone: "+2250701020304",
        partySize: 4,
        startsAt: "2027-01-02T19:30:00.000Z",
      });
      expect(idempotentCalls).toBe(2);
      expect(created.reservation.publicReference).toBe("ROS-OK2027");
    });

    it("interrompt proprement une requête bloquée au-delà du délai maximal (timeoutMs)", async () => {
      globalThis.fetch = vi.fn(
        (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            init?.signal?.addEventListener("abort", () => {
              const abortErr = new Error("The operation was aborted.");
              abortErr.name = "AbortError";
              reject(abortErr);
            });
          }),
      ) as unknown as typeof fetch;

      await expect(
        apiRequest("/api/v1/restaurants/r1/whatsapp-settings", { timeoutMs: 30 }),
      ).rejects.toMatchObject({
        status: 504,
        code: "REQUEST_TIMEOUT",
      });
    });

    it("court-circuite l'initialisation Better Auth / Drizzle lorsqu'aucun cookie de session ni Bearer n'est présent", () => {
      expect(requestMayCarryAuthCredentials(new Headers())).toBe(false);
      expect(
        requestMayCarryAuthCredentials(new Headers({ cookie: "ros_locale=fr; theme=dark" })),
      ).toBe(false);
      expect(
        requestMayCarryAuthCredentials(
          new Headers({ cookie: "__Secure-better-auth.session_token=abc.sig" }),
        ),
      ).toBe(true);
      expect(
        requestMayCarryAuthCredentials(new Headers({ authorization: "Bearer tok_123" })),
      ).toBe(true);
    });
  });

  describe("P1 — Validation explicite & champs optionnels de la liste d'attente", () => {
    it("rejette le cas QA sans téléphone ni e-mail avec une erreur visible au champ et au formulaire", () => {
      const res = validateStaffWaitlistDraft({
        name: "QA Test - internal",
        phone: "",
        email: "",
      });
      expect(res.valid).toBe(false);
      expect(res.phoneError).toContain("téléphone");
      expect(res.formError).toContain("e-mail");
    });

    it("accepte un téléphone seul (champs e-mail, horaire souhaité et notes vides/optionnels) et satisfait le schéma serveur", () => {
      const res = validateStaffWaitlistDraft({
        name: "Silvère Zakpa",
        phone: "+225 07 00 00 00 01",
        email: "",
      });
      expect(res.valid).toBe(true);
      expect(res.normalizedPhone).toBe("+2250700000001");
      expect(res.normalizedEmail).toBeNull();

      const parsed = createStaffWaitlistBodySchema.safeParse({
        date: "2027-01-02",
        partySize: 4,
        preferredTimeLabel: null,
        name: "Silvère Zakpa",
        phone: res.normalizedPhone,
        email: res.normalizedEmail,
        notes: null,
      });
      expect(parsed.success).toBe(true);
    });

    it("accepte un e-mail seul (téléphone vide) et propose la correction +225 sur un numéro ivoirien local", () => {
      const emailOnly = validateStaffWaitlistDraft({
        name: "Awa Koné",
        phone: "",
        email: "awa@exemple.ci",
      });
      expect(emailOnly.valid).toBe(true);
      expect(emailOnly.normalizedPhone).toBeNull();
      expect(emailOnly.normalizedEmail).toBe("awa@exemple.ci");

      const parsed = createStaffWaitlistBodySchema.safeParse({
        date: "2027-01-02",
        partySize: 2,
        name: "Awa Koné",
        phone: emailOnly.normalizedPhone,
        email: emailOnly.normalizedEmail,
      });
      expect(parsed.success).toBe(true);

      const localPhone = validateStaffWaitlistDraft({
        name: "Awa Koné",
        phone: "07 01 02 03 04",
        email: "",
      });
      expect(localPhone.valid).toBe(false);
      expect(localPhone.phoneSuggestion).toBe("+2250701020304");
    });
  });

  describe("P2 — Statut brouillon unifié, aperçu propriétaire & anti-flash du shell", () => {
    it("produit le message unifié pour un établissement en brouillon sans service horaire", () => {
      const fr = formatUnpublishedVenueNotice({
        status: "draft",
        activeSchedulesCount: 0,
        locale: "fr",
      });
      expect(fr.message).toBe(
        "Page non publiée — configurez au moins un horaire puis activez l’établissement.",
      );
      expect(fr.scheduleHint).toBe("0 service horaire actif configuré.");

      const ready = formatUnpublishedVenueNotice({
        status: "draft",
        activeSchedulesCount: 2,
        locale: "fr",
      });
      expect(ready.scheduleHint).toContain("2 service(s)");
    });

    it("n'expose jamais l'aperçu propriétaire d'un restaurant en brouillon à un visiteur non authentifié", async () => {
      const preview = await resolveOwnerPreviewForSlug("maquis-pytt", new Headers());
      expect(preview).toBeNull();
    });

    it("vérifie l'absence de boucle useI18n (tr mémoïsé) et l'absence de flash Collaborateur / Espace pro pendant isSessionLoading", () => {
      const webRoot = path.resolve(import.meta.dirname, "../../src");
      const i18nSrc = readFileSync(path.join(webRoot, "lib/i18n.ts"), "utf8");
      expect(i18nSrc).toContain("useCallback");
      expect(i18nSrc).toContain("useMemo");

      const waSrc = readFileSync(path.join(webRoot, "app/app/whatsapp-ia/page.tsx"), "utf8");
      const wlSrc = readFileSync(path.join(webRoot, "app/app/liste-attente/page.tsx"), "utf8");
      expect(waSrc).not.toMatch(/\[restaurantId,\s*tr\]/);
      expect(wlSrc).not.toMatch(/\[restaurantId,\s*dateFilter,\s*stateFilter,\s*tr\]/);

      const shellSrc = readFileSync(path.join(webRoot, "components/AppShellL02.tsx"), "utf8");
      expect(shellSrc).toContain("isSessionLoading");
      expect(shellSrc).not.toContain('"Espace pro"');
    });
  });
});
