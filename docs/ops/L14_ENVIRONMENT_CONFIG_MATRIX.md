# L14 — Matrice de Configuration d'Environnements Sans Secret (Restaurant OS)

- **Lot** : `L14` — Séparation stricte des environnements, garde-fous fail-closed et politique zéro secret
- **Sources auditées au commit `b28e78d`** :
  - `packages/config/src/env.ts` (`serverEnvSchema` / `parseServerEnv`)
  - `.env.example`
  - `apps/web/wrangler.jsonc`
  - `apps/web/src/**` (`health/route.ts`, `auth.ts`, `db-request.ts`, `payment-provider.ts`, `widget-cors.ts`, `middleware.ts`, `invitations/route.ts`)
  - `apps/worker/src/index.ts` (squelette Lot 0 — zéro variable lue directement à ce stade)
  - `packages/db/drizzle.config.ts` et `packages/db/scripts/migrate.ts`
  - Suites de tests d'intégration (`apps/web/tests/**`, `packages/db/tests/**`)

> [!CAUTION]
> **ZÉRO SECRET RÉEL DANS CE DOCUMENT ET DANS GIT.**
> Toutes les valeurs sensibles ci-dessous sont des marqueurs abstraits (`<SECRET_COFFRE>`) ou des valeurs synthétiques exclusivement locales (`local-only`). Toute clé réelle doit être injectée côté serveur via le gestionnaire de secrets de l'infrastructure (`wrangler secret put` / variables chiffrées CI/CD).

---

## 1. Inventaire exact des variables d'environnement existantes (`b28e78d`)

### 1.1 Variables déclarées dans `packages/config/src/env.ts` et `.env.example`

