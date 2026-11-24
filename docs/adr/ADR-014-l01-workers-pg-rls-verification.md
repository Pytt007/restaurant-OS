# ADR-014 — Intégration Better Auth + PostgreSQL Transactions/RLS dans Cloudflare Workers (`workerd`)

- **Statut** : Vérifié expérimentalement en local (`L01`)
- **Date** : 24 novembre 2026
- **Références** : `DEC-061`, `DEC-064`, `DEC-066`, `02_Architecture_et_ADR.md` §7, `ADR-012`

## Constat vérifié
L'exécution de `scripts/verify-l01-workers-local.mjs` dans le runtime Cloudflare Workers local (`wrangler dev --local` / `workerd`, flag `nodejs_compat`, bundle produit par `vinext@1.4.6` + `@cloudflare/vite-plugin@1.70.1`) connecté au conteneur PostgreSQL 16 Docker (`ros_app`, `NOSUPERUSER NOBYPASSRLS`) a prouvé :

1. **Pool PostgreSQL borné à la requête HTTP (`withAppPool`)** : créer un `pg.Pool({ max: 2 })` dédié par requête et le fermer dans `finally` fonctionne nativement dans `workerd` (`nodejs_compat`) sans erreur de partage de socket TCP inter-requêtes, tout en conservant les transactions interactives (`BEGIN / SET LOCAL / COMMIT / ROLLBACK`) indispensables à `FORCE ROW LEVEL SECURITY` et aux verrous/contraintes d'exclusion.
2. **Better Auth 1.7 + Drizzle PG + `twoFactor` dans `workerd`** : sign-up, sessions cookie, activation 2FA, vérification TOTP RFC 6238, déconnexion, reconnexion avec challenge 2FA et validation par code de secours à usage unique exécutés de bout en bout via HTTP dans `workerd`.
3. **Isolation multi-tenant `SEC-001` dans `workerd`** : lecture croisée `GET /api/v1/restaurants/{ridB}` rejetée en `404` sans fuite de métadonnées ; tentative de bascule `POST /api/v1/me/active-restaurant` rejetée en `403`.

## Orientation pour staging/production (Neon + Workers)
En staging/production, la connexion `DATABASE_URL_APP` dans Workers devra pointer vers **Cloudflare Hyperdrive** (recommandé pour le pooling TCP à faible latence avec `pg` + transactions interactives + `SET LOCAL`) ou un driver WebSocket transactionnel compatible Neon, jamais vers le mode Neon HTTP stateless.
