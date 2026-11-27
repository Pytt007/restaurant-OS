# Architecture UI & Flexibilité Graphique — Socle Obsidian & Ambre (Refonte V1)

> **Statut** : Refonte visuelle Obsidian & Ambre intégrée à partir des références `Restaurant-OS-pour-Antigravity/` (site vitrine + dashboard) en s'appuyant sur le découplage Phase P1.  
> **Invariants préservés** : 90 décisions `DEC-001` à `DEC-090` intactes, permissions RBAC et filtrage des 18 routes `/app/*` intacts, séparation stricte marque / statuts métier, polices `Plus Jakarta Sans` hébergées localement dans `apps/web/public/fonts/` (zéro CDN externe, compatible CSP `'self'`).

---

## 1. Principes de séparation (Re-thémabilité totale sans toucher au backend)

```
packages/domain        ──► Règles métier pures (quotas, créneaux, états, RBAC, widget CORS/CSP)
packages/contracts     ──► Schémas Zod & contrats DTO JSON `/api/v1/*`
packages/db            ──► PostgreSQL 16 + FORCE RLS + contraintes GiST
packages/ui            ──► Tokens CSS/TS + Primitives de présentation (aucune logique métier ni Next.js)
apps/web/src/lib       ──► Client API, hooks headless de données (dès Lot 6), adaptateurs serveur
apps/web/src/app/**    ──► Assemblage de pages légères consommant hooks + `@ros/ui`
```

### Règles impératives dès le Lot 6 (Dashboard, Calendrier, Plan de salle 2D, Liste réservations)

1. **Zéro valeur visuelle codée en dur dans les pages** :
   - Aucun code hexadécimal (`#...`), aucun `rounded-[17px]` / `rounded-[11px]` / `text-white` brut : consommer exclusivement les tokens CSS `var(--ros-*)` et les composants `@ros/ui`.
   - Exceptions strictement encadrées et documentées : positionnement dynamique en coordonnées (`style={{ left, top, width, height, transform }}` sur le plan 2D).
2. **Primitives obligatoires via `@ros/ui`** :
   - `Card`, `StatCard`, `PageHeader`, `DataTable`, `AppShell`, `ActionButton`, `ActionLink` / `getActionButtonClassName`, `FieldInput`, `FieldSelect`, `StatusBadge`, `NeutralBadge`, `AlertBanner`.
   - Toute nouvelle primitive transversale nécessaire au Lot 6 (ex. `FilterBar`, `ModalDrawer`, `EmptyState`, `CalendarGridShell`) est ajoutée dans `@ros/ui`, jamais dupliquée page par page.
3. **Séparation Présentation / Données / Logique métier (Convention Lot 6)** :
   - **Couche client API** (`apps/web/src/lib/api-client.ts` à introduire au Lot 6) : wrapper unique sur `fetch` gérant `cache: "no-store"`, redirection `401 -> /connexion`, parsing uniforme `{ data, error }` et en-tête `Idempotency-Key`.
   - **Hooks headless par domaine** (`apps/web/src/hooks/useDashboard.ts`, `useCalendarReservations.ts`, `useFloorPlan2D.ts`, `useReservationsList.ts`) : portent les appels réseau, l'état de chargement, l'optimistic locking `expectedVersion` et la gestion d'erreurs.
   - **Composants de présentation purs** : reçoivent uniquement des props typées + callbacks (`onConfirm`, `onSeat`, `onReassign`, `onMoveTable`), sans aucun appel `fetch()` direct.
   - **Règles métier** : demeurent **100 % côté serveur** (`@ros/domain`, API `/api/v1/*`, PostgreSQL RLS/GiST). Le frontend n'autorise jamais une action sans contrôle serveur.

---

## 2. Inventaire des 47 appels `fetch()` directs existants (Lots 1 à 5) & plan de migration progressive

Conformément à la consigne P1, **aucune refactorisation massive des appels `fetch()` existants n'a été effectuée pendant P1** afin d'éviter toute régression fonctionnelle. Voici l'inventaire exhaustif des 47 appels directs dans `apps/web/src/app/**/page.tsx` et leur feuille de route de migration progressive :

| Fichier | Nb `fetch()` | Périmètre | Stratégie de migration progressive (hors P1) |
| --- | ---: | --- | --- |
| `apps/web/src/app/app/salle/page.tsx` | 9 | L03 — Zones, tables, 2D, combinaisons, blocs | **Lot 6** : extraire vers `useFloorPlan()` lors de l'activation du plan 2D opérationnel interactif |
| `apps/web/src/app/app/equipe/page.tsx` | 7 | L02 — Membres, invitations, suspension/réactivation | **Phase P2** : extraire vers `useTeamManagement()` via `api-client.ts` |
| `apps/web/src/app/app/page.tsx` | 5 | L01 — `/api/v1/me`, switch restaurant, 2FA TOTP | **Phase P2** : extraire vers `useMeContext()` + `useTwoFactorSetup()` |
| `apps/web/src/app/app/transfert-propriete/page.tsx` | 5 | L02 — Transfert 48h, acceptation, révocation | **Phase P2** : extraire vers `useOwnershipTransfer()` |
| `apps/web/src/app/app/horaires/page.tsx` | 4 | L03 — Services, exceptions, simulation dispo | **Phase P2** : extraire vers `useSchedules()` |
| `apps/web/src/app/app/reservations/page.tsx` | 4 | L04 — Console technique réservations | **Lot 6** : remplacé/enrichi par `useReservationsList()` et vue opérationnelle complète |
| `apps/web/src/app/app/roles/page.tsx` | 4 | L02 — Rôles & permissions Premium | **Phase P2** : extraire vers `useRolesMatrix()` |
| `apps/web/src/app/app/onboarding/page.tsx` | 3 | L01 — Création organisation + restaurant | **Lot 7** : extraire vers `useOnboarding()` lors de l'activation d'essai 14j |
| `apps/web/src/app/reservations/[reference]/page.tsx` | 3 | L05 — Lien privé (GET, cancel, recovery) | **Phase P2** : extraire vers `usePrivateReservation()` (en conservant la purge `#token` en `useRef`) |
| `apps/web/src/app/connexion/page.tsx` | 2 | L01 — Auth email/mot de passe + 2FA | **Phase P2** : extraire vers `useAuthLogin()` |
| `apps/web/src/app/inscription/page.tsx` | 1 | L01 — Inscription | **Phase P2** : extraire vers `useAuthSignup()` |
| **Total `page.tsx`** | **47** | **Lots 1 à 5** | Migration incrémentale sans big-bang, couverte à chaque étape par Playwright + `workerd` |

