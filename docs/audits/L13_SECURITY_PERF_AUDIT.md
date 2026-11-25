# Audit Sécurité, Performances & Durcissement — Lot 13 (L13)

- **Projet** : Restaurant OS (SaaS multi-tenant PostgreSQL 16 + Next.js 15 / Cloudflare Workers)
- **Référentiels** : `10_Backlog §2 (L13)` & `09_Plan_de_tests §4–5` (`SEC-001..009`, `RES-001`, `QUOTA-001`, `PAY-003`, `OPS-001`, `OPS-002`, `DEC-039`, `DEC-060`, `DEC-078`)
- **Socle audité** : commit `b28e78d` (Lots L00 à L09 intégrés)
- **Branche d'audit** : `feat/lot13-security-perf-hardening`
- **Base PostgreSQL 16 isolée** : `restaurant_os_test_l13` (conteneur `ros-postgres-local`, port `5433`, rôle applicatif `ros_app`, rôle de migration `ros_migrator`)
- **Serveur de charge local** : `next start -H 127.0.0.1 -p 3113` (`APP_ENV=test`, `PAYMENT_PROVIDER_MODE=jeko_simulator`)

> **Note de gouvernance obligatoire (rejeu post-fusion L10–L12)** :
> Cette campagne L13 a été exécutée de manière autonome sur le socle `b28e78d` (L00–L09) sans ajouter de migration SQL et sans modifier les fichiers partagés par les lots parallèles L10, L11 et L12. **La campagne complète L13 (tests RLS, durcissement HTTP, charge/concurrence et sauvegarde/restauration) devra obligatoirement être rejouée après intégration des lots L10 (notifications/outbox), L11 (portabilité import/export) et L12 (CRM/rapports/audit/admin)** afin de valider automatiquement les nouvelles tables SQL (couverture FORCE RLS 100 %), les nouveaux endpoints HTTP et leur tenue en charge.

---

## 1. Synthèse & Verdict

| Domaine vérifié | Suite / Harnais | Résultat |
|---|---|---|
| Audit exhaustif FORCE RLS & privilèges PG16 (`SEC-001`, `SEC-006`) | `packages/db/tests/integration/l13-security-rls-audit.integration.test.ts` | **PASS (6/6)** — 36/36 tables multi-tenant protégées (`100 %`) |
| Audit sécurité applicatif HTTP / CORS / CSP / Anti-fuite / `DEC-039` / Jèko (`SEC-002..009`) | `apps/web/tests/integration/l13-security-hardening.integration.test.ts` + `apps/web/tests/unit/security-and-pwa.test.ts` | **PASS (5/5 + 4/4)** |
| Charge & Concurrence mesurée (`09_Plan_de_tests §5`, `RES-001`, `QUOTA-001`, `PAY-003`) | `scripts/verify-l13-load-concurrency.mjs` | **PASS (4/4)** — 0 erreur 5xx, `p95 = 1081.9 ms <= 2000 ms` |
| Sauvegarde / Restauration réelle PostgreSQL 16 (`OPS-001`, `DEC-078`) | `scripts/verify-l13-backup-restore-rpo-rto.mjs` | **PASS** — RTO local mesuré **`2.01 s` (`2013.4 ms`)** |
| Qualité statique (`typecheck`, `lint`, `check:tokens`, `check:secrets`, `next build`) | Commandes monorepo | **PASS (0 erreur)** |

**Verdict sur socle `b28e78d`** : **GO** (0 vulnérabilité critique ouverte ; 6 durcissements concrets appliqués et couverts par tests de non-régression ; rejeu final L13 requis après fusion L10–L12).

---

## 2. Audit exhaustif FORCE RLS & Privilèges PostgreSQL 16

Exécuté via `packages/db/tests/integration/l13-security-rls-audit.integration.test.ts` sur `restaurant_os_test_l13` :

