/**
 * Catalogue fermé des permissions Restaurant OS (06_Matrice_RBAC_et_securite.md §2 & §8)
 * - DEC-031 / DEC-039 : les droits marqués protected=true ne sont JAMAIS délégables à un rôle personnalisé Premium.
 * - DEC-081 : data:import / data:export (portabilité universelle propriétaire) sont strictement
 *   distincts de report:export (exports analytiques avancés Pro/Premium).
 */

export interface PermissionDefinition {
  readonly code: string;
  readonly protected: boolean;
  readonly scope: "tenant" | "portability" | "saas_admin";
  readonly description: string;
}

export const PERMISSION_CATALOG = [
  // Opérations restaurant
  { code: "dashboard:read", protected: false, scope: "tenant", description: "Consulter le tableau de bord" },
  { code: "reservation:read", protected: false, scope: "tenant", description: "Consulter les réservations" },
  { code: "reservation:create", protected: false, scope: "tenant", description: "Créer une réservation" },
  { code: "reservation:update", protected: false, scope: "tenant", description: "Modifier une réservation" },
  { code: "reservation:confirm", protected: false, scope: "tenant", description: "Confirmer une réservation pending" },
  { code: "reservation:reject", protected: false, scope: "tenant", description: "Refuser une réservation pending" },
  { code: "reservation:cancel", protected: false, scope: "tenant", description: "Annuler une réservation" },
  { code: "reservation:checkin", protected: false, scope: "tenant", description: "Enregistrer l'arrivée" },
  { code: "reservation:seat", protected: false, scope: "tenant", description: "Placer à table" },
  { code: "reservation:complete", protected: false, scope: "tenant", description: "Clôturer le service" },
  { code: "reservation:no_show", protected: false, scope: "tenant", description: "Marquer no-show" },
  { code: "reservation:reassign", protected: false, scope: "tenant", description: "Réaffecter zone/table" },
  { code: "reservation:recover", protected: false, scope: "tenant", description: "Réémettre un lien privé après double vérification" },
  { code: "table:read", protected: false, scope: "tenant", description: "Consulter tables et zones" },
  { code: "table:write", protected: false, scope: "tenant", description: "Configurer tables" },
  { code: "zone:write", protected: false, scope: "tenant", description: "Configurer zones" },
  { code: "schedule:write", protected: false, scope: "tenant", description: "Configurer horaires et exceptions" },
  { code: "customer:read", protected: false, scope: "tenant", description: "Consulter les fiches clients" },
  { code: "customer:write", protected: false, scope: "tenant", description: "Mettre à jour les fiches clients" },
  { code: "member:read", protected: false, scope: "tenant", description: "Consulter l'équipe et les sièges" },
  { code: "member:invite", protected: false, scope: "tenant", description: "Inviter un collaborateur" },
  { code: "member:suspend", protected: false, scope: "tenant", description: "Suspendre un collaborateur" },
  { code: "member:reactivate", protected: false, scope: "tenant", description: "Réactiver un collaborateur" },
  { code: "role:read", protected: false, scope: "tenant", description: "Consulter les rôles" },
  { code: "role:write", protected: false, scope: "tenant", description: "Gérer les rôles personnalisés hors droits protégés" },
  { code: "report:read", protected: false, scope: "tenant", description: "Consulter les rapports autorisés" },
  { code: "report:create", protected: false, scope: "tenant", description: "Créer un rapport Premium" },
  { code: "report:edit_own", protected: false, scope: "tenant", description: "Modifier ses propres rapports" },
  { code: "report:share", protected: false, scope: "tenant", description: "Partager un rapport Premium" },
  { code: "report:export", protected: false, scope: "tenant", description: "Exporter les rapports analytiques (Pro/Premium)" },
  { code: "audit:read", protected: false, scope: "tenant", description: "Consulter le journal d'audit Premium" },

  // Portabilité V4.2 (DEC-081..090) — propriétaire uniquement sur Starter / Pro / Premium
  { code: "data:import", protected: true, scope: "portability", description: "Initier et prévisualiser un import de portabilité" },
  { code: "data:import:commit", protected: true, scope: "portability", description: "Valider le commit transactionnel d'un import" },
  { code: "data:export", protected: true, scope: "portability", description: "Demander une archive ZIP de portabilité complète" },
  { code: "data:export:download", protected: true, scope: "portability", description: "Obtenir un lien éphémère de téléchargement ZIP" },

  // Droits protégés non délégables (DEC-039)
  { code: "billing:change", protected: true, scope: "tenant", description: "Renouveler ou changer de formule" },
  { code: "payment_method:manage", protected: true, scope: "tenant", description: "Gérer les moyens de paiement" },
  { code: "integration_secret:manage", protected: true, scope: "tenant", description: "Gérer les secrets d'intégration" },
  { code: "protected_rights:admin", protected: true, scope: "tenant", description: "Administrer les droits protégés" },
  { code: "ownership:transfer", protected: true, scope: "tenant", description: "Transférer la propriété du restaurant (reauth + TOTP)" },
] as const satisfies readonly PermissionDefinition[];

export type PermissionCode = (typeof PERMISSION_CATALOG)[number]["code"];

export const PROTECTED_PERMISSION_CODES: ReadonlySet<PermissionCode> = new Set(
  PERMISSION_CATALOG.filter((p) => p.protected).map((p) => p.code),
);

export function isDelegableToCustomRole(code: PermissionCode): boolean {
  return !PROTECTED_PERMISSION_CODES.has(code);
}
