# ADR-013 — Port de Stockage Objet Privé Temporaire (Portabilité V4.2)

- **Statut** : Proposé et implémenté en abstraction Lot 0 (fournisseur cloud à valider avant staging)
- **Date** : 24 novembre 2026
- **Références** : `DEC-081` à `DEC-090`, `02_Architecture_et_ADR.md` §8 (`ADR-IMPORT-01`, `ADR-EXPORT-01`), `17_Portabilite_et_migration.md`

## Contexte
Les ADRs initiaux (`A01`–`A11`) de V4.1 ne nommaient pas de fournisseur de stockage objet. L'introduction de la portabilité V4.2 impose un stockage temporaire privé et chiffré pour :
1. Les fichiers d'import CSV/XLSX (plafond unitaire 10 Mo / 20 000 lignes) durant l'assistant 6 étapes.
2. Les archives ZIP d'export (CSV UTF-8 + `manifest.json`), téléchargeables par lien éphémère de 15 minutes et purgées au plus tard sous 24 heures.

## Décision (Lot 0)
1. Introduire une interface `ObjectStoragePort` dans `@ros/providers` (`putPrivateObject`, `getPrivateObject`, `deletePrivateObject`).
2. Fournir `LocalObjectStorage` (stockage isolé dans `.local-storage/` avec protection anti-traversée de répertoire) pour `local` et `test` afin de ne créer aucun compte cloud ni aucune dépense en Lot 0.
3. Cible pressentie pour `staging`/`production` : **Cloudflare R2** (cohérent avec Cloudflare Workers, zéro frais d'egress, politiques d'expiration objet natives), sous réserve de vérification contractuelle, de localisation/transfert de données (ARTCI) et de validation budgétaire avant staging.
