# Audit Sécurité, Performances & Durcissement — Lot 13 (L13, rejeu complet post-intégration L00–L12)

> [!NOTE]
> **Actualisation post-clôture `0015` / `RES-01` (16 décembre 2026)** : Suite aux migrations `0013`–`0015` (`UX-02` plan de salle 2D et `RES-01` portabilité des éléments décoratifs), la base auditée compte désormais **`15` migrations (`0001`–`0015`)**, **`59` tables publiques** et **`49/49` tables multi-tenant sous `FORCE ROW LEVEL SECURITY` (`100 %`)**, revérifiés via `scripts/verify-l14-readiness-audit.mjs` et `pnpm run test:integration` (`37` tests `@ros/db` + `48` tests `@ros/web` = `85` tests PG16 verts). Le relevé détaillé ci-dessous conserve la trace historique exacte de la campagne initiale L13 (`0012`).

- **Projet** : Restaurant OS (SaaS multi-tenant PostgreSQL 16 + Next.js 15 / Cloudflare Workers)
- **Référentiels** : `10_Backlog §2 (L13)` & `09_Plan_de_tests §4–5` (`SEC-001..009`, `RES-001`, `QUOTA-001`, `PAY-003`, `OPS-001`, `OPS-002`, `DEC-039`, `DEC-060`, `DEC-078`, `DEC-089`)
- **Socle audité** : branche `main` intégrant l'ensemble des Lots **L00 à L13** (y compris L10 notifications/outbox, L11 portabilité import/export, L12 CRM/rapports/audit/super-admin, et migration `0012_l13_security_hardening_privileges.sql`)
- **Base PostgreSQL 16 auditée** : `restaurant_os_test` (conteneur `ros-postgres-local`, port `5433`, rôle applicatif `ros_app`, rôle de migration `ros_migrator`)
- **Serveur de charge local** : `next start -H 127.0.0.1 -p 3113` (`APP_ENV=test`, `PAYMENT_PROVIDER_MODE=jeko_simulator`)

---

## 1. Synthèse & Verdict (Post-intégration L00–L13)

| Domaine vérifié | Suite / Harnais | Résultat mesuré (L00–L13 intégré) |
|---|---|---|
| Audit exhaustif dynamique FORCE RLS & privilèges PG16 (`SEC-001`, `SEC-006`) | `packages/db/tests/integration/l13-security-rls-audit.integration.test.ts` | **PASS (6/6)** — **48/48** tables multi-tenant découvertes dynamiquement (`100 %`), **11/11** tables append-only (`42501`), `_ros_migrations` révoquée de `ros_app` (`42501`) |
| Audit sécurité applicatif HTTP / CORS / CSP / Anti-fuite / `DEC-039` / Jèko (`SEC-002..009`) | `apps/web/tests/integration/l13-security-hardening.integration.test.ts` + `apps/web/tests/unit/security-and-pwa.test.ts` | **PASS (5/5 + 4/4)** + non-régression L11 upload `10 Mo` (`5/5`) |
| Charge & Concurrence mesurée (`09_Plan_de_tests §5`, `RES-001`, `QUOTA-001`, `PAY-003`) | `scripts/verify-l13-load-concurrency.mjs` | **PASS (4/4)** — `0` erreur 5xx, `p95 = 1045.6 ms <= 2000 ms`, `93.7 req/s` |
| Sauvegarde / Restauration réelle PostgreSQL 16 (`OPS-001`, `DEC-078`) | `scripts/verify-l13-backup-restore-rpo-rto.mjs` | **PASS** — **58/58** tables restaurées, **48/48** FORCE RLS, RTO local mesuré **`2.75 s` (`2748.5 ms`)** |
| Empreinte build Next.js & Cloudflare Workers (`workerd`) | `next build` + `workers:build` | **PASS** — bundle serveur Workers `apps/web/dist/server/index.js` = **`464 951 octets` (~454 KiB)**, middleware Next.js = `56.4 kB`, First Load JS partagé = `103 kB` |

**Verdict technique local sur L00–L13 intégré** : **PASS / GO technique local** (0 vulnérabilité critique ouverte ; 7 durcissements concrets appliqués et prouvés par tests automatisés sur le périmètre complet L00–L13).

