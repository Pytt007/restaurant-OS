# Restaurant OS — Monorepo Technique (Socle Lot 0)

> **Statut** : Lot 0 initialisé (socle technique uniquement). Aucune fonctionnalité métier développée, aucun compte fournisseur créé, aucun déploiement ni dépense engagée.

## Références officielles (lecture seule)
- `Restaurant_OS_PreDeveloppement_V4_2/` — Cahier des charges, `DEC-001` à `DEC-090`, architecture, BDD, API, sécurité, portabilité et tests.
- `Restaurant_OS_ClickUp_UX_Design_System_V0_4/` — Design system ClickUp figé V0.4 et 19 maquettes statiques.

## Architecture du monorepo
- `apps/web` — Next.js App Router + Tailwind CSS v4 + PWA minimal (network-only sur `/api/*`, `/r/*`, `/app/*`, `/admin/*`) + API `/api/v1`.
- `apps/worker` — Squelette d'exécuteur asynchrone (outbox, expirations, rappels, import/export).
- `packages/ui` — Tokens CSS figés V0.4 (`--ros-*`) et primitives accessibles.
- `packages/contracts` — Enveloppes REST `/api/v1`, codes d'erreurs V4.1/V4.2, catalogue RBAC (`DEC-039`, `DEC-081`), générateur OpenAPI 3.1.
- `packages/domain` — Logique métier pure (constantes d'offres Starter/Pro/Premium V4.2 en Lot 0).
- `packages/db` — Drizzle ORM, pool PostgreSQL et transactions RLS (`withTenantTransaction`).
- `packages/providers` — Ports (`Clock`, `Email`, `Payment`, `ObjectStorage`) et implémentations `Fake` locales.
- `packages/observability` — Logger JSON structuré avec redaction automatique des secrets/PII.
- `packages/config` — Presets TypeScript strict et validation d'environnement Zod.

## Démarrage local rapide (0 secret réel)
```bash
# 1. Copier le modèle d'environnement local
cp .env.example .env

# 2. Activer les hooks Git anti-secrets
git config core.hooksPath .githooks

# 3. Installer les dépendances
pnpm install

# 4. Démarrer PostgreSQL 16 (rôles ros_migrator & ros_app + btree_gist) et Mailpit
pnpm run db:up

# 5. Exécuter la suite complète de vérification Lot 0
pnpm run verify:lot0

# 6. Démarrer l'application web locale (page technique Design System V0.4 + /api/v1/health)
pnpm run dev
```

## Contrôles inclus dans `verify:lot0`
1. `pnpm run check:secrets` — Scan anti-secrets et fichiers sensibles.
2. `pnpm run check:tokens` — Vérification stricte de non-régression des tokens UI V0.4.
3. `pnpm run lint` — ESLint + frontières d'imports inter-packages.
4. `pnpm run typecheck` — TypeScript strict sur tout le monorepo.
5. `pnpm run test:unit` — Tests unitaires (env, redaction logs, RBAC, providers, entitlements, sécurité web, Spike B Better Auth + TOTP).
6. `pnpm run test:integration` — Spike C PostgreSQL 16 (`FORCE ROW LEVEL SECURITY` sous `ros_app` + 20 requêtes concurrentes `EXCLUDE USING gist`).
