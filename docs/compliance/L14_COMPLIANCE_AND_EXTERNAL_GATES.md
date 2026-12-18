# L14 — Conformité Ivoirienne, Coûts, Risques et Matrice de Prérequis Externes (Restaurant OS)

- **Lot** : `L14` — Conformité ivoirienne, prérequis externes et préparation production
- **Référentiels sources** : `10_Backlog_pour_agents.md §2 (L14)`, `11_Conformite_couts_risques.md`, `14_GO_NO_GO.md (§A–F)`, `06_Matrice_RBAC_et_securite.md (§5–§8)`, `08_Paiement_notifications_et_taches.md (§1–§3, §8–§9)`, `17_Portabilite_et_migration.md`, `DEC-010`, `DEC-060`, `DEC-061`, `DEC-071`, `DEC-074`, `DEC-075`, `DEC-076`, `DEC-077`, `DEC-078`, `DEC-081..090`
- **Base technique auditée** : branche `main` intégrant l'ensemble des Lots **L00 à L14 + UAT + UX-01..UX-04 + RES-01/RES-02** en local (`15` migrations SQL `0001`–`0015`, `59` tables, `49/49` tables multi-tenant `FORCE RLS`, `11/11` tables append-only, OpenAPI 3.1 `1.14.0-web-audit-freeze` sur `98` routes `/api/v1`, L10 notifications/outbox/simulateur e-mail local, L11 portabilité `MIG-001..030` + R2 adapter, L12 CRM/rapports/audit/super-admin, L13 charge `p95=1045.6 ms` et restore local `2.75 s`)
- **Date d'audit documentaire et technique local** : 25 novembre 2026 (revalidé techniquement en local le 16 décembre 2026 après `0015`)

> [!CAUTION]
> **RÈGLE ABSOLUE DE VERDICT (NO-GO COMMERCIALISATION)**
> Aucun fournisseur externe (Jèko, Brevo, WhatsApp, FNE DGI, Neon, Cloudflare Workers/R2) n'est activé ni contractualisé. Aucun déploiement n'a été effectué. Toute exigence juridique, fiscale, contractuelle, tarifaire ou capacitaire dépendant d'un tiers externe est classée **`BLOCKED_EXTERNAL_PROOF_REQUIRED`**. Le statut local technique `TECHNICAL_LOCAL_READY` (contrôles automatisés sur `L00`–`L14` intégrés en local) **ne constitue en aucun cas** un feu vert de staging, de production ni de commercialisation, ni une certification juridique ou fiscale.

---

## 1. Synthèse exécutive des gates externes bloquants