---

## 2. Audit exhaustif dynamique FORCE RLS & Privilèges PostgreSQL 16

Exécuté via `packages/db/tests/integration/l13-security-rls-audit.integration.test.ts` sur `restaurant_os_test` (migrations `0001` à `0012` appliquées) :

- **Inventaire dynamique du schéma `public` (sans comptage figé)** : **58 tables** au total :
  - **48 tables multi-tenant découvertes dynamiquement** (`36` socle L00–L09 + `3` L10 : `notification_outbox`, `reminder_intents`, `notification_attempts` + `6` L11 : `migration_jobs`, `import_mappings`, `import_rows`, `external_record_links`, `export_artifacts`, `migration_audit_events` + `3` L12 : `saved_reports`, `report_shares`, `audit_events`) : **100 % (48/48)** ont `relrowsecurity = true`, `relforcerowsecurity = true` et au moins 1 politique RLS active dans `pg_policies`.
  - **10 tables globales en liste blanche stricte** : 5 tables Better Auth (`auth_user`, `auth_session`, `auth_account`, `auth_verification`, `auth_two_factor`), 4 tables référentielles/admin (`permission_catalog`, `plans`, `plan_versions`, `saas_admins`) et 1 table technique de migrations (`_ros_migrations`).
- **Attributs du rôle `ros_app`** : `rolsuper = false`, `rolbypassrls = false`, `rolcreaterole = false`, `rolcreatedb = false`.
- **Immutabilité append-only (`11/11` tables L00–L12)** : `security_events`, `reservation_events`, `quota_ledger`, `subscription_events`, `payment_events`, `order_events`, `financial_resolution_events`, `notification_attempts`, `external_record_links`, `migration_audit_events`, `audit_events` n'accordent que `SELECT` et `INSERT` à `ros_app`. Toutes les tentatives directes `UPDATE` et `DELETE` sous `ros_app` échouent en **`42501`** (`insufficient_privilege`).
- **Protection sans `DELETE` (`13` tables financières, notifications, portabilité et rapports)** : `subscriptions`, `subscription_cycles`, `orders`, `payment_attempts`, `billing_documents`, `plan_change_requests`, `financial_resolutions`, `notification_outbox`, `reminder_intents`, `migration_jobs`, `export_artifacts`, `saved_reports`, `report_shares` n'accordent ni `DELETE` ni `TRUNCATE` à `ros_app`.
- **Catalogues en lecture seule** : `permission_catalog`, `plans`, `plan_versions`, `saas_admins` sont strictement `SELECT`-only pour `ros_app`.
- **Durcissement `0012_l13_security_hardening_privileges.sql`** : `REVOKE ALL ON TABLE _ros_migrations FROM ros_app;` appliqué de manière idempotente sur `restaurant_os_local` et `restaurant_os_test` (sans impact sur `ros_migrator`). Toute lecture de `_ros_migrations` sous `ros_app` échoue en **`42501`**.
- **Preuve empirique fail-closed & anti-fuite de pool** :
  - Connexion `ros_app` sans aucune GUC `app.*` : **0 ligne sensible lue** sur l'ensemble des **48** tables multi-tenant (seuls les 3 rôles système immuables `is_system = true` restent lisibles).
  - Connexion `ros_app` sur un pool `max = 1` : après une transaction Tenant A (`SET LOCAL app.tenant_id`), une requête suivante sans GUC sur la **même connexion physique** lit **0 ligne**, et une transaction Tenant B lit **0 ligne** appartenant au Tenant A.

---

## 3. Constats de durcissement applicatif & Correctifs appliqués

Sept durcissements concrets ont été appliqués et couverts par tests de non-régression :

1. **[Haute — Performance & Fiabilité] Saturation `max_connections` PostgreSQL (`53300`) sous pic de 100 requêtes concurrentes**
   - **Correctif** (`apps/web/src/lib/db-request.ts`) : pool partagé borné (`max = 20`) par URL sous serveur Node.js persistant (`next start`), et conservation stricte du pool éphémère fermé en `finally` sous Cloudflare Workers (`workerd`) et Vitest.
   - **Impact mesuré** : de `93 × 200 + 7 × 500` (`p95 = 1487.8 ms`, `64.7 req/s`) à **`100 × 200, 0 × 5xx` (`p95 = 1045.6 ms`, `93.7 req/s`)** sur L00–L13 intégré.
