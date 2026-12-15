# Restaurant OS — Guide de Déploiement Staging / Pilote Privé (Sans Paiement Réel)

Ce guide permet de déployer **Restaurant OS** en ligne en environnement **`staging`** pour vos démonstrations et tests pilotes gratuits, **sans aucune démarche administrative préalable** (Jèko, FNE DGI, ARTCI restent désactivés : `REAL_PAYMENTS_ENABLED=false`, `PRICING_PUBLIC_ENABLED=false`).

---

## 1. Prérequis techniques (comptes gratuits uniquement)

1. **Neon PostgreSQL** (tier gratuit) :
   - Créer un projet PostgreSQL 16 (ex. `restaurant-os-staging`).
   - Créer les deux rôles exigés par l'architecture (`infra/docker/init/01_init_roles_and_extensions.sql`) avec des mots de passe forts générés aléatoirement :
     - `ros_migrator` : propriétaire des migrations DDL uniquement.
     - `ros_app` : `NOSUPERUSER NOCREATEDB NOCREATEROLE NOBYPASSRLS` (soumis à `FORCE ROW LEVEL SECURITY`).
   - Activer les extensions `btree_gist` et `pgcrypto` sur la base cible.
2. **Cloudflare** (Workers + Hyperdrive + R2) :
   - Créer un bucket R2 privé : `restaurant-os-staging-portability` (ajouter une règle lifecycle de purge à 1 jour / 24 h en plus de la purge applicative).
   - Créer une configuration **Hyperdrive** pointant vers la chaîne `ros_app` de Neon Staging (mode transactionnel compatible `SET LOCAL`).
   - Décommenter `r2_buckets` et `hyperdrive` dans `apps/web/wrangler.jsonc` sous `env.staging` avec vos IDs réels.
3. **Sous-domaine de test** :
   - Utiliser l'URL `*.workers.dev` ou un sous-domaine `https://staging.<votre-domaine>` avec HTTPS strict.

---

## 2. Secrets à configurer (zéro secret dans Git)

### 2.1 Secrets Cloudflare Workers (`apps/web`)
Exécuter depuis `apps/web` :
```bash
pnpm exec wrangler secret put DATABASE_URL_APP --env staging
pnpm exec wrangler secret put BETTER_AUTH_SECRET --env staging
pnpm exec wrangler secret put CRON_SHARED_SECRET --env staging
```
> - `BETTER_AUTH_SECRET` et `CRON_SHARED_SECRET` doivent contenir **au moins 32 caractères aléatoires** (jamais de valeur `local-only`).
> - Configurer également `APP_URL` et `BETTER_AUTH_URL` sur l'URL exacte du staging (ex. `https://restaurant-os-web-staging.<compte>.workers.dev`).

### 2.2 Secrets GitHub Actions (environnement `staging`)
Dans **Settings → Environments → `staging`** du dépôt GitHub, renseigner :
- `STAGING_DATABASE_URL_MIGRATOR` : URI PostgreSQL de `ros_migrator` sur Neon Staging.
- `CLOUDFLARE_API_TOKEN` : jeton Cloudflare avec droits Workers Scripts Edit + R2.
- `CLOUDFLARE_ACCOUNT_ID` : identifiant du compte Cloudflare.

---

## 3. Déploiement (manuel et contrôlé)

### Option A — Via GitHub Actions (recommandé)
1. Ouvrir l'onglet **Actions → Déploiement Staging / Pilote (Manuel uniquement)** (`.github/workflows/deploy-staging.yml`).
2. Cliquer **Run workflow** et saisir `DEPLOY_STAGING` dans le champ de confirmation.
3. Le workflow exécute les contrôles (`check:secrets`, `check:tokens`, `lint`, `typecheck`, `test:unit`, `verify-l14-readiness-audit.mjs --skip-db`), applique les 15 migrations sur Neon Staging, compile `vinext` et déploie le Worker.

### Option B — Depuis votre poste
```bash
# 1. Appliquer les 15 migrations sur Neon Staging
DATABASE_URL_MIGRATOR="<URI_ROS_MIGRATOR_STAGING>" pnpm --filter @ros/db db:migrate

# 2. Builder et déployer sur Cloudflare Workers Staging
pnpm --filter @ros/web workers:build
cd apps/web && pnpm exec wrangler deploy --env staging
```

---

## 4. Cron de maintenance planifiée (`/api/internal/cron/maintenance`)

La route interne `POST /api/internal/cron/maintenance` (protégée par `Authorization: Bearer <CRON_SHARED_SECRET>` et fail-closed HTTP `503` si le secret manque) permet de planifier :
- l'expiration des réservations `pending` dépassées ;
- la purge des artefacts d'export de portabilité > 24 h.

Exemple d'appel planifié (toutes les 15 minutes depuis un Worker cron ou GitHub Actions) :
```bash
curl -X POST "https://<votre-url-staging>/api/internal/cron/maintenance" \
  -H "Authorization: Bearer <CRON_SHARED_SECRET>" \
  -H "Content-Type: application/json" \
  -d '{}'
```
> Optionnel : définir `CRON_SAAS_ADMIN_USER_ID` en variable/secret serveur si vous souhaitez que le cron balaie automatiquement jusqu'à 100 restaurants actifs sans passer `restaurantIds` dans le corps JSON.

---

## 5. Rappel strict avant toute ouverture commerciale

Le mode `staging` reste **strictement non commercial** :
- `REAL_PAYMENTS_ENABLED="false"` et `PRICING_PUBLIC_ENABLED="false"` ;
- Aucune donnée client réelle ou PII sensible de production tant que les gates `EXT-01` à `EXT-07` de `docs/compliance/L14_COMPLIANCE_AND_EXTERNAL_GATES.md` ne sont pas tous levés.
