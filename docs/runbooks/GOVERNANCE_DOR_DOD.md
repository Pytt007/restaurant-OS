# Gouvernance de Développement — DoR / DoD (Restaurant OS V4.2)

Référence : `Restaurant_OS_PreDeveloppement_V4_2/10_Backlog_pour_agents.md` (§3, §4, §5).

## 1. Règles non négociables
- **DEC-001 à DEC-090 figées** : aucune modification silencieuse de règle métier, financière ou de quota Starter/Pro/Premium.
- **Design System UI V0.4 figé** : tous les composants passent par `@ros/ui` et préservent les tokens contrôlés par `pnpm run check:tokens`.
- **Séparation des couches** :
  - `@ros/domain` : pur TypeScript métier, zéro dépendance Next.js / React / DB.
  - `@ros/ui` : zéro dépendance DB / providers serveur / secrets.
  - `@ros/db` : migrations exécutées par `ros_migrator`, runtime applicatif exécuté exclusivement par `ros_app` (`NOSUPERUSER NOBYPASSRLS`) via `withTenantTransaction`.
- **Zéro tarif public & zéro paiement réel** tant que `DEC-076` et `DEC-077` (tarifs, Jèko XOF, FNE, ARTCI) ne sont pas validés.

## 2. Definition of Ready (DoR)
Avant d'ouvrir tout ticket métier (`L01`..`L12`, `M0`..`M5`) :
- [ ] Identifiants `DEC-*` concernés explicitement listés.
- [ ] Routes `/api/v1/*`, tables PostgreSQL et écrans UI V0.4 identifiés.
- [ ] Entrées, sorties, codes d'erreur, authentification et permissions RBAC précisés.
- [ ] Invariants de concurrence et clés d'idempotence spécifiés.
- [ ] Cas de recette associés de `09_Plan_de_tests_et_recette.md` identifiés.
- [ ] Aucun secret réel ni tarif non approuvé requis.

## 3. Definition of Done (DoD)
Avant tout merge sur `main` :
- [ ] `pnpm run check:secrets` et `pnpm run check:tokens` verts.
- [ ] `pnpm run lint`, `pnpm run typecheck`, `pnpm run test:unit`, `pnpm run test:integration` verts.
- [ ] Tests d'isolation cross-tenant (2 tenants) et de concurrence exécutés et prouvés.
- [ ] Aucune divergence entre UI et validation serveur.
- [ ] Actions sensibles journalisées avec redaction PII/secrets.
- [ ] Spec OpenAPI (`docs/openapi/openapi.v1.json`) régénérée si contrat modifié.
- [ ] Zéro déploiement non autorisé.