| Variable | Type / Valeurs | Secret ? | Consommateurs réels (`b28e78d`) | `local` | `test` | `staging` | `production` |
|---|---|---|---|---|---|---|---|
| `NODE_ENV` | `development` \| `test` \| `production` | Non | `@ros/config`, `widget-cors.ts`, `middleware.ts` | `development` | `test` | `production` | `production` |
| `APP_ENV` | `local` \| `test` \| `staging` \| `production` | Non | `@ros/config`, `auth.ts`, `db-request.ts`, `payment-provider.ts`, `widget-cors.ts`, `middleware.ts`, `invitations/route.ts`, `wrangler.jsonc` | `local` | `test` | `staging` | `production` |
| `APP_URL` | URL absolue | Non | `@ros/config`, `auth.ts`, `payment-provider.ts`, `widget-cors.ts`, `middleware.ts` | `http://localhost:3000` | `http://localhost:3000` | `https://staging.<domaine>` | `https://<domaine>` |
| `APP_DEFAULT_TIMEZONE` | IANA TZ | Non | `@ros/config`, `.env.example` | `Africa/Abidjan` | `Africa/Abidjan` | `Africa/Abidjan` | `Africa/Abidjan` |
| `LOG_LEVEL` | `debug` \| `info` \| `warn` \| `error` | Non | `@ros/config`, `.env.example` | `debug` ou `info` | `warn` | `info` | `info` |
| `PRICING_PUBLIC_ENABLED` | `"true"` \| `"false"` | Non | `@ros/config`, `api/v1/health/route.ts`, `wrangler.jsonc` | `false` | `false` | `false` *(tant que `DEC-076` non signé)* | `false` *(tant que `DEC-076` non signé)* |
| `REAL_PAYMENTS_ENABLED` | `"true"` \| `"false"` | Non | `@ros/config`, `api/v1/health/route.ts`, `wrangler.jsonc` | `false` *(interdit `true`)* | `false` *(interdit `true`)* | `false` *(tant que `DEC-060` non prouvé)* | `false` *(tant que `DEC-060` + `DEC-077` non prouvés)* |
| `WHATSAPP_ENABLED` | `"true"` \| `"false"` | Non | `@ros/config`, `wrangler.jsonc` | `false` | `false` | `false` *(opt-in payant `DEC-071`)* | `false` *(opt-in payant `DEC-071`)* |
| `DATABASE_URL_APP` | URI PostgreSQL (`ros_app` `NOBYPASSRLS`) | **Oui (Serveur)** | `@ros/config`, `apps/web/src/lib/db-request.ts` | PostgreSQL Docker local (`ros_app`) | Base test isolée (`ros_app`) | `<SECRET_COFFRE>` (Neon staging / Hyperdrive) | `<SECRET_COFFRE>` (Neon prod / Hyperdrive) |
| `DATABASE_URL_MIGRATOR` | URI PostgreSQL (`ros_migrator`) | **Oui (CI / Migration)** | `@ros/config`, `packages/db/drizzle.config.ts`, `packages/db/scripts/migrate.ts` | PostgreSQL Docker local (`ros_migrator`) | Base test isolée (`ros_migrator`) | `<SECRET_CI_STAGING>` *(hors runtime web)* | `<SECRET_CI_PROD>` *(hors runtime web)* |
| `BETTER_AUTH_URL` | URL absolue | Non | `@ros/config`, `auth.ts`, `payment-provider.ts`, `widget-cors.ts`, `middleware.ts` | `http://localhost:3000` | `http://localhost:3000` | `https://staging.<domaine>` | `https://<domaine>` |
| `BETTER_AUTH_SECRET` | Chaîne `>= 32` chars | **Oui (Serveur)** | `@ros/config`, `apps/web/src/lib/auth.ts` | Synthétique local (`local-only-...`) | Synthétique test (`>= 32` chars) | `<SECRET_COFFRE_STAGING>` *(interdit `local-only`)* | `<SECRET_COFFRE_PROD>` *(interdit `local-only`)* |
| `PAYMENT_PROVIDER` | `fake` \| `jeko` \| `paystack` | Non | `@ros/config`, `.env.example` | `fake` *(seul autorisé)* | `fake` *(seul autorisé)* | `fake` *(jusqu'à sandbox `EXT-01`)* | `jeko` *(uniquement après clôture `EXT-01`)* |
| `EMAIL_PROVIDER` | `fake` \| `brevo` | Non | `@ros/config`, `.env.example` | `fake` | `fake` | `brevo` *(après `EXT-05` + L10)* | `brevo` *(après `EXT-05` + L10)* |
| `OBJECT_STORAGE_PROVIDER` | `local` \| `r2` \| `s3` | Non | `@ros/config`, `.env.example` (`ADR-013`) | `local` | `local` | `r2` *(après `M0` + `EXT-05`)* | `r2` *(après `M0` + `EXT-05`)* |
| `LOCAL_OBJECT_STORAGE_DIR` | Chemin relatif | Non | `@ros/config`, `.env.example` | `.local-storage` | Répertoire temp test | Non utilisé | Non utilisé |
| `REAUTH_FRESHNESS_SECONDS` | Entier `60..3600` | Non | `@ros/config`, `.env.example` | `900` | `900` | `900` | `900` |

### 1.2 Variables supplémentaires lues dans `apps/web`, Docker local ou les tests (`b28e78d`)

| Variable | Secret ? | Consommateurs exacts (`b28e78d`) | Rôle & règle stricte par environnement |
|---|---|---|---|
| `PAYMENT_PROVIDER_MODE` | Non | `apps/web/src/lib/payment-provider.ts` (`assertJekoSimulatorAllowed`) | **Garde-fou critique fail-closed** : en `local`/`test`, seul absent/`""` ou `jeko_simulator` est accepté. En `staging`/`production`, toute tentative d'accès au simulateur échoue systématiquement en HTTP `503` (`JekoProductionBlockedError`). |
| `JEKO_SIMULATOR_WEBHOOK_SECRET` | Local uniquement | `apps/web/src/lib/payment-provider.ts` | Secret HMAC synthétique du simulateur local uniquement (`local`/`test`). **Interdit en `staging`/`production`.** |
| `JEKO_SIMULATOR_MERCHANT_ID` | Non | `apps/web/src/lib/payment-provider.ts` | Identifiant marchand fictif du simulateur (`local`/`test`). **Interdit en `staging`/`production`.** |
| `MAILPIT_SMTP_HOST` / `MAILPIT_SMTP_PORT` | Non | `.env.example`, `infra/docker/docker-compose.yml` | Capture SMTP locale (`localhost:1025`). **Strictement `local` uniquement.** |
| `DATABASE_URL_TEST_MIGRATOR` / `DATABASE_URL_TEST_APP` | Local/Test | `apps/web/tests/integration/*`, `packages/db/tests/integration/*`, `scripts/verify-l14-readiness-audit.mjs` | Bases PostgreSQL isolées pour tests automatisés (`restaurant_os_test*`). **Jamais définies en `staging`/`production`.** |

### 1.3 État de `apps/worker` & extensions post-intégration `L10`–`L13`

- `apps/worker/src/index.ts` inclut désormais le traitement de lot outbox L10 (`runNotificationOutboxWorkerTick`) avec leasing atomique `FOR UPDATE SKIP LOCKED`, réconciliation `uncertain` (`DEC-056`) et confinement strict sur le simulateur e-mail local (`LocalEmailSimulator`, 0 appel réseau externe Brevo/WhatsApp/SMS).
- **Garde-fous L10–L13 intégrés** :
  - `apps/web/src/lib/api-response.ts` : plafond `MAX_JSON_BODY_BYTES = 256 KiB` par défaut (`413`), avec dérogation explicite `<= 10 Mo` sur `PUT /api/v1/restaurants/{id}/data/imports/{jobId}/source` (`DEC-089`).
  - `apps/web/src/lib/security-headers.ts` : `sanitizeRequestId` et `Strict-Transport-Security` (HSTS) activé en `staging` / `production`.
  - `apps/web/src/lib/auth.ts` : `resolveTrustedAuthOrigins` confinant `localhost`/`127.0.0.1` à `local`/`test`.
  - `packages/db/migrations/0012_l13_security_hardening_privileges.sql` : `REVOKE ALL ON TABLE _ros_migrations FROM ros_app;`.

---

## 2. Variables futures requises avant Staging / Production (`BLOCKED_EXTERNAL_PROOF_REQUIRED`)

Ces variables **ne doivent PAS être créées ni valorisées** tant que les gates externes correspondants de `docs/compliance/L14_COMPLIANCE_AND_EXTERNAL_GATES.md` ne sont pas levés :

| Variable future | Gate bloquant | Secret ? | Environnements cibles |
|---|---|---|---|
| `JEKO_API_KEY`, `JEKO_WEBHOOK_SECRET`, `JEKO_MERCHANT_ID`, `JEKO_API_BASE_URL` | `EXT-01` (`DEC-060`) | **Oui** | `staging` (sandbox marchand), `production` (prod marchand) |
| `BREVO_API_KEY`, `BREVO_SENDER_EMAIL`, `BREVO_SENDER_NAME` | `EXT-05` (`DEC-061`) + fusion `L10` | **Oui (`API_KEY`)** | `staging`, `production` |
| `WHATSAPP_API_TOKEN`, `WHATSAPP_PHONE_NUMBER_ID`, `WHATSAPP_WEBHOOK_VERIFY_TOKEN` | `EXT-05` (`DEC-071`) | **Oui** | Uniquement si activation explicite opt-in approuvée |
| `FNE_API_KEY`, `FNE_API_BASE_URL`, `FNE_TAXPAYER_NCC` *(noms définitifs selon spécification DGI)* | `EXT-02` (`DEC-077`) | **Oui** | `staging` (recette DGI), `production` |
| `R2_ACCOUNT_ID`, `R2_BUCKET_NAME`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (ou binding Workers R2) | `EXT-05` (`ADR-013`) + `M0`–`M3` | **Oui** | `staging`, `production` |

---

## 3. Séparation stricte `local` / `test` / `staging` / `production`

| Critère d'isolation | `local` | `test` | `staging` | `production` |
|---|---|---|---|---|
| Base PostgreSQL | Docker `restaurant_os_local` | Bases Docker dédiées (`restaurant_os_test*`) | Projet/branche Neon dédié staging | Projet Neon production isolé + PITR |
| Secrets & clés | Synthétiques (`local-only`) | Synthétiques éphémères | Coffre staging dédié | Coffre production dédié (0 secret partagé avec staging) |
| Fournisseur paiement | `jeko_simulator` local uniquement | `jeko_simulator` local uniquement | Sandbox marchand Jèko (après `EXT-01`) | Jèko production (après `EXT-01` + `EXT-02` + `EXT-04`) |
| Fournisseur e-mail | `fake` / Mailpit local | `fake` en mémoire | Brevo domaine/destinataires test | Brevo domaine authentifié SPF/DKIM/DMARC |
| Origines `localhost` (widget CORS/CSP) | Autorisées | Autorisées | Autorisées si besoin test | **Interdites** (`APP_ENV === "production"`) |
| Données PII réelles | **Interdit** (jeux synthétiques) | **Interdit** (jeux synthétiques) | **Interdit** (jeux synthétiques) | Autorisées uniquement après GO commercial `L15` |

---

## 4. Inventaire des garde-fous fail-closed vérifiés dans le code (`b28e78d`)

1. **Confinement fail-closed du simulateur Jèko (`apps/web/src/lib/payment-provider.ts`)** :
   - `assertJekoSimulatorAllowed(env)` impose une liste blanche stricte :
     - `APP_ENV` doit valoir exactement `"local"` ou `"test"` (toute absence, chaîne vide, `staging`, `production`, `development`, `preview` ou valeur inconnue est rejetée).
     - `PAYMENT_PROVIDER_MODE` doit être absent/vide ou valoir `"jeko_simulator"` (toute valeur `jeko_live`, `stripe`, etc. est rejetée).
   - En cas de rejet, `assertRealJekoBlocked()` lève `JekoProductionBlockedError` (`code = "JEKO_REAL_PROVIDER_BLOCKED"`), traduit en HTTP `503` sur :
     - `POST /api/v1/restaurants/{id}/subscription/renewal-order`
     - `POST /api/v1/restaurants/{id}/subscription/upgrade-order`
     - `POST /api/v1/restaurants/{id}/subscription/regularization-order`
     - `POST /api/v1/providers/jeko/webhook` (via `billing-engine.ts`).
2. **Validation Zod de configuration (`packages/config/src/env.ts`)** :
   - En `staging` / `production` : rejette tout `BETTER_AUTH_SECRET` contenant `local-only` et tout `DATABASE_URL_APP` contenant `local_app_dev_only`.
   - En `local` / `test` : rejette `REAL_PAYMENTS_ENABLED=true` et tout `PAYMENT_PROVIDER !== "fake"`.
   - Par défaut : `PRICING_PUBLIC_ENABLED=false`, `REAL_PAYMENTS_ENABLED=false`, `WHATSAPP_ENABLED=false`.
3. **Fallback DB et Auth strictement bornés (`db-request.ts`, `auth.ts`)** :
   - `resolveAppDatabaseUrl()` et `resolveAuthSecret()` lèvent une erreur bloquante si `DATABASE_URL_APP` ou `BETTER_AUTH_SECRET` (>= 32 chars) manquent hors `local`/`test`.
4. **Confinement des origines de confiance (`widget-cors.ts`, `middleware.ts`)** :
   - Les origines same-origin sont lues uniquement depuis `APP_URL` et `BETTER_AUTH_URL` (jamais `Host` / `X-Forwarded-Host`), et `localhost` est refusé en `APP_ENV=production`.
5. **Configuration Workers locale (`apps/web/wrangler.jsonc`)** :
   - Déclare explicitement `APP_ENV: "local"`, `PRICING_PUBLIC_ENABLED: "false"`, `REAL_PAYMENTS_ENABLED: "false"`, `WHATSAPP_ENABLED: "false"` et zéro secret.

> [!NOTE]
> **Mise à jour pré-staging (complétée)** :
> `parseServerEnv` (`@ros/config`) inclut désormais `PAYMENT_PROVIDER_MODE`, `R2_BUCKET_BINDING`, `CRON_SHARED_SECRET`, `BREVO_SENDER_EMAIL` et `BREVO_SENDER_NAME`, et est invoqué via `getValidatedServerEnv` (`apps/web/src/lib/server-env.ts`) dans `db-request.ts` (hors `local`/`test`) et `/api/v1/health`. L'adaptateur `CloudflareR2ObjectStorage` (`packages/providers/src/r2-storage.ts`) et la route interne protégée `/api/internal/cron/maintenance` sont également prêts pour le déploiement staging.

---

## 5. Politique Zéro Secret dans Git

1. **Fichiers interdits** : tout fichier `.env`, `.env.local`, `.env.production`, `.env.staging`, `*.pem`, `*.key`, `id_rsa` est interdit dans Git (seul `.env.example` sans secret est autorisé).
2. **Contrôles automatisés obligatoires** :
   - Hook pré-commit (`.githooks/`) exécutant `node scripts/check-secrets.mjs --staged`.
   - Contrôle complet du dépôt via `pnpm check:secrets` (détection PEM, clés Brevo `xkeysib-`, AWS `AKIA`, tokens Cloudflare, URI Neon `.neon.tech`, clés `jeko_live_`, `sk_live_`, `rk_live_`, GitHub PAT).
   - Audit L14 `node scripts/verify-l14-readiness-audit.mjs` vérifiant l'absence de toute URL d'API fournisseur live dans `apps/web/src` et `packages/providers/src`.
3. **Interdiction client (`NEXT_PUBLIC_*`)** : aucun secret serveur ne doit jamais être préfixé `NEXT_PUBLIC_` ni transmis dans un composant client, un export CSV/ZIP ou un message d'erreur HTTP.
4. **En cas d'exposition accidentelle dans Git** : considérer immédiatement le secret comme compromis, exécuter la rotation d'urgence (§2 du runbook `L14_OPERATIONS_AND_INCIDENT_RUNBOOK.md`), puis purger l'historique conformément à la procédure sécurité.
