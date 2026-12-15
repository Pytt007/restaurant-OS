# Restaurant OS — Clôture Web Local & Référentiel de Transition Mobile

> **Statut au 30 novembre 2026 :** Développement web local **gelé pour audits indépendants** (`TECHNICAL_LOCAL_READY` sur `main`, tag `web-audit-freeze-v1` : lots `L00`–`L14`, lot correctif UAT final, replanification atomique et finalisations `UX-01` à `UX-04`).  
> **Commercialisation / Déploiement :** **`NO-GO COMMERCIALISATION`** tant que les 7 gates externes `L14` (`EXT-01`..`EXT-07`) restent en statut `BLOCKED_EXTERNAL_PROOF_REQUIRED`.  
> **Objet :** Document de référence technique faisant foi pour la conception de **Restaurant OS Mobile** sans dupliquer ni dériver de la logique métier serveur (`DEC-001` à `DEC-090`) et complété par [`UX01_UX04_DECISIONS_AND_RESIDUAL_ANOMALIES.md`](./UX01_UX04_DECISIONS_AND_RESIDUAL_ANOMALIES.md).

---

## 1. Architecture Web Finale

### 1.1 Monorepo & Couches
- **`apps/web`** — Application Next.js 15.5 (App Router, `40` pages/routes applicatives) + Tailwind CSS v4 + PWA minimal (`public/sw.js` strictement network-only sur `/api/*`, `/r/*`, `/app/*`, `/admin/*`, `/invitations/*`, `/reservations/*`) + `98` routes REST `/api/v1/*` compatibles Node.js et Cloudflare Workers (`vinext` / `workerd`).
- **`apps/worker`** — Exécuteur asynchrone de fond (outbox notifications, rapprochement incertain, expirations, rappels).
- **`packages/contracts`** — Schémas Zod de requêtes/réponses `/api/v1`, codes d'erreurs normalisés, catalogue RBAC (`DEC-031`, `DEC-039`, `DEC-081`) et générateur OpenAPI 3.1 (`docs/openapi/openapi.v1.json`, `1.14.0-web-audit-freeze`, `98/98` routes).
- **`packages/domain`** — Logique métier pure sans I/O : disponibilités/chevauchements/minuit, machine à états réservations, abonnements/cycles/grâce/quotas, notifications/templates/redaction, portabilité, rapports et audit (`81` tests unitaires).
- **`packages/db`** — PostgreSQL 16 + Drizzle ORM, **`15` migrations SQL (`0001` à `0015`)**, **`59` tables publiques**, **`49/49` tables multi-tenant sous `FORCE ROW LEVEL SECURITY`**, `11/11` tables append-only, contrainte d'exclusion concurrente `EXCLUDE USING gist` (`btree_gist`), séparation stricte `ros_migrator` (DDL) vs `ros_app` (runtime sans `BYPASSRLS`).
- **`packages/ui`** — Design System **Obsidian & Ambre V0.4** (`18` tokens CSS `--ros-*`, police Plus Jakarta Sans locale, primitives accessibles, `AnimatedCounter` sans rejeu et animations UX-04 conformes `prefers-reduced-motion`).
- **`packages/providers`** — Ports abstraits (`Clock`, `Email`, `Payment`, `ObjectStorage`) avec simulateurs locaux déterministes fail-closed (`local_email_simulator`, `local_jeko_simulator`) strictement confinés à `APP_ENV=local|test`.
- **`packages/observability`** — Journalisation JSON structurée avec expurgation automatique des secrets, jetons, mots de passe et PII sensibles.
- **`packages/config`** — Validation stricte d'environnement Zod (`PRICING_PUBLIC_ENABLED=false` par défaut).

