# ADR-012 — Rapport Factuel des 3 Spikes Techniques du Lot 0 (`L00.5`)

- **Date** : 24 novembre 2026
- **Environnement de mesure** : Windows local, Node `v24.21.0`, pnpm `12.23.0`, Docker `29.9.3`, PostgreSQL `16-alpine`, Next.js `15.5.29`, React `19.3.1`, Better Auth `1.7.27`, Drizzle ORM `0.43.1`, `vinext 1.4.6`, `@cloudflare/vite-plugin 1.70.1`, `wrangler 4.168.0` (`workerd` local).
- **Règle d'honnêteté V4.2** : distinction stricte entre **vérification statique / compilation** et **test réellement exécuté**.

---

## 1. Spike A — Compatibilité et exécution locale Cloudflare Workers (`vinext` + `workerd`)

- **Vérifications statiques et compilations exécutées** :
  - `pnpm --filter @ros/web workers:check` (`vinext@1.4.6`) : **95 % compatible** (10 supportés dont `next/server`, `better-auth`, `tailwindcss`, `transpilePackages`, `poweredByHeader`, App Router et `src/middleware.ts` ; 1 partiel `reactStrictMode` Pages Router ; **0 problème bloquant**).
  - `pnpm --filter @ros/web build` (`next build`) : compilé sans erreur.
  - `pnpm --filter @ros/web workers:build` (`vite build` avec `vinext()` + `@cloudflare/vite-plugin`) : bundle Worker complet généré dans `apps/web/dist/server/wrangler.json`.
- **Tests d'exécution réelle dans le runtime Cloudflare Workers local (`workerd`)** :
  - Commande : `node scripts/spike-a-workers-local.mjs` (`wrangler dev --local --config dist/server/wrangler.json`, zéro compte Cloudflare, zéro déploiement).
  - **Résultat mesuré : PASSÉ** — requêtes HTTP réelles exécutées contre `workerd` local sur `http://127.0.0.1:8788` :
    - `GET /api/v1/health` → `200`, JSON `{ data: { status: "ok", apiVersion: "v1", pricingPublicEnabled: false, realPaymentsEnabled: false }, meta: { requestId } }`, `Cache-Control: no-store`, `Referrer-Policy: no-referrer`, `X-Content-Type-Options: nosniff`.
    - `GET /` → `200`, HTML SSR Design System V0.4 rendu, `X-Frame-Options: DENY`.
    - `GET /sw.js` → `200`, Service Worker PWA servi avec `NEVER_CACHE_PREFIXES`.
- **Reste à prouver dans les lots ultérieurs** : exécution de Better Auth + connexion PostgreSQL/Neon (WebSocket Pool ou Hyperdrive) *à l'intérieur* du Worker en `L01`, ainsi que les limites mémoire/CPU (128 Mo) sur parseur XLSX/ZIP en `M1`/`M3`.

---

## 2. Spike B — Better Auth + TOTP + Codes de secours + `CF-Connecting-IP`

- **Vérifications unitaires (instanciation & helpers)** :
  - `apps/web/tests/unit/security-and-pwa.test.ts` : instanciation `betterAuth` + `drizzleAdapter(pg)` + `twoFactor` + résolution prioritaire `CF-Connecting-IP` → **PASSÉ (4/4)**.
- **Test d'exécution réelle end-to-end contre PostgreSQL 16 Docker (`restaurant_os_test`)** :
  - Commande : `pnpm --filter @ros/web test:integration` (`apps/web/tests/integration/better-auth-totp.integration.test.ts`).
  - **Résultat mesuré : PASSÉ (1/1 scénario complet en ~704 ms)** :
    1. Migration temporaire Better Auth sur PostgreSQL 16 (`getMigrations` → `runMigrations`), tables supprimées en `afterAll` (zéro table persistée en Lot 0).
    2. `POST /api/auth/sign-up/email` avec en-tête `CF-Connecting-IP` → compte créé + cookie de session émis.
    3. `POST /api/auth/two-factor/enable` → `otpauth://totp/...` + **10 codes de secours** générés.
    4. `POST /api/auth/two-factor/verify-totp` → rejet d'un code invalide (`000000`), puis validation d'un code **TOTP RFC 6238** calculé depuis le secret.
    5. `POST /api/auth/sign-out` puis `POST /api/auth/sign-in/email` → exige le 2FA (`twoFactorRedirect: true`).
    6. `POST /api/auth/two-factor/verify-backup-code` → authentification réussie via le 1er code de secours + `GET /api/auth/get-session` confirme `twoFactorEnabled: true`.
    7. **Rejeu du même code de secours** → **rejeté** (usage unique prouvé).
- **Reste à prouver en `L01`** : exécution des routes Better Auth dans le runtime `workerd` avec l'adaptateur PostgreSQL/Neon retenu et la fraîcheur de réauthentification (`reauth`).

---

## 3. Spike C — PostgreSQL 16 `FORCE ROW LEVEL SECURITY` (`ros_app`) + `btree_gist` `EXCLUDE` (20 requêtes concurrentes)

- **Test d'exécution réelle contre PostgreSQL 16 Docker (`ros-postgres-local` / `restaurant_os_test`)** :
  - Commande : `pnpm --filter @ros/db test:integration` (`packages/db/tests/integration/rls-exclusion.integration.test.ts`).
  - **Résultat mesuré : PASSÉ (3/3 tests en ~186 ms)** :
    1. Rôle applicatif `ros_app` vérifié en base : `rolsuper = false`, `rolbypassrls = false`.
    2. Isolation stricte Tenant A / Tenant B sous `FORCE ROW LEVEL SECURITY` avec `withTenantTransaction` (`SET LOCAL app.tenant_id`) : `0` ligne visible sans contexte tenant, rejet RLS en écriture croisée, aucune fuite de contexte sur le pool de connexions.
    3. Concurrence `EXCLUDE USING gist (restaurant_id WITH =, table_id WITH =, occupancy_period WITH &&)` avec `btree_gist` sur **20 requêtes simultanées** : **exactement 1 commit réussi et 19 rejets SQLSTATE `23P01`** (`exclusion_violation`). Table technique temporaire supprimée en `afterAll`.
- **Stratégie Neon/Workers retenue pour `L01`** : exclure le mode Neon HTTP stateless pour les transactions d'allocation/quota ; utiliser un pool transactionnel (`@neondatabase/serverless` WebSocket `Pool` ou Cloudflare Hyperdrive + `pg`) garantissant `BEGIN ... SET LOCAL ... COMMIT` sous `ros_app`.