- **Inventaire schéma `public`** : **46 tables** au total :
  - **36 tables multi-tenant** : **100 % (36/36)** ont `relrowsecurity = true`, `relforcerowsecurity = true` et au moins 1 politique RLS active dans `pg_policies` (`billing_documents`, `customers`, `dining_tables`, `financial_resolution_events`, `financial_resolutions`, `idempotency_keys`, `invitations`, `memberships`, `occupancy_blocks`, `order_events`, `orders`, `organizations`, `ownership_recovery_cases`, `ownership_transfers`, `payment_attempts`, `payment_events`, `plan_change_requests`, `quota_ledger`, `recovery_requests`, `reservation_access_tokens`, `reservation_events`, `reservation_table_allocations`, `reservations`, `restaurants`, `role_permissions`, `roles`, `schedule_exceptions`, `security_events`, `service_schedules`, `subscription_cycles`, `subscription_events`, `subscriptions`, `table_combination_members`, `table_combinations`, `user_active_contexts`, `zones`).
  - **10 tables globales en liste blanche stricte** : 5 tables Better Auth (`auth_user`, `auth_session`, `auth_account`, `auth_verification`, `auth_two_factor`), 4 tables référentielles/admin (`permission_catalog`, `plans`, `plan_versions`, `saas_admins`) et 1 table technique de migrations (`_ros_migrations`).
  - *Détection automatique future* : le test interroge dynamiquement `pg_class` ; toute nouvelle table métier ajoutée en L10–L12 sans `ENABLE + FORCE ROW LEVEL SECURITY` fera échouer automatiquement l'audit.
- **Attributs du rôle `ros_app`** : `rolsuper = false`, `rolbypassrls = false`, `rolcreaterole = false`, `rolcreatedb = false`.
- **Immutabilité append-only (7/7 tables)** : `security_events`, `reservation_events`, `quota_ledger`, `subscription_events`, `payment_events`, `order_events`, `financial_resolution_events` n'accordent que `SELECT` et `INSERT` à `ros_app`. Les tentatives directes `UPDATE` et `DELETE` sous `ros_app` sont toutes rejetées par PostgreSQL avec le code **`42501`** (`insufficient_privilege`).
- **Protection financière sans `DELETE`** : `subscriptions`, `subscription_cycles`, `orders`, `payment_attempts`, `billing_documents`, `plan_change_requests`, `financial_resolutions` n'accordent ni `DELETE` ni `TRUNCATE` à `ros_app`.
- **Catalogues en lecture seule** : `permission_catalog`, `plans`, `plan_versions`, `saas_admins` sont strictement `SELECT`-only pour `ros_app`.
- **Preuve empirique fail-closed & anti-fuite de pool** :
  - Connexion `ros_app` sans aucune GUC `app.*` : **0 ligne sensible lue** sur l'ensemble des 36 tables multi-tenant (seuls les 3 rôles système immuables `is_system = true` restent lisibles, 0 rôle personnalisé).
  - Connexion `ros_app` sur un pool `max = 1` : après une transaction sur Tenant A (`SET LOCAL app.tenant_id`), une requête suivante sans GUC sur la **même connexion physique** lit **0 ligne**, et une transaction Tenant B lit **0 ligne** appartenant au Tenant A.

