# Restaurant OS Web — Décisions complémentaires UX-01 à UX-04 & Registre des anomalies résiduelles

> **Statut :** Gel officiel Web pour audits indépendants (Codex & Claude) — Tag `web-audit-freeze-v1`  
> **Base métier :** Complément strictement non destructif du référentiel figé `DEC-001` à `DEC-090` (`Restaurant_OS_PreDeveloppement_V4_2`). Aucune règle métier, permission RBAC ou politique RLS n'a été contournée.

---

## 1. Décisions complémentaires UX-01 à UX-04

### UX-01 — Dashboard plein écran (suppression de la marge noire résiduelle)
- **Objectif :** Exploiter 100 % de la largeur disponible à droite de la barre latérale sur toutes les pages du dashboard (`/app/*`) et de la Super Administration (`/app/admin/finance`), conformément à la référence graphique validée (panneau blanc arrondi sur fond coque Obsidian `#0F0F10`).
- **Implémentation :** Suppression des contraintes `max-w-*` résiduelles sur le conteneur principal dans `packages/ui/src/app-shell.tsx` et harmonisation des 18 pages `/app/*`.
- **Critère vérifié (Playwright 1440×900) :** Écart droit du panneau blanc = `0 px` (`mainWidthPx = 1196 px` après la sidebar), sans débordement horizontal sur desktop ni smartphone (`390×844`).

### UX-02 — Éditeur interactif du plan de salle 2D (Pro & Premium)
- **Objectif :** Permettre aux établissements **Pro** et **Premium** (`canUseFloorPlan2D`, `DEC-009`, permission `table:write`) d'aménager graphiquement chaque zone (tables de 6 formes : `rectangle`, `square`, `round`, `oval`, `banquet`, `bar_counter` ; déplacement, rotation, redimensionnement, duplication, verrouillage ; 12 types d'éléments d'architecture et décoratifs dans `zone_floor_elements`).
- **Migrations SQL dédiées :**
  - `0013_ux02_floor_editor_shapes_and_elements.sql` — Ajoute les attributs géométriques de `dining_tables` et crée `zone_floor_elements` sous `FORCE ROW LEVEL SECURITY`.
  - `0014_ux02_zone_layout_versioning_and_plan_size.sql` — Ajoute `zones.layout_version`, `plan_width`, `plan_height` et aligne le plafond de capacité table à `100` places (conforme aux décisions métier).
