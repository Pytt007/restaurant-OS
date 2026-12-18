# Restaurant OS — Plateforme SaaS Web (Gel Officiel Web L00–L14 + UAT + UX-01..UX-04)

> **Statut au 16 décembre 2026** : **Produit Web local prêt à 100 % (`TECHNICAL_LOCAL_READY`)** — Lots `L00` à `L14`, recette UAT finale, replanification atomique, `UX-01` à `UX-04`, clôture `RES-01`/`RES-02`, socle staging (R2 + cron maintenance), pages légales provisoires et seed démo idempotent.  
> **Commercialisation / Déploiement** : **`NO-GO COMMERCIALISATION`** — aucun fournisseur externe activé (Jèko, Brevo, WhatsApp, FNE DGI, Neon, Cloudflare Prod), aucun paiement réel, aucune dépense. Les 7 gates externes `L14` (`EXT-01`..`EXT-07`) restent en `BLOCKED_EXTERNAL_PROOF_REQUIRED`. Pour un pilote gratuit en staging, voir [`docs/ops/STAGING_PILOT_DEPLOYMENT_GUIDE.md`](docs/ops/STAGING_PILOT_DEPLOYMENT_GUIDE.md).

## Références officielles & Transition Mobile
- [`docs/architecture/WEB_CLOSURE_AND_MOBILE_HANDOFF.md`](docs/architecture/WEB_CLOSURE_AND_MOBILE_HANDOFF.md) — **Document de référence technique pour la conception de Restaurant OS Mobile** (architecture finale, inventaire des `98` routes `/api/v1`, authentification, RBAC & formules, replanification atomique, plan de salle 2D, invitations, notifications et état L14).
- [`docs/architecture/UX01_UX04_DECISIONS_AND_RESIDUAL_ANOMALIES.md`](docs/architecture/UX01_UX04_DECISIONS_AND_RESIDUAL_ANOMALIES.md) — **Décisions complémentaires `UX-01` à `UX-04` et registre des anomalies résiduelles (`RES-01`, `RES-02`)**.
- [`docs/openapi/openapi.v1.json`](docs/openapi/openapi.v1.json) — Spécification OpenAPI 3.1.0 (`1.14.0-web-audit-freeze`) synchronisée sur **100 % des `98` routes `/api/v1`**.
- [`docs/compliance/L14_COMPLIANCE_AND_EXTERNAL_GATES.md`](docs/compliance/L14_COMPLIANCE_AND_EXTERNAL_GATES.md) — Matrice de conformité ivoirienne (Jèko, FNE DGI, ARTCI, tarifs `DEC-076`) et prérequis externes.
- `Restaurant_OS_PreDeveloppement_V4_2/` — Référentiel métier figé (`DEC-001` à `DEC-090`).
- `Restaurant_OS_ClickUp_UX_Design_System_V0_4/` — Design System **Obsidian & Ambre V0.4** et 19 maquettes.

## Architecture du monorepo
- `apps/web` — Next.js 15.5 App Router (`29` pages applicatives + pages légales provisoires `/cgu`, `/confidentialite`, `/mentions-legales`) + Tailwind CSS v4 + PWA minimal (network-only sur `/api/*`, `/r/*`, `/app/*`, `/admin/*`, `/invitations/*`, `/reservations/*`) + `98` routes REST `/api/v1` + `/api/auth/[...all]` + `/api/internal/cron/maintenance` compatibles Cloudflare Workers (`vinext` / `workerd`).
- `apps/worker` — Exécuteur asynchrone (outbox notifications, rapprochement incertain, expirations, rappels, et boucle locale `pnpm --filter @ros/worker dev:cron`).
- `packages/ui` — Tokens CSS figés Obsidian & Ambre V0.4 (`18` tokens `--ros-*`), primitives accessibles, compteurs statistiques sans rejeu (`AnimatedCounter`) et animations UX-04 conformes `prefers-reduced-motion`.
- `packages/contracts` — Schémas Zod `/api/v1`, codes d'erreurs normalisés, catalogue RBAC (`DEC-031`, `DEC-039`, `DEC-081`) et générateur OpenAPI 3.1.
- `packages/domain` — Logique métier pure (disponibilités multi-fenêtres/minuit, machine à états, abonnements/cycles/grâce/quotas, notifications, portabilité, rapports, audit).
- `packages/db` — Drizzle ORM, **`15` migrations PostgreSQL 16 (`0001`–`0015`)**, `59` tables publiques, **`49/49` tables multi-tenant sous `FORCE ROW LEVEL SECURITY`** (`ros_app`), `11/11` tables append-only et exclusion concurrente `btree_gist`.
- `packages/providers` — Ports (`Clock`, `Email`, `Payment`, `ObjectStorage` avec `CloudflareR2ObjectStorage`) et simulateurs locaux fail-closed (`local_email_simulator`, `local_jeko_simulator`).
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

# 4. Démarrer PostgreSQL 16 (rôles ros_migrator & ros_app + btree_gist), appliquer 0001..0015 et charger la démo
pnpm run db:up
pnpm run db:migrate
pnpm run db:seed:demo

# 5. Exécuter les contrôles de sécurité, qualité et tests (157 unitaires + 85 intégration PG16)
pnpm run check:secrets
pnpm run check:tokens
pnpm run lint
pnpm run typecheck
pnpm run test:unit
pnpm run test:integration

# 6. Auditer la conformité L14 (90/90 décisions) et la compatibilité Cloudflare Workers (workerd)
node scripts/verify-l14-readiness-audit.mjs
pnpm --filter @ros/web workers:build && node scripts/spike-a-workers-local.mjs && node scripts/verify-l03-workers-local.mjs

# 7. Démarrer l'application web locale et exécuter la non-régression Playwright UX-01..UX-04
pnpm run dev
# (dans un second terminal)
node scripts/verify-ux01-04-stabilization.mjs
```
