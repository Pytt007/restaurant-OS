import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { API_ERROR_CODES } from "../src/api.ts";

/**
 * Génère la spécification OpenAPI 3.1.0 de /api/v1 (Lots 0 à 14 + UAT + UX-01 à UX-04).
 */
const openapiSpec = {
  openapi: "3.1.0",
  info: {
    title: "Restaurant OS API",
    version: "1.14.0-web-audit-freeze",
    description:
      "Contrat REST versionné /api/v1 (Lots 0 à 14 + UAT + UX-01 à UX-04 : auth/2FA, tenants RLS, RBAC/invitations/transfert, services/horaires/zones/tables/disponibilités, éditeur interactif de plan de salle 2D versionné /floor-layout, moteur de réservation transactionnel & replanification atomique /reschedule, site public & widget Pro/Premium CORS/CSP, dashboard opérationnel, calendrier, abonnements/cycles/grâce/quotas, commandes, simulateur local Jèko, webhooks HMAC signés, registre de facturation FNE, parcours commerciaux upgrade/downgrade, Super Administration Financière SaaS, outbox transactionnelle notifications, rappels uniques et simulateur e-mail local, portabilité import CSV/XLSX & export ZIP, CRM clients, rapports Premium privés/partagés/readonly & export CSV sécurisé, journal d'audit Premium append-only et Super Administration Opérationnelle lecture seule). Conforme à Restaurant OS V4.2 (DEC-001 à DEC-090) et aux décisions complémentaires UX-01 à UX-04.",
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
    "/invitations/preview": {
      post: {
        operationId: "previewInvitation",
        summary: "Prévisualiser une invitation via en-tête X-Invitation-Token sans fuite de jeton ni PII brute (P0-2)",
        parameters: [
          {
            name: "X-Invitation-Token",
            in: "header",
            required: true,
            schema: { type: "string", minLength: 16, maxLength: 256 },
          },
        ],
        responses: {
          "200": { description: "Statut d'invitation (valid, expired, used, revoked, not_found) et destinataire masqué (Cache-Control: no-store)" },
        },
      },
    },
    "/invitations/accept": {
      post: {
        operationId: "acceptInvitationByHeader",
        summary: "Accepter une invitation authentifiée via en-tête X-Invitation-Token sans exposer le jeton en URL, avec contrôle atomique de siège et bascule du contexte actif (P0-2, DEC-023)",
        parameters: [
          {
            name: "X-Invitation-Token",
            in: "header",
            required: true,
            schema: { type: "string", minLength: 16, maxLength: 256 },
          },
        ],
        responses: {
          "200": { description: "Membre activé et restaurant défini comme contexte actif" },
          "401": { description: "Authentification requise (AUTH_REQUIRED)" },
          "403": { description: "Compte connecté ne correspondant pas au destinataire (FORBIDDEN)" },
          "409": { description: "Invitation déjà utilisée ou révoquée (CONFLICT)" },
          "410": { description: "Invitation expirée J+7 (LINK_EXPIRED)" },
          "422": { description: "Quota sièges atteint (BUSINESS_RULE)" },
        },
      },
    },
    "/invitations/{token}/accept": {
      post: {
        operationId: "acceptInvitation",
        summary: "Accepter une invitation authentifiée (route historique compatible, préférer POST /invitations/accept avec en-tête X-Invitation-Token — L02, P0-2)",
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
    "/restaurants/{restaurantId}/schedules": {
      get: {
        operationId: "getRestaurantSchedules",
        summary: "Lire fuseau IANA, services hebdomadaires et exceptions calendaires (L03, DEC-062, DEC-064)",
        responses: { "200": { description: "Configuration horaires" }, "403": { description: "table:read requis" } },
      },
      put: {
        operationId: "putRestaurantSchedules",
        summary: "Mettre à jour atomiquement fuseau IANA, services (y compris passages à minuit) et exceptions (L03)",
        responses: { "200": { description: "Horaires enregistrés" }, "403": { description: "schedule:write requis" } },
      },
    },
    "/restaurants/{restaurantId}/zones": {
      get: {
        operationId: "listZones",
        summary: "Lister les zones actives/inactives et les limites du plan (Starter = 1 zone) (L03)",
        responses: { "200": { description: "Liste des zones" } },
      },
      post: {
        operationId: "createZone",
        summary: "Créer une zone de salle avec contrôle transactionnel Starter 1 zone max (L03, DEC-009)",
        responses: { "201": { description: "Zone créée" }, "403": { description: "zone:write requis ou limite Starter atteinte" } },
      },
    },
    "/restaurants/{restaurantId}/zones/{zoneId}": {
      patch: {
        operationId: "updateZone",
        summary: "Modifier ou activer/désactiver une zone (L03)",
        responses: { "200": { description: "Zone mise à jour" }, "403": { description: "zone:write requis ou limite Starter" } },
      },
    },
    "/restaurants/{restaurantId}/zones/{zoneId}/floor-layout": {
      put: {
        operationId: "saveZoneFloorLayout",
        summary:
          "Enregistrer atomiquement la disposition graphique 2D d'une zone (tables, géométrie, éléments décoratifs) avec contrôle optimiste de version (UX-02)",
        description:
          "Transaction PostgreSQL sous FORCE RLS avec verrouillage SELECT ... FOR UPDATE sur la zone et contrôle optimiste `expectedLayoutVersion` contre `zones.layout_version` (incrémenté à chaque sauvegarde). Strictement réservé aux formules Pro et Premium (`canUseFloorPlan2D`, DEC-009) et à la permission `table:write`. Préserve les UUID des tables existantes, désactive sans supprimer les tables liées à des réservations actives, et synchronise atomiquement `zone_floor_elements`.",
        "x-required-permissions": ["table:write"],
        "x-required-plans": ["pro", "premium"],
        parameters: [
          {
            name: "restaurantId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
          {
            name: "zoneId",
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
                required: ["tables"],
                properties: {
                  expectedLayoutVersion: {
                    type: "integer",
                    minimum: 1,
                    description:
                      "Version attendue du plan de salle (`zones.layout_version`). Si différente de la version courante en base, retourne HTTP 409 CONFLICT sans écrasement silencieux.",
                  },
                  planWidth: { type: "integer", minimum: 400, maximum: 5000 },
                  planHeight: { type: "integer", minimum: 300, maximum: 5000 },
                  tables: {
                    type: "array",
                    maxItems: 200,
                    items: {
                      type: "object",
                      required: ["label", "maxCapacity", "posX", "posY"],
                      properties: {
                        id: { type: "string", format: "uuid" },
                        label: { type: "string", minLength: 1, maxLength: 40 },
                        minCapacity: { type: "integer", minimum: 1, maximum: 100, default: 1 },
                        maxCapacity: { type: "integer", minimum: 1, maximum: 100 },
                        isActive: { type: "boolean", default: true },
                        shape: {
                          type: "string",
                          enum: ["rectangle", "square", "round", "oval", "banquet", "bar_counter"],
                          default: "rectangle",
                        },
                        posX: { type: "number", minimum: 0, maximum: 5000 },
                        posY: { type: "number", minimum: 0, maximum: 5000 },
                        width: { type: "number", minimum: 24, maximum: 2000, default: 96 },
                        height: { type: "number", minimum: 24, maximum: 2000, default: 96 },
                        rotation: { type: "number", minimum: -360, maximum: 360, default: 0 },
                        isLocked: { type: "boolean", default: false },
                      },
                    },
                  },
                  elements: {
                    type: "array",
                    maxItems: 300,
                    default: [],
                    items: {
                      type: "object",
                      required: ["kind", "posX", "posY", "width", "height"],
                      properties: {
                        id: { type: "string", format: "uuid" },
                        kind: {
                          type: "string",
                          enum: [
                            "wall",
                            "partition",
                            "entrance",
                            "bar",
                            "kitchen",
                            "pillar",
                            "window",
                            "plant",
                            "terrace_zone",
                            "vip_zone",
                            "stage",
                            "label",
                          ],
                        },
                        label: { type: "string", maxLength: 80, nullable: true },
                        posX: { type: "number", minimum: 0, maximum: 5000 },
                        posY: { type: "number", minimum: 0, maximum: 5000 },
                        width: { type: "number", minimum: 8, maximum: 3000 },
                        height: { type: "number", minimum: 8, maximum: 3000 },
                        rotation: { type: "number", minimum: -360, maximum: 360, default: 0 },
                        isLocked: { type: "boolean", default: false },
                        zIndex: { type: "integer", minimum: -100, maximum: 1000, default: 0 },
                      },
                    },
                  },
                  deletedTableIds: {
                    type: "array",
                    maxItems: 200,
                    default: [],
                    items: { type: "string", format: "uuid" },
                  },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description:
              "Disposition 2D enregistrée atomiquement avec nouvelle `layoutVersion`, listes de tables/éléments persistés et tables archivées/supprimées",
          },
          "400": { description: "Identifiants ou payload JSON invalides (INVALID_INPUT / VALIDATION_ERROR)" },
          "401": { description: "Session absente ou expirée (AUTH_REQUIRED)" },
          "403": {
            description:
              "Permission `table:write` manquante ou formule Starter ne donnant pas accès au plan 2D (FORBIDDEN, DEC-009)",
          },
          "404": { description: "Établissement ou zone introuvable ou hors périmètre tenant (NOT_FOUND)" },
          "409": {
            description:
              "Conflit de version optimiste (`expectedLayoutVersion` obsolète par rapport à `zones.layout_version`) ou doublon de nom de table dans la zone (CONFLICT)",
          },
        },
      },
    },
    "/restaurants/{restaurantId}/dashboard": {
      get: {
        operationId: "getRestaurantDashboard",
        summary:
          "Consulter les indicateurs opérationnels réels du dashboard (KPIs V4.2, flux horaire/journalier, occupation des tables et prochaines arrivées — L06)",
        description:
          "Permission serveur `dashboard:read` obligatoire sous transaction PostgreSQL FORCE RLS. Nettoie inline les demandes pending expirées, respecte le fuseau IANA et les services traversant minuit. Minimisation PII : si l'acteur ne détient pas `reservation:read`, `upcomingArrivals` est vide et aucune identité client n'est exposée.",
        "x-required-permissions": ["dashboard:read"],
        "x-optional-permissions": ["reservation:read", "reservation:create", "table:read"],
        parameters: [
          {
            name: "restaurantId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
          {
            name: "date",
            in: "query",
            required: false,
            description: "Date locale de référence (YYYY-MM-DD, défaut = date locale courante du restaurant).",
            schema: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          },
          {
            name: "serviceId",
            in: "query",
            required: false,
            description: "Filtre optionnel sur un service spécifique.",
            schema: { type: "string", format: "uuid" },
          },
          {
            name: "range",
            in: "query",
            required: false,
            description: "Granularité de la période opérationnelle : journée (`day`) ou semaine lundi-dimanche (`week`).",
            schema: { type: "string", enum: ["day", "week"], default: "day" },
          },
        ],
        responses: {
          "200": {
            description: "Indicateurs opérationnels calculés en direct depuis PostgreSQL",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/DashboardResponse" },
              },
            },
          },
          "400": {
            description: "Paramètre de chemin ou de requête invalide (INVALID_INPUT)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
          "401": {
            description: "Session absente ou invalide (AUTH_REQUIRED)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
          "403": {
            description: "Permission `dashboard:read` manquante (FORBIDDEN)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
          "404": {
            description: "Restaurant introuvable ou hors périmètre tenant (NOT_FOUND)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
        },
      },
    },
    "/restaurants/{restaurantId}/tables": {
      get: {
        operationId: "listTablesAndFloorConfig",
        summary:
          "Lister tables, coordonnées 2D Pro/Premium, combinaisons explicites, blocs d'occupation et (L06) occupation opérationnelle en direct",
        description:
          "Permission serveur `table:read` obligatoire sous transaction FORCE RLS. Starter expose uniquement la vue liste (`floorPlan2D: false`, `layout2d: null`). Si `includeOccupancy=true` ou `date` est fourni, calcule le statut réel (`free`, `pending`, `occupied`, `blocked`, `inactive`) sur `[début, fin)`. Minimisation PII : si l'acteur n'a pas `reservation:read`, les coordonnées client sont omises (`reservation: null`, `activeReservations: []`).",
        "x-required-permissions": ["table:read"],
        "x-optional-permissions": ["table:write", "zone:write", "reservation:read", "reservation:reassign", "reservation:seat"],
        parameters: [
          {
            name: "restaurantId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
          {
            name: "includeOccupancy",
            in: "query",
            required: false,
            description: "Inclut le calcul d'occupation opérationnelle L06 (`true` ou `1`).",
            schema: { type: "string", enum: ["true", "1", "false", "0"] },
          },
          {
            name: "date",
            in: "query",
            required: false,
            description: "Date locale de service (YYYY-MM-DD) ; active implicitement le calcul d'occupation.",
            schema: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          },
          {
            name: "serviceId",
            in: "query",
            required: false,
            description: "Filtre d'occupation sur un service précis (gère les passages à minuit).",
            schema: { type: "string", format: "uuid" },
          },
          {
            name: "time",
            in: "query",
            required: false,
            description: "Créneau local précis `HH:MM` pour sonder l'occupation sur `[t, t + 15 min)`.",
            schema: { type: "string", pattern: "^([01]\\d|2[0-3]):[0-5]\\d$" },
          },
        ],
        responses: {
          "200": {
            description: "Configuration de salle et occupation opérationnelle optionnelle",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/TablesFloorResponse" },
              },
            },
          },
          "400": {
            description: "Identifiant ou paramètre de requête invalide (INVALID_INPUT)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
          "401": {
            description: "Session absente (AUTH_REQUIRED)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
          "403": {
            description: "Permission `table:read` requise (FORBIDDEN)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
          "404": {
            description: "Restaurant introuvable ou hors périmètre tenant (NOT_FOUND)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
        },
      },
      post: {
        operationId: "createDiningTable",
        summary: "Créer une table avec capacités min/max et coordonnées 2D optionnelles Pro/Premium (L03)",
        responses: { "201": { description: "Table créée" }, "403": { description: "table:write requis ou 2D interdit sur Starter" } },
      },
    },
    "/restaurants/{restaurantId}/tables/{tableId}": {
      patch: {
        operationId: "updateDiningTable",
        summary: "Modifier capacités, zone, statut actif ou coordonnées 2D Pro/Premium d'une table (L03)",
        responses: { "200": { description: "Table mise à jour" } },
      },
    },
    "/restaurants/{restaurantId}/table-combinations": {
      post: {
        operationId: "createTableCombination",
        summary: "Créer une combinaison explicite de tables actives (L03, DEC-063)",
        responses: { "201": { description: "Combinaison créée" }, "422": { description: "Capacité ou tables membres invalides" } },
      },
    },
    "/restaurants/{restaurantId}/table-combinations/{combinationId}": {
      patch: {
        operationId: "updateTableCombination",
        summary: "Modifier ou désactiver une combinaison de tables (L03)",
        responses: { "200": { description: "Combinaison mise à jour" } },
      },
    },
    "/restaurants/{restaurantId}/occupancy-blocks": {
      post: {
        operationId: "createOccupancyBlock",
        summary: "Poser un bloc d'occupation [début, fin) avec exclusion GiST PostgreSQL anti-chevauchement (L03, DEC-064)",
        responses: { "201": { description: "Bloc posé" }, "409": { description: "Chevauchement détecté" } },
      },
    },
    "/restaurants/{restaurantId}/occupancy-blocks/{blockId}": {
      delete: {
        operationId: "releaseOccupancyBlock",
        summary: "Lever un bloc d'occupation manuel (L03)",
        responses: { "200": { description: "Bloc libéré" } },
      },
    },
    "/restaurants/{restaurantId}/availability": {
      get: {
        operationId: "getRestaurantAvailability",
        summary: "Calculer les créneaux disponibles [début, fin) pour vérification opérationnelle et replanification (L03, DEC-062, RES-003)",
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "date", in: "query", required: true, schema: { type: "string", format: "date" } },
          { name: "partySize", in: "query", required: true, schema: { type: "integer", minimum: 1, maximum: 200 } },
          { name: "zoneId", in: "query", required: false, schema: { type: "string", format: "uuid" } },
          { name: "excludeReservationId", in: "query", required: false, schema: { type: "string", format: "uuid" }, description: "Exclut temporairement l'allocation d'une réservation existante lors du calcul de créneaux de replanification (staff uniquement)." },
        ],
        responses: { "200": { description: "Créneaux calculés" } },
      },
    },
    "/public/restaurants/{slug}": {
      get: {
        operationId: "getPublicRestaurantProfile",
        summary: "Consulter les métadonnées publiques d'un restaurant (nom, fuseau, horaires publics, éligibilité widget — L05, 04_Contrats_API.md §B)",
        responses: { "200": { description: "Profil public minimisé" }, "404": { description: "Établissement introuvable" } },
      },
    },
    "/public/restaurants/{slug}/widget-policy": {
      get: {
        operationId: "getPublicWidgetPolicy",
        summary: "Lire la politique CSP frame-ancestors du widget sans PII (L05, DEC-009)",
        responses: { "200": { description: "Politique widget" }, "404": { description: "Établissement introuvable" } },
      },
    },
    "/restaurants/{restaurantId}/widget-settings": {
      get: {
        operationId: "getRestaurantWidgetSettings",
        summary: "Consulter les origines autorisées du widget intégrable et la description publique (L05)",
        responses: { "200": { description: "Configuration widget" } },
      },
      put: {
        operationId: "updateRestaurantWidgetSettings",
        summary: "Configurer les origines autorisées CORS/CSP du widget (Pro/Premium uniquement, Starter 403 — L05, DEC-009)",
        responses: { "200": { description: "Configuration enregistrée" }, "403": { description: "Starter non éligible ou permission manquante" } },
      },
    },
    "/public/restaurants/{slug}/availability": {
      get: {
        operationId: "getPublicRestaurantAvailability",
        summary: "Calcul public lecture seule des disponibilités sans exposition PII ni IDs de tables (L03, DEC-062)",
        responses: { "200": { description: "Créneaux publics" }, "404": { description: "Établissement introuvable" } },
      },
    },
    "/public/restaurants/{slug}/reservations": {
      post: {
        operationId: "createPublicReservation",
        summary: "Créer une réservation sans compte client avec allocation atomique, quota Starter, Idempotency-Key et lien privé SHA-256 (L04, RES-001..003, QUOTA-001)",
        responses: { "201": { description: "Réservation créée" }, "409": { description: "Conflit table ou idempotence" }, "422": { description: "Règle métier ou quota Starter atteint" } },
      },
    },
    "/public/reservations/{reference}": {
      get: {
        operationId: "getPublicReservationByToken",
        summary: "Consulter une réservation via jeton privé unique (L04, DEC-069)",
        responses: { "200": { description: "Détails minimisés" }, "404": { description: "Inconnu" }, "410": { description: "Lien révoqué ou expiré" } },
      },
    },
    "/public/reservations/{reference}/cancel": {
      post: {
        operationId: "cancelPublicReservationByToken",
        summary: "Annuler une réservation via lien privé selon seuil 0/2/6/24h inclusif (L04, RES-004, RES-005, QUOTA-003)",
        responses: { "200": { description: "Réservation annulée" }, "410": { description: "Lien expiré/révoqué" }, "422": { description: "Hors délai d'annulation" } },
      },
    },
    "/public/reservations/recovery-requests": {
      post: {
        operationId: "requestPrivateLinkRecovery",
        summary: "Déposer une demande générique de récupération sans révéler l'existence d'une réservation (L04, DEC-038, SEC-007)",
        responses: { "202": { description: "Accusé de réception générique" } },
      },
    },
    "/restaurants/{restaurantId}/reservations": {
      get: {
        operationId: "listRestaurantReservations",
        summary:
          "Lister et filtrer les réservations du restaurant (date, plage semaine, service, zone, statut, recherche) et le quota Starter (L04 / L06)",
        description:
          "Permission serveur `reservation:read` obligatoire sous transaction FORCE RLS. Nettoie inline les demandes pending expirées. Respecte le fuseau IANA et les services traversant minuit lorsque `date` est fourni.",
        "x-required-permissions": ["reservation:read"],
        parameters: [
          {
            name: "restaurantId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
          {
            name: "date",
            in: "query",
            required: false,
            description: "Journée opérationnelle locale (YYYY-MM-DD, inclut les services nocturnes traversant minuit).",
            schema: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          },
          {
            name: "dateFrom",
            in: "query",
            required: false,
            description: "Borne locale de début (YYYY-MM-DD, vue semaine calendrier).",
            schema: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          },
          {
            name: "dateTo",
            in: "query",
            required: false,
            description: "Borne locale de fin inclusive (YYYY-MM-DD, vue semaine calendrier).",
            schema: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          },
          {
            name: "serviceId",
            in: "query",
            required: false,
            schema: { type: "string", format: "uuid" },
          },
          {
            name: "zoneId",
            in: "query",
            required: false,
            description: "Filtre sur les réservations allouées à au moins une table de la zone.",
            schema: { type: "string", format: "uuid" },
          },
          {
            name: "state",
            in: "query",
            required: false,
            description: "Filtre sur un état précis, `active` (pending/confirmed/checked_in/seated) ou `all`.",
            schema: {
              type: "string",
              enum: [
                "all",
                "active",
                "pending",
                "confirmed",
                "rejected",
                "expired",
                "canceled",
                "checked_in",
                "seated",
                "completed",
                "no_show",
              ],
            },
          },
          {
            name: "search",
            in: "query",
            required: false,
            description: "Recherche insensible à la casse sur référence publique, nom, téléphone ou e-mail client.",
            schema: { type: "string", maxLength: 120 },
          },
          {
            name: "limit",
            in: "query",
            required: false,
            schema: { type: "integer", minimum: 1, maximum: 200, default: 50 },
          },
        ],
        responses: {
          "200": {
            description: "Liste filtrée des réservations, quota Starter et permissions acteur",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ReservationsListResponse" },
              },
            },
          },
          "400": {
            description: "Paramètres de filtrage invalides (INVALID_INPUT)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
          "401": {
            description: "Session absente (AUTH_REQUIRED)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
          "403": {
            description: "Permission `reservation:read` requise (FORBIDDEN)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
          "404": {
            description: "Restaurant introuvable ou hors périmètre tenant (NOT_FOUND)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
        },
      },
      post: {
        operationId: "createStaffReservation",
        summary: "Créer une réservation côté staff avec Idempotency-Key, allocation atomique et quota Starter (L04)",
        "x-required-permissions": ["reservation:create"],
        responses: { "201": { description: "Réservation créée" }, "409": { description: "Conflit occupation/idempotence" } },
      },
    },
    "/restaurants/{restaurantId}/reservations/{reservationId}": {
      get: {
        operationId: "getRestaurantReservation",
        summary: "Lire le détail complet et l'historique append-only des événements expurgés d'une réservation (L04 / L06)",
        description:
          "Permission serveur `reservation:read` obligatoire sous transaction FORCE RLS. N'expose jamais de jeton privé en clair ni son hash SHA-256.",
        "x-required-permissions": ["reservation:read"],
        parameters: [
          {
            name: "restaurantId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
          {
            name: "reservationId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": {
            description: "Détail de la réservation et historique chronologique `events` avec `metadataRedacted`",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ReservationDetailResponse" },
              },
            },
          },
          "400": {
            description: "Identifiants invalides (INVALID_INPUT)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
          "401": {
            description: "Session absente (AUTH_REQUIRED)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
          "403": {
            description: "Permission `reservation:read` requise (FORBIDDEN)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
          "404": {
            description: "Réservation ou restaurant inaccessible (NOT_FOUND)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } },
          },
        },
      },
      patch: {
        operationId: "updateRestaurantReservation",
        summary: "Modifier couverts et/ou notes d'une réservation avec expectedVersion (L04, RES-009). La modification de startsAt est interdite (422 BUSINESS_RULE) : utiliser POST /reschedule.",
        "x-required-permissions": ["reservation:update"],
        responses: {
          "200": { description: "Réservation modifiée" },
          "409": { description: "Conflit version ou occupation" },
          "422": { description: "Tentative de modification de startsAt via PATCH ou règle métier violée (BUSINESS_RULE)" },
        },
      },
    },
    "/restaurants/{restaurantId}/reservations/{reservationId}/reschedule": {
      post: {
        operationId: "rescheduleRestaurantReservation",
        summary: "Replanifier atomiquement la date/heure (et optionnellement couverts/zone/table) d'une réservation pending ou confirmed",
        description:
          "Transaction PostgreSQL atomique avec expectedVersion, Idempotency-Key optionnelle, évaluation multi-fenêtres (chevauchements & passage minuit), allocation sous SAVEPOINT + btree_gist, conservation de l'ID/référence/historique/lien privé (expiration recalée à newStartsAt + 24h), annulation/reprogrammation des rappels, notification locale reservation_modified, journal d'audit Premium avant/après et zéro consommation supplémentaire du quota Starter.",
        "x-required-permissions": ["reservation:update"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "reservationId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "Idempotency-Key", in: "header", required: false, schema: { type: "string", minLength: 4, maxLength: 128 } },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["expectedVersion", "startsAt"],
                properties: {
                  expectedVersion: { type: "integer", minimum: 1 },
                  startsAt: { type: "string", format: "date-time" },
                  partySize: { type: "integer", minimum: 1, maximum: 200 },
                  preferredZoneId: { type: "string", format: "uuid" },
                  preferredTableId: { type: "string", format: "uuid" },
                  reason: { type: "string", maxLength: 250 },
                },
              },
            },
          },
        },
        responses: {
          "200": { description: "Réservation replanifiée atomiquement (idempotentReplay possible)" },
          "400": { description: "Identifiants ou payload JSON invalides (INVALID_INPUT / VALIDATION_ERROR)" },
          "401": { description: "Authentification requise (AUTH_REQUIRED)" },
          "403": { description: "Permission reservation:update manquante ou établissement suspendu/fermé (FORBIDDEN)" },
          "404": { description: "Réservation ou établissement inaccessible (NOT_FOUND)" },
          "409": { description: "Conflit version optimiste, occupation GiST ou payload d'idempotence (CONFLICT / OCCUPANCY_CONFLICT)" },
          "422": { description: "État non éligible (hors pending/confirmed) ou créneau hors règles métier (BUSINESS_RULE)" },
        },
      },
    },
    "/restaurants/{restaurantId}/reservations/{reservationId}/confirm": {
      post: {
        operationId: "confirmReservation",
        summary: "Confirmer une réservation pending avant expires_at (exclusif) avec expectedVersion (L04, RES-007)",
        responses: { "200": { description: "Confirmée" }, "409": { description: "Conflit version" }, "422": { description: "Expirée ou état invalide" } },
      },
    },
    "/restaurants/{restaurantId}/reservations/{reservationId}/reject": {
      post: {
        operationId: "rejectReservation",
        summary: "Refuser une réservation pending et libérer allocation + réserve Starter (L04, QUOTA-002)",
        responses: { "200": { description: "Refusée" } },
      },
    },
    "/restaurants/{restaurantId}/reservations/{reservationId}/cancel": {
      post: {
        operationId: "cancelRestaurantReservation",
        summary: "Annuler une réservation côté staff : libère tables, conserve unité Starter consommée (L04, QUOTA-003)",
        responses: { "200": { description: "Annulée" } },
      },
    },
    "/restaurants/{restaurantId}/reservations/{reservationId}/check-in": {
      post: {
        operationId: "checkInReservation",
        summary: "Enregistrer l'arrivée du client (confirmed -> checked_in) (L04)",
        responses: { "200": { description: "Arrivée enregistrée" } },
      },
    },
    "/restaurants/{restaurantId}/reservations/{reservationId}/seat": {
      post: {
        operationId: "seatReservation",
        summary: "Placer à table (checked_in -> seated) avec réaffectation optionnelle contrôlée (L04)",
        responses: { "200": { description: "Placé à table" } },
      },
    },
    "/restaurants/{restaurantId}/reservations/{reservationId}/complete": {
      post: {
        operationId: "completeReservation",
        summary: "Clôturer le service (seated/confirmed -> completed) (L04)",
        responses: { "200": { description: "Terminée" } },
      },
    },
    "/restaurants/{restaurantId}/reservations/{reservationId}/no-show": {
      post: {
        operationId: "markReservationNoShow",
        summary: "Marquer non présentation (confirmed/checked_in -> no_show) (L04)",
        responses: { "200": { description: "No-show enregistré" } },
      },
    },
    "/restaurants/{restaurantId}/reservations/{reservationId}/reassign": {
      post: {
        operationId: "reassignReservation",
        summary: "Réaffecter atomiquement zone/table avec SAVEPOINT préservant l'ancien hold en cas de conflit (L04, RES-009). Rejette 422 si la table cible est identique à l'unique table actuelle.",
        responses: {
          "200": { description: "Réaffectée" },
          "409": { description: "Conflit version ou occupation" },
          "422": { description: "Réaffectation no-op vers la même table ou règle métier violée (BUSINESS_RULE)" },
        },
      },
    },
    "/restaurants/{restaurantId}/reservations/{reservationId}/reissue-link": {
      post: {
        operationId: "reissueReservationLink",
        summary: "Réémettre atomiquement un nouveau lien privé après double vérification canal + preuve secondaire (L04, SEC-007..009)",
        responses: { "200": { description: "Nouveau lien émis, ancien 410 immédiat" }, "403": { description: "Preuve insuffisante" }, "409": { description: "Conflit version/idempotence" } },
      },
    },
    "/restaurants/{restaurantId}/subscription": {
      get: {
        operationId: "getRestaurantSubscription",
        summary: "Consulter l'état commercial, la formule effective, les droits, les usages et le catalogue V4.2 (L07)",
        description:
          "Évalue inline l'horloge serveur (essai 14j, grâce 72h, descente programmée impayée DEC-052, mode restreint, cycle futur prépayé DEC-048) et retourne les usages réels PostgreSQL ainsi que le catalogue sans tarifs hypothétiques (DEC-076).",
        "x-required-permissions": ["dashboard:read", "billing:change"],
        parameters: [
          {
            name: "restaurantId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": {
            description: "Vue complète de l'abonnement et des droits effectifs",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/SubscriptionOverviewResponse" },
              },
            },
          },
          "400": { description: "Identifiant restaurant invalide", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "401": { description: "Session absente ou invalide", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "403": { description: "Permission dashboard:read ou billing:change requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Restaurant inaccessible ou hors tenant (isolation RLS)", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
    },
    "/restaurants/{restaurantId}/subscription/cycles": {
      get: {
        operationId: "getRestaurantSubscriptionCycles",
        summary: "Consulter l'historique des cycles mensuels et le journal immuable des transitions d'abonnement (L07)",
        description:
          "Strictement réservé au propriétaire principal détenant la permission protégée `billing:change` (DEC-039).",
        "x-required-permissions": ["billing:change"],
        parameters: [
          {
            name: "restaurantId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": {
            description: "Cycles d'abonnement et événements append-only",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/SubscriptionCyclesResponse" },
              },
            },
          },
          "400": { description: "Identifiant restaurant invalide", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "401": { description: "Session absente ou invalide", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "403": { description: "Permission protégée billing:change (propriétaire principal) requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Restaurant inaccessible ou hors tenant", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
    },
    "/restaurants/{restaurantId}/activate": {
      post: {
        operationId: "activateRestaurant",
        summary: "Activer un établissement configuré et déclencher atomiquement l'essai Pro 14 jours (1 par organisation — L07)",
        description:
          "Strictement réservé au propriétaire principal (`billing:change`). Requiert au moins 1 service actif, 1 zone active et 1 table active (`PLAN-001`). Verrouille l'organisation `FOR UPDATE` pour garantir strictement 1 seul essai Pro 14 jours par organisation (`PLAN-002`, `PLAN-003`, `DEC-016`).",
        "x-required-permissions": ["billing:change"],
        parameters: [
          {
            name: "restaurantId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        requestBody: {
          required: false,
          content: {
            "application/json": {
              schema: { type: "object", additionalProperties: false },
            },
          },
        },
        responses: {
          "200": {
            description: "Établissement activé (essai Pro 14j accordé ou mode restreint si essai organisation déjà consommé)",
            content: {
              "application/json": {
                schema: { $ref: "#/components/schemas/ActivateRestaurantResponse" },
              },
            },
          },
          "400": { description: "Requête invalide", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "401": { description: "Session absente ou invalide", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "403": { description: "Réservé au propriétaire principal (billing:change)", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Restaurant inaccessible ou hors tenant", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "409": { description: "Établissement déjà activé", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "422": { description: "Configuration minimale incomplète (horaires/zone/table requis)", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
    },
    "/restaurants/{restaurantId}/subscription/renewal-order": {
      post: {
        operationId: "createRenewalOrder",
        summary: "Créer une commande de renouvellement / régularisation via simulateur local Jèko (L08)",
        description:
          "Strictement réservé au propriétaire principal (`billing:change`). Exige `Idempotency-Key` et `clientAcknowledged: true`. Refuse tout tarif non approuvé (DEC-076), tout 2e cycle futur prépayé (DEC-048 / PLAN-010) et tout retard multi-cycles relevant d'une régularisation admin (DEC-028 / PAY-005).",
        "x-required-permissions": ["billing:change"],
        parameters: [
          {
            name: "restaurantId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
          {
            name: "Idempotency-Key",
            in: "header",
            required: true,
            schema: { type: "string", minLength: 4, maxLength: 128 },
          },
        ],
        requestBody: {
          required: true,
          content: {
            "application/json": {
              schema: {
                type: "object",
                required: ["clientAcknowledged"],
                properties: {
                  planCode: { type: "string", enum: ["starter", "pro", "premium"] },
                  clientAcknowledged: { type: "boolean", enum: [true] },
                },
              },
            },
          },
        },
        responses: {
          "200": {
            description: "Rejeu idempotent d'une commande déjà initialisée",
            content: { "application/json": { schema: { $ref: "#/components/schemas/CreateRenewalOrderResponse" } } },
          },
          "201": {
            description: "Commande initialisée en état pending auprès du simulateur local Jèko",
            content: { "application/json": { schema: { $ref: "#/components/schemas/CreateRenewalOrderResponse" } } },
          },
          "400": { description: "Requête ou Idempotency-Key invalide", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "401": { description: "Session absente ou invalide", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "403": { description: "Permission protégée billing:change requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Restaurant hors tenant ou introuvable", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "409": { description: "Conflit idempotence, commande ouverte ou cycle futur déjà prépayé (PLAN-010)", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "422": { description: "Tarif non approuvé (DEC-076), retard multi-cycles (PAY-005) ou règle métier", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "503": { description: "Adaptateur paiement réel volontairement bloqué (DEC-060)", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
    },
    "/restaurants/{restaurantId}/orders": {
      get: {
        operationId: "listRestaurantOrders",
        summary: "Consulter l'historique des commandes, tentatives de paiement et documents de facturation (L08)",
        "x-required-permissions": ["billing:change"],
        parameters: [
          {
            name: "restaurantId",
            in: "path",
            required: true,
            schema: { type: "string", format: "uuid" },
          },
        ],
        responses: {
          "200": {
            description: "Historique des commandes et registre de facturation (statut FNE)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/OrdersListResponse" } } },
          },
          "401": { description: "Session requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "403": { description: "Permission protégée billing:change requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Restaurant inaccessible", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
    },
    "/restaurants/{restaurantId}/orders/{orderId}": {
      get: {
        operationId: "getRestaurantOrderDetail",
        summary: "Consulter l'état serveur vérifié d'une commande et réconcilier en lecture seule (L08, PAY-004)",
        "x-required-permissions": ["billing:change"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "orderId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          {
            name: "reconcile",
            in: "query",
            required: false,
            schema: { type: "string", enum: ["true", "1", "false", "0"] },
          },
        ],
        responses: {
          "200": {
            description: "Détail complet de la commande, tentatives, journal et document de facturation",
            content: { "application/json": { schema: { $ref: "#/components/schemas/OrderDetailResponse" } } },
          },
          "401": { description: "Session requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "403": { description: "Permission protégée billing:change requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Commande ou restaurant introuvable", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
    },
    "/restaurants/{restaurantId}/orders/{orderId}/cancel": {
      post: {
        operationId: "cancelRestaurantOrder",
        summary: "Annuler une commande encore ouverte (`created` ou `pending`) (L08)",
        "x-required-permissions": ["billing:change"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "orderId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Commande annulée" },
          "401": { description: "Session requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "403": { description: "Permission protégée billing:change requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Commande introuvable", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "422": { description: "Transition d'annulation interdite", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
    },
    "/providers/jeko/webhook": {
      post: {
        operationId: "receiveJekoWebhook",
        summary: "Recevoir et rapprocher un webhook paiement signé (protocole HMAC simulateur local L08, PAY-001..003)",
        description:
          "En Lot 8, strictement confiné aux environnements autorisés `local` et `test` (fail-closed 503 sinon). Vérifie la signature HMAC-SHA256 du simulateur local sur le corps brut exact (`x-jeko-signature` — protocole simulateur non présumé identique au format final Jèko), déduplique par `UNIQUE(provider, external_event_id)`, confirme via GET serveur simulateur et impute le cycle d'abonnement dans une unique transaction atomique.",
        parameters: [
          {
            name: "x-jeko-signature",
            in: "header",
            required: true,
            schema: { type: "string" },
          },
          {
            name: "x-jeko-timestamp",
            in: "header",
            required: false,
            schema: { type: "string" },
          },
        ],
        responses: {
          "200": {
            description: "Événement traité, dupliqué ignoré, hors ordre ignoré ou placé en rapprochement",
            content: { "application/json": { schema: { $ref: "#/components/schemas/WebhookProcessResponse" } } },
          },
          "400": { description: "Schéma JSON ou horodatage anti-rejeu invalide", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "401": { description: "Signature HMAC invalide (PAY-001)", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Référence paiement inconnue", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "409": { description: "Conflit d'invariant de cycle (ex. prépaiement concurrent)", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
    },
    "/restaurants/{restaurantId}/subscription/upgrade-order": {
      post: {
        operationId: "createUpgradeOrder",
        summary: "Créer une commande d'upgrade immédiat sans prorata via simulateur local (L09 — PLAN-011, PLAN-012)",
        "x-required-permissions": ["billing:change"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", minLength: 4, maxLength: 128 } },
        ],
        responses: {
          "200": { description: "Rejeu idempotent", content: { "application/json": { schema: { $ref: "#/components/schemas/CreateRenewalOrderResponse" } } } },
          "201": { description: "Commande d'upgrade initialisée", content: { "application/json": { schema: { $ref: "#/components/schemas/CreateRenewalOrderResponse" } } } },
          "400": { description: "Entrée invalide", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "401": { description: "Authentification requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "403": { description: "Permission protégée billing:change requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Restaurant introuvable", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "409": { description: "Conflit cycle futur prépayé (DEC-049/PLAN-012) ou commande ouverte", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "422": { description: "Tarif non approuvé (DEC-076) ou cible non supérieure", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "503": { description: "Simulateur bloqué hors local/test", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
    },
    "/restaurants/{restaurantId}/subscription/regularization-order": {
      post: {
        operationId: "createAdminRegularizationOrder",
        summary: "Créer une commande de reprise après accord propriétaire sur dossier financier SaaS (L09 — DEC-028, DEC-058, DEC-059)",
        "x-required-permissions": ["billing:change"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", minLength: 4, maxLength: 128 } },
        ],
        responses: {
          "200": { description: "Rejeu idempotent", content: { "application/json": { schema: { $ref: "#/components/schemas/CreateRenewalOrderResponse" } } } },
          "201": { description: "Commande de reprise initialisée", content: { "application/json": { schema: { $ref: "#/components/schemas/CreateRenewalOrderResponse" } } } },
          "401": { description: "Authentification requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "403": { description: "Permission billing:change requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Dossier ou restaurant introuvable", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "409": { description: "Commande déjà ouverte", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "422": { description: "Dossier non approuvé par le propriétaire ou tarif non approuvé (DEC-076)", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "503": { description: "Simulateur bloqué hors local/test", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
    },
    "/restaurants/{restaurantId}/subscription/downgrade-request": {
      get: {
        operationId: "getDowngradeOverview",
        summary: "Prévisualiser les impacts d'une descente de formule (sièges, zones, réservations futures — L09)",
        "x-required-permissions": ["billing:change"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Aperçu des impacts et demande programmée", content: { "application/json": { schema: { $ref: "#/components/schemas/DowngradeOverviewResponse" } } } },
          "401": { description: "Authentification requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "403": { description: "Permission billing:change requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Restaurant introuvable", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
      post: {
        operationId: "scheduleDowngrade",
        summary: "Programmer une descente de formule à la fin du cycle courant (L09 — PLAN-013, PLAN-014, DEC-029..053)",
        "x-required-permissions": ["billing:change"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", minLength: 4, maxLength: 128 } },
        ],
        responses: {
          "200": { description: "Rejeu idempotent", content: { "application/json": { schema: { $ref: "#/components/schemas/ScheduleDowngradeResponse" } } } },
          "201": { description: "Descente programmée", content: { "application/json": { schema: { $ref: "#/components/schemas/ScheduleDowngradeResponse" } } } },
          "401": { description: "Authentification requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "403": { description: "Permission billing:change requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Restaurant introuvable", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "409": { description: "Cycle futur prépayé (DEC-049) ou descente déjà programmée", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "422": { description: "Préconditions non satisfaites (réservations futures en zone désactivée PLAN-013, plafond sièges/zones)", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
    },
    "/restaurants/{restaurantId}/subscription/downgrade-request/cancel": {
      post: {
        operationId: "cancelScheduledDowngrade",
        summary: "Annuler une descente de formule programmée avant son échéance (L09)",
        "x-required-permissions": ["billing:change"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Descente annulée" },
          "401": { description: "Authentification requise" },
          "403": { description: "Permission billing:change requise" },
          "404": { description: "Aucune descente programmée" },
        },
      },
    },
    "/restaurants/{restaurantId}/financial-resolutions": {
      get: {
        operationId: "listTenantFinancialResolutions",
        summary: "Consulter les dossiers de résolution financière propres au restaurant (L09 — DEC-059)",
        "x-required-permissions": ["billing:change"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Liste des dossiers du restaurant", content: { "application/json": { schema: { $ref: "#/components/schemas/FinancialResolutionsListResponse" } } } },
          "401": { description: "Authentification requise" },
          "403": { description: "Permission billing:change requise" },
          "404": { description: "Restaurant introuvable" },
        },
      },
    },
    "/restaurants/{restaurantId}/financial-resolutions/{resolutionId}/acknowledge": {
      post: {
        operationId: "acknowledgeTenantFinancialResolution",
        summary: "Enregistrer l'accord explicite du propriétaire sur une proposition financière SaaS (L09 — DEC-059)",
        "x-required-permissions": ["billing:change"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "resolutionId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Accord propriétaire enregistré" },
          "401": { description: "Authentification requise" },
          "403": { description: "Permission billing:change requise" },
          "404": { description: "Dossier introuvable" },
          "422": { description: "Transition non autorisée" },
        },
      },
    },
    "/admin/financial-resolutions": {
      get: {
        operationId: "listAdminFinancialResolutions",
        summary: "Super Administration Financière SaaS — Lister dossiers financiers et états commerciaux (L09)",
        "x-required-permissions": ["saas_admin"],
        responses: {
          "200": { description: "Console Super Admin Finance", content: { "application/json": { schema: { $ref: "#/components/schemas/AdminFinancialResolutionsResponse" } } } },
          "401": { description: "Authentification requise" },
          "403": { description: "Réservé aux administrateurs actifs saas_admins" },
        },
      },
      post: {
        operationId: "openAdminFinancialResolution",
        summary: "Super Administration Financière SaaS — Ouvrir un dossier documenté (L09 — DEC-028, DEC-049, DEC-058)",
        "x-required-permissions": ["saas_admin"],
        responses: {
          "201": { description: "Dossier ouvert" },
          "400": { description: "Entrée invalide" },
          "401": { description: "Authentification requise" },
          "403": { description: "Réservé aux administrateurs actifs saas_admins" },
          "404": { description: "Restaurant introuvable" },
        },
      },
    },
    "/admin/financial-resolutions/{resolutionId}/propose": {
      post: {
        operationId: "proposeAdminFinancialResolution",
        summary: "Super Administration Financière SaaS — Émettre une proposition sans activer ni marquer payé (L09 — DEC-059)",
        "x-required-permissions": ["saas_admin"],
        parameters: [
          { name: "resolutionId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Proposition enregistrée" },
          "401": { description: "Authentification requise" },
          "403": { description: "Réservé aux administrateurs actifs saas_admins" },
          "404": { description: "Dossier introuvable" },
          "422": { description: "Transition non autorisée" },
        },
      },
    },
    "/admin/financial-resolutions/{resolutionId}/close": {
      post: {
        operationId: "closeAdminFinancialResolution",
        summary: "Super Administration Financière SaaS — Clôturer un dossier après accord propriétaire (L09 — DEC-059)",
        "x-required-permissions": ["saas_admin"],
        parameters: [
          { name: "resolutionId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Dossier clôturé" },
          "401": { description: "Authentification requise" },
          "403": { description: "Réservé aux administrateurs actifs saas_admins" },
          "404": { description: "Dossier introuvable" },
          "422": { description: "Accord propriétaire ou paiement webhook vérifié manquant" },
        },
      },
    },
    "/restaurants/{restaurantId}/notifications": {
      get: {
        operationId: "listRestaurantNotifications",
        summary: "Consulter l'outbox transactionnelle, les rappels uniques, les statistiques et les incidents d'envoi (L10)",
        description:
          "Permission `dashboard:read` obligatoire sous transaction FORCE RLS. N'expose jamais de secret ni de jeton privé brut.",
        "x-required-permissions": ["dashboard:read"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "state", in: "query", required: false, schema: { type: "string" } },
          { name: "eventType", in: "query", required: false, schema: { type: "string" } },
          { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 50 } },
        ],
        responses: {
          "200": {
            description: "Vue complète outbox, rappels logiques uniques, canaux et incidents techniques",
            content: { "application/json": { schema: { $ref: "#/components/schemas/NotificationsOverviewResponse" } } },
          },
          "400": { description: "Paramètres invalides", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "401": { description: "Authentification requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "403": { description: "Permission dashboard:read requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Restaurant introuvable ou hors tenant", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
    },
    "/restaurants/{restaurantId}/notifications/process": {
      post: {
        operationId: "processRestaurantNotificationOutbox",
        summary: "Exécuter un lot du worker local simulateur (leasing atomique FOR UPDATE SKIP LOCKED + réconciliation uncertain — L10)",
        description:
          "Permission `schedule:write` ou propriétaire requise. Strictement confiné aux environnements APP_ENV=local|test (fail-closed 503 sinon). Aucun envoi réel Brevo/SMS/WhatsApp.",
        "x-required-permissions": ["schedule:write"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": {
            description: "Résultat du traitement du lot et des rapprochements fournisseur",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ProcessNotificationsResponse" } } },
          },
          "400": { description: "Corps invalide", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "401": { description: "Authentification requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "403": { description: "Permission schedule:write ou propriétaire requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Restaurant introuvable", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "503": { description: "Simulateur bloqué hors APP_ENV=local|test (fail-closed)", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
    },
    "/restaurants/{restaurantId}/notifications/reminders/{reservationId}/schedule": {
      post: {
        operationId: "scheduleUniqueReservationReminder",
        summary: "Planifier de manière idempotente l'unique rappel logique d'une réservation (T-24h sinon T-2h sinon aucun — L10, NOTIF-001..003, DEC-033, DEC-087)",
        "x-required-permissions": ["schedule:write"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "reservationId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": {
            description: "Rejeu idempotent ou réservation non éligible (<2h, annulée, import sans opt-in)",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ScheduleReminderResponse" } } },
          },
          "201": {
            description: "Intention de rappel unique et tâche outbox associées créées",
            content: { "application/json": { schema: { $ref: "#/components/schemas/ScheduleReminderResponse" } } },
          },
          "400": { description: "Paramètres invalides", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "401": { description: "Authentification requise", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "403": { description: "Permission insuffisante", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "404": { description: "Réservation ou restaurant introuvable", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
          "422": { description: "Canal WhatsApp désactivé par défaut (DEC-071)", content: { "application/json": { schema: { $ref: "#/components/schemas/ApiErrorEnvelope" } } } },
        },
      },
    },
    "/restaurants/{restaurantId}/data/imports": {
      get: {
        operationId: "listDataImportJobs",
        summary: "Lister l'historique des jobs d'import de portabilité du restaurant (L11 — DEC-081, DEC-082)",
        "x-required-permissions": ["data:import"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Liste des jobs d'import" },
          "401": { description: "AUTH_REQUIRED" },
          "403": { description: "DATA_PORTABILITY_FORBIDDEN (propriétaire principal uniquement)" },
          "404": { description: "NOT_FOUND" },
        },
      },
      post: {
        operationId: "createDataImportJob",
        summary: "Créer un job d'import CSV/XLSX privé (étape 1/6, L11 — DEC-081, DEC-082, DEC-089)",
        "x-required-permissions": ["data:import"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "201": { description: "Job d'import créé" },
          "400": { description: "INVALID_INPUT" },
          "401": { description: "AUTH_REQUIRED" },
          "403": { description: "DATA_PORTABILITY_FORBIDDEN" },
          "404": { description: "NOT_FOUND" },
        },
      },
    },
    "/restaurants/{restaurantId}/data/imports/{jobId}": {
      get: {
        operationId: "getDataImportJob",
        summary: "Consulter le statut, le mapping, la prévisualisation et le compte rendu d'un job d'import (L11 — 04_Contrats §K)",
        "x-required-permissions": ["data:import"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "jobId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Détail du job d'import" },
          "403": { description: "DATA_PORTABILITY_FORBIDDEN" },
          "404": { description: "NOT_FOUND" },
        },
      },
    },
    "/restaurants/{restaurantId}/data/imports/{jobId}/source": {
      put: {
        operationId: "uploadDataImportSource",
        summary: "Téléverser et scanner un fichier CSV UTF-8 ou XLSX sans macro (<= 10 Mo, <= 20 000 lignes, L11 — MIG-003, MIG-004, MIG-028)",
        "x-required-permissions": ["data:import"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "jobId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Source validée et analysée" },
          "400": { description: "INVALID_FILE_FORMAT" },
          "403": { description: "DATA_PORTABILITY_FORBIDDEN" },
          "413": { description: "FILE_TOO_LARGE" },
        },
      },
    },
    "/restaurants/{restaurantId}/data/imports/{jobId}/mapping": {
      put: {
        operationId: "putDataImportMapping",
        summary: "Définir la correspondance en liste blanche des colonnes, du type de données (customers, zones_tables, zone_floor_elements, historical_reservations, future_reservations) et du fuseau source (L11 / RES-01 — DEC-083, MIG-005)",
        "x-required-permissions": ["data:import"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "jobId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Mapping enregistré" },
          "403": { description: "DATA_PORTABILITY_FORBIDDEN" },
          "422": { description: "INVALID_MAPPING" },
        },
      },
    },
    "/restaurants/{restaurantId}/data/imports/{jobId}/preview": {
      post: {
        operationId: "previewDataImportJob",
        summary: "Exécuter un dry-run sans écriture métier et générer previewVersion (L11 — DEC-083, DEC-084, DEC-085)",
        "x-required-permissions": ["data:import"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "jobId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Prévisualisation calculée avec previewVersion" },
          "403": { description: "DATA_PORTABILITY_FORBIDDEN" },
          "422": { description: "INVALID_MAPPING" },
        },
      },
    },
    "/restaurants/{restaurantId}/data/imports/{jobId}/commit": {
      post: {
        operationId: "commitDataImportJob",
        summary: "Valider atomiquement le sous-ensemble explicitement confirmé avec Idempotency-Key + previewVersion (L11 — DEC-084..087, 0 validation partielle silencieuse)",
        "x-required-permissions": ["data:import:commit"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "jobId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "Idempotency-Key", in: "header", required: true, schema: { type: "string", minLength: 4, maxLength: 128 } },
        ],
        responses: {
          "200": { description: "Lot importé atomiquement (0 notification auto)" },
          "403": { description: "DATA_PORTABILITY_FORBIDDEN" },
          "409": { description: "IMPORT_PREVIEW_STALE / STARTER_QUOTA_EXCEEDED / OCCUPANCY_CONFLICT / CONFLICT" },
          "422": { description: "INVALID_ROW / BUSINESS_RULE" },
        },
      },
    },
    "/restaurants/{restaurantId}/data/imports/{jobId}/results": {
      get: {
        operationId: "listDataImportResults",
        summary: "Paginer le rapport ligne à ligne expurgé d'un job d'import (L11 — DEC-090)",
        "x-required-permissions": ["data:import"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "jobId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "cursor", in: "query", required: false, schema: { type: "string" } },
          { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 200, default: 50 } },
        ],
        responses: {
          "200": { description: "Page de résultats ligne à ligne expurgés" },
          "403": { description: "DATA_PORTABILITY_FORBIDDEN" },
          "404": { description: "NOT_FOUND" },
        },
      },
    },
    "/restaurants/{restaurantId}/data/exports": {
      get: {
        operationId: "listDataExportJobs",
        summary: "Lister les exports de portabilité ZIP du restaurant (toutes formules y compris Starter & restricted, L11 — DEC-081)",
        "x-required-permissions": ["data:export"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Historique des archives ZIP" },
          "403": { description: "DATA_PORTABILITY_FORBIDDEN" },
          "404": { description: "NOT_FOUND" },
        },
      },
      post: {
        operationId: "createDataExportJob",
        summary: "Générer une archive ZIP de portabilité (manifest.json + 9 CSV UTF-8 neutralisés incluant zone_floor_elements.csv, 0 secret, L11 / RES-01 — DEC-081, DEC-088)",
        "x-required-permissions": ["data:export"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "201": { description: "Archive ZIP générée et prête" },
          "403": { description: "DATA_PORTABILITY_FORBIDDEN" },
          "404": { description: "NOT_FOUND" },
        },
      },
    },
    "/restaurants/{restaurantId}/data/exports/{jobId}": {
      get: {
        operationId: "getDataExportJob",
        summary: "Consulter le statut, la durée de disponibilité et le manifeste d'un export ZIP (L11 — DEC-088, DEC-089)",
        "x-required-permissions": ["data:export"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "jobId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Métadonnées de l'export ZIP" },
          "403": { description: "DATA_PORTABILITY_FORBIDDEN" },
          "404": { description: "NOT_FOUND" },
        },
      },
    },
    "/restaurants/{restaurantId}/data/exports/{jobId}/download-link": {
      post: {
        operationId: "createDataExportDownloadLink",
        summary: "Générer un lien éphémère de téléchargement (15 min) audité pour le propriétaire (L11 — DEC-089, MIG-023)",
        "x-required-permissions": ["data:export:download"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "jobId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Lien éphémère 15 minutes émis" },
          "403": { description: "DATA_PORTABILITY_FORBIDDEN" },
          "404": { description: "NOT_FOUND" },
          "410": { description: "ARTIFACT_EXPIRED" },
        },
      },
    },
    "/restaurants/{restaurantId}/data/exports/{jobId}/download": {
      get: {
        operationId: "downloadDataExportArtifact",
        summary: "Télécharger l'archive ZIP en vérifiant session propriétaire + hash SHA-256 du jeton éphémère (L11 — MIG-023, MIG-027)",
        "x-required-permissions": ["data:export:download"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "jobId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "token", in: "query", required: false, schema: { type: "string" } },
        ],
        responses: {
          "200": { description: "Flux binaire application/zip" },
          "401": { description: "AUTH_REQUIRED" },
          "403": { description: "DATA_PORTABILITY_FORBIDDEN" },
          "404": { description: "NOT_FOUND" },
          "410": { description: "ARTIFACT_EXPIRED" },
        },
      },
    },
    "/restaurants/{restaurantId}/customers": {
      get: {
        operationId: "listCrmCustomers",
        summary: "Lister les fiches CRM clients minimisées avec statistiques de visites et recherche (L12 — DEC-032)",
        "x-required-permissions": ["customer:read"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "search", in: "query", required: false, schema: { type: "string", maxLength: 120 } },
          { name: "period", in: "query", required: false, schema: { type: "string", enum: ["all", "30d", "90d", "365d"], default: "all" } },
          { name: "cursor", in: "query", required: false, schema: { type: "string" } },
          { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 30 } },
        ],
        responses: {
          "200": { description: "Répertoire CRM minimisé et KPIs" },
          "401": { description: "Authentification requise" },
          "403": { description: "Permission customer:read requise" },
          "404": { description: "Restaurant introuvable" },
        },
      },
      post: {
        operationId: "createCrmCustomer",
        summary: "Créer une fiche client CRM sans fusion automatique risquée (L12 — DEC-032)",
        "x-required-permissions": ["customer:write"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "201": { description: "Fiche client créée" },
          "400": { description: "Entrée invalide" },
          "401": { description: "Authentification requise" },
          "403": { description: "Permission customer:write requise" },
          "409": { description: "Conflit téléphone ou e-mail existant" },
        },
      },
    },
    "/restaurants/{restaurantId}/customers/{customerId}": {
      get: {
        operationId: "getCrmCustomer",
        summary: "Consulter une fiche client CRM et son historique de réservations minimisé (L12)",
        "x-required-permissions": ["customer:read"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "customerId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Fiche client détaillée" },
          "403": { description: "Permission customer:read requise" },
          "404": { description: "Client introuvable" },
        },
      },
      patch: {
        operationId: "updateCrmCustomer",
        summary: "Mettre à jour une fiche client CRM avec journalisation audit expurgée (L12)",
        "x-required-permissions": ["customer:write"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "customerId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Fiche client mise à jour" },
          "400": { description: "Entrée invalide" },
          "403": { description: "Permission customer:write requise" },
          "404": { description: "Client introuvable" },
          "409": { description: "Conflit téléphone ou e-mail déjà associé à un autre client" },
        },
      },
    },
    "/restaurants/{restaurantId}/reports": {
      get: {
        operationId: "listReportsOverview",
        summary: "Consulter les statistiques Pro/Premium et les rapports Premium privés, partagés ou historiques (L12 — REPORT-001..005)",
        "x-required-permissions": ["report:read"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Statistiques et rapports autorisés" },
          "401": { description: "Authentification requise" },
          "403": { description: "Starter bloqué (403) ou permission report:read manquante" },
          "404": { description: "Restaurant introuvable" },
        },
      },
      post: {
        operationId: "createSavedReport",
        summary: "Créer un rapport sauvegardé Premium privé par défaut (L12 — REPORT-001, DEC-040)",
        "x-required-permissions": ["report:create"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "201": { description: "Rapport privé créé" },
          "400": { description: "Configuration invalide" },
          "403": { description: "Réservé au plan Premium (savedAndSharedReports) + permission report:create" },
        },
      },
    },
    "/restaurants/{restaurantId}/reports/{reportId}": {
      get: {
        operationId: "getSavedReport",
        summary: "Consulter un rapport sauvegardé Premium autorisé (privé créateur, partagé actif ou historique owner — L12)",
        "x-required-permissions": ["report:read"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "reportId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Rapport et analytique calculée" },
          "403": { description: "Plan non Premium ou accès non autorisé" },
          "404": { description: "Rapport introuvable ou privé" },
        },
      },
      patch: {
        operationId: "updateSavedReport",
        summary: "Modifier un rapport Premium (créateur actif + report:edit_own + non historical_readonly — L12, REPORT-003/004)",
        "x-required-permissions": ["report:edit_own"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "reportId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Rapport mis à jour" },
          "403": { description: "Destinataire partagé interdit (REPORT-003), rapport historique readonly (REPORT-004) ou permission manquante" },
          "404": { description: "Rapport introuvable" },
          "409": { description: "Conflit de version optimiste" },
        },
      },
    },
    "/restaurants/{restaurantId}/reports/{reportId}/shares": {
      post: {
        operationId: "shareSavedReport",
        summary: "Partager explicitement un rapport Premium en lecture seule avec un collaborateur habilité (L12 — REPORT-002, DEC-045)",
        "x-required-permissions": ["report:share"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "reportId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "201": { description: "Partage créé" },
          "403": { description: "Plan non Premium, destinataire non habilité ou permission report:share manquante" },
          "409": { description: "Partage déjà actif pour ce collaborateur" },
        },
      },
    },
    "/restaurants/{restaurantId}/reports/{reportId}/shares/{shareId}": {
      delete: {
        operationId: "revokeSavedReportShare",
        summary: "Révoquer un partage de rapport Premium (L12 — DEC-050)",
        "x-required-permissions": ["report:share"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "reportId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "shareId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "200": { description: "Partage révoqué" },
          "403": { description: "Permission insuffisante" },
          "404": { description: "Partage introuvable" },
        },
      },
    },
    "/restaurants/{restaurantId}/reports/{reportId}/copy": {
      post: {
        operationId: "copySavedReport",
        summary: "Créer une copie modifiable d'un rapport historique (propriétaire autorisé si créateur parti — L12, REPORT-004, DEC-047)",
        "x-required-permissions": ["report:create"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "reportId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
        ],
        responses: {
          "201": { description: "Copie créée avec nouvel identifiant et référence original_report_id" },
          "403": { description: "Réservé au propriétaire autorisé pour un rapport historique ou au créateur actif" },
          "404": { description: "Rapport introuvable" },
        },
      },
    },
    "/restaurants/{restaurantId}/reports/{reportId}/export": {
      post: {
        operationId: "exportReportCsv",
        summary: "Exporter en CSV UTF-8 neutralisé (report:export distinct de data:export ; reportId='live' admis en Pro — L12, DEC-081)",
        "x-required-permissions": ["report:export"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "reportId", in: "path", required: true, schema: { type: "string" } },
        ],
        responses: {
          "200": { description: "Fichier CSV UTF-8 neutralisé contre l'injection de formules" },
          "403": { description: "Starter bloqué ou permission report:export manquante" },
          "404": { description: "Rapport introuvable" },
        },
      },
    },
    "/restaurants/{restaurantId}/audit": {
      get: {
        operationId: "listPremiumAuditEvents",
        summary: "Consulter le journal d'audit Premium filtré par famille/date/acteur avec pagination bornée (L12 — AUDIT-001..002, DEC-041/051/073)",
        "x-required-permissions": ["audit:read"],
        parameters: [
          { name: "restaurantId", in: "path", required: true, schema: { type: "string", format: "uuid" } },
          { name: "family", in: "query", required: false, schema: { type: "string", enum: ["all", "reservation", "reassignment", "staff", "permissions", "sensitive_settings", "reports", "crm", "saas_admin"], default: "all" } },
          { name: "actorUserId", in: "query", required: false, schema: { type: "string" } },
          { name: "dateFrom", in: "query", required: false, schema: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } },
          { name: "dateTo", in: "query", required: false, schema: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" } },
          { name: "cursor", in: "query", required: false, schema: { type: "string" } },
          { name: "limit", in: "query", required: false, schema: { type: "integer", minimum: 1, maximum: 100, default: 30 } },
        ],
        responses: {
          "200": { description: "Événements d'audit Premium expurgés et compteurs" },
          "401": { description: "Authentification requise" },
          "403": { description: "Plan Premium (activityDashboardAndAuditLog) et permission audit:read requis" },
          "404": { description: "Restaurant introuvable ou hors périmètre tenant (AUDIT-002)" },
        },
      },
    },
    "/admin/organizations": {
      get: {
        operationId: "listAdminOrganizations",
        summary: "Super Administration Opérationnelle lecture seule — Lister les organisations SaaS (L12 — 04_Contrats §H)",
        "x-required-permissions": ["saas_admin"],
        responses: {
          "200": { description: "Liste lecture seule des organisations" },
          "401": { description: "Authentification requise" },
          "403": { description: "Réservé aux administrateurs actifs saas_admins" },
        },
      },
    },
    "/admin/restaurants": {
      get: {
        operationId: "listAdminRestaurants",
        summary: "Super Administration Opérationnelle lecture seule — Lister les restaurants et états commerciaux (L12 — 04_Contrats §H)",
        "x-required-permissions": ["saas_admin"],
        responses: {
          "200": { description: "Liste lecture seule des restaurants" },
          "401": { description: "Authentification requise" },
          "403": { description: "Réservé aux administrateurs actifs saas_admins" },
        },
      },
    },
    "/admin/incidents": {
      get: {
        operationId: "listAdminIncidents",
        summary: "Super Administration Opérationnelle lecture seule — Consulter les incidents financiers, webhooks, sécurité et transferts (L12 — 04_Contrats §H)",
        "x-required-permissions": ["saas_admin"],
        responses: {
          "200": { description: "Flux lecture seule des incidents plateforme sans contournement financier" },
          "401": { description: "Authentification requise" },
          "403": { description: "Réservé aux administrateurs actifs saas_admins" },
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
      ReservationState: {
        type: "string",
        enum: [
          "pending",
          "confirmed",
          "rejected",
          "expired",
          "canceled",
          "checked_in",
          "seated",
          "completed",
          "no_show",
        ],
      },
      ReservationItem: {
        type: "object",
        required: [
          "id",
          "publicReference",
          "restaurantId",
          "customer",
          "partySize",
          "serviceName",
          "startsAt",
          "endsAt",
          "durationMinutes",
          "state",
          "confirmationMode",
          "source",
          "version",
          "tableIds",
          "tableLabels",
          "createdAt",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          publicReference: { type: "string" },
          restaurantId: { type: "string", format: "uuid" },
          customer: {
            type: "object",
            required: ["id", "name", "phone", "email"],
            properties: {
              id: { type: "string", format: "uuid" },
              name: { type: "string" },
              phone: { type: ["string", "null"] },
              email: { type: ["string", "null"] },
            },
          },
          partySize: { type: "integer", minimum: 1 },
          serviceId: { type: ["string", "null"], format: "uuid" },
          serviceName: { type: "string" },
          startsAt: { type: "string", format: "date-time" },
          endsAt: { type: "string", format: "date-time" },
          durationMinutes: { type: "integer", enum: [60, 90, 120, 150, 180] },
          state: { $ref: "#/components/schemas/ReservationState" },
          confirmationMode: { type: "string", enum: ["auto", "manual"] },
          expiresAt: { type: ["string", "null"], format: "date-time" },
          source: { type: "string", enum: ["public", "widget", "staff", "imported"] },
          notes: { type: ["string", "null"] },
          canceledAt: { type: ["string", "null"], format: "date-time" },
          cancelReason: { type: ["string", "null"] },
          version: { type: "integer", minimum: 1 },
          tableIds: { type: "array", items: { type: "string", format: "uuid" } },
          tableLabels: { type: "array", items: { type: "string" } },
          zoneIds: { type: "array", items: { type: "string", format: "uuid" } },
          zoneNames: { type: "array", items: { type: "string" } },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      ReservationEvent: {
        type: "object",
        required: ["id", "actorKind", "fromState", "toState", "eventType", "metadataRedacted", "occurredAt"],
        properties: {
          id: { type: "string", format: "uuid" },
          actorKind: { type: "string", enum: ["staff", "guest", "system"] },
          fromState: { type: ["string", "null"] },
          toState: { type: "string" },
          eventType: { type: "string" },
          metadataRedacted: { type: "object", additionalProperties: true },
          occurredAt: { type: "string", format: "date-time" },
        },
      },
      ReservationsListResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["restaurant", "quota", "actorPermissions", "reservations"],
            properties: {
              restaurant: { type: "object", additionalProperties: true },
              quota: { type: "object", additionalProperties: true },
              actorPermissions: { type: "array", items: { type: "string" } },
              reservations: {
                type: "array",
                items: { $ref: "#/components/schemas/ReservationItem" },
              },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      ReservationDetailResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["reservation", "events"],
            properties: {
              reservation: { $ref: "#/components/schemas/ReservationItem" },
              events: {
                type: "array",
                items: { $ref: "#/components/schemas/ReservationEvent" },
              },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      DashboardResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: [
              "restaurant",
              "period",
              "services",
              "kpis",
              "occupancy",
              "quota",
              "timeline",
              "nextPendingExpiresAt",
              "canReadReservations",
              "canCreateReservations",
              "canReadTables",
              "upcomingArrivals",
              "generatedAt",
            ],
            properties: {
              restaurant: {
                type: "object",
                required: ["id", "name", "timezone", "planCode", "confirmationMode", "pendingTtlMinutes"],
                properties: {
                  id: { type: "string", format: "uuid" },
                  name: { type: "string" },
                  timezone: { type: "string" },
                  planCode: { type: "string", enum: ["starter", "pro", "premium"] },
                  confirmationMode: { type: "string", enum: ["auto", "manual"] },
                  pendingTtlMinutes: { type: "integer", enum: [15, 30, 60, 120] },
                },
              },
              period: {
                type: "object",
                required: ["date", "range", "startLocalDate", "endLocalDate", "serviceId", "crossesMidnight"],
                properties: {
                  date: { type: "string" },
                  range: { type: "string", enum: ["day", "week"] },
                  startLocalDate: { type: "string" },
                  endLocalDate: { type: "string" },
                  serviceId: { type: ["string", "null"], format: "uuid" },
                  crossesMidnight: { type: "boolean" },
                },
              },
              services: {
                type: "array",
                items: {
                  type: "object",
                  required: ["id", "serviceName", "localDate", "localStart", "localEnd", "crossesMidnight"],
                  properties: {
                    id: { type: "string", format: "uuid" },
                    serviceName: { type: "string" },
                    localDate: { type: "string" },
                    localStart: { type: "string" },
                    localEnd: { type: "string" },
                    crossesMidnight: { type: "boolean" },
                  },
                },
              },
              kpis: {
                type: "object",
                required: [
                  "reservationsTotal",
                  "confirmedCount",
                  "pendingCount",
                  "checkedInCount",
                  "seatedCount",
                  "completedCount",
                  "canceledCount",
                  "rejectedCount",
                  "expiredCount",
                  "noShowCount",
                  "expectedCovers",
                ],
                properties: {
                  reservationsTotal: { type: "integer" },
                  confirmedCount: { type: "integer" },
                  pendingCount: { type: "integer" },
                  checkedInCount: { type: "integer" },
                  seatedCount: { type: "integer" },
                  completedCount: { type: "integer" },
                  canceledCount: { type: "integer" },
                  rejectedCount: { type: "integer" },
                  expiredCount: { type: "integer" },
                  noShowCount: { type: "integer" },
                  expectedCovers: { type: "integer" },
                },
              },
              occupancy: {
                type: "object",
                required: ["assignedCovers", "totalActiveCapacity", "ratioPercent", "activeTablesCount"],
                properties: {
                  assignedCovers: { type: "integer" },
                  totalActiveCapacity: { type: "integer" },
                  ratioPercent: { type: "number" },
                  activeTablesCount: { type: "integer" },
                },
              },
              quota: { type: "object", additionalProperties: true },
              timeline: {
                type: "array",
                items: {
                  type: "object",
                  required: ["label", "startsAtUtc", "endsAtUtc", "reservationsCount", "coversCount", "isPeak"],
                  properties: {
                    label: { type: "string" },
                    startsAtUtc: { type: "string", format: "date-time" },
                    endsAtUtc: { type: "string", format: "date-time" },
                    reservationsCount: { type: "integer" },
                    coversCount: { type: "integer" },
                    isPeak: { type: "boolean" },
                  },
                },
              },
              nextPendingExpiresAt: { type: ["string", "null"], format: "date-time" },
              canReadReservations: { type: "boolean" },
              canCreateReservations: { type: "boolean" },
              canReadTables: { type: "boolean" },
              upcomingArrivals: {
                type: "array",
                description: "Vide si l'acteur ne détient pas `reservation:read` (minimisation PII).",
                items: {
                  type: "object",
                  required: [
                    "id",
                    "publicReference",
                    "customerName",
                    "partySize",
                    "serviceName",
                    "startsAt",
                    "endsAt",
                    "localStartTime",
                    "localEndTime",
                    "state",
                    "expiresAt",
                    "version",
                    "tableLabels",
                  ],
                  properties: {
                    id: { type: "string", format: "uuid" },
                    publicReference: { type: "string" },
                    customerName: { type: "string" },
                    partySize: { type: "integer" },
                    serviceName: { type: "string" },
                    startsAt: { type: "string", format: "date-time" },
                    endsAt: { type: "string", format: "date-time" },
                    localStartTime: { type: "string" },
                    localEndTime: { type: "string" },
                    state: { $ref: "#/components/schemas/ReservationState" },
                    expiresAt: { type: ["string", "null"], format: "date-time" },
                    version: { type: "integer" },
                    tableLabels: { type: "array", items: { type: "string" } },
                  },
                },
              },
              generatedAt: { type: "string", format: "date-time" },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      FloorTableOccupancyStatus: {
        type: "object",
        required: ["status", "overlappingReservationCount", "block", "reservation"],
        properties: {
          status: { type: "string", enum: ["inactive", "blocked", "occupied", "pending", "free"] },
          overlappingReservationCount: { type: "integer" },
          block: { type: ["object", "null"], additionalProperties: true },
          reservation: {
            type: ["object", "null"],
            description: "Null si libre ou si l'acteur ne détient pas `reservation:read` (minimisation PII).",
            additionalProperties: true,
          },
        },
      },
      TablesFloorResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["restaurant", "entitlements", "permissions", "zones", "tables", "combinations", "occupancyBlocks"],
            properties: {
              restaurant: { type: "object", additionalProperties: true },
              entitlements: {
                type: "object",
                required: ["maxActiveZones", "floorPlan2D"],
                properties: {
                  maxActiveZones: { type: ["integer", "null"] },
                  floorPlan2D: { type: "boolean" },
                },
              },
              permissions: {
                type: "object",
                required: ["canWriteTables", "canWriteZones"],
                properties: {
                  canWriteTables: { type: "boolean" },
                  canWriteZones: { type: "boolean" },
                  canReadReservations: { type: "boolean" },
                  canReassign: { type: "boolean" },
                  canSeat: { type: "boolean" },
                  actorPermissions: { type: "array", items: { type: "string" } },
                },
              },
              zones: { type: "array", items: { type: "object", additionalProperties: true } },
              tables: { type: "array", items: { type: "object", additionalProperties: true } },
              combinations: { type: "array", items: { type: "object", additionalProperties: true } },
              occupancyBlocks: { type: "array", items: { type: "object", additionalProperties: true } },
              occupancy: {
                type: "object",
                description: "Présent uniquement si `includeOccupancy=true` ou `date` est transmis (L06).",
                required: [
                  "date",
                  "timeZone",
                  "windowStartUtc",
                  "windowEndUtc",
                  "crossesMidnight",
                  "services",
                  "tableStatuses",
                  "activeReservations",
                ],
                properties: {
                  date: { type: "string" },
                  timeZone: { type: "string" },
                  serviceId: { type: ["string", "null"], format: "uuid" },
                  serviceName: { type: ["string", "null"] },
                  time: { type: ["string", "null"] },
                  windowStartUtc: { type: "string", format: "date-time" },
                  windowEndUtc: { type: "string", format: "date-time" },
                  crossesMidnight: { type: "boolean" },
                  services: { type: "array", items: { type: "object", additionalProperties: true } },
                  tableStatuses: {
                    type: "object",
                    additionalProperties: { $ref: "#/components/schemas/FloorTableOccupancyStatus" },
                  },
                  activeReservations: {
                    type: "array",
                    description: "Vide si l'acteur ne détient pas `reservation:read` (minimisation PII).",
                    items: { type: "object", additionalProperties: true },
                  },
                },
              },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      SubscriptionState: {
        type: "string",
        enum: ["trial", "active", "grace", "restricted", "closed"],
      },
      SubscriptionCycle: {
        type: "object",
        required: [
          "id",
          "planCode",
          "planVersionId",
          "cycleKey",
          "startsAt",
          "endsAt",
          "paidState",
          "paidAt",
          "graceEndsAt",
          "isPrepaidFuture",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          planCode: { type: "string", enum: ["starter", "pro", "premium"] },
          planVersionId: { type: "string", format: "uuid" },
          cycleKey: { type: "string", pattern: "^\\d{4}-\\d{2}-\\d{2}$" },
          startsAt: { type: "string", format: "date-time" },
          endsAt: { type: "string", format: "date-time" },
          paidState: { type: "string", enum: ["trial", "paid", "grace", "unpaid", "prepaid_future"] },
          paidAt: { type: ["string", "null"], format: "date-time" },
          graceEndsAt: { type: ["string", "null"], format: "date-time" },
          isPrepaidFuture: { type: "boolean" },
        },
      },
      SubscriptionEvent: {
        type: "object",
        required: ["id", "actorKind", "fromState", "toState", "eventType", "metadataRedacted", "occurredAt"],
        properties: {
          id: { type: "string", format: "uuid" },
          actorKind: { type: "string", enum: ["staff", "system", "saas_admin"] },
          fromState: { type: ["string", "null"] },
          toState: { type: "string" },
          eventType: { type: "string" },
          metadataRedacted: { type: "object", additionalProperties: true },
          occurredAt: { type: "string", format: "date-time" },
        },
      },
      SubscriptionOverviewResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: [
              "restaurant",
              "organization",
              "readiness",
              "subscription",
              "effectiveAccess",
              "usage",
              "plansCatalog",
              "permissions",
              "generatedAt",
            ],
            properties: {
              restaurant: { type: "object", additionalProperties: true },
              organization: { type: "object", additionalProperties: true },
              readiness: { type: "object", additionalProperties: true },
              subscription: { type: ["object", "null"], additionalProperties: true },
              effectiveAccess: { type: "object", additionalProperties: true },
              usage: { type: "object", additionalProperties: true },
              plansCatalog: { type: "array", items: { type: "object", additionalProperties: true } },
              permissions: { type: "object", additionalProperties: true },
              generatedAt: { type: "string", format: "date-time" },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      SubscriptionCyclesResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["restaurantId", "subscriptionId", "billingAnchorDay", "cycles", "events"],
            properties: {
              restaurantId: { type: "string", format: "uuid" },
              subscriptionId: { type: ["string", "null"], format: "uuid" },
              billingAnchorDay: { type: ["integer", "null"], minimum: 1, maximum: 31 },
              cycles: { type: "array", items: { $ref: "#/components/schemas/SubscriptionCycle" } },
              events: { type: "array", items: { $ref: "#/components/schemas/SubscriptionEvent" } },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      ActivateRestaurantResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: [
              "restaurantId",
              "status",
              "activatedAt",
              "trialGranted",
              "reason",
              "subscription",
              "effectiveAccess",
            ],
            properties: {
              restaurantId: { type: "string", format: "uuid" },
              status: { type: "string", enum: ["active"] },
              activatedAt: { type: "string", format: "date-time" },
              trialGranted: { type: "boolean" },
              reason: {
                type: "string",
                enum: ["pro_trial_14d_granted", "organization_trial_already_used_restricted"],
              },
              subscription: { type: "object", additionalProperties: true },
              effectiveAccess: { type: "object", additionalProperties: true },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      OrderState: {
        type: "string",
        enum: ["created", "pending", "verified_paid", "failed", "expired", "canceled", "under_review"],
      },
      OrderItem: {
        type: "object",
        required: [
          "id",
          "restaurantId",
          "subscriptionId",
          "cycleId",
          "planVersionId",
          "planCode",
          "orderReference",
          "purpose",
          "state",
          "amountMinor",
          "currency",
          "periodStartsAt",
          "periodEndsAt",
          "targetCycleKey",
          "isPrepaidFutureTarget",
          "clientAcknowledgedAt",
          "expiresAt",
          "verifiedPaidAt",
          "version",
          "createdAt",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          restaurantId: { type: "string", format: "uuid" },
          subscriptionId: { type: "string", format: "uuid" },
          cycleId: { type: ["string", "null"], format: "uuid" },
          planVersionId: { type: "string", format: "uuid" },
          planCode: { type: "string", enum: ["starter", "pro", "premium"] },
          orderReference: { type: "string" },
          purpose: { type: "string", enum: ["renewal", "trial_conversion", "grace_regularization", "late_regularization"] },
          state: { $ref: "#/components/schemas/OrderState" },
          amountMinor: { type: "integer", minimum: 1 },
          currency: { type: "string", enum: ["XOF"] },
          periodStartsAt: { type: "string", format: "date-time" },
          periodEndsAt: { type: "string", format: "date-time" },
          targetCycleKey: { type: "string" },
          isPrepaidFutureTarget: { type: "boolean" },
          clientAcknowledgedAt: { type: "string", format: "date-time" },
          expiresAt: { type: "string", format: "date-time" },
          verifiedPaidAt: { type: ["string", "null"], format: "date-time" },
          version: { type: "integer", minimum: 1 },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      BillingDocumentItem: {
        type: "object",
        required: [
          "id",
          "orderId",
          "cycleId",
          "documentReference",
          "documentType",
          "amountMinor",
          "currency",
          "fneReference",
          "status",
          "legalMetadataSnapshot",
          "issuedAt",
          "createdAt",
        ],
        properties: {
          id: { type: "string", format: "uuid" },
          orderId: { type: "string", format: "uuid" },
          cycleId: { type: ["string", "null"], format: "uuid" },
          documentReference: { type: "string" },
          documentType: { type: "string", enum: ["subscription_receipt_pending_fne", "fne_invoice"] },
          amountMinor: { type: "integer", minimum: 1 },
          currency: { type: "string", enum: ["XOF"] },
          fneReference: { type: ["string", "null"] },
          status: { type: "string", enum: ["pending_fne_verification", "issued", "failed"] },
          legalMetadataSnapshot: { type: "object", additionalProperties: true },
          issuedAt: { type: ["string", "null"], format: "date-time" },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      CreateRenewalOrderResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["order", "attempt", "checkoutUrl", "simulatorMode", "idempotentReplay"],
            properties: {
              order: { $ref: "#/components/schemas/OrderItem" },
              attempt: { type: "object", additionalProperties: true },
              checkoutUrl: { type: "string" },
              simulatorMode: { type: "boolean", enum: [true] },
              idempotentReplay: { type: "boolean" },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      OrdersListResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["restaurantId", "simulatorMode", "orders", "attemptsByOrderId", "billingDocuments"],
            properties: {
              restaurantId: { type: "string", format: "uuid" },
              simulatorMode: { type: "boolean", enum: [true] },
              orders: { type: "array", items: { $ref: "#/components/schemas/OrderItem" } },
              attemptsByOrderId: { type: "object", additionalProperties: true },
              billingDocuments: { type: "array", items: { $ref: "#/components/schemas/BillingDocumentItem" } },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      OrderDetailResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["order", "attempts", "events", "billingDocument", "reconciledWithProvider"],
            properties: {
              order: { $ref: "#/components/schemas/OrderItem" },
              attempts: { type: "array", items: { type: "object", additionalProperties: true } },
              events: { type: "array", items: { type: "object", additionalProperties: true } },
              billingDocument: { anyOf: [{ $ref: "#/components/schemas/BillingDocumentItem" }, { type: "null" }] },
              reconciledWithProvider: { type: "boolean" },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      WebhookProcessResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["processed", "status"],
            properties: {
              processed: { type: "boolean" },
              status: {
                type: "string",
                enum: ["processed", "duplicate_ignored", "ignored_out_of_order", "under_review_mismatch", "pending"],
              },
              orderId: { type: "string", format: "uuid" },
              orderState: { $ref: "#/components/schemas/OrderState" },
              cycleId: { type: ["string", "null"], format: "uuid" },
              billingDocumentId: { type: ["string", "null"], format: "uuid" },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      PlanChangeRequestItem: {
        type: "object",
        required: ["id", "restaurantId", "subscriptionId", "changeType", "fromPlanCode", "targetPlanCode", "state", "effectiveAt", "retainMemberIds", "retainZoneIds", "version", "createdAt"],
        properties: {
          id: { type: "string", format: "uuid" },
          restaurantId: { type: "string", format: "uuid" },
          subscriptionId: { type: "string", format: "uuid" },
          changeType: { type: "string", enum: ["upgrade", "downgrade"] },
          fromPlanCode: { type: "string", enum: ["starter", "pro", "premium"] },
          targetPlanCode: { type: "string", enum: ["starter", "pro", "premium"] },
          state: { type: "string", enum: ["scheduled", "applied", "applied_with_conflict", "canceled", "failed"] },
          effectiveAt: { type: "string", format: "date-time" },
          retainMemberIds: { type: "array", items: { type: "string", format: "uuid" } },
          retainZoneIds: { type: "array", items: { type: "string", format: "uuid" } },
          reconciliationSummary: { type: "object", additionalProperties: true },
          canceledAt: { type: ["string", "null"], format: "date-time" },
          appliedAt: { type: ["string", "null"], format: "date-time" },
          version: { type: "integer", minimum: 1 },
          createdAt: { type: "string", format: "date-time" },
        },
      },
      DowngradeOverviewResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["restaurantId", "currentPlanCode", "subscriptionState", "hasPrepaidFutureCycle", "eligibleDowngradeTargets", "eligibleUpgradeTargets", "activeMembers", "activeZones", "futureActiveReservations"],
            properties: {
              restaurantId: { type: "string", format: "uuid" },
              currentPlanCode: { type: "string", enum: ["starter", "pro", "premium"] },
              subscriptionState: { $ref: "#/components/schemas/SubscriptionState" },
              hasPrepaidFutureCycle: { type: "boolean" },
              effectiveAt: { type: ["string", "null"], format: "date-time" },
              eligibleDowngradeTargets: { type: "array", items: { type: "string" } },
              eligibleUpgradeTargets: { type: "array", items: { type: "string" } },
              scheduledRequest: { anyOf: [{ $ref: "#/components/schemas/PlanChangeRequestItem" }, { type: "null" }] },
              recentRequests: { type: "array", items: { $ref: "#/components/schemas/PlanChangeRequestItem" } },
              activeMembers: { type: "array", items: { type: "object", additionalProperties: true } },
              pendingInvitationsCount: { type: "integer", minimum: 0 },
              activeZones: { type: "array", items: { type: "object", additionalProperties: true } },
              futureActiveReservations: { type: "array", items: { type: "object", additionalProperties: true } },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      ScheduleDowngradeResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["request", "idempotentReplay"],
            properties: {
              request: { $ref: "#/components/schemas/PlanChangeRequestItem" },
              idempotentReplay: { type: "boolean" },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      FinancialResolutionItem: {
        type: "object",
        required: ["id", "restaurantId", "caseReference", "caseType", "status", "justification", "version", "createdAt", "events"],
        properties: {
          id: { type: "string", format: "uuid" },
          restaurantId: { type: "string", format: "uuid" },
          restaurantName: { type: "string" },
          restaurantSlug: { type: "string" },
          caseReference: { type: "string" },
          caseType: { type: "string", enum: ["multi_cycle_unpaid", "prepaid_plan_change_conflict", "uncertain_payment_review", "downgrade_transition_conflict"] },
          status: { type: "string", enum: ["open", "proposed", "owner_acknowledged", "closed_resolved", "closed_rejected"] },
          relatedCycles: { type: "array", items: { type: "string" } },
          justification: { type: "string" },
          proposal: { type: ["object", "null"], additionalProperties: true },
          clientAckAt: { type: ["string", "null"], format: "date-time" },
          closedAt: { type: ["string", "null"], format: "date-time" },
          version: { type: "integer", minimum: 1 },
          createdAt: { type: "string", format: "date-time" },
          events: { type: "array", items: { type: "object", additionalProperties: true } },
        },
      },
      FinancialResolutionsListResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["restaurantId", "resolutions"],
            properties: {
              restaurantId: { type: "string", format: "uuid" },
              resolutions: { type: "array", items: { $ref: "#/components/schemas/FinancialResolutionItem" } },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      AdminFinancialResolutionsResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["resolutions", "restaurants", "securityNotice"],
            properties: {
              resolutions: { type: "array", items: { $ref: "#/components/schemas/FinancialResolutionItem" } },
              restaurants: { type: "array", items: { type: "object", additionalProperties: true } },
              securityNotice: { type: "string" },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      NotificationOutboxItem: {
        type: "object",
        required: ["id", "eventKey", "eventType", "entityType", "entityId", "channel", "dueAt", "state", "attempts", "maxAttempts", "payloadRedacted", "attemptHistory"],
        properties: {
          id: { type: "string", format: "uuid" },
          eventKey: { type: "string" },
          eventType: { type: "string" },
          entityType: { type: "string" },
          entityId: { type: "string", format: "uuid" },
          channel: { type: "string", enum: ["email", "whatsapp"] },
          recipientMasked: { type: ["string", "null"] },
          dueAt: { type: "string", format: "date-time" },
          stopAfterAt: { type: ["string", "null"], format: "date-time" },
          state: { type: "string", enum: ["pending", "leased", "delivered", "retry_scheduled", "uncertain_reconcile", "failed_exhausted", "canceled", "dead_letter"] },
          attempts: { type: "integer", minimum: 0, maximum: 3 },
          maxAttempts: { type: "integer", minimum: 1, maximum: 3 },
          providerRef: { type: ["string", "null"] },
          lastErrorCode: { type: ["string", "null"] },
          reconciliationChecks: { type: "integer", minimum: 0 },
          payloadRedacted: { type: "object", additionalProperties: true },
          attemptHistory: { type: "array", items: { type: "object", additionalProperties: true } },
        },
      },
      ReminderIntentItem: {
        type: "object",
        required: ["id", "reservationId", "reservationReference", "reminderKind", "dueAt", "serviceStart", "state", "providerChannel", "logicalKey", "attempts", "maxAttempts"],
        properties: {
          id: { type: "string", format: "uuid" },
          reservationId: { type: "string", format: "uuid" },
          reservationReference: { type: "string" },
          reservationState: { type: "string" },
          customerName: { type: "string" },
          outboxId: { type: ["string", "null"], format: "uuid" },
          reminderKind: { type: "string", enum: ["t_minus_24h", "t_minus_2h"] },
          dueAt: { type: "string", format: "date-time" },
          serviceStart: { type: "string", format: "date-time" },
          state: { type: "string", enum: ["scheduled", "sent", "uncertain_reconcile", "failed_exhausted", "canceled", "skipped_past_service"] },
          providerChannel: { type: "string", enum: ["email", "whatsapp"] },
          logicalKey: { type: "string" },
          attempts: { type: "integer", minimum: 0, maximum: 3 },
          maxAttempts: { type: "integer", minimum: 1, maximum: 3 },
        },
      },
      NotificationsOverviewResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["restaurantId", "restaurantName", "timezone", "channels", "stats", "reminders", "outbox", "incidents", "permissions", "simulatorAllowed"],
            properties: {
              restaurantId: { type: "string", format: "uuid" },
              restaurantName: { type: "string" },
              timezone: { type: "string" },
              channels: { type: "object", additionalProperties: true },
              stats: { type: "object", additionalProperties: true },
              reminders: { type: "array", items: { $ref: "#/components/schemas/ReminderIntentItem" } },
              outbox: { type: "array", items: { $ref: "#/components/schemas/NotificationOutboxItem" } },
              incidents: { type: "array", items: { type: "object", additionalProperties: true } },
              permissions: { type: "object", additionalProperties: true },
              simulatorAllowed: { type: "boolean" },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      ProcessNotificationsResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["workerLeaseOwner", "processedCount", "deliveredCount", "retryScheduledCount", "uncertainCount", "failedExhaustedCount", "canceledOrSkippedCount", "reconciledCount", "results"],
            properties: {
              workerLeaseOwner: { type: "string" },
              processedCount: { type: "integer", minimum: 0 },
              deliveredCount: { type: "integer", minimum: 0 },
              retryScheduledCount: { type: "integer", minimum: 0 },
              uncertainCount: { type: "integer", minimum: 0 },
              failedExhaustedCount: { type: "integer", minimum: 0 },
              canceledOrSkippedCount: { type: "integer", minimum: 0 },
              reconciledCount: { type: "integer", minimum: 0 },
              results: { type: "array", items: { type: "object", additionalProperties: true } },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
        },
      },
      ScheduleReminderResponse: {
        type: "object",
        required: ["data", "meta"],
        properties: {
          data: {
            type: "object",
            required: ["scheduled", "idempotentReplay", "reason", "reminder", "outboxId"],
            properties: {
              scheduled: { type: "boolean" },
              idempotentReplay: { type: "boolean" },
              reason: { type: "string" },
              reminder: { anyOf: [{ $ref: "#/components/schemas/ReminderIntentItem" }, { type: "null" }] },
              outboxId: { type: ["string", "null"], format: "uuid" },
            },
          },
          meta: { $ref: "#/components/schemas/ApiMeta" },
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
