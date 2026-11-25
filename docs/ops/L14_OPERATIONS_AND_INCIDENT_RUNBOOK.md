# L14 — Runbook d'Exploitation, Incidents, Continuité RPO/RTO et Observabilité (Restaurant OS)

- **Lot** : `L14` — Préparation exploitation & continuité opérationnelle
- **Références** : `DEC-067`, `DEC-074`, `DEC-077`, `DEC-078`, `06_Matrice_RBAC_et_securite.md (§5–§8)`, `08_Paiement_notifications_et_taches.md (§2–§9)`, `11_Conformite_couts_risques.md`, `14_GO_NO_GO.md (§C–§D)`
- **Portée technique vérifiée** : branche `main` intégrant `L00`–`L14` en local (`12` migrations `0001`–`0012`, `48/48` tables multi-tenant `FORCE RLS`, `11/11` tables append-only, exercice local `pg_dump`/`pg_restore` L13 mesuré à `2.75 s`). Les preuves sur infrastructure cible cloud (Neon + Cloudflare Workers/R2 + Brevo + Jèko + FNE + ARTCI) restent `BLOCKED_EXTERNAL_PROOF_REQUIRED`.

> [!IMPORTANT]
> Ce runbook définit les procédures opérationnelles cibles de staging et de production. Les objectifs `RPO ≤ 24 h` et `RTO ≤ 4 h` (`DEC-078`), l'organisation humaine (≥ 2 administrateurs SaaS habilités pour `DEC-067`, astreinte/support) et la notification réglementaire ARTCI demeurent **`BLOCKED_EXTERNAL_PROOF_REQUIRED`** tant que les exercices réels sur l'infrastructure cible (Neon + Cloudflare Workers) et la validation juridique ne sont pas réalisés et signés.

---

## 1. Principes d'exploitation et séparation des privilèges

| Couche / Acteur | Identité / Rôle | Privilèges autorisés | Interdictions absolues |
|---|---|---|---|
| Runtime applicatif (`apps/web`, `apps/worker`) | Rôle PostgreSQL `ros_app` (`NOSUPERUSER`, `NOBYPASSRLS`) | Transactions bornées par requête (`withAppPool`), `SET LOCAL app.tenant_id` / contextes dédiés | Jamais de `DDL`, jamais de `DELETE` sur tables financières/audit, jamais de contournement RLS |
| Migrations schéma (`packages/db`) | Rôle PostgreSQL `ros_migrator` | Exécution contrôlée de `pnpm db:migrate` en fenêtre de déploiement | Jamais utilisé par le runtime HTTP ou Worker |
| Super Administration SaaS | Comptes nominatifs `saas_admins` avec **TOTP obligatoire** | Résolutions financières (`financial_resolutions`), transfert exceptionnel double contrôle (`DEC-067`), support audité | Aucun compte partagé, aucun `sudo` côté restaurant, aucune écriture directe non auditée sur `orders`/`payment_attempts`, aucune consultation silencieuse de PII |
| Gestion des secrets | Coffre infrastructure (`wrangler secret` / CI secrets) | Injection serveur uniquement | Zéro secret dans Git, `wrangler.jsonc` `vars`, bundles client ou logs |

---

## 2. Procédure de gestion et rotation des secrets (`06_Matrice §5`)

### 2.1 Inventaire des secrets et cadences cibles

| Secret | Périmètre | Cadence nominale | Rotation d'urgence | Impact fonctionnel |
|---|---|---|---|---|
| `BETTER_AUTH_SECRET` | `apps/web` (signature sessions/CSRF) | 180 jours ou incident | Immédiate (`≤ 1 h`) | Déconnexion des sessions actives (prévoir fenêtre de maintenance ou rotation coordonnée) |
| `DATABASE_URL_APP` (mot de passe `ros_app`) | `apps/web`, `apps/worker`, Hyperdrive | 90 jours | Immédiate (`≤ 1 h`) | Zéro coupure si stratégie double rôle temporaire ou bascule rapide Hyperdrive + secrets Workers |
| `DATABASE_URL_MIGRATOR` (mot de passe `ros_migrator`) | Pipeline de migration uniquement | 90 jours | Immédiate (`≤ 1 h`) | Aucun impact runtime |
| `JEKO_API_KEY` / `JEKO_WEBHOOK_SECRET` *(futur — `BLOCKED_EXTERNAL_PROOF_REQUIRED`)* | Paiement / webhooks | 90 jours (ou selon politique Jèko) | Immédiate (`≤ 1 h`) | Vérifier support double secret webhook côté provider pour éviter rejet de webhooks en vol |
| `BREVO_API_KEY` *(futur — post-L10)* | Envoi e-mails transactionnels | 90 jours | Immédiate (`≤ 1 h`) | Risque d'échec temporaire outbox (repris automatiquement par retries bornés) |
| Clés stockage objet R2/S3 *(futur — M0–M3)* | Imports/exports temporaires | 90 jours | Immédiate (`≤ 1 h`) | Aucun impact sur réservations/paiements |

