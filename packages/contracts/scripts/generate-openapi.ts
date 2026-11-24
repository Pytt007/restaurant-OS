import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { API_ERROR_CODES } from "../src/api.ts";

/**
 * Génère la spécification OpenAPI 3.1.0 de /api/v1 (Lot 0 + Lot 1 L01).
 */
const openapiSpec = {
  openapi: "3.1.0",
  info: {
    title: "Restaurant OS API",
    version: "1.1.0-l01",
    description:
      "Contrat REST versionné /api/v1 (Lot 0 + Lot 1 L01 : identité, contexte utilisateur, organisations, restaurants, RLS). Conforme à Restaurant OS V4.2 (DEC-001 à DEC-090).",
  },
  servers: [{ url: "/api/v1", description: "API v1 locale" }],
  paths: {
    "/health": {
      get: {
        operationId: "getHealth",
        summary: "Vérification technique de disponibilité de l'API",
        responses: {
          "200": { description: "API opérationnelle" },
        },
      },
    },
    "/me": {
      get: {
        operationId: "getMe",
        summary: "Profil utilisateur, 2FA, organisations, restaurants accessibles et contexte actif (L01)",
        responses: {
          "200": { description: "Contexte utilisateur vérifié" },
          "401": { description: "Session absente ou invalide (AUTH_REQUIRED)" },
        },
      },
    },
    "/me/active-restaurant": {
      post: {
        operationId: "setActiveRestaurant",
        summary: "Sélectionner le restaurant actif vérifié par appartenance et RLS (L01)",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["restaurantId"],
                properties: {
                  restaurantId: { type: "string", format: "uuid" },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Contexte actif mis à jour" },
          "400": { description: "Entrée invalide (INVALID_INPUT)" },
          "401": { description: "Session absente (AUTH_REQUIRED)" },
          "403": { description: "Accès interdit au restaurant demandé (FORBIDDEN)" },
        },
      },
    },
    "/organizations": {
      get: {
        operationId: "listOrganizations",
        summary: "Lister les organisations accessibles à l'utilisateur authentifié (L01)",
        responses: {
          "200": { description: "Liste des organisations" },
          "401": { description: "Session absente (AUTH_REQUIRED)" },
        },
      },
      post: {
        operationId: "createOrganization",
        summary: "Créer une organisation (trial_claimed_at = null, DEC-016) (L01)",
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name"],
                properties: { name: { type: "string", minLength: 2, maxLength: 120 } },
              },
            },
          },
        },
        responses: {
          "201": { description: "Organisation créée" },
          "400": { description: "Entrée invalide (INVALID_INPUT)" },
          "401": { description: "Session absente (AUTH_REQUIRED)" },
        },
      },
    },
    "/organizations/{organizationId}/restaurants": {
      post: {
        operationId: "createRestaurant",
        summary: "Créer un restaurant en état draft dans une organisation autorisée (DEC-013, DEC-064) (L01)",
        parameters: [
          {
            name: "organizationId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["name"],
                properties: {
                  name: { type: "string", minLength: 2, maxLength: 120 },
                  slug: { type: "string", minLength: 3, maxLength: 64 },
                  timezone: { type: "string", default: "Africa/Abidjan" },
                },
              },
            },
          },
        },
        responses: {
          "201": { description: "Restaurant créé avec membership propriétaire" },
          "400": { description: "Slug ou fuseau IANA invalide (INVALID_INPUT)" },
          "401": { description: "Session absente (AUTH_REQUIRED)" },
          "404": { description: "Organisation introuvable ou inaccessible (NOT_FOUND)" },
          "409": { description: "Slug déjà utilisé (CONFLICT)" },
        },
      },
    },
    "/restaurants/{restaurantId}": {
      get: {
        operationId: "getRestaurant",
        summary: "Lire les métadonnées d'un restaurant sous transaction RLS stricte (SEC-001) (L01)",
        parameters: [
          {
            name: "restaurantId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": { description: "Restaurant accessible" },
          "401": { description: "Session absente (AUTH_REQUIRED)" },
          "404": { description: "Restaurant introuvable ou hors périmètre tenant (NOT_FOUND, 0 fuite PII)" },
        },
      },
      patch: {
        operationId: "updateRestaurant",
        summary: "Mettre à jour le nom ou le fuseau IANA d'un restaurant (propriétaire + RLS) (L01)",
        parameters: [
          {
            name: "restaurantId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": { description: "Restaurant mis à jour" },
          "400": { description: "Entrée invalide (INVALID_INPUT)" },
          "401": { description: "Session absente (AUTH_REQUIRED)" },
          "403": { description: "Action réservée au propriétaire (FORBIDDEN)" },
          "404": { description: "Restaurant introuvable ou hors périmètre tenant (NOT_FOUND)" },
        },
      },
    },
  },
  components: {
    schemas: {
      ApiMeta: {
        type: "object",
        required: ["requestId"],
        properties: {
          requestId: { type: "string" },
        },
      },
      ApiErrorEnvelope: {
        type: "object",
        required: ["error"],
        properties: {
          error: {
            type: "object",
            required: ["code", "message", "requestId"],
            properties: {
              code: { type: "string", enum: [...API_ERROR_CODES] },
              message: { type: "string" },
              requestId: { type: "string" },
              details: {
                type: "array",
                items: {
                  type: "object",
                  required: ["field", "reason"],
                  properties: {
                    field: { type: "string" },
                    reason: { type: "string" },
                  },
                },
              },
            },
          },
        },
      },
    },
  },
};

const outDir = path.resolve(process.cwd(), "..", "..", "docs", "openapi");
mkdirSync(outDir, { recursive: true });
const outFile = path.join(outDir, "openapi.v1.json");
writeFileSync(outFile, `${JSON.stringify(openapiSpec, null, 2)}\n`, "utf8");
process.stdout.write(`OpenAPI 3.1 généré : ${outFile}\n`);