| Gate ID | Domaine | Décisions liées | Statut actuel | Impact commercialisation |
|---|---|---|---|---|
| `EXT-01` | Onboarding marchand & contrat Jèko (sandbox/prod, signature webhook, convention `amountCents` XOF, frais/TVA) | `DEC-060`, `08_Paiement §1–2` | `BLOCKED_EXTERNAL_PROOF_REQUIRED` | **NO-GO immédiat** |
| `EXT-02` | Facture Normalisée Électronique (FNE DGI Côte d'Ivoire) & régime fiscal de l'entité exploitante | `DEC-077`, `08_Paiement §3` | `BLOCKED_EXTERNAL_PROOF_REQUIRED` | **NO-GO immédiat** |
| `EXT-03` | Protection des données personnelles CI — Loi n° 2013-450 (ARTCI), qualification, transferts hors CI, durées de conservation | `DEC-074`, `DEC-077`, `06_Matrice §6` | `BLOCKED_EXTERNAL_PROOF_REQUIRED` | **NO-GO immédiat** |
| `EXT-04` | Approbation formelle des tarifs commerciaux, devise, fiscalité, CGU/CGV et lancement simultané des 3 formules | `DEC-010`, `DEC-075`, `DEC-076` | `BLOCKED_EXTERNAL_PROOF_REQUIRED` | **NO-GO immédiat** |
| `EXT-05` | Fournisseurs techniques (Brevo SPF/DKIM/DMARC, WhatsApp, Neon, Cloudflare Workers/Hyperdrive/R2), quotas contractuels et budget réel | `DEC-061`, `DEC-071`, `ADR-013`, `ADR-014` | `BLOCKED_EXTERNAL_PROOF_REQUIRED` | **NO-GO immédiat** |
| `EXT-06` | Preuve RPO ≤ 24 h / RTO ≤ 4 h sur base cible Neon (exercice local L13 = `2.75 s` uniquement) et organisation humaine du support / double contrôle admin (`>= 2` admins SaaS réels) | `DEC-067`, `DEC-078`, `14_GO_NO_GO §C` | `BLOCKED_EXTERNAL_PROOF_REQUIRED` | **NO-GO immédiat** |
| `EXT-07` | Portabilité V4.2 (implémentée et testée localement en L11 `MIG-001..030`) : validation Workers/R2 128 Mo, coûts cloud réels et validation juridique ARTCI des transferts | `DEC-081..090`, `14_GO_NO_GO §F` | `BLOCKED_EXTERNAL_PROOF_REQUIRED` | **Requis avant lancement complet V4.2** |

---

## 2. Prérequis Externes Détaillés (`11_Conformite_couts_risques.md`)

### 2.1 Jèko — Paiement cible initial (`DEC-060`, `08_Paiement §1–2`, `11_Conformite §1`)

- **Statut** : `BLOCKED_EXTERNAL_PROOF_REQUIRED`
- **Constats publics documentés (21/11/2026)** :
  - Jèko Checkout (`developer.jeko.africa/docs/getting-started/pricing`) : candidat principal, tarif public affiché `1,5 %`.
  - Jèko Webhook (`developer.jeko.africa/docs/webhooks/integration`) : webhook HMAC sur corps brut.
  - Jèko Suivi (`developer.jeko.africa/docs/payments/integration`) : vérification d'état côté serveur.
  - Solution alternative documentée : Paystack Côte d'Ivoire (`support.paystack.com/en/articles/2130306`, Mobile Money `1,95 %` HT indiqué) — utilisable uniquement sur décision formelle documentée si l'onboarding Jèko échoue.
- **Preuves techniques locales déjà en place (`b28e78d`)** :
  - Adaptateur réel Jèko volontairement bloqué par `JekoProductionBlockedError` (`packages/providers/src/jeko.ts`).
  - Confinement fail-closed strict via `assertJekoSimulatorAllowed()` (`apps/web/src/lib/payment-provider.ts`) : autorise uniquement `APP_ENV ∈ {"local", "test"}` et `PAYMENT_PROVIDER_MODE ∈ {"", "jeko_simulator"}` ; retourne HTTP `503` sur toute autre valeur (`production`, `staging`, `jeko_live`, env absent/invalide).
  - Zéro URL d'API live Jèko appelée dans `apps/web/src` ou `packages/providers/src`.
- **Checklist de preuves externes obligatoires avant toute intégration réelle** :
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Contrat marchand signé entre l'entité exploitante de Restaurant OS et Jèko (ou substitution formelle vers Paystack CI documentée).
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Compte marchand actif, accès sandbox officiel et clés API/webhook distinctes sandbox vs production (stockées uniquement dans le gestionnaire de secrets).
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Spécification contractuelle exacte du webhook réel : nom exact de l'en-tête HTTP de signature, encodage (hex/base64), préfixe éventuel, horodatage/fenêtre anti-replay et schéma JSON officiel des événements.
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — **Confirmation écrite et test sandbox de la convention exacte `amountCents` en devise `XOF`** (le Franc CFA XOF est une devise sans subdivision décimale courante : interdiction absolue de supposer un facteur `×1` ou `×100` sans preuve contractuelle et test sandbox réel).
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Grille exacte des commissions, frais de reversement, montants minimums/plafonds et TVA applicables aux encaissements.
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Preuve d'exécution réelle en sandbox Jèko des scénarios `PAY-001` à `PAY-005` (HMAC corps brut, `GET` serveur de réconciliation, rejet signature invalide, idempotence 10 replays, divergence montant → `under_review`).

### 2.2 FNE DGI Côte d'Ivoire — Facturation normalisée électronique (`DEC-077`, `08_Paiement §3`, `11_Conformite §3`)

- **Statut** : `BLOCKED_EXTERNAL_PROOF_REQUIRED`
- **Sources officielles DGI référencées** :
  - `https://www.fne.dgi.gouv.ci/facturation.php` (procédures de facturation)
  - `https://www.fne.dgi.gouv.ci/faq.php` (portée et exceptions)
  - `https://www.fne.dgi.gouv.ci/inscriptions.php` (inscription et outils)
- **Preuves techniques locales déjà en place (`b28e78d`)** :
  - Le schéma PostgreSQL (`packages/db/migrations/0007_l08_orders_payments_webhooks_billing_rls.sql`) distingue strictement `document_type IN ('subscription_receipt_pending_fne', 'fne_invoice')` et `status IN ('pending_fne_verification', 'issued', 'failed')`.
  - La contrainte SQL `bd_fne_issued_consistency` impose :
    `((status = 'issued' AND fne_reference IS NOT NULL AND issued_at IS NOT NULL) OR (status <> 'issued'))`.
  - Le moteur de facturation (`apps/web/src/lib/billing-engine.ts`) n'émet aujourd'hui **aucune** facture `fne_invoice` : tout paiement vérifié en simulation génère uniquement un reçu interne en statut `pending_fne_verification` avec `fne_reference = NULL`.
  - **Rappel contractuel et légal** : un reçu HTML, JSON ou PDF interne `pending_fne_verification` **n'est PAS une Facture Normalisée Électronique (FNE)** conforme à la DGI.
- **Checklist de preuves externes obligatoires avant le premier encaissement commercial** :
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Qualification juridique et fiscale de l'entité exploitante de Restaurant OS en Côte d'Ivoire (forme sociale, NCC/NIF, régime d'imposition, assujettissement TVA et FNE).
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Preuve d'inscription active de l'entité exploitante sur la plateforme FNE DGI (ou attestation écrite d'exception légale le cas échéant, validée par expert-comptable / conseil fiscal ivoirien).
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Choix documenté et validé de la voie d'intégration FNE (API certifiée / connecteur agréé / émission via portail DGI rattachée à `billing_documents.fne_reference`), mentions légales obligatoires et gestion des avoirs/annulations.
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Test complet d'émission FNE réelle en environnement de recette DGI avant bascule en production.

### 2.3 Protection des données personnelles en Côte d'Ivoire — Loi n° 2013-450 / ARTCI (`DEC-074`, `DEC-077`, `06_Matrice §6`, `11_Conformite §2`)

- **Statut** : `BLOCKED_EXTERNAL_PROOF_REQUIRED`
- **Sources officielles ARTCI référencées** :
  - `https://www.autoritedeprotection.ci/lois/` (Loi n° 2013-450 du 19 juin 2013 relative à la protection des données à caractère personnel)
  - `https://www.autoritedeprotection.ci/obligation-du-responsable-du-traitement/` (information, sécurité, formalités, organisation)
  - `https://www.autoritedeprotection.ci/documents/` (formulaires de déclaration et d'autorisation)
- **Références techniques provisoires (NON certification juridique)** :
  - `DEC-074` retient à titre **provisoire** : **24 mois d'inactivité** avant examen d'anonymisation CRM/réservations, **12 mois** pour les journaux opérationnels, et conservation des documents financiers selon les durées légales fiscales et contentieuses.
  - **Règle d'exploitation impérative** : **aucune purge automatique** de données de production ne sera activée tant que les durées légales de conservation par catégorie n'auront pas été validées par un conseil juridique ivoirien.
- **Checklist juridique et organisationnelle obligatoire** :
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Qualification juridique formalisée : exploitant Restaurant OS comme **responsable de traitement** (comptes SaaS, facturation, sécurité) et qualification vis-à-vis des données de réservations/CRM des restaurants (**sous-traitant** encadré par contrat DPA, ou autre qualification selon avis juridique).
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Registre des traitements complet, bases juridiques par finalité (réservation, rappels, compte équipe, facturation, audit, portabilité) et mentions d'information transparentes sur `/r/{slug}`, `/widget/{slug}` et l'application métier.
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Formalités de déclaration et/ou d'autorisation auprès de l'ARTCI (et désignation éventuelle d'un correspondant à la protection des données).
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Encadrement contractuel des sous-traitants ultérieurs et **analyse/autorisation des transferts de données personnelles hors Côte d'Ivoire** (Cloudflare Workers/Hyperdrive/R2, Neon PostgreSQL, Brevo, Jèko, et WhatsApp/Meta si activé ultérieurement).
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Validation juridique formelle des durées de conservation (CRM/réservations 24 mois provisoires, journaux opérationnels 12 mois provisoires, audit Premium, pièces financières, artefacts temporaires import/export ≤ 24 h).
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Procédure opérationnelle et juridique validée pour l'exercice des droits des personnes concernées (information, accès, rectification, opposition, effacement/anonymisation sous réserve des obligations légales de conservation).
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Engagements de confidentialité signés des agents de support / administrateurs SaaS et clauses clients pour le personnel des restaurants.
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Procédure de gestion et de notification d'incident de données personnelles conforme aux obligations applicables en Côte d'Ivoire (cf. runbook `docs/ops/L14_OPERATIONS_AND_INCIDENT_RUNBOOK.md §6`).

### 2.4 Tarifs commerciaux, CGU et lancement simultané (`DEC-010`, `DEC-075`, `DEC-076`)

- **Statut** : `BLOCKED_EXTERNAL_PROOF_REQUIRED`
- **État factuel vérifié dans le dépôt (`b28e78d`)** :
  - Les montants historiques mentionnés en cadrage (`Starter 15 000`, `Pro 39 000`, `Premium 79 000 FCFA/mois`) sont des **hypothèses non approuvées** et **ne figurent dans aucune grille publique ni dans la base PostgreSQL**.
  - En base (`plan_versions`, migration `0006`), les 3 versions initiales (`starter` v1, `pro` v1, `premium` v1) sont strictement à `price_approved = false`, `price_amount = NULL`, `currency = 'XOF'`.
  - Le drapeau `PRICING_PUBLIC_ENABLED` vaut `false` par défaut dans `packages/config/src/env.ts`, `.env.example` et `apps/web/wrangler.jsonc`.
  - Le moteur de facturation (`evaluateRenewalOrderEligibility` / `evaluateUpgradeOrderEligibility`) refuse toute commande si `price_approved !== true` ou `price_amount === null`.
- **Checklist obligatoire avant ouverture commerciale** :
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Décision écrite et signée du propriétaire du projet fixant les tarifs officiels `XOF` (HT/TTC selon régime fiscal) des 3 formules Starter, Pro et Premium.
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Rédaction et validation juridique des CGU, CGV, Politique de confidentialité, Mentions légales et Annexe de sous-traitance données (DPA).
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Confirmation formelle de l'exclusion des acomptes clients finaux en V1 (`DEC-075`).
  - [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Vérification de complétude simultanée des 3 offres Starter, Pro et Premium (`DEC-010`) — aucune formule seule ne peut être commercialisée.

### 2.5 Prestataires techniques, quotas contractuels & simulation de coûts (`DEC-061`, `DEC-071`, `ADR-013`, `11_Conformite §1 & §4`)

- **Statut** : `BLOCKED_EXTERNAL_PROOF_REQUIRED`
- **Avertissement budgétaire (`11_Conformite §4`)** :
  - L'enveloppe supplémentaire connue est de **20 000 FCFA hors domaine** (périodicité non précisée → traitée par prudence comme plafond **global**).
  - **Rien ne prouve** que cette enveloppe couvre les coûts récurrents réels d'une exploitation commercialisée (Workers Paid / Hyperdrive / R2, Neon compute/stockage/PITR, Brevo payant, frais Jèko, FNE, conseil juridique/comptable, monitoring, support).

#### Simulation indicative des volumes (pas un devis — `11_Conformite §4`)

| Paramètre | Petit lancement | Croissance 1 | Croissance 2 |
|---|---:|---:|---:|
| Restaurants actifs | 10 | 50 | 200 |
| Réservations / restaurant / mois (hypothèse) | 100 | 200 | 300 |
| Réservations / mois total | 1 000 | 10 000 | 60 000 |
| E-mails / réservation (moyenne hypothétique) | 2 | 2 | 2 |
| E-mails / mois (hors invitations & billing) | 2 000 | 20 000 | 120 000 |
| E-mails / jour moyen (30 jours) | 67 | **667** | **4 000** |
| Compatibilité Brevo Free (`300/j` publié) | Possible hors pics | **DÉPASSÉ (×2,2)** | **DÉPASSÉ (×13,3)** |

> [!WARNING]
> **Caution Neon & Brevo** : les moyennes journalières masquent les pics (vendredi/samedi soir, fêtes) et excluent les invitations, transferts, alertes essai/grâce et reçus. De plus, pour Neon, les articles de blog historiques publient des quotas contradictoires (`0,5 Go` vs `1 Go`, `50` vs `100 CU-heures`) : seul le tableau de bord contractuel du compte réel à la date de souscription fait foi.

#### Modèle financier à compléter avant vente (aucune rentabilité certifiée à ce jour)

```text
revenu_net_estimé = somme(abonnements payés vérifiés)
                  - commissions paiement (Jèko / reversement / TVA)
                  - frais fixes SaaS (Cloudflare Workers/Hyperdrive/R2, Neon, domaine/DNS, monitoring)
                  - coûts variables messagerie (Brevo paliers, WhatsApp si opt-in activé)
                  - coûts maintenance / support client
                  - charges fiscales et comptables pertinentes (FNE, impôts CI)
```

Variables manquantes bloquantes : mix réel Starter/Pro/Premium, taux de conversion essai 14j, churn mensuel, part WhatsApp, tarifs contractuels providers, statut juridique/fiscal réel.

#### Checklist prestataires techniques (tous `BLOCKED_EXTERNAL_PROOF_REQUIRED`)

- [ ] **Brevo** : compte réel créé, authentification domaine complète (**SPF**, **DKIM**, **DMARC** en mode enforcement), tests de délivrabilité boîte de réception (Gmail/Outlook/domaines locaux), palier contractuel validé pour les pics de volume, DPA signé.
- [ ] **WhatsApp (`DEC-071`)** : reste **désactivé par défaut** (`WHATSAPP_ENABLED=false`) ; aucun fallback payant automatique depuis l'e-mail ; activation future conditionnée à un devis tarifaire par catégorie/pays, mécanisme de consentement explicite prouvé et modèle de refacturation approuvé.
- [ ] **Neon PostgreSQL** : compte et plan contractuel vérifiés (stockage, CU-heures, pooling, rétention WAL/PITR compatible `RPO ≤ 24 h`), région hébergement documentée pour l'analyse ARTCI, devis de passage en palier payant validé.
- [ ] **Cloudflare Workers (`vinext`) + Hyperdrive + R2 (`ADR-013`, `ADR-014`)** : limites réelles CPU/mémoire (`128 Mo` notamment pour parseurs XLSX/ZIP `M1`/`M3`), quotas requêtes/cron/logs, Hyperdrive transactionnel validé avec `SET LOCAL` + `FORCE RLS`, coûts et région/politique de purge R2 ≤ 24 h validés.
- [ ] **Domaine, DNS & TLS** : achat/propriété domaine, DNSSEC, certificats TLS stricts, devis annuel hors enveloppe 20 000 FCFA validé.

---

## 3. Matrice `14_GO_NO_GO.md` (§A à §F) — État Factuel Post-Intégration `L00`–`L14`

### §A — État documentaire et d'avancement d'ingénierie

| Contrôle (`14_GO_NO_GO §A`) | État pré-dev (V4.2) | État factuel (`L00`–`L14` intégrés local) | Preuve / action restante |
|---|---|---|---|
| Vision et périmètre | Spécifiés | Confirmé en conception (`DEC-075`) | Validation formelle propriétaire sur exclusion acomptes clients |
| Registre `DEC-001..090` | Documenté | **90/90 intacts** (vérifié par script L14) | Maintenu intact sur l'ensemble `L00`–`L14` |
| Matrice Starter/Pro/Premium | Spécifiée | Implémentée en DB & domaine (`L07`–`L12`) ; prix `NULL` | `BLOCKED_EXTERNAL_PROOF_REQUIRED` (`DEC-076`) |
| Architecture et ADR | Cible documentée | Spikes A/B/C & `ADR-012..014` passés en local (`workerd` + PG16) | À prouver sur cible Neon + Cloudflare Hyperdrive + Workers réel |
| Dictionnaire de données | Logique documentée | **12 migrations SQL (`0001`–`0012`)**, **58 tables**, **48/48 tables `FORCE RLS`**, **11/11 append-only**, `_ros_migrations` révoquée | Rejeu migrations sur Neon staging |
| API | Contrats métiers | OpenAPI 3.1 consolidé **`1.12.0-l12`** (`docs/openapi/openapi.v1.json`) couvrant L00–L12 | Gel contrat avant recette staging |
| Machines à états | Décrites | Réservations (L04), abonnements (L07), commandes (L08), plan changes (L09), outbox/rappels (L10), portabilité (L11), rapports/audit (L12) testés localement | Recette fonctionnelle complète |
| RBAC, RLS, sécurité | Conception | `ros_app` `NOBYPASSRLS`, trigger `DEC-039`, audit dynamique `48/48` FORCE RLS + `L13` HTTP/CORS/CSP/SQLi/DoS verts | Audit sécurité sur cible cloud + WAF Cloudflare |
| UX / Design System V0.4 | 19 maquettes | 15/15 tokens V0.4 figés vérifiés ; écrans `L02`–`L12` vérifiés Playwright `360/390/768/1440 px` | Recette UX utilisateur final |
| Paiements / notifications | Documentés | Simulateurs locaux Jèko (L08–L09) et e-mail (L10) confinés fail-closed (`503` hors `local`/`test`) ; 0 appel live | `BLOCKED_EXTERNAL_PROOF_REQUIRED` (Jèko réel, Brevo, WhatsApp) |
| Backlog agents | Loti | `L00`–`L14` intégrés et vérifiés en local | Clôture `EXT-01..EXT-07` + validation staging avant `L15` |
| Plan de tests | Critères définis | Suites unitaires, PG16 L00–L13, `NOTIF-001..007`, `MIG-001..030`, `REPORT-001..005`, `AUDIT-001..002`, `L13` charge & backup/restore verts en local | Rejeu sur cible staging Neon + Workers |
| Avis juridique / fiscal | Non validé | **Non validé** | `BLOCKED_EXTERNAL_PROOF_REQUIRED` (ARTCI, FNE DGI, contrats) |
| Budget et prix | Non finalisés | **Non finalisés** | `BLOCKED_EXTERNAL_PROOF_REQUIRED` (devis réels + approbation prix) |

### §B — Questions purement factuelles (`14_GO_NO_GO §B`)

| # | Question factuelle | Statut au commit `b28e78d` |
|---|---|---|
| 1 | Better Auth / TOTP fonctionne-t-il sur `vinext` / Workers ? | **Prouvé en local** (`workerd` local, `ADR-012` Spike B + `ADR-014` L01). Reste à confirmer en staging réel Cloudflare Workers. |
| 2 | L'adaptateur PostgreSQL gère-t-il transactions / RLS / `EXCLUDE` en production ? | **Prouvé en local** (PG16 + `pg.Pool` par requête + `FORCE RLS` + 20 req concurrentes `23P01`). Reste à prouver sur Neon + Hyperdrive (`BLOCKED_EXTERNAL_PROOF_REQUIRED`). |
| 3 | Les délais et capacités cron / outbox sont-ils suffisants ? | **En attente** : implémentation L10 en cours + mesure de charge L13 requise. |
| 4 | Le compte Jèko du SaaS est-il ouvert et son API activée ? | `BLOCKED_EXTERNAL_PROOF_REQUIRED` (aucun compte ni contrat créé). |
| 5 | L'unité `amountCents` XOF est-elle confirmée sans erreur ? | `BLOCKED_EXTERNAL_PROOF_REQUIRED` (bloqué par `JekoProductionBlockedError`). |
| 6 | La facturation FNE de l'entité exploitante est-elle conforme ? | `BLOCKED_EXTERNAL_PROOF_REQUIRED` (seul le reçu interne `pending_fne_verification` existe). |
| 7 | Le compte Brevo peut-il expédier le volume sans dépassement ni incidents ? | `BLOCKED_EXTERNAL_PROOF_REQUIRED` (Brevo Free 300/j dépassé dès 50 restaurants). |
| 8 | Le coût mensuel réel tient-il dans l'enveloppe et la marge acceptée ? | `BLOCKED_EXTERNAL_PROOF_REQUIRED` (enveloppe 20 000 FCFA non prouvée suffisante ; aucun devis signé). |
| 9 | Les durées de conservation et formalités ARTCI sont-elles confirmées ? | `BLOCKED_EXTERNAL_PROOF_REQUIRED` (24 mois CRM / 12 mois logs = provisoires uniquement). |

### §C — Critères GO de commercialisation (tous obligatoires — 0/14 validés pour production)

- [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Propriétaire du projet valide tarifs officiels, devise `XOF`, fiscalité et CGU (`DEC-076`).
- [ ] `PENDING_L10_L13` — 3 formules complètes et testées de bout en bout (L00–L09 livrés ; L10 notifications, L11/L12 CRM/rapports/audit/super-admin et L13 QA restent à fusionner/valider).
- [ ] `TECHNICAL_LOCAL_PARTIAL` — 0 double réservation en concurrence (prouvé localement sur PG16 en L03/L04 ; tests de charge L13 sur cible cloud requis).
- [ ] `TECHNICAL_LOCAL_PARTIAL` — 0 accès cross-tenant ou escalade de permissions (prouvé localement L01–L09 ; audit sécurité indépendant L13 + L10–L12 requis).
- [ ] `TECHNICAL_LOCAL_PARTIAL` — 0 paiement/cycle activé sans preuve vérifiée (prouvé sur simulateur L08–L09 ; preuve sandbox Jèko réel requise).
- [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Procédure de sauvegarde/restauration PostgreSQL testée sur infrastructure cible avec résultats enregistrés (L13 + Neon).
- [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Disponibilité et objectifs `RPO ≤ 24 h` / `RTO ≤ 4 h` (`DEC-078`) mesurés et acceptés.
- [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Jèko marchand accessible (ou fournisseur alternatif formellement substitué par décision documentée).
- [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Facturation FNE DGI et textes fiscaux validés pour la personne morale exploitante (`DEC-077`).
- [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Formalités ARTCI (Loi n° 2013-450) et contrats de sous-traitance / transferts hors CI traités (`DEC-074`, `DEC-077`).
- [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Domaine, e-mails (SPF/DKIM/DMARC Brevo) et liens privés conformes aux tests de délivrabilité et confidentialité.
- [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Support client, gestion incidents, supervision (`08_Paiement §8`) et ≥ 2 admins SaaS habilités (`DEC-067`) organisés.
- [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Budget d'exploitation réel et scénarios de charge acceptés (business case validé).
- [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Procès-verbal final GO signé / autorisé par le porteur du projet (L15).

### §D — Évaluation des 10 motifs de NO-GO immédiat au commit `b28e78d`

Une seule condition déclenchée impose **NO-GO COMMERCIALISATION**. À la date du 25/11/2026, **5 motifs de NO-GO immédiat sont actifs** :

| Motif NO-GO (`14_GO_NO_GO §D`) | État actuel | Détail factuel |
|---|---|---|
| 1. Fuite PII inter-restaurants | Non détectée localement (L01–L09) | À re-valider sur L10–L12 et audit L13 |
| 2. Double réservation possible en scénario réel | Bloquée localement (L03–L04 `EXCLUDE`) | À confirmer en charge L13 + import `M2` |
| 3. Paiement vérifié à tort | Bloqué localement (L08–L09 HMAC+GET) | À confirmer en sandbox Jèko réel |
| 4. Vulnérabilité de transfert de propriété | Bloquée localement (L02 reauth+TOTP+double contrôle) | À re-valider en audit L13 + vérifier ≥ 2 admins réels |
| 5. Perte d'historique en downgrade | Bloquée localement (L09 désactivation sans suppression) | Vérifié L09 ; à re-tester après fusion L10–L12 |
| **6. Absence d'accès vérifié au provider paiement** | **NO-GO ACTIF** | `BLOCKED_EXTERNAL_PROOF_REQUIRED` — aucun compte/sandbox Jèko |
| **7. Facture légalement non conforme** | **NO-GO ACTIF** | `BLOCKED_EXTERNAL_PROOF_REQUIRED` — aucune intégration FNE DGI |
| **8. Absence de restauration exploitable** | **NO-GO ACTIF** | `BLOCKED_EXTERNAL_PROOF_REQUIRED` — aucun test restore sur Neon cible (`DEC-078`) |
| **9. Coût de production non assumable / non prouvé** | **NO-GO ACTIF** | `BLOCKED_EXTERNAL_PROOF_REQUIRED` — aucun devis signé, budget 20 000 FCFA non prouvé |
| **10. Prix publics non approuvés** | **NO-GO ACTIF** | `BLOCKED_EXTERNAL_PROOF_REQUIRED` — `price_approved = false`, `price_amount IS NULL` |

### §E — Point de contrôle gouvernance

Conformément à la gouvernance projet : aucun déploiement cloud, aucune ouverture de compte marchand, aucun achat de domaine/hébergement et aucun traitement de PII de production n'est exécuté sans feu vert explicite et preuves externes signées.

### §F — Gate supplémentaire V4.2 — Portabilité avant lancement (`DEC-081..090`)

- [x] Modèle fonctionnel import/export défini (`17_Portabilite_et_migration.md`).
- [x] Rôles (`data:import`, `data:import:commit`, `data:export`, `data:export:download` protégés en migration `0002`), API, schéma (`0010`), UI (`/app/import`, `/app/export`), et tests `MIG-001..030` livrés et vérifiés localement en L11 (y compris `workerd` PKZIP).
- [x] Lecture CSV/XLSX bornée (`<= 10 Mo` / `<= 20 000` lignes, anti-ZIP bomb, rejet `.xlsm`/macros, neutralisation formules CSV) testée localement en L11.
- [x] Tests transactionnels anti-double-réservation, quota Starter sur imports futurs (`DEC-084`, `DEC-085`), RBAC, PII, consentements marketing non inférés, lien 15 min et purge ≤ 24 h passés localement en L11.
- [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Tests import/export en charge sur cible Cloudflare Workers (128 Mo RAM) + R2 et coûts vérifiés.
- [ ] `BLOCKED_EXTERNAL_PROOF_REQUIRED` — Vérification juridique des traitements et de la portabilité des données des restaurants (ARTCI / contrats).

---

## 4. Registre Complet des Risques (`R01`–`R14` + Risques Portabilité V4.2) au Commit `b28e78d`

### 4.1 Risques projet `R01` à `R14` (`11_Conformite §5`)

| ID | Risque | Prob. / Impact | Mesure de maîtrise | Condition de sortie officielle | État factuel à `b28e78d` |
|---|---|---|---|---|---|
| `R01` | Erreurs d'allocation en concurrence | Moyen / Critique | Contraintes DB `EXCLUDE USING gist`, transactions sérialisées, tests charge | `RES-001` et `RES-002` passent | **Mitigé en local (L03–L04)** : 20 req concurrentes = 1 commit / 19 `23P01`. **Reste** : tests charge L13 sur Neon + import `M2`. |
| `R02` | Fuite multi-tenant / RLS | Moyen / Critique | RBAC API + `FORCE RLS` (`ros_app` `NOBYPASSRLS`) + tests 2 tenants | `SEC-001` passe partout | **Mitigé en local (L01–L09)** : 36 tables `FORCE RLS`, tests 2 tenants verts. **Reste** : L10–L12 + audit L13. |
| `R03` | Paiement considéré réussi à tort | Moyen / Critique | HMAC corps brut + `GET` serveur + idempotence + fail-closed | `PAY-001..004` passent | **Mitigé en local sur simulateur (L08–L09)**. **Reste** : `BLOCKED_EXTERNAL_PROOF_REQUIRED` (sandbox Jèko réel). |
| `R04` | Compatibilité Better Auth sur Workers | Moyen / Fort | Prototype `workerd`, alternative documentée si échec | Connexion + TOTP + sessions testés | **Mitigé en local (`ADR-012`, `ADR-014`)** : validé dans `workerd` local. **Reste** : validation Workers staging + Hyperdrive. |
| `R05` | Quotas gratuits insuffisants | Élevé / Fort | Mesures, prévisions volumétriques, budget | Coût approuvé au volume cible | **`BLOCKED_EXTERNAL_PROOF_REQUIRED`** — Brevo Free 300/j dépassé dès 50 restaurants ; quotas Neon/Workers non contractualisés. |
| `R06` | E-mails non délivrés / duplicats | Moyen / Fort | Outbox transactionnelle + statut `uncertain` + rapprochement | `NOTIF-001..007` passent | **En cours (L10)** — implémentation L10 hors `b28e78d` ; délivrabilité Brevo réel = `BLOCKED_EXTERNAL_PROOF_REQUIRED`. |
| `R07` | FNE et obligations données personnelles non satisfaites | Moyen / Critique | Avis conformité formalisé (DGI + ARTCI) | Obligations résolues et documents validés | **`BLOCKED_EXTERNAL_PROOF_REQUIRED`** — garde-fou technique FNE en place, mais 0 validation externe DGI/ARTCI. |
| `R08` | Impossible double contrôle admin au lancement | Moyen / Fort | ≥ 2 opérateurs SaaS habilités ou suspension exceptions | Procédure opérationnelle validée | **Contrôle technique livré (L02)** ; **organisation humaine `BLOCKED_EXTERNAL_PROOF_REQUIRED`** (≥ 2 admins réels à nommer, sinon suspension `DEC-067`). |
| `R09` | Paiement Jèko non accessible pour la société | Moyen / Critique | Confirmer onboarding avant intégration réelle | Contrat / API sandbox accordé | **`BLOCKED_EXTERNAL_PROOF_REQUIRED`** — adaptateur réel volontairement bloqué (`JekoProductionBlockedError`). |
| `R10` | Budget 20 000 FCFA insuffisant | Élevé / Fort | Aucune dépense avant coût total accepté | Business case validé | **`BLOCKED_EXTERNAL_PROOF_REQUIRED`** — aucun devis signé ni business case approuvé. |
| `R11` | Récupération lien privé par usurpation | Moyen / Critique | Double vérification, staff habilité, token SHA-256 révocable | `SEC-007..009` passent | **Mitigé en local (L04–L05)** : hash SHA-256, 1 lien actif, `410` sur ancien lien, récupération encadrée. **Reste** : audit L13. |
| `R12` | Rétention des données incorrecte | Moyen / Fort | Validation juridique, minimisation, gel purge auto | Politique approuvée formellement | **`BLOCKED_EXTERNAL_PROOF_REQUIRED`** — 24 mois CRM / 12 mois logs = provisoires ; aucune purge auto activée. |
| `R13` | Trop forte complexité pour 3 plans au launch | Élevé / Fort | Backlog priorisé, tests entitlements | Starter / Pro / Premium complets | **En cours** : entitlements L07–L09 livrés ; L10–L12 à fusionner + L13 à exécuter (`DEC-010`). |
| `R14` | Support client non dimensionné | Moyen / Moyen | Journaux d'opérations, runbook, guide support | Plan de support approuvé | **Runbook ops préparé (L14)** ; **organisation humaine & SLA support `BLOCKED_EXTERNAL_PROOF_REQUIRED`**. |

### 4.2 Risques spécifiques Portabilité V4.2 (`11_Conformite §7`, `06_Matrice §8`, `DEC-081..090`)

| ID | Risque Portabilité V4.2 | Mitigation conçue | État factuel à `b28e78d` |
|---|---|---|---|
| `RP01` | Injection de formules CSV/Excel (`=`, `+`, `-`, `@`, `\t`) | Neutralisation systématique des préfixes dangereux à l'export (`DEC-089`) | `PENDING_M0_M5` (non implémenté — tests `MIG` requis) |
| `RP02` | Bombe de compression XLSX / ZIP bomb / `.xlsm` | Rejet macros/exécutables, validation MIME contenu, plafonds 10 Mo / 20 000 lignes, parseur borné | `PENDING_M0_M5` |
| `RP03` | Doublons silencieux ou fusions erronées de clients | Clé externe unique `(restaurant, source, type, external_id)` + empreinte indicative sans fusion auto sur le nom | `PENDING_M0_M5` |
| `RP04` | Saturation mémoire Cloudflare Workers (`128 Mo`) | Streaming / découpage par lots / traitement asynchrone Worker/Queue | `PENDING_M0_M5` + `BLOCKED_EXTERNAL_PROOF_REQUIRED` (mesure Workers réel) |
| `RP05` | Oversharing CRM / fuite massive via export | Permissions `data:export` & `data:export:download` réservées au propriétaire (déjà protégées en migration `0002`), reauth récente, lien 15 min | Permissions DB livrées ; workflow `PENDING_M0_M5` |
| `RP06` | Découverte de données inter-restaurant | `FORCE RLS`, portée stricte `restaurant_id`, exclusion totale des secrets/TOTP/tokens | `PENDING_M0_M5` + audit L13 |
| `RP07` | Stockage résiduel de fichiers personnels > 24 h | Purge automatique ≤ 24 h + politique lifecycle sur stockage objet privé (`ADR-013`) | `LocalObjectStorage` local uniquement ; R2 lifecycle `BLOCKED_EXTERNAL_PROOF_REQUIRED` |
| `RP08` | Coûts d'egress / stockage / CPU de portabilité | Cible R2 (0 egress), mesure volumétrique avant commercialisation | `BLOCKED_EXTERNAL_PROOF_REQUIRED` |
| `RP09` | Charge d'assistance à la migration | Assistant guidé 6 étapes, pas de connecteur direct EatNow/Zenchef/OpenTable promis en V1 | `PENDING_M0_M5` + `BLOCKED_EXTERNAL_PROOF_REQUIRED` (plan support) |
| `RP10` | Consentements marketing non prouvés / données sensibles (allergies) | Zéro notification lors d'import (`DEC-087`), consentement non inféré, données santé exclues par défaut | `PENDING_M0_M5` + `BLOCKED_EXTERNAL_PROOF_REQUIRED` (validation juridique ARTCI) |

---

## 5. Note de re-validation obligatoire après fusion `L10`–`L12` (et avant `L13` / `L15`)

Le présent dossier et l'audit automatisé `scripts/verify-l14-readiness-audit.mjs` sont exécutés sur la base `b28e78d` (`L00`–`L09`). Après fusion des branches parallèles **`L10`** (outbox, e-mails, rappels), **`L11`** (CRM, statistiques, rapports Premium) et **`L12`** (journal Premium, Super Administration), une **re-validation complète** est obligatoire :

1. Relancer `node scripts/verify-l14-readiness-audit.mjs` sur la base migrée post-fusion pour vérifier :
   - Zéro appel live Brevo / WhatsApp / Jèko introduit par L10–L12 ;
   - Intégrité `FORCE RLS` sur toutes les nouvelles tables (outbox, rappels, rapports sauvegardés/partagés, journal d'audit Premium) ;
   - Maintien strict de `plan_versions` (`price_approved = false`, `price_amount IS NULL`) et `billing_documents` ;
   - Absence de fuite de PII/secrets/liens privés dans les nouveaux événements outbox, exports CSV et logs Super Admin (`pnpm check:secrets` + tests redaction).
2. Mettre à jour la matrice des variables d'environnement (`docs/ops/L14_ENVIRONMENT_CONFIG_MATRIX.md`) avec les variables ajoutées par `apps/worker` (L10) et le stockage objet (M0–M3).
3. Exécuter **L13** (tests de charge, restauration RPO/RTO mesurée, audit sécurité indépendant) puis clôturer **l'ensemble des gates `EXT-01` à `EXT-07`** avec preuves documentaires signées avant d'envisager **L15** (lancement commercial simultané des 3 offres).