- **Contrat API atomique :** `PUT /api/v1/restaurants/{restaurantId}/zones/{zoneId}/floor-layout` avec verrouillage `SELECT ... FOR UPDATE`, contrôle optimiste `expectedLayoutVersion` (`HTTP 409 CONFLICT` en cas d'édition concurrente), préservation des UUID des tables et désactivation sans suppression physique si la table possède des réservations liées.
- **Finitions graphiques :** Barre d'outils sur une ligne, icônes vectorielles dédiées (`floorplan-svg-geometry.tsx`), infobulles explicites, cadrage automatique, panneaux latéraux *Bibliothèque* et *Propriétés* rétractables, lisibilité renforcée des noms et capacités.

### UX-03 — Navigation sans flash (AppShell persistant)
- **Objectif :** Éliminer tout flash noir ou blanc lors des transitions entre écrans du dashboard.
- **Implémentation :** Montage persistant de l'`AppShell` (`<aside>` et `<header>`) dans le layout partagé `apps/web/src/app/app/layout.tsx` + hydratation mutualisée de session (`useMeSession.ts`).
- **Critère vérifié (Playwright) :** Les références DOM de `<aside>` et `<header>` restent strictement identiques d'une route à l'autre (`asidePersisted: true`, `headerPersisted: true`).

### UX-04 — Restauration et optimisation des animations premium
- **Objectif :** Restituer une expérience fluide inspirée de Linear / Stripe / ClickUp (`150` à `320 ms`, courbe `cubic-bezier(0.22, 1, 0.36, 1)`) sans aucune nouvelle dépendance npm et sans jamais réintroduire de flash.
- **Implémentation (`packages/ui/src/tokens.css`, `primitives.tsx`, `animated-counter.tsx`, `app-shell.tsx`) :**
  1. Apparition douce des en-têtes (`.ros-anim-header`, `210 ms`).
  2. Cascade des cartes KPI (`.ros-anim-card`, `240 ms`, décalage `35 ms` sur `nth-child(2..6)`).
  3. Compteurs statistiques (`AnimatedCounter` + centre Donut SVG, `280 ms` au montage, **aucun rejeu sur actualisation**).
  4. Tracé progressif des graphiques SVG (`.ros-anim-line-draw` `320 ms`, `.ros-anim-area-fade`, `.ros-anim-donut-ring`, `.ros-anim-bar-grow`, `.ros-anim-progress`).
  5. Tableaux opérationnels (`.ros-anim-table` + lignes étagées `18 ms` + survol `#fffcf5`).
  6. Fenêtres modales centrées (`.ros-anim-backdrop` `170 ms` + `.ros-anim-modal` `210 ms`).
  7. Glissement des panneaux latéraux (`.ros-anim-slide-left` / `.ros-anim-slide-right`, repli vertical sur `< 1024 px`).
  8. Micro-interactions boutons/cartes/menu sous `@media (hover: hover)`.
  9. Transition légère du contenu central (`.ros-anim-route`, `190 ms`, `opacity: 0.84 -> 1`, sans `forwards` afin de relâcher `transform: none` dès la fin de l'entrée).
- **Contraintes vérifiées :** Aucun masquage à `opacity: 0`, carte centrale du canevas 2D statique (`data-ros-static-card="true"`, 60 fps préservé), respect strict de `@media (prefers-reduced-motion: reduce)` (`0s`), zéro débordement horizontal sur smartphone `390×844`.

---

## 2. Registre officiel des anomalies résiduelles connues (pour audits indépendants)

Les deux points ci-dessous sont volontairement conservés en l'état durant le gel fonctionnel afin d'être inspectés en toute transparence par les auditeurs indépendants Codex et Claude :

| ID | Priorité | Description factuelle | Impact & action prévue |
| :--- | :---: | :--- | :--- |
| **RES-01** | **À corriger avant validation définitive du Web** | **Portabilité L11 des dispositions graphiques 2D et éléments décoratifs (UX-02)** : `apps/web/src/lib/portability-engine.ts` exporte/importe intégralement les entités métier (`zones`, `dining_tables`, capacités, horaires, clients, réservations, facturation) conformément à `MIG-001..030`, mais n'inclut pas encore dans les CSV/ZIP d'export ni dans le mapping d'import `zones_tables` les attributs géométriques 2D (`plan_width`, `plan_height`, `shape`, `pos_x`, `pos_y`, `width`, `height`, `rotation`, `is_locked`) ni les éléments architecturaux/décoratifs (`zone_floor_elements`). | Aucune régression sur les données existantes ni sur la portabilité L11 métier. **Correction planifiée impérativement avant la validation définitive de Restaurant OS Web**, à l'issue des audits indépendants. |
| **RES-02** | Mineure (Ergonomie tactile) | **Zoom tactile par pincement à deux doigts (UX-02)** : `apps/web/src/components/l06/FloorPlan2DBoard.tsx` gère les interactions tactiles mono-doigt (sélection, glisser-déposer, rotation, redimensionnement via `PointerEvent`), la molette souris (`onWheel`) et les commandes de barre d'outils (`Zoom -`, `100 %`, `Zoom +`, `Adapter à l'écran`), mais n'implémente pas encore le geste multi-touch *pinch-to-zoom* natif à deux doigts. | Contournement complet via les commandes de zoom et de cadrage automatique ; éligible à un lot d'amélioration UX post-audit si retenu. |

> **Note :** L'écart documentaire `RES-03` (synchronisation OpenAPI `/floor-layout`, compteurs de migrations/tables/routes/tests et documentation UX-01..04) a été intégralement résolu avant le gel `web-audit-freeze-v1`.
