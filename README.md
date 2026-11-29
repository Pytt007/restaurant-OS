# Restaurant OS — Plateforme SaaS Web (Clôture Locale Complète L00–L14 + UAT)

> **Statut au 29 novembre 2026** : Développement web local **clôturé et validé** (`TECHNICAL_LOCAL_READY` — Lots `L00` à `L14`, recette UAT finale, 22 correctifs et replanification atomique intégrés sur `main`).  
> **Commercialisation / Déploiement** : **`NO-GO COMMERCIALISATION`** — aucun fournisseur externe activé (Jèko, Brevo, WhatsApp, FNE DGI, Neon, Cloudflare Prod), aucun paiement réel, aucune dépense. Les 7 gates externes `L14` (`EXT-01`..`EXT-07`) restent en `BLOCKED_EXTERNAL_PROOF_REQUIRED`.

## Références officielles & Transition Mobile
- [`docs/architecture/WEB_CLOSURE_AND_MOBILE_HANDOFF.md`](docs/architecture/WEB_CLOSURE_AND_MOBILE_HANDOFF.md) — **Document de référence technique pour la conception de Restaurant OS Mobile** (architecture finale, inventaire API, authentification, RBAC & formules, replanification atomique, invitations, notifications et état L14).
- [`docs/openapi/openapi.v1.json`](docs/openapi/openapi.v1.json) — Spécification OpenAPI 3.1.0 synchronisée de `/api/v1`.
- [`docs/compliance/L14_COMPLIANCE_AND_EXTERNAL_GATES.md`](docs/compliance/L14_COMPLIANCE_AND_EXTERNAL_GATES.md) — Matrice de conformité ivoirienne (Jèko, FNE DGI, ARTCI, tarifs `DEC-076`) et prérequis externes.
- `Restaurant_OS_PreDeveloppement_V4_2/` — Référentiel métier figé (`DEC-001` à `DEC-090`).
- `Restaurant_OS_ClickUp_UX_Design_System_V0_4/` — Design System **Obsidian & Ambre V0.4** et 19 maquettes.

## Architecture du monorepo
- `apps/web` — Next.js 15.5 App Router + Tailwind CSS v4 + PWA minimal (network-only sur `/api/*`, `/r/*`, `/app/*`, `/admin/*`, `/invitations/*`, `/reservations/*`) + API `/api/v1` compatible Cloudflare Workers (`vinext` / `workerd`).
- `apps/worker` — Exécuteur asynchrone (outbox notifications, rapprochement incertain, expirations, rappels).
- `packages/ui` — Tokens CSS figés Obsidian & Ambre V0.4 (`18` tokens `--ros-*`), primitives accessibles et animations conformes `prefers-reduced-motion`.
- `packages/contracts` — Schémas Zod `/api/v1`, codes d'erreurs normalisés, catalogue RBAC (`DEC-031`, `DEC-039`, `DEC-081`) et générateur OpenAPI 3.1.
- `packages/domain` — Logique métier pure (disponibilités multi-fenêtres/minuit, machine à états, abonnements/cycles/grâce/quotas, notifications, portabilité, rapports, audit).
- `packages/db` — Drizzle ORM, 12 migrations PostgreSQL 16 (`0001`–`0012`), `48/48` tables multi-tenant sous `FORCE ROW LEVEL SECURITY` (`ros_app`) et exclusion concurrente `btree_gist`.
- `packages/providers` — Ports (`Clock`, `Email`, `Payment`, `ObjectStorage`) et simulateurs locaux fail-closed (`local_email_simulator`, `local_jeko_simulator`).
- `packages/observability` — Logger JSON structuré avec redaction automatique des secrets/PII.
- `packages/config` — Presets TypeScript strict et validation d'environnement Zod (`PRICING_PUBLIC_ENABLED=false`).

## Démarrage local rapide (0 secret réel)
```bash
# 1. Copier le modèle d'environnement local
cp .env.example .env

# 2. Activer les hooks Git anti-secrets
git config core.hooksPath .githooks

# 3. Installer les dépendances
pnpm install

# 4. Démarrer PostgreSQL 16 (rôles ros_migrator & ros_app + btree_gist) et appliquer 0001..0012
pnpm run db:up

# 5. Exécuter les contrôles de sécurité, qualité et tests
pnpm run check:secrets
pnpm run check:tokens
pnpm run lint
pnpm run typecheck
pnpm run test:unit
pnpm run test:integration

# 6. Auditer la conformité L14 et les 90 décisions
node scripts/verify-l14-readiness-audit.mjs

# 7. Démarrer l'application web locale
pnpm run dev
```