### 2.2 Procédure standard de rotation (sans secret dans Git)

1. **Préparation** : ouvrir un ticket d'exploitation tracé (opérateur, date UTC, environnement, motif).
2. **Génération cryptographique** : générer une entropie ≥ 256 bits (`openssl rand -hex 32` ou générateur du coffre) hors historique terminal persistant et hors dépôt Git.
3. **Déploiement du nouveau secret** :
   - Sur Cloudflare Workers : `wrangler secret put <NOM_SECRET> --env <staging|production>`.
   - Pour PostgreSQL (`ros_app`) : mettre à jour le mot de passe dans Neon + configuration Hyperdrive/Worker dans la même fenêtre contrôlée.
4. **Validation immédiate post-rotation** :
   - Vérifier `GET /api/v1/health` (`200 OK`, `pricingPublicEnabled` et `realPaymentsEnabled` conformes à l'environnement).
   - Vérifier un parcours authentifié (ou smoke test webhook/DB en staging).
   - Vérifier que les journaux JSON (`@ros/observability`) ne contiennent aucune fuite de secret (`[REDACTED]` appliqué sur `authorization`, `cookie`, `jeko-signature`, `secret`, `token`, `totp`, `api-key`).
5. **Révocation de l'ancien secret** : révoquer l'ancienne clé chez le fournisseur / ancien mot de passe DB dès confirmation de stabilité, puis clôturer le ticket.

---

## 3. Sauvegardes, restaurations PostgreSQL et continuité RPO/RTO (`DEC-078`)

### 3.1 Objectifs contractuels et état de preuve

| Indicateur | Objectif `DEC-078` | État au commit `b28e78d` | Condition de sortie GO |
|---|---|---|---|
| **RPO** (perte maximale tolérable de données) | **≤ 24 heures** | `BLOCKED_EXTERNAL_PROOF_REQUIRED` | Sauvegardes automatiques + WAL/PITR vérifiés sur compte Neon cible |
| **RTO** (délai maximal de rétablissement du service) | **≤ 4 heures** | `BLOCKED_EXTERNAL_PROOF_REQUIRED` | Exercice chronométré complet de restauration + validation invariants enregistré en L13 |

### 3.2 Stratégie de sauvegarde cible

1. **Sauvegarde primaire gérée (Neon PITR / snapshots)** : activer la rétention PITR couvrant au minimum 24 h (cible recommandée : 7 jours sur plan payant validé) afin de garantir `RPO ≤ 24 h` (et viser `RPO < 15 min` en pratique via WAL).
2. **Copie logique chiffrée indépendante (recommandée pour résilience fournisseur)** : export logique quotidien `pg_dump --format=custom --no-owner` exécuté depuis un job sécurisé avec chiffrement au repos, vérifié par checksum SHA-256 et rétention alignée sur la politique validée juridiquement (`DEC-074`).
3. **Interdiction absolue** : ne jamais considérer la production prête si un test de restauration complet et exploitable n'a pas été exécuté avec succès (`08_Paiement §9`, `14_GO_NO_GO §D`).

### 3.3 Procédure de restauration pas-à-pas (exercice et sinistre)

1. **Qualification & gel (`T0`)** :
   - Déclarer un incident `SEV-1`, horodater `T0` (UTC) et le point cible de restauration `T_restore` (UTC).
   - Placer les endpoints d'écriture en mode maintenance (ou bloquer le trafic applicatif entrant) pour stopper la dérive de données.
2. **Restauration sur instance/branche isolée (`T0 + 15 min` à `T0 + 90 min`)** :
   - **Voie Neon PITR** : créer une branche/instance de restauration au timestamp `T_restore` vérifié.
   - **Voie dump logique** : créer une base vierge, restaurer les rôles (`ros_migrator`, `ros_app` avec `NOSUPERUSER NOBYPASSRLS`), exécuter `pg_restore --clean --if-exists --no-owner` sous `ros_migrator`.
3. **Vérification obligatoire des invariants métier et sécurité (AVANT toute réouverture du trafic)** :
   - [ ] Table `_ros_migrations` cohérente avec la version applicative déployée (`0001`–`0012`) et **0 privilège** accordé à `ros_app` (`42501`).
   - [ ] Rôle `ros_app` vérifié : `rolsuper = false` et `rolbypassrls = false`.
   - [ ] `FORCE ROW LEVEL SECURITY` actif sur **100 %** des tables multi-tenant découvertes dynamiquement (`48/48` à l'issue de `L00`–`L14`).
   - [ ] Catalogue `plan_versions` cohérent (`price_approved` / `price_amount` conformes aux décisions approuvées).
   - [ ] Contraintes d'intégrité vérifiées :
     - Zéro chevauchement dans `reservation_table_allocations` (`EXCLUDE USING gist`) ;
     - Zéro commande `verified_paid` dupliquée sur un même cycle (`orders_one_verified_paid_per_cycle_unique`) ;
     - Zéro document `billing_documents` en `status = 'issued'` sans `fne_reference` ni `issued_at`.
   - [ ] Réconciliation financière post-restauration : comparer les paiements confirmés côté provider (Jèko) depuis `T_restore` avec les tables `orders` / `payment_attempts` / `payment_events` afin de ne perdre aucun règlement légitime et de ne pas réactiver à tort un cycle annulé.
   - [ ] Vérifier l'état de la file outbox *(post-L10)* : basculer les tâches incertaines en réconciliation avant reprise du worker pour empêcher tout envoi d'e-mail dupliqué (`DEC-056`).
4. **Bascule & réouverture (`≤ T0 + 4 h`)** :
   - Pointer `DATABASE_URL_APP` (via Hyperdrive) vers l'instance restaurée, redémarrer/valider `GET /api/v1/health`, exécuter les smoke tests lecture/écriture sur un tenant de test, puis lever le mode maintenance.
5. **Enregistrement obligatoire du procès-verbal d'exercice / sinistre** :
   - Consigner : `date_utc`, `type (drill|incident)`, `T0`, `T_restore`, `RPO_mesure`, `RTO_mesure`, `resultat_invariants`, `ecarts_constates`, `actions_correctives`, `signataire`.

---

## 4. Gestion des incidents Paiement, Webhooks et Facturation (`08_Paiement §2, §3, §9`)

### 4.1 Paiement incertain / retour navigateur avant webhook / provider indisponible

- **Règle d'or** : **JAMAIS** de passage manuel arbitraire d'une commande ou d'un cycle à `verified_paid` / `paid` sans preuve vérifiée côté fournisseur (`08_Paiement §2.9`).
- **Procédure** :
  1. Confirmer que la commande est en état `pending` ou `under_review` (`GET /api/v1/restaurants/{restaurantId}/orders/{orderId}`).
  2. Ne pas laisser le client relancer un second paiement sur le même cycle tant que la tentative ouverte n'est pas tranchée (invariant `orders_one_open_per_subscription_unique`).
  3. Interroger l'API serveur du fournisseur (`GET` statut transaction sur `provider_ref`) via la procédure serveur habilitée.
  4. **Si provider confirme `paid`** ET que `merchant_id`, `provider_ref`, `amount_minor` et `currency = XOF` concordent exactement : déclencher le rapprochement idempotent serveur (1 seul cycle crédité).
  5. **Si provider confirme `failed` / `expired`** : laisser la commande expirer ou basculer en `failed`/`expired` ; le propriétaire peut alors initier une nouvelle commande.
  6. **Si doute persistant ou divergence** : ouvrir un dossier `financial_resolutions` de type `uncertain_payment_review` (`POST /api/v1/admin/financial-resolutions`), documenter les justificatifs expurgés, soumettre la proposition (`.../propose`), recueillir l'accord du propriétaire (`.../acknowledge`), puis clôturer (`.../close`).

### 4.2 Webhook rejeté ou anomalie de réconciliation (`POST /api/v1/providers/jeko/webhook`)

| `payment_events.process_status` | Cause probable | Action opérateur |
|---|---|---|
| `rejected_signature` | Falsification, mauvaise clé `JEKO_WEBHOOK_SECRET`, ou altération du corps brut (proxy) | Vérifier l'intégrité du secret webhook sans jamais logguer le secret ni `Jeko-Signature` en clair ; vérifier l'absence de middleware réécrivant le body brut ; bloquer l'IP source si attaque répétée |
| `under_review_mismatch` | Divergence `amount_minor`, `currency`, `merchant_id` ou statut webhook vs `GET` provider | **Incident critique paiement (`SEV-1`)** : aucune activation effectuée ; comparer les journaux `payment_events` et le tableau de bord marchand Jèko ; ouvrir un dossier `financial_resolutions` (`uncertain_payment_review`) |
| `duplicate_ignored` | Rejeu réseau légitime ou replay malveillant | Comportement nominal idempotent ; surveiller si pic anormal (alerte anti-abus) |
| `unknown_reference` | Webhook reçu pour un `provider_ref` inconnu ou environnement croisé (ex. sandbox pointant sur staging) | Vérifier immédiatement la séparation des webhooks sandbox/staging/prod et l'absence de fuite de configuration |
| `ignored_out_of_order` | Événement arrivé après état terminal | Vérifier cohérence finale dans `order_events` et `payment_attempts` |
| HTTP `503 JEKO_REAL_PROVIDER_BLOCKED` | `APP_ENV` ou `PAYMENT_PROVIDER_MODE` non conforme (fail-closed) | Contrôler la matrice de configuration (`L14_ENVIRONMENT_CONFIG_MATRIX.md`) ; ne jamais contourner `assertJekoSimulatorAllowed` |

### 4.3 Résolution des conflits financiers (`DEC-028`, `DEC-049`, `DEC-058`, `DEC-059`)

- **Plusieurs mois impayés (`multi_cycle_unpaid`)** : pas de rétrofacturation automatique ; ouvrir dossier `financial_resolutions` → proposer plan de reprise → recueillir accord propriétaire (`owner_acknowledged`) → générer commande de régularisation encadrée (`POST /api/v1/restaurants/{restaurantId}/subscription/regularization-order`).
- **Changement de formule avec cycle futur prépayé (`prepaid_plan_change_conflict`)** : aucun crédit, remboursement ni prorata automatique ; ouvrir dossier `financial_resolutions` → proposer report ou régularisation → accord propriétaire → clôture auditée.
- **Échec d'émission FNE (`billing_documents.status = 'failed'`)** : conserver l'état payé vérifié de la commande, ne jamais fabriquer de numéro FNE fictif, corriger l'anomalie fiscale/connecteur FNE et réémettre conformément à la procédure DGI validée (`DEC-077`).

---

## 5. Double contrôle — Transfert exceptionnel de propriété (`DEC-067`, Risque `R08`)

> [!WARNING]
> **Garde-fou organisationnel `R08`** : cette procédure exige **au minimum 2 administrateurs SaaS distincts** actifs dans `saas_admins` avec TOTP activé. Si moins de 2 opérateurs habilités sont disponibles en exploitation, la procédure de transfert exceptionnel est **formellement suspendue** (aucune dérogation mono-administrateur autorisée).

### Étapes obligatoires

1. **Vérification d'éligibilité** : confirmer que le transfert ordinaire (initié par le propriétaire actuel avec réauthentification + TOTP + acceptation sous 48 h, `DEC-037`/`DEC-043`/`DEC-046`) est matériellement impossible (ex. propriétaire définitivement injoignable, décès, changement légal de gérance).
2. **Constitution du dossier hors-ligne (Admin SaaS #1)** :
   - Collecter les preuves légales d'identité et de représentation de l'établissement (RCCM, mandat/décision sociale, pièce du représentant légal).
   - **Ne jamais stocker les scans de pièces d'identité en clair dans les logs ou dans les tables opérationnelles ordinaires** ; référencer uniquement un identifiant de dossier sécurisé et un résumé expurgé.
3. **Ouverture du dossier dans le système (Admin SaaS #1)** :
   - Appeler `POST /api/v1/admin/ownership-recovery-cases` avec identité nominative Admin #1, `restaurantId`, bénéficiaire cible (membre ou utilisateur vérifié), motif détaillé et références de preuves.
4. **Revue indépendante et seconde approbation (Admin SaaS #2 ≠ Admin SaaS #1)** :
   - Admin #2 vérifie de manière indépendante les pièces justificatives, la cohérence du bénéficiaire et l'absence de contestation en cours.
   - Admin #2 appelle `POST /api/v1/admin/ownership-recovery-cases/{caseId}/approve` (le backend et la base interdisent techniquement qu'Admin #1 approuve son propre dossier).
5. **Effets atomiques & post-contrôle** :
   - Promotion du nouveau propriétaire, rétrogradation/suspension encadrée de l'ancien rôle selon dossier, révocation des demandes de transfert ordinaires en attente, et inscription immuable dans `security_events` (acteurs Admin #1 + Admin #2, horodatage UTC, motif).
   - Confirmation écrite au nouveau propriétaire avec obligation d'activer son TOTP avant toute opération sensible ultérieure.

---

## 6. Procédure de réponse à incident Données Personnelles (Loi n° 2013-450 ARTCI & Sécurité)

### 6.1 Niveaux de sévérité

| Sévérité | Définition | Délai de prise en charge cible |
|---|---|---|
| `SEV-1` (Critique) | Fuite PII inter-tenants (`SEC-001`), compromission secret/DB, vol de session admin/owner, exposition de jetons privés ou faille permettant double réservation / paiement falsifié | **Immédiat (< 30 min)** |
| `SEV-2` (Majeur) | Anomalie d'accès répétée, webhook mismatch isolé, indisponibilité Brevo/paiement, blocage outbox | **< 2 heures** |
| `SEV-3` (Modéré) | Erreur fonctionnelle isolée sans exposition de données ni impact financier | **< 24 heures ouvrées** |

### 6.2 Chaîne de réaction (6 phases)

1. **Détection & triage** : corréler par `X-Request-ID`, `security_events`, journaux Workers/PostgreSQL. Qualifier immédiatement si des données personnelles (clients, réservations, membres) sont exposées, altérées ou détruites.
2. **Confinement immédiat** :
   - Révoquer les sessions compromises et forcer la réinitialisation des identifiants/TOTP concernés.
   - Effectuer une rotation d'urgence des secrets potentiellement exposés (§2).
   - Révoquer tout lien privé de réservation divulgué (`POST /api/v1/restaurants/{id}/reservations/{resId}/reissue-link` → ancien lien `410 Gone`).
   - En cas d'abus widget : retirer l'origine malveillante de `widget_allowed_origins` (`403` CORS + `frame-ancestors`).
3. **Préservation des preuves** : exporter et sceller (hash SHA-256) les extraits expurgés de `security_events`, `payment_events`, `order_events` et logs infrastructure (jamais de modification/suppression des tables append-only).
4. **Évaluation d'impact PII** : déterminer précisément les restaurants affectés, catégories de données (nom, téléphone, e-mail, historique réservations), volume exact, fenêtre temporelle et vecteur racine.
5. **Notifications & conformité ARTCI (`BLOCKED_EXTERNAL_PROOF_REQUIRED`)** :
   - Informer sans délai la direction produit/sécurité et le conseil juridique.
   - Informer les propriétaires de restaurants concernés (en tant que responsables de traitement des données clients selon qualification juridique retenue).
   - Procéder aux déclarations/notifications auprès de l'ARTCI et, le cas échéant, des personnes concernées **selon les délais et modalités formellement validés par le conseil juridique ivoirien avant lancement**.
6. **Remédiation & clôture** : déployer le correctif validé par test de non-régression, rédiger le rapport post-mortem (cause racine, chronologie, preuves expurgées, actions préventives, acteur et date de clôture — `06_Matrice §7`).

---

## 7. Supervision, Observabilité et Alerting (`08_Paiement §8`)

### 7.1 Garanties de journalisation expurgée (`@ros/observability`)

Le logger structuré JSON (`packages/observability/src/index.ts`) masque systématiquement par `[REDACTED]` toutes les clés correspondant à `authorization`, `cookie`, `jeko-signature`, `password`, `secret`, `token`, `totp`, `backup-code`, `private-link`, `api-key`, `credit-card`, `pan`, ainsi que les motifs de valeurs `Bearer ...`, `xkeysib-...` et clés privées PEM. Toute requête HTTP porte un `X-Request-ID` corrélable.

### 7.2 Tableau des indicateurs obligatoires (`08_Paiement §8`)

| # | Domaine (`08_Paiement §8`) | Indicateurs techniques à suivre | Source / État | Seuil d'alerte indicatif *(à calibrer en L13)* | Action opérateur |
|---|---|---|---|---|---|
| 1 | Conflits & latence réservations | Taux SQLSTATE `23P01` (`exclusion_violation`), latence p95/p99 `POST .../reservations` | Logs API + PostgreSQL (`L04` actif) | Latence p95 > 800 ms ou pic anormal `23P01` | Vérifier charge, index GiST, bots sur `/public/restaurants/{slug}/reservations` |
| 2 | Disponibilités & conflits évités | Latence `GET .../availability`, ratio requêtes rejetées / créneaux complets | Logs API (`L03`/`L05` actif) | Latence p95 > 500 ms ou taux `5xx` > 0,5 % | Vérifier rate limiting anti-scraping (`06_Matrice §4`) et plan d'exécution SQL |
| 3 | Quota Starter | Volume `quota_ledger` par cycle, taux de refus `422` quota atteint | PostgreSQL `quota_ledger` (`L04`/`L07` actif) | Anomalie d'écart ledger vs réservations actives (> 0) | **SEV-1 intégrité** : vérifier transaction/verrou cycle Starter |
| 4 | Pool PostgreSQL / Hyperdrive | Connexions actives, temps d'acquisition pool, timeouts (`connectionTimeoutMillis`), deadlocks (`40P01`) | Neon / Hyperdrive / logs `withAppPool` (`L00`–`L09` actif) | > 80 % capacité pool ou tout deadlock répété | Ajuster taille pool Hyperdrive, vérifier respect de l'ordre canonique de verrous |
| 5 | Outbox, retries & états `uncertain` | Nombre de jobs `due` en retard > 5 min, retries épuisés, entrées `uncertain` / dead-letter | Worker & table outbox *(à raccorder après fusion `L10`)* | Retard > 5 min ou toute entrée `uncertain` > 15 min | Ne jamais renvoyer aveuglément (`DEC-056`) ; réconcilier côté Brevo puis traiter dead-letter |
| 6 | Paiements & webhooks | Webhooks `processed` vs `rejected_signature` / `under_review_mismatch`, commandes `pending` > 30 min | `payment_events`, `orders`, `payment_attempts` (`L08`–`L09` actif) | Tout `under_review_mismatch` = alerte immédiate ; > 5 `rejected_signature`/5 min | Exécuter runbook §4.1 / §4.2 ; vérifier secret webhook ou attaque |
| 7 | Quota e-mail Brevo | Consommation journalière vs quota contractuel (`300/j` Free dépassé dès 50 restos), taux bounce / refus 429 | Métriques Brevo + outbox *(post-L10 + compte réel)* | > 75 % du quota journalier ou refus HTTP 429 | Anticiper passage palier Brevo ; vérifier absence de boucle ou spam formulaire public |
| 8 | Sécurité & isolation tenant | Erreurs `401`/`403`, tentatives cross-tenant (`SEC-001`), rejets CORS widget, erreurs `503` simulateur, échecs TOTP | `security_events`, logs middleware/API (`L01`–`L09` actif) | Tout accès cross-tenant anormal ou `503 JEKO_REAL_PROVIDER_BLOCKED` en staging/prod | Exécuter runbook §6 ; vérifier `APP_ENV`, politiques RLS et origines abusives |

---

## 8. Re-validation après fusion `L10`–`L12` et prérequis `L13`

- **Post-fusion `L10`** : compléter les sections §3.3, §4 et §7.2 avec les noms exacts de tables outbox/rappels, commandes de reprise dead-letter et métriques Brevo.
- **Post-fusion `L11`–`L12`** : intégrer les requêtes d'audit Super Administration et d'inspection du journal Premium (`DEC-051`).
- **Lot `L13`** : exécuter un **test de restauration chronométré réel** (`DEC-078`), des tests de charge calibrant les seuils d'alerte du §7.2, et un audit de sécurité indépendant.
