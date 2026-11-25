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
    version: "1.5.0-l05",
    description:
      "Contrat REST versionné /api/v1 (Lots 0 à 5 : auth/2FA, tenants RLS, RBAC/invitations/transfert, services/horaires/zones/tables/disponibilités, moteur de réservation transactionnel & site public, liens privés sécurisés et widget Pro/Premium CORS/CSP). Conforme à Restaurant OS V4.2 (DEC-001 à DEC-090).",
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
    "/restaurants/{restaurantId}/tables": {
      get: {
        operationId: "listTablesAndFloorConfig",
        summary: "Lister tables, coordonnées 2D Pro/Premium, combinaisons explicites et blocs d'occupation (L03)",
        responses: { "200": { description: "Configuration de salle" } },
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
        summary: "Calculer les créneaux disponibles [début, fin) pour vérification opérationnelle (L03, DEC-062, RES-003)",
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
        summary: "Lister les réservations du restaurant et le solde de quota Starter (L04)",
        responses: { "200": { description: "Liste des réservations" } },
      },
      post: {
        operationId: "createStaffReservation",
        summary: "Créer une réservation côté staff avec Idempotency-Key, allocation atomique et quota Starter (L04)",
        responses: { "201": { description: "Réservation créée" }, "409": { description: "Conflit occupation/idempotence" } },
      },
    },
    "/restaurants/{restaurantId}/reservations/{reservationId}": {
      get: {
        operationId: "getRestaurantReservation",
        summary: "Lire le détail et l'historique append-only d'une réservation (L04)",
        responses: { "200": { description: "Détail réservation" } },
      },
      patch: {
        operationId: "updateRestaurantReservation",
        summary: "Modifier horaire/couverts/table avec expectedVersion et préservation d'ancien hold en cas d'échec (L04, RES-009)",
        responses: { "200": { description: "Réservation modifiée" }, "409": { description: "Conflit version ou occupation" } },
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
        summary: "Réaffecter atomiquement zone/table avec SAVEPOINT préservant l'ancien hold en cas de conflit (L04, RES-009)",
        responses: { "200": { description: "Réaffectée" }, "409": { description: "Conflit version ou occupation" } },
      },
    },
    "/restaurants/{restaurantId}/reservations/{reservationId}/reissue-link": {
      post: {
        operationId: "reissueReservationLink",
        summary: "Réémettre atomiquement un nouveau lien privé après double vérification canal + preuve secondaire (L04, SEC-007..009)",
        responses: { "200": { description: "Nouveau lien émis, ancien 410 immédiat" }, "403": { description: "Preuve insuffisante" }, "409": { description: "Conflit version/idempotence" } },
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