*(Note : `PublicBookingFlow.tsx` et `AppShellL02.tsx` vivent déjà dans `apps/web/src/components/` ; leurs appels `fetch` pourront également consommer `api-client.ts` en Phase P2.)*

---

## 3. Exceptions visuelles justifiées, 18 tokens Obsidian & Ambre et socle motion

- **`apps/web/src/app/app/salle/page.tsx` (`style={{ left: ..., top: ... }}`)** : positionnement dynamique en pourcentage des tables sur le plan 2D (donnée métier variable par table, non exprimable en classe statique).
- **Couleurs d'état métier vs accents de marque** : strictement séparées (`--ros-success` `#14794B`, `--ros-pending` `#965000`, `--ros-danger` `#A9354C` jamais confondus avec la marque `--ros-brand-primary` `#B45309` / `--ros-brand-accent` `#F59E0B` / `--ros-brand-gold` `#FBBF24`).
- **Tests Playwright & `check:tokens`** : vérifient les valeurs calculées réelles (`rgb(247, 247, 248)` fond `#F7F7F8`, `rgb(17, 17, 17)` texte `#111111`, `rgb(24, 24, 24)` / `rgb(245, 158, 11)` actions primaires, `15px` rayon de carte) ainsi que les **18 tokens canoniques** verrouillés entre `packages/ui/src/tokens.css`, `packages/ui/src/tokens.ts` et `scripts/check-ui-v04-tokens.mjs` :
  - Marque & actions (6) : `--ros-brand-primary` (`#B45309`), `--ros-brand-primary-hover` (`#92400E`), `--ros-brand-accent` (`#F59E0B`), `--ros-brand-gold` (`#FBBF24`), `--ros-action-primary-bg` (`#181818`), `--ros-action-primary-text` (`#FBBF24`).
  - Shell & surfaces (7) : `--ros-shell-bg` (`#0F0F10`), `--ros-shell-frame` (`#161617`), `--ros-bg` (`#F7F7F8`), `--ros-surface` (`#FFFFFF`), `--ros-ink` (`#111111`), `--ros-text-muted` (`#5E5E66`), `--ros-border` (`#E8E8EB`).
  - Statuts métier & rayons (5) : `--ros-success` (`#14794B`), `--ros-pending` (`#965000`), `--ros-danger` (`#A9354C`), `--ros-radius-card` (`15px`), `--ros-radius-control` (`11px`).