### Observation DB non-bloquante (à traiter en migration consolidée post-L10–L12)
- La table technique `_ros_migrations` hérite actuellement des privilèges par défaut `SELECT, INSERT, UPDATE, DELETE` pour `ros_app`. Aucune donnée métier/PII n'y réside, mais il est recommandé d'ajouter `REVOKE ALL ON TABLE _ros_migrations FROM ros_app;` lors de la prochaine migration consolidée après fusion L10–L12 (non modifié ici afin de respecter l'interdiction de migration SQL en parallèle de L10–L12).

---

## 3. Constats de durcissement applicatif & Correctifs isolés appliqués

Six anomalies / axes de durcissement concrets ont été identifiés sur `b28e78d` et corrigés de manière strictement isolée (hors fichiers touchés par L10–L12), chacun couvert par un test automatisé :

1. **[Haute — Performance & Fiabilité] Saturation `max_connections` PostgreSQL (`53300`) sous pic de 100 requêtes concurrentes**
   - **Constat avant correctif** : `apps/web/src/lib/db-request.ts` créait un nouveau `pg.Pool` par appel `withAppPool` même sous serveur Node.js persistant (`next start`). Sous 100 `GET /availability` simultanés, 7 requêtes sur 100 échouaient en HTTP `500` (`200=93, 5xx=7, p95=1487.8 ms, 64.7 req/s`) par épuisement des 100 connexions PostgreSQL locales.
   - **Correctif** (`apps/web/src/lib/db-request.ts`) : conservation stricte du pool éphémère fermé en `finally` sous Cloudflare Workers (`workerd`) et tests Vitest isolés, et utilisation d'un pool partagé borné (`max = 20`) par URL sous serveur Node.js persistant (`next start`), 100 % sûr avec RLS grâce à `SET LOCAL`.
   - **Impact mesuré** : **`100/100` en HTTP `200`, `0` erreur 5xx**, latence `p95` réduite de `1487.8 ms` à **`1081.9 ms`** (`-27 %`), débit augmenté de `64.7` à **`90.3 req/s`** (`+39.6 %`).

2. **[Moyenne — Anti-DoS] Absence de plafond de taille sur les corps JSON API et webhooks**
   - **Correctif** (`apps/web/src/lib/api-response.ts`, `apps/web/src/app/api/v1/providers/jeko/webhook/route.ts`) : ajout de `MAX_JSON_BODY_BYTES = 256 KiB` vérifié sur `Content-Length` puis sur la taille UTF-8 réelle avant `JSON.parse` / vérification HMAC -> rejet propre HTTP **`413`**.

3. **[Moyenne — Injection d'en-têtes / Log flooding] Réflexion non filtrée de `X-Request-ID`**
   - **Correctif** (`apps/web/src/lib/security-headers.ts`, `apps/web/src/middleware.ts`, `apps/web/src/lib/api-response.ts`) : ajout de `sanitizeRequestId` (liste blanche `/^[a-zA-Z0-9._:-]{1,128}$/`, repli UUID v4 en cas de caractères illégaux ou longueur excessive).

4. **[Moyenne — Durcissement Auth Production] Origines locales et `request.url` présentes dans Better Auth `trustedOrigins` hors local/test**
   - **Correctif** (`apps/web/src/lib/auth.ts`) : extraction de `resolveTrustedAuthOrigins` confinant `localhost`/`127.0.0.1` exclusivement à `APP_ENV ∈ {local, test}` et donnant priorité à `BETTER_AUTH_URL` / `APP_URL` dans `resolveBaseUrl` en `staging`/`production` (empêche tout empoisonnement d'origine via l'en-tête `Host`).

5. **[Faible — Défense en profondeur HTTP] `X-Content-Type-Options: nosniff` dans `baseHeaders()` API**
   - **Correctif** (`apps/web/src/lib/api-response.ts`) : ajout systématique sur toutes les réponses `apiSuccess` / `apiError`, même hors middleware.

6. **[Faible — Durcissement TLS] `Strict-Transport-Security` (HSTS) en `production` / `staging`**
   - **Correctif** (`apps/web/src/lib/security-headers.ts`) : émission automatique de `Strict-Transport-Security: max-age=31536000; includeSubDomains` lorsque `APP_ENV ∈ {production, staging}`.

### Autres contrôles sécurité validés (`SEC-002..009`)
- **Droits non délégables (`DEC-039`)** : un `manager` ne peut pas initier un transfert de propriété (`403`) ; un propriétaire sans TOTP activé est bloqué (`403`) ; aucune permission protégée de `PROTECTED_PERMISSION_CODES` ne peut être ajoutée à un rôle personnalisé Premium (`403`, événement journalisé dans `security_events`).
- **Anti-fuite PII / secrets / stack traces** : vérifié sur erreurs `400`, `401`, `403`, `404`, `413`, `500` ainsi que dans le logger `@ros/observability` (`[REDACTED]` sur `authorization`, `cookie`, `jekoSignature`, `password`, `privateToken`, `totpCode`, `apiKey`, `privateLink`).
- **Résistance SQLi & payloads malformés** : requêtes paramétrées PostgreSQL (`$1..$n`) et validation stricte Zod ; tentatives SQLi sur `slug` et query params rejetées en `400`/`404` sans fuite SQL ; JSON tronqué rejeté en `400`.
- **Confinement fail-closed du simulateur Jèko (`DEC-060`)** : matrice complète vérifiée (`APP_ENV` = `production`, `staging`, `development`, `preview`, absent, vide, invalide ; `PAYMENT_PROVIDER_MODE` = `jeko_live`, invalide) -> tous refusés par `JekoProductionBlockedError` / HTTP **`503`** ; seuls `local` et `test` avec mode vide ou `jeko_simulator` sont autorisés.

---

## 4. Résultats mesurés — Charge & Concurrence (`09_Plan_de_tests §5`)

Exécuté via `node scripts/verify-l13-load-concurrency.mjs` contre `next start` (port `3113`, base `restaurant_os_test_l13`) :

| Scénario | Charge concurrente | Réponses HTTP | Vérification SQL (invariant) | `p50` | `p95` | `p99` | Débit | Seuil / Statut |
|---|---|---|---|---:|---:|---:|---:|---|
| **1. Pic consultations disponibilité** | 100 `GET /availability` simultanés | `100 × 200`, `0 × 5xx` | Lecture seule RLS | `965.0 ms` | **`1081.9 ms`** | `1083.1 ms` | `90.3 req/s` | `p95 <= 2000 ms` — **PASS** |
| **2. Concurrence table unique (`RES-001`)** | 30 `POST /reservations` simultanés sur 1 table | `1 × 201`, `29 × 409`, `0 × 5xx` | `1` réservation active, `1` allocation active (**0 double réservation**) | `527.2 ms` | `720.1 ms` | `733.5 ms` | `40.6 req/s` | 0 surbooking — **PASS** |
| **3. Plafond Starter à 98/100 (`QUOTA-001`)** | 15 `POST /reservations` simultanés (20 tables) | `2 × 201`, `13 × 422 (STARTER_QUOTA_EXCEEDED)`, `0 × 5xx` | `SUM(units) = 100 / 100` dans `quota_ledger` | `190.7 ms` | `222.1 ms` | `222.1 ms` | `66.7 req/s` | Exactement 2 acceptées (`<= 100`) — **PASS** |
| **4. Webhooks HMAC concurrents (`PAY-003`)** | 20 `POST /providers/jeko/webhook` identiques | `1 × processed`, `19 × duplicate_ignored`, `0 × 5xx` | `1` cycle payé, `1` document facturation, `1` événement `payment_events` | `195.8 ms` | `284.5 ms` | `294.2 ms` | `67.4 req/s` | 1 seul cycle imputé — **PASS** |

*Comparatif Scénario 1 avant/après correctif `db-request.ts`* :
- Avant : `93 × 200`, `7 × 500` (`53300`), `p50 = 1059.0 ms`, `p95 = 1487.8 ms`, `p99 = 1519.3 ms`, `64.7 req/s`.
- Après : `100 × 200`, `0 × 5xx`, `p50 = 965.0 ms`, `p95 = 1081.9 ms`, `p99 = 1083.1 ms`, `90.3 req/s`.

---

## 5. Résultats mesurés — Sauvegarde & Restauration PostgreSQL 16 (`OPS-001`, `DEC-078`)

Exécuté via `node scripts/verify-l13-backup-restore-rpo-rto.mjs` (sauvegarde réelle `pg_dump --format=custom` sur `restaurant_os_test_l13` puis restauration `pg_restore --exit-on-error` dans la base temporaire isolée `restaurant_os_restore_check_l13`, supprimée en fin de test) :

| Indicateur | Valeur mesurée |
|---|---|
| Taille du dump compressé (`pg_dump --format=custom`) | `235 901 octets` (~230 KiB) |
| Durée `pg_dump` | `295.1 ms` |
| **Durée `pg_restore` (RTO local mesuré)** | **`2013.4 ms` (`2.01 s`)** |
| Tables restaurées | `46 / 46` |
| Couverture `FORCE ROW LEVEL SECURITY` post-restauration | `36 / 36` tables multi-tenant (`100 %`) |
| Intégrité donnée sentinelle (`reservations.public_reference`) | Vérifiée (`ROS-BKP5F83B3`) |
| Isolation fail-closed sans `app.tenant_id` post-restauration | `0` ligne lue |
| Contrainte `EXCLUDE USING gist` (`occupancy_blocks_no_overlap`) post-restauration | Active — chevauchement rejeté en **`23P01`** |
| Immutabilité append-only (`security_events`) post-restauration | Active — `DELETE` rejeté en **`42501`** |
| Nettoyage base temporaire `restaurant_os_restore_check_l13` & fichier dump | Effectué automatiquement dans `finally` |

---

## 6. Limites connues & Actions requises avant mise en production

1. **Rejeu L13 complet post-intégration L10–L12** : obligatoire pour auditer les tables, endpoints et workers introduits par les lots L10 (outbox/notifications), L11 (imports/exports fichiers) et L12 (CRM/rapports/journal d'audit/console admin).
2. **Pooler PostgreSQL managé en staging/production** : en déploiement Cloudflare Workers (`workerd`), chaque requête ferme sa connexion TCP ; activer Cloudflare Hyperdrive ou le pooler transactionnel Neon (PgBouncer) pour absorber les pics >= 100 req/s sans saturation `max_connections`.
3. **Rate-limiting périmétrique distribué** : les protections applicatives (Better Auth IP via `CF-Connecting-IP`, bornage `256 KiB`, idempotence) devront être complétées en staging/production par les règles Cloudflare WAF / Rate Limiting sur `/api/auth/*`, `/api/v1/public/*` et `/api/v1/providers/jeko/webhook`.
4. **Révocation des privilèges `ros_app` sur `_ros_migrations`** : à inclure dans la prochaine migration consolidée après fusion L10–L12.
5. **Intégration Jèko réelle (`DEC-060`)** : reste strictement verrouillée (`503` fail-closed hors `local`/`test`) jusqu'à validation contractuelle marchande (unité XOF/`amountCents` et spécification exacte du webhook signé).
