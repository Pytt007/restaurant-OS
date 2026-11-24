import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { API_ERROR_CODES } from "../src/api.ts";

/**
 * Génère le socle OpenAPI 3.1.0 de /api/v1 (Lot 0 : uniquement /api/v1/health + schémas d'enveloppes).
 * Les routes métier seront ajoutées au fil des lots L01..L12 et M0..M5.
 */
const openapiSpec = {
  openapi: "3.1.0",
  info: {
    title: "Restaurant OS API",
    version: "1.0.0-lot0",
    description:
      "Contrat REST versionné /api/v1 (Lot 0). Conforme au dossier Restaurant OS V4.2 (DEC-001 à DEC-090). Aucun endpoint métier déployé en Lot 0.",
  },
  servers: [{ url: "/api/v1", description: "API v1 locale" }],
  paths: {
    "/health": {
      get: {
        operationId: "getHealth",
        summary: "Vérification technique de disponibilité de l'API (Lot 0)",
        responses: {
          "200": {
            description: "API opérationnelle",
            headers: {
              "X-Request-ID": {
                description: "Identifiant de corrélation unique de la requête",
                schema: { type: "string" },
              },
            },
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["data", "meta"],
                  properties: {
                    data: {
                      type: "object",
                      required: [
                        "status",
                        "service",
                        "apiVersion",
                        "timestampUtc",
                        "pricingPublicEnabled",
                        "realPaymentsEnabled",
                      ],
                      properties: {
                        status: { type: "string", const: "ok" },
                        service: { type: "string", const: "restaurant-os-api" },
                        apiVersion: { type: "string", const: "v1" },
                        timestampUtc: { type: "string", format: "date-time" },
                        pricingPublicEnabled: { type: "boolean" },
                        realPaymentsEnabled: { type: "boolean" },
                      },
                    },
                    meta: { $ref: "#/components/schemas/ApiMeta" },
                  },
                },
              },
            },
          },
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