2. **[Moyenne — Anti-DoS & Compatibilité L11 `DEC-089`] Plafond de taille JSON API/webhooks (`256 KiB`) avec dérogation explicite upload import L11 (`<= 10 Mo`)**
   - **Correctif** (`apps/web/src/lib/api-response.ts`, `apps/web/src/app/api/v1/providers/jeko/webhook/route.ts`, `apps/web/src/app/api/v1/restaurants/[restaurantId]/data/imports/[jobId]/source/route.ts`) : plafond par défaut `MAX_JSON_BODY_BYTES = 256 KiB` -> rejet HTTP **`413`** sur toutes les routes JSON standards et webhooks ; option `maxBytes` explicite sur `PUT /data/imports/[jobId]/source` pour préserver les imports CSV/XLSX jusqu'à `10 Mo` (`DEC-089`).
3. **[Moyenne — Injection d'en-têtes / Log flooding] Filtrage strict de `X-Request-ID`**
   - **Correctif** (`apps/web/src/lib/security-headers.ts`, `apps/web/src/middleware.ts`, `apps/web/src/lib/api-response.ts`) : `sanitizeRequestId` (`/^[a-zA-Z0-9._:-]{1,128}$/`, repli UUID v4).
4. **[Moyenne — Durcissement Auth Production] Confinement des `trustedOrigins` Better Auth et priorité `BETTER_AUTH_URL` / `APP_URL`**
   - **Correctif** (`apps/web/src/lib/auth.ts`) : `localhost`/`127.0.0.1` confinés à `APP_ENV ∈ {local, test}` uniquement.
5. **[Faible — Défense en profondeur HTTP] `X-Content-Type-Options: nosniff` systématique dans `baseHeaders()` API** (`apps/web/src/lib/api-response.ts`).
6. **[Faible — Durcissement TLS] `Strict-Transport-Security` (HSTS)** émis automatiquement en `production` / `staging` (`apps/web/src/lib/security-headers.ts`).
7. **[Faible — Moindre privilège DB] Révocation complète des privilèges `ros_app` sur `_ros_migrations`** (`packages/db/migrations/0012_l13_security_hardening_privileges.sql`).

### Contrôles sécurité complémentaires validés (`SEC-002..009`)
- **Droits non délégables (`DEC-039`)** : transfert de propriété réservé au propriétaire principal avec TOTP actif ; permissions `PROTECTED_PERMISSION_CODES` interdites sur rôles personnalisés Premium (`403` + `security_events`).
- **Anti-fuite PII / secrets / stack traces** : vérifié sur `400/401/403/404/413/500`, logger `@ros/observability` (`[REDACTED]`), `audit_events.diff_redacted` (L12) et `notification_outbox.payload_redacted` (L10).
- **Résistance SQLi & payloads malformés** : requêtes paramétrées `$1..$n` + Zod strict.
- **Confinement fail-closed des simulateurs locaux (`DEC-060`, L08/L10)** : simulateurs Jèko et e-mail local strictement bloqués (`503`) hors `APP_ENV ∈ {local, test}`.

---

## 4. Résultats mesurés — Charge & Concurrence sur L00–L13 intégré (`09_Plan_de_tests §5`)

Exécuté via `node scripts/verify-l13-load-concurrency.mjs` contre `next start` (port `3113`, base intégrée `restaurant_os_test`, migrations `0001..0012`) :

| Scénario | Charge concurrente | Réponses HTTP | Vérification SQL (invariant) | `p50` | `p95` | `p99` | Débit | Seuil / Statut |
|---|---|---|---|---:|---:|---:|---:|---|
| **1. Pic consultations disponibilité** | 100 `GET /availability` simultanés | `100 × 200`, `0 × 5xx` | Lecture seule RLS | `949.7 ms` | **`1045.6 ms`** | `1049.9 ms` | `93.7 req/s` | `p95 <= 2000 ms` — **PASS** |
| **2. Concurrence table unique (`RES-001`)** | 30 `POST /reservations` simultanés sur 1 table | `1 × 201`, `29 × 409`, `0 × 5xx` | `1` réservation active, `1` bloc actif (**0 double réservation**) | `489.1 ms` | `675.9 ms` | `688.3 ms` | `43.4 req/s` | 0 surbooking — **PASS** |
| **3. Plafond Starter à 98/100 (`QUOTA-001`)** | 15 `POST /reservations` simultanés (20 tables) | `2 × 201`, `13 × 422 (STARTER_QUOTA_EXCEEDED)`, `0 × 5xx` | `SUM(units) = 100 / 100` dans `quota_ledger` | `182.6 ms` | `211.2 ms` | `211.2 ms` | `70.3 req/s` | Exactement 2 acceptées (`<= 100`) — **PASS** |
| **4. Webhooks HMAC concurrents (`PAY-003`)** | 20 `POST /providers/jeko/webhook` identiques | `1 × processed`, `19 × duplicate_ignored`, `0 × 5xx` | `1` cycle payé, `1` document facturation, `1` `payment_events` | `175.8 ms` | `263.4 ms` | `272.8 ms` | `72.5 req/s` | 1 seul cycle imputé — **PASS** |

---

## 5. Résultats mesurés — Sauvegarde & Restauration PostgreSQL 16 sur L00–L13 intégré (`OPS-001`, `DEC-078`)

Exécuté via `node scripts/verify-l13-backup-restore-rpo-rto.mjs` sur `restaurant_os_test` (migrations `0001..0012`) puis restauration `pg_restore --exit-on-error` dans la base temporaire `restaurant_os_restore_check_l13` (supprimée automatiquement dans `finally`) :

| Indicateur | Valeur mesurée (L00–L13 intégré) |
|---|---|
| Taille du dump compressé (`pg_dump --format=custom`) | `576 491 octets` (~563 KiB) |
| Durée `pg_dump` | `331.3 ms` |
| **Durée `pg_restore` (RTO local mesuré)** | **`2748.5 ms` (`2.75 s`)** |
| Tables restaurées | **`58 / 58`** |
| Couverture `FORCE ROW LEVEL SECURITY` post-restauration | **`48 / 48` tables multi-tenant (`100 %`)** |
| Intégrité donnée sentinelle (`reservations.public_reference`) | Vérifiée (`ROS-BKPD47A88`) |
| Isolation fail-closed sans `app.tenant_id` post-restauration | `0` ligne lue |
| Contrainte `EXCLUDE USING gist` (`occupancy_blocks_no_overlap`) post-restauration | Active — chevauchement rejeté en **`23P01`** |
| Immutabilité append-only (`security_events`) post-restauration | Active — `DELETE` rejeté en **`42501`** |

---

## 6. Profil mémoire & bundle Cloudflare Workers (`workerd`)

- Bundle serveur Workers compilé (`apps/web/dist/server/index.js`) : **`464 951 octets` (~454 KiB non compressé)**, largement sous les plafonds Cloudflare Workers (3 MiB gratuit / 10 MiB payant compressé, limite mémoire isolate 128 MiB).
- Vérifications runtime `workerd` réel locales exécutées avec succès sur les parcours critiques (`L08`, `L10`, `L11`, `L12`), y compris flux binaire ZIP PKZIP (L11) et isolation `withAppPool` par requête sans fuite mémoire ni pool résiduel.

---

## 7. Limites connues & Actions requises avant staging / production

1. **Pooler PostgreSQL managé (Cloudflare Hyperdrive / Neon PgBouncer)** : obligatoire en staging/production pour absorber les pics >= 100 req/s depuis Cloudflare Workers sans saturer `max_connections`.
2. **Rate-limiting périmétrique distribué (Cloudflare WAF)** : à activer sur `/api/auth/*`, `/api/v1/public/*` et `/api/v1/providers/jeko/webhook` en complément des gardes applicatives.
3. **Verrous externes non levés (`EXT-01` à `EXT-07`, voir `docs/compliance/L14_COMPLIANCE_AND_EXTERNAL_GATES.md`)** : aucun déploiement staging/production ni aucune commercialisation n'est autorisée tant que les preuves externes ne sont pas fournies et validées.