- **Socle motion & accessibilité** : tokens dédiés (`--ros-ease-out`, `--ros-ease-standard`, `--ros-dur-fast` `150ms`, `--ros-dur-popover` `170ms`, `--ros-dur-drawer` `220ms`, `--ros-dur-chart` `280ms`), animations limitées à `transform` et `opacity`, et neutralisation intégrale sous `prefers-reduced-motion: reduce` (`0s`, `scroll-behavior: auto`, `motion-safe:` pour zéro translation/échelle résiduelle).

---

## 4. Écarts visuels P1 analysés et acceptés (`p1-before/` vs `p1-after/`)

Contrôle comparatif complet sur les **43 paires de captures Playwright** (Lots 2 à 5, résolutions `360`, `390`, `768` et `1440 px`, avec inspection visuelle côte à côte + comparaison pixel/région PNG) :

- **36 / 43 captures** : écart de dimensions `0 × 0 px` (ex. `l03-salle-1440px.png` : `0 %` d'écart sur la bande haute et `0,057 %` global dû uniquement au suffixe aléatoire de run ; `l05-commercial-1440px.png` : `0 px` d'écart et `0,298 %` global).
- **6 / 43 captures publiques & widget (`+4 px` à `+8 px` de hauteur)** (`l05-public-booking-{360,390,768,1440}px.png` : `+4`, `+4`, `+8`, `+7 px` ; `l05-widget-pro-{360,390}px.png` : `+4`, `+4 px` ; `768 px` et `1440 px` du widget étant à `0 px`) :
  - **Cause vérifiée visuellement** : remplacement des `<select>` bruts (`min-h-[40px]`) par la primitive harmonisée `FieldSelect` (`min-h-[42px]`, identique à `FieldInput`) et `Card` standardisée dans `PublicBookingFlow`.
  - **Impact** : aucune dégradation visuelle ni fonctionnelle, zéro débordement horizontal, alignement vertical amélioré sur la ligne Date / Personnes / Service. **Accepté.**
- **1 / 43 capture L04 (`+20 px` de hauteur)** (`l04-reservations-after-actions-390px.png`) :
  - **Cause vérifiée visuellement** : retour à la ligne sur 2 lignes de la bannière de confirmation sur 390 px en raison de la largeur typographique proportionnelle de la référence aléatoire générée (`ROS-KZUQ636C` en après vs `ROS-J9KP8ZAQ` en avant, soit exactement `+20 px` = 1 `line-height`).
  - **Impact** : zéro écart sur les composants, boutons, espacements ou navigation. **Accepté.**