### 1.2 Règle d'or pour le futur client Mobile
**Le serveur REST `/api/v1` + PostgreSQL 16 (`FORCE RLS` + `btree_gist`) reste l'unique source d'autorité.** Le client mobile ne doit jamais réimplémenter de validation de capacité, d'attribution de table, de calcul de quota, d'expiration `pending`, ni de vérification de droits : il consomme les mêmes contrats `/api/v1` et respecte `expectedVersion` et `Idempotency-Key`.

---

## 2. Inventaire des API disponibles (`/api/v1`)

Spécification machine complète et à jour : [`docs/openapi/openapi.v1.json`](../openapi/openapi.v1.json).

| Domaine | Endpoints principaux | Notes pour Mobile |
| :--- | :--- | :--- |
| **Santé & Session** | `GET /health`, `POST /api/auth/[...all]` (Better Auth), `GET /me`, `POST /me/active-restaurant` | `/me` retourne utilisateur, 2FA, organisations, restaurants accessibles avec `roleCode`, `currentPlanCode`, `status` et `permissions[]` résolues côté serveur. |
| **Organisations & Restaurants** | `GET/POST /organizations`, `POST /organizations/{orgId}/restaurants`, `GET/PATCH /restaurants/{id}`, `POST /restaurants/{id}/activate` | Création en `draft` ; activation par le propriétaire principal déclenche l'essai Pro 14j (1 par organisation, `DEC-016`). |
| **RBAC, Équipe & Invitations** | `GET /restaurants/{id}/members`, `POST /restaurants/{id}/invitations`, `POST /restaurants/{id}/invitations/{iid}/revoke`, `POST /invitations/preview`, `POST /invitations/accept`, `POST /restaurants/{id}/members/{mid}/suspend\|reactivate`, `PATCH /restaurants/{id}/members/{mid}/role`, `GET/POST /restaurants/{id}/roles`, `PATCH /restaurants/{id}/roles/{rid}` | Utiliser exclusivement `X-Invitation-Token` (jamais le jeton dans l'URL) sur `/invitations/preview` et `/invitations/accept`. |
| **Transfert de propriété** | `GET /restaurants/{id}/ownership-transfers/current`, `POST /restaurants/{id}/ownership-transfers`, `POST /ownership-transfers/{tid}/accept\|revoke` | Double sécurité propriétaire + expiration 48h. |
| **Salle, Horaires & Disponibilités** | `GET/POST /restaurants/{id}/zones`, `PATCH /restaurants/{id}/zones/{zid}`, `PUT /restaurants/{id}/zones/{zid}/floor-layout` (UX-02, Pro/Premium, `expectedLayoutVersion` / `409`), `GET/POST /restaurants/{id}/tables`, `PATCH/DELETE /restaurants/{id}/tables/{tid}`, `GET/POST /restaurants/{id}/table-combinations`, `PATCH /restaurants/{id}/table-combinations/{cid}`, `GET/POST /restaurants/{id}/occupancy-blocks`, `DELETE /restaurants/{id}/occupancy-blocks/{bid}`, `GET/PUT /restaurants/{id}/schedules`, `GET /restaurants/{id}/availability` | `GET /availability` accepte `?date&partySize&zoneId&excludeReservationId` (staff uniquement pour replanification). `PUT /floor-layout` exige `table:write` + Pro/Premium et rejette tout conflit de version en `409`. |
| **Réservations & Replanification** | `GET/POST /restaurants/{id}/reservations`, `GET/PATCH /restaurants/{id}/reservations/{rid}`, `POST /restaurants/{id}/reservations/{rid}/reschedule`, `POST .../confirm\|reject\|cancel\|check-in\|seat\|complete\|no-show\|reassign\|reissue-link` | `PATCH` modifie uniquement `partySize` et `notes` (`startsAt` refusé `422`). Utiliser `POST /reschedule` pour tout changement de date/heure. |
| **Exploitation (L06)** | `GET /restaurants/{id}/dashboard`, `GET /restaurants/{id}/floor` | KPI temps réel, occupation salle, vues Jour/Semaine calendrier. |
| **Public & Widget (sans compte client)** | `GET /public/restaurants/{slug}`, `GET /public/restaurants/{slug}/availability`, `POST /public/restaurants/{slug}/reservations`, `GET /public/restaurants/{slug}/widget-policy`, `GET /public/reservations/{reference}`, `POST /public/reservations/{reference}/cancel`, `POST /public/reservations/recovery-requests`, `GET/PUT /restaurants/{id}/widget-settings` | Bloqué `404` si restaurant ≠ `active` (`draft`/`suspended`/`closed`). Jeton privé transmis par `X-Reservation-Token`. |
| **Abonnement & Facturation (L07–L09)** | `GET /restaurants/{id}/subscription`, `GET /restaurants/{id}/subscription/cycles`, `POST .../renewal-order\|upgrade-order\|regularization-order\|downgrade-request\|downgrade-request/cancel`, `GET /restaurants/{id}/orders`, `GET /restaurants/{id}/billing-documents`, `POST /providers/jeko/webhook` | Simulateur Jèko local confiné à `local|test` (`503` hors périmètre). Tarifs non approuvés (`price_approved=false`). |
| **Notifications & Rappels (L10)** | `GET /restaurants/{id}/notifications`, `POST /restaurants/{id}/notifications/process`, `POST /restaurants/{id}/notifications/reminders/{rid}/schedule` | Outbox transactionnelle + simulateur local e-mail. |
| **Portabilité (L11)** | `POST /restaurants/{id}/imports/preview`, `POST /restaurants/{id}/imports/{jobId}/commit`, `GET /restaurants/{id}/imports`, `POST /restaurants/{id}/exports`, `GET /restaurants/{id}/exports/{jobId}/download` | CSV/XLSX sécurisés, ZIP neutralisé anti-injection CSV, expiration 24h (`410`). |
| **CRM, Rapports & Audit (L12)** | `GET/POST /restaurants/{id}/customers`, `GET/PATCH /restaurants/{id}/customers/{cid}`, `GET /restaurants/{id}/reports/summary`, `GET/POST /restaurants/{id}/reports`, `PATCH/DELETE /restaurants/{id}/reports/{repId}`, `GET /restaurants/{id}/reports/export`, `GET /restaurants/{id}/audit` | Rapports avancés/partagés et journal d'audit append-only réservés selon formule (Pro/Premium). |
| **Super Administration SaaS** | `GET /admin/organizations`, `GET /admin/restaurants`, `GET /admin/incidents`, `GET/POST /admin/financial-resolutions`, `POST /admin/financial-resolutions/{id}/propose\|close`, `GET/POST /admin/ownership-recovery-cases`, `POST /admin/ownership-recovery-cases/{id}/approve` | Réservé aux administrateurs SaaS actifs avec double contrôle (`DEC-067`). |

---

## 3. Contrats d'Authentification & Contexte Multi-Établissements

- **Fournisseur interne :** Better Auth (`/api/auth/*`) adossé à PostgreSQL 16 (`auth_user`, `auth_session`, `auth_account`, `two_factor`).
- **Session :** Cookie HTTP-only sécurisé (`SameSite=Lax`, `Secure` en production). Pour une future app mobile native, prévoir un adaptateur Bearer/cookie sécurisé en stockage matériel (Keychain / Keystore) tout en conservant `getAuthenticatedContext()` côté serveur.
- **2FA TOTP & codes de secours :** `POST /api/auth/two-factor/enable`, `POST /api/auth/two-factor/verify-totp`, `POST /api/auth/two-factor/verify-backup-code`. Requis pour les opérations sensibles (propriétaire / admin).
- **Hydratation initiale (`GET /api/v1/me`) :** Point d'entrée unique au démarrage de l'app (web et mobile). Retourne :
  - `user` (`id`, `email`, `name`, `twoFactorEnabled`)
  - `isSaasAdmin`
  - `activeRestaurantId`
  - `restaurants[]` : inclut `id`, `slug`, `name`, `timezone`, `status`, `roleCode`, `currentPlanCode`, `isPrimaryOwner`, et **`permissions: string[]`** (droits effectifs résolus côté serveur pour adapter dynamiquement la navigation mobile sans jamais remplacer l'autorisation serveur).
- **Bascule d'établissement :** `POST /api/v1/me/active-restaurant` vérifie l'appartenance active sous RLS avant de persister `user_active_contexts`.
- **Sécurité des jetons sans session :**
  - Invitation collaborateur : en-tête `X-Invitation-Token` + `Cache-Control: no-store` + `Referrer-Policy: no-referrer`.
  - Lien privé client : en-tête `X-Reservation-Token` + fragment `#token=...` immédiatement purgé de l'URL (`history.replaceState`), empreinte SHA-256 unique en base (`SEC-009`).

---

## 4. Permissions RBAC & Matrice par Formule

### 4.1 Rôles & Garde-fous (`DEC-031`, `DEC-039`)
- **Rôles système (immuables) :** `owner` (Propriétaire), `manager` (Manager), `receptionist` (Réceptionniste).
- **Rôles personnalisés :** Disponibles exclusivement en formule **Premium** (`customRolesPremium`).
- **Droits protégés non délégables (`DEC-039`, verrouillés en base par trigger PostgreSQL) :** `billing:change`, `ownership:transfer`, `integration_secret:manage`, `role:manage_protected`, `portability:export_full`, `subscription:activate`. Un rôle personnalisé ne peut jamais les recevoir.
- **Permission `reservation:update` :** Accordée à `owner`, `manager` et `receptionist` (et délégable aux rôles personnalisés Premium).

### 4.2 Matrice des fonctionnalités par formule (`Starter`, `Pro`, `Premium`)

| Capacité | Starter | Pro | Premium |
| :--- | :---: | :---: | :---: |
| **Réservations / cycle mensuel** | **100 max** (`quota_ledger`) | Sans plafond mensuel fixe | Sans plafond mensuel fixe |
| **Sièges équipe (actifs + invitations pending)** | **1 max** | **5 max** | **Illimités** |
| **Zones actives de salle** | **1 max** | Multi-zones | Multi-zones |
| **Plan de salle 2D interactif** | Liste uniquement | Inclus (vue liste par défaut sur smartphone) | Inclus (vue liste par défaut sur smartphone) |
| **Page publique `/r/{slug}`** | Incluse (si `active`) | Incluse (si `active`) | Incluse (si `active`) |
| **Widget intégrable `/widget/{slug}` (CORS/CSP)** | Non inclus (`403`) | Inclus | Inclus |
| **Replanification atomique `/reschedule`** | Incluse (0 quota supplémentaire) | Incluse | Incluse |
| **Rapports analytiques & export CSV** | Non inclus (`403`) | Statistiques & export basique | Rapports sauvegardés, partagés (lecture seule) & export |
| **Rôles personnalisés & Journal d'audit append-only** | Non inclus (`403`) | Non inclus (`403`) | Inclus (8 familles d'audit) |
| **Portabilité complète propriétaire** | Universelle | Universelle | Universelle |

---

## 5. Replanification Atomique des Réservations

- **Endpoint :** `POST /api/v1/restaurants/{restaurantId}/reservations/{reservationId}/reschedule`
- **Verrouillage anti-contournement :** `PATCH /restaurants/{restaurantId}/reservations/{reservationId}` rejette explicitement tout champ `startsAt` avec `422 BUSINESS_RULE`.
- **Préconditions serveur :**
  - Permission `reservation:update` (`403` sinon).
  - Établissement non `suspended` / `closed` (`403` sinon) et `canManageExistingReservations = true` (autorisé en mode restreint commercial `DEC-029`).
  - État courant strictement `pending` ou `confirmed` (`422` pour `checked_in`, `seated`, `completed`, `canceled`, `rejected`, `expired`, `no_show`).
- **Garanties transactionnelles :**
  - Verrouillage pessimiste `FOR UPDATE` + contrôle optimiste `expectedVersion` (`409` si obsolète).
  - Support `Idempotency-Key` (`operation = 'reservation_reschedule'`) : rejeu exact `200 { idempotentReplay: true }`, payload différent `409`.
  - Évaluation de toutes les fenêtres candidates valides (horaires qui se chevauchent et services traversant minuit) en excluant la réservation courante (`excludeReservationId`).
  - Allocation de la nouvelle table / combinaison sous `SAVEPOINT` protégé par `btree_gist` : tout conflit `409` restaure intégralement la réservation et ses tables initiales.
  - Pour une réservation `pending`, `expires_at` est borné à `min(current.expires_at, nextStart)` pour respecter l'invariant SQL `reservations_pending_expiry_check`.
- **Effets de bord cohérents :**
  - Conserve `id`, `public_reference`, historique (`reservation_events` enrichi avec `reservation_rescheduled`), et `token_hash` du lien privé (`expires_at` mis à jour à `newStartsAt + 24h`).
  - **Zéro écriture dans `quota_ledger`** : une réservation Starter reportée (même vers un autre jour ou un cycle mensuel suivant) reste imputée à son cycle de création.
  - Annule les anciens rappels (`notification_outbox` + `reminder_intents`), reprogramme le rappel unique sur le nouvel horaire (ou l'annule si `< 2h`, `NOTIF-003`), enqueue la notification locale `reservation_modified`, et inscrit un événement `audit_events` (`before`/`after`).

---

## 6. Gestion des Invitations Collaborateurs

- **Création :** `POST /restaurants/{id}/invitations` (permission `member:invite`, contrôle atomique de quota de sièges `SEAT-001`, expiration `J+7`, empreinte SHA-256 en base).
- **Parcours d'acceptation dédié (web `/invitations/rejoindre#token=...`, réutilisable en deep-link mobile) :**
  1. Extraction du jeton depuis le fragment `#token=` (ou deep-link sécurisé) et purge immédiate de l'URL.
  2. `POST /api/v1/invitations/preview` avec en-tête `X-Invitation-Token` (`Cache-Control: no-store`) : retourne l'état (`valid`, `expired`, `used`, `revoked`, `not_found`), le nom du restaurant, le rôle et le destinataire masqué, sans jamais réexposer le jeton brut.
  3. Authentification (connexion ou inscription) avec préservation du jeton en `sessionStorage` (web) ou mémoire sécurisée (mobile), sans obliger l'invité à créer un restaurant.
  4. `POST /api/v1/invitations/accept` avec en-tête `X-Invitation-Token` : vérifie la correspondance du compte, la validité `J+7`, le quota de sièges, crée le `membership` actif, bascule `user_active_contexts` vers le restaurant rejoint et journalise `audit_events` (`staff`).

---

## 7. Notifications & Rappels

- **Architecture :** Outbox transactionnelle `notification_outbox` + table d'unicité `reminder_intents` (`UNIQUE (reservation_id)`).
- **Politique de rappel unique (`NOTIF-001`..`NOTIF-003`, `DEC-033`) :**
  - Service à `>= 24h` : 1 rappel programmé à `T-24h`.
  - Service entre `2h` et `24h` : 1 rappel programmé à `T-2h`.
  - Service `< 2h`, état `pending` ou réservation importée : aucun rappel.
- **Annulation & concurrence (`P1-7`) :**
  - Toute transition vers un état terminal (`canceled`, `rejected`, `expired`, `completed`, `no_show`) annule immédiatement les rappels futurs en outbox et dans `reminder_intents`.
  - Le worker revérifie l'état courant de la réservation avant envoi et après réponse fournisseur pour neutraliser toute course concurrente.
- **Replanification :** Annulation de l'ancien rappel, recalcul du nouveau créneau de rappel et mise en file de la notification `reservation_modified` (sujet et corps FR incluant ancien et nouvel horaire).
- **Politique de réessai (`NOTIF-004`..`NOTIF-007`) :** Max 3 tentatives sur échec confirmé (`+5 min`, `+15 min`) ; sur timeout incertain, passage en `uncertain_reconcile` sans réessai aveugle.

---

## 8. État des Prérequis Externes L14 (`BLOCKED_EXTERNAL_PROOF_REQUIRED`)

Aucun fournisseur externe n'est activé ni contractualisé à la clôture web locale. Les 7 gates bloquants documentés dans [`docs/compliance/L14_COMPLIANCE_AND_EXTERNAL_GATES.md`](../compliance/L14_COMPLIANCE_AND_EXTERNAL_GATES.md) restent **tous ouverts** avant toute mise en staging/production ou commercialisation :

1. **`EXT-01` (Jèko — `DEC-060`) :** Contrat marchand, sandbox/prod, format exact signature webhook HMAC, preuve contractuelle `amountCents` en XOF, commissions/TVA.
2. **`EXT-02` (FNE DGI Côte d'Ivoire — `DEC-077`) :** Régime fiscal de l'entité exploitante, inscription DGI, voie d'intégration FNE officielle (les reçus locaux `pending_fne_verification` ne sont pas des factures FNE).
3. **`EXT-03` (ARTCI — Loi n° 2013-450, `DEC-074`, `DEC-077`) :** Qualification juridique, registre des traitements, formalités ARTCI, encadrement des transferts hors CI, validation juridique des durées de conservation (aucune purge auto activée).
4. **`EXT-04` (Tarifs & Juridique — `DEC-010`, `DEC-075`, `DEC-076`) :** Approbation formelle des tarifs XOF des 3 formules (actuellement `price_approved = false`, `price_amount = NULL`, `PRICING_PUBLIC_ENABLED = false`), CGU/CGV/DPA.
5. **`EXT-05` (Prestataires & Budget — `DEC-061`, `DEC-071`) :** Brevo (SPF/DKIM/DMARC, quotas > 300/j), WhatsApp opt-in, Neon PostgreSQL, Cloudflare Workers/Hyperdrive/R2 et validation du budget récurrent réel.
6. **`EXT-06` (Continuité & Support — `DEC-067`, `DEC-078`) :** Preuve RPO ≤ 24h / RTO ≤ 4h sur cible Neon (exercice local L13 validé à `2,75 s`) et `>= 2` admins SaaS réels.
7. **`EXT-07` (Portabilité cloud — `DEC-081`..`DEC-090`) :** Validation Workers/R2 128 Mo, coûts cloud et conformité ARTCI des transferts import/export.

---

## 9. Périmètre d'entrée pour la Conception Mobile

- **Réutilisable tel quel :** 100 % des endpoints `/api/v1/*`, schémas `@ros/contracts`, logique pure `@ros/domain`, règles RBAC/formules et contraintes transactionnelles PostgreSQL 16.
- **Sujets de conception mobile à cadrer en amont du code :**
  1. Stratégie de session mobile (cookie sécurisé ou token Bearer Better Auth avec rotation et stockage sécurisé Keychain/Keystore + biométrie/2FA).
  2. Deep-links sécurisés pour `/invitations/rejoindre#token=...` sans exposition du jeton dans les logs analytiques ou crash reports.
  3. Gestion hors-ligne / reconnexion réseau : politique de fraîcheur stricte (lecture seule optimiste éventuelle, **zéro mutation locale non arbitrée par le serveur**, `Idempotency-Key` obligatoire sur création et replanification).
  4. Notifications push futures : à greffer uniquement comme canal additionnel dans `notification_outbox` sans court-circuiter les règles `NOTIF-001`..`NOTIF-007`.
