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
    version: "1.2.0-l02",
    description:
      "Contrat REST versionné /api/v1 (Lot 0 + L01 + L02 : auth/2FA, tenants RLS, équipe, sièges, invitations J+7, rôles Premium, transfert propriété 48h TOTP & double contrôle admin). Conforme à Restaurant OS V4.2 (DEC-001 à DEC-090).",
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
    "/restaurants/{restaurantId}/members": {
      get: {
        operationId: "listMembersAndSeats",
        summary: "Lister les membres, invitations pending et comptage des sièges (L02, DEC-023)",
        responses: { "200": { description: "Membres, invitations et quota sièges" }, "403": { description: "FORBIDDEN" } },
      },
    },
    "/restaurants/{restaurantId}/invitations": {
      post: {
        operationId: "createInvitation",
        summary: "Créer une invitation J+7 avec contrôle atomique de siège et anti-doublon (L02, DEC-023, DEC-034, DEC-070)",
        responses: { "201": { description: "Invitation créée" }, "409": { description: "Doublon" }, "422": { description: "Quota sièges atteint" } },
      },
    },
    "/invitations/{token}/accept": {
      post: {
        operationId: "acceptInvitation",
        summary: "Accepter une invitation authentifiée (vérification inline J+7, L02)",
        responses: { "200": { description: "Membre activé" }, "410": { description: "Invitation expirée" } },
      },
    },
    "/restaurants/{restaurantId}/invitations/{invitationId}/revoke": {
      post: {
        operationId: "revokeInvitation",
        summary: "Révoquer une invitation en attente et libérer le siège (L02)",
        responses: { "200": { description: "Invitation révoquée" } },
      },
    },
    "/restaurants/{restaurantId}/members/{memberId}/suspend": {
      post: {
        operationId: "suspendMember",
        summary: "Suspendre un collaborateur sans suppression et libérer le siège (L02, SEAT-003)",
        responses: { "200": { description: "Membre suspendu" }, "403": { description: "Propriétaire protégé" } },
      },
    },
    "/restaurants/{restaurantId}/members/{memberId}/reactivate": {
      post: {
        operationId: "reactivateMember",
        summary: "Réactiver un membre suspendu si un siège est libre (L02, SEAT-004)",
        responses: { "200": { description: "Membre réactivé" }, "422": { description: "Quota sièges atteint" } },
      },
    },
    "/restaurants/{restaurantId}/members/{memberId}/role": {
      patch: {
        operationId: "updateMemberRole",
        summary: "Modifier le rôle d'un collaborateur (hors propriétaire, L02)",
        responses: { "200": { description: "Rôle mis à jour" } },
      },
    },
    "/restaurants/{restaurantId}/roles": {
      get: {
        operationId: "listRolesAndPermissions",
        summary: "Lister la matrice RBAC, les rôles système et les rôles personnalisés Premium (L02)",
        responses: { "200": { description: "Catalogue RBAC et rôles" } },
      },
      post: {
        operationId: "createCustomRole",
        summary: "Créer un rôle personnalisé Premium (droits protégés DEC-039 refusés API + DB, SEC-003)",
        responses: { "201": { description: "Rôle créé" }, "403": { description: "Plan non Premium ou droit protégé" } },
      },
    },
    "/restaurants/{restaurantId}/roles/{roleId}": {
      patch: {
        operationId: "updateCustomRole",
        summary: "Modifier un rôle personnalisé Premium hors droits protégés (L02, SEC-003)",
        responses: { "200": { description: "Rôle mis à jour" }, "403": { description: "Rôle système ou droit protégé" } },
      },
    },
    "/restaurants/{restaurantId}/ownership-transfers": {
      post: {
        operationId: "initiateOwnershipTransfer",
        summary: "Initier un transfert de propriété 48h (owner + réauth + TOTP, L02, DEC-037, DEC-043, SEC-002, SEC-004)",
        responses: { "201": { description: "Transfert initié" }, "403": { description: "FORBIDDEN" }, "409": { description: "Transfert déjà en attente" } },
      },
    },
    "/restaurants/{restaurantId}/ownership-transfers/current": {
      get: {
        operationId: "getCurrentOwnershipTransfer",
        summary: "Consulter la demande de transfert en cours (L02)",
        responses: { "200": { description: "État du transfert" } },
      },
    },
    "/ownership-transfers/{transferId}/accept": {
      post: {
        operationId: "acceptOwnershipTransfer",
        summary: "Finaliser le transfert sous session authentifiée du bénéficiaire (L02, SEC-005, SEC-006)",
        responses: { "200": { description: "Propriété transférée atomiquement" }, "409": { description: "Révoqué/déjà clos" }, "410": { description: "Expiré 48h" } },
      },
    },
    "/ownership-transfers/{transferId}/revoke": {
      post: {
        operationId: "revokeOwnershipTransfer",
        summary: "Révoquer une demande de transfert avant finalisation (L02, DEC-057)",
        responses: { "200": { description: "Transfert révoqué" } },
      },
    },
    "/admin/ownership-recovery-cases": {
      post: {
        operationId: "openOwnershipRecoveryCase",
        summary: "Super Admin — Ouvrir un dossier de transfert exceptionnel (L02, DEC-067)",
        responses: { "201": { description: "Dossier ouvert" }, "403": { description: "Super Admin requis" } },
      },
    },
    "/admin/ownership-recovery-cases/{caseId}/approve": {
      post: {
        operationId: "approveOwnershipRecoveryCase",
        summary: "Super Admin — Approuver en double contrôle par 2 admins distincts (L02, DEC-067)",
        responses: { "200": { description: "1re ou 2e approbation appliquée" }, "403": { description: "Même admin ou non-admin" } },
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
