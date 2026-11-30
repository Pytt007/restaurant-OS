import {
  apiError,
  apiSuccess,
  apiValidationError,
  getRequestId,
  logServerError,
  parseJsonBody,
} from "@/lib/api-response";
import { getAuthenticatedContext } from "@/lib/auth";
import { withAppPool } from "@/lib/db-request";
import { actorHasPermission, resolveTenantActor } from "@/lib/rbac";
import { syncAndLoadRestaurantSubscriptionInTx } from "@/lib/subscription-engine";
import { saveZoneFloorLayoutBodySchema } from "@ros/contracts";
import { withTenantTransaction } from "@ros/db";
import { canUseFloorPlan2D, normalizeEntityName } from "@ros/domain";
import { z } from "zod";

const uuidSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i);

function buildArchivedLabelNormalized(tableId: string): string {
  return `__arch_${tableId.replace(/-/g, "").slice(0, 24)}`;
}

/**
 * PUT /api/v1/restaurants/[restaurantId]/zones/[zoneId]/floor-layout
 * Enregistrement atomique de la disposition graphique 2D d'une zone (UX-02) :
 * - Strictement réservé aux formules Pro et Premium (`canUseFloorPlan2D(planCode)`)
 *   et aux collaborateurs disposant de la permission `table:write`.
 * - Contrôle optimiste de version (`expectedLayoutVersion` vs `zones.layout_version`)
 *   empêchant tout écrasement silencieux en cas de modification concurrente.
 * - Préserve 100 % des identifiants UUID des tables existantes (`dining_tables.id`),
 *   leurs réservations liées (`reservation_table_allocations`) et leurs historiques.
 * - Distingue les dimensions graphiques (`shape`, `posX`, `posY`, `width`, `height`, `rotation`)
 *   de la capacité réelle (`minCapacity`, `maxCapacity`).
 * - Synchronise atomiquement les éléments d'architecture et de mobilier (`zone_floor_elements`).
 */
export async function PUT(
  request: Request,
  context: { params: Promise<{ restaurantId: string; zoneId: string }> },
) {
  const requestId = getRequestId(request);
  try {
    const { restaurantId, zoneId } = await context.params;
    if (!uuidSchema.safeParse(restaurantId).success || !uuidSchema.safeParse(zoneId).success) {
      return apiError(
        400,
        "INVALID_INPUT",
        "Identifiants de restaurant ou de zone invalides.",
        requestId,
      );
    }

    return await withAppPool(async (pool) => {
      const authCtx = await getAuthenticatedContext(pool, request);
      if (!authCtx) {
        return apiError(
          401,
          "AUTH_REQUIRED",
          "Votre session a expiré. Veuillez vous reconnecter pour enregistrer le plan de salle.",
          requestId,
        );
      }

      const parsedJson = await parseJsonBody(request, requestId);
      if (!parsedJson.ok) return parsedJson.response;

      const parsed = saveZoneFloorLayoutBodySchema.safeParse(parsedJson.body);
      if (!parsed.success) {
        return apiValidationError(parsed.error, requestId);
      }

      // Vérifie l'absence de doublon de libellé dans le payload soumis pour cette zone
      const seenLabels = new Map<string, string>();
      for (const tbl of parsed.data.tables) {
        const norm = normalizeEntityName(tbl.label);
        const firstLabel = seenLabels.get(norm);
        if (firstLabel) {
          return apiError(
            409,
            "CONFLICT",
            `Deux tables de cette zone portent le même nom (« ${tbl.label.trim()} »). Chaque table doit avoir un nom unique.`,
            requestId,
          );
        }
        seenLabels.set(norm, tbl.label.trim());
      }

      try {
        const outcome = await withTenantTransaction(
          pool,
          restaurantId,
          async (client) => {
            const actor = await resolveTenantActor(client, restaurantId, authCtx.user.id);
            if (!actor) return { kind: "not_found" as const };
            if (!actorHasPermission(actor, "table:write")) {
              return {
                kind: "forbidden" as const,
                message:
                  "Vous ne disposez pas de la permission requise (table:write) pour modifier et enregistrer le plan de salle.",
              };
            }

            const syncedSub = await syncAndLoadRestaurantSubscriptionInTx(client, restaurantId);
            if (!syncedSub) return { kind: "not_found" as const };
            const planCode = syncedSub.effectivePlanCode;
            if (!canUseFloorPlan2D(planCode)) {
              return {
                kind: "forbidden" as const,
                message:
                  "L'éditeur graphique de plan de salle 2D est réservé aux formules Pro et Premium (01_PRD §3, DEC-009).",
              };
            }

            const zoneRes = await client.query<{
              id: string;
              name: string;
              layout_version: number;
              plan_width: number;
              plan_height: number;
            }>(
              `SELECT id, name, layout_version, plan_width, plan_height
               FROM zones
               WHERE id = $1 AND restaurant_id = $2
               FOR UPDATE`,
              [zoneId, restaurantId],
            );
            const zone = zoneRes.rows[0];
            if (!zone) {
              return { kind: "not_found" as const };
            }

            const currentVersion = Number(zone.layout_version ?? 1);
            if (
              parsed.data.expectedLayoutVersion !== undefined &&
              parsed.data.expectedLayoutVersion !== currentVersion
            ) {
              return {
                kind: "conflict" as const,
                message: `La disposition de la zone « ${zone.name} » a été modifiée entre-temps par une autre session (version actuelle : v${currentVersion}, version soumise : v${parsed.data.expectedLayoutVersion}). Actualisez la salle avant d'enregistrer.`,
              };
            }

            // 1. Traitement sécurisé des tables retirées dans l'éditeur
            const deactivatedTableIds: string[] = [];
            const deletedTableIds: string[] = [];

            for (const delId of parsed.data.deletedTableIds) {
              const existingDel = await client.query<{ id: string; label: string }>(
                `SELECT id, label FROM dining_tables WHERE id = $1 AND restaurant_id = $2 AND zone_id = $3`,
                [delId, restaurantId, zoneId],
              );
              const delRow = existingDel.rows[0];
              if (!delRow) continue;

              const activeAlloc = await client.query<{ cnt: number }>(
                `SELECT count(*)::int AS cnt
                 FROM reservation_table_allocations a
                 INNER JOIN reservations r ON r.id = a.reservation_id AND r.restaurant_id = a.restaurant_id
                 WHERE a.restaurant_id = $1
                   AND a.table_id = $2
                   AND a.active = true
                   AND r.state IN ('pending', 'confirmed', 'checked_in', 'seated')`,
                [restaurantId, delId],
              );
              if ((activeAlloc.rows[0]?.cnt ?? 0) > 0) {
                return {
                  kind: "conflict" as const,
                  message: `Impossible de supprimer la table « ${delRow.label} » : une réservation active ou à venir y est affectée. Réaffectez d'abord la réservation.`,
                };
              }

              const historyRes = await client.query<{ cnt: number }>(
                `SELECT (
                   (SELECT count(*)::int FROM reservation_table_allocations WHERE restaurant_id = $1 AND table_id = $2) +
                   (SELECT count(*)::int FROM table_combination_members WHERE restaurant_id = $1 AND table_id = $2) +
                   (SELECT count(*)::int FROM occupancy_blocks WHERE restaurant_id = $1 AND table_id = $2)
                 )::int AS cnt`,
                [restaurantId, delId],
              );

              if ((historyRes.rows[0]?.cnt ?? 0) > 0) {
                await client.query(
                  `UPDATE dining_tables
                   SET is_active = false,
                       label_normalized = $3,
                       updated_at = now()
                   WHERE id = $1 AND restaurant_id = $2`,
                  [delId, restaurantId, buildArchivedLabelNormalized(delId)],
                );
                deactivatedTableIds.push(delId);
              } else {
                await client.query(
                  `DELETE FROM dining_tables WHERE id = $1 AND restaurant_id = $2 AND zone_id = $3`,
                  [delId, restaurantId, zoneId],
                );
                deletedTableIds.push(delId);
              }
            }

            // 2. Vérifie les collisions éventuelles de libellés avec les tables des AUTRES zones du restaurant
            //    et libère automatiquement le label_normalized des anciennes tables inactives archivées
            const existingAllTablesRes = await client.query<{
              id: string;
              zone_id: string;
              zone_name: string;
              label: string;
              label_normalized: string;
              is_active: boolean;
            }>(
              `SELECT t.id, t.zone_id, z.name AS zone_name, t.label, t.label_normalized, t.is_active
               FROM dining_tables t
               INNER JOIN zones z ON z.id = t.zone_id AND z.restaurant_id = t.restaurant_id
               WHERE t.restaurant_id = $1`,
              [restaurantId],
            );

            const existingIdsInZone = new Set(
              existingAllTablesRes.rows.filter((r) => r.zone_id === zoneId).map((r) => r.id),
            );
            const submittedZoneIds = new Set(
              parsed.data.tables
                .map((t) => t.id)
                .filter((id): id is string => id !== undefined && existingIdsInZone.has(id)),
            );

            for (const tbl of parsed.data.tables) {
              const norm = normalizeEntityName(tbl.label);
              const collidingRow = existingAllTablesRes.rows.find(
                (r) => r.label_normalized === norm && !submittedZoneIds.has(r.id),
              );
              if (!collidingRow) continue;

              if (!collidingRow.is_active) {
                // Une ancienne table désactivée détenait encore ce label_normalized : on archive sa clé normalisée
                await client.query(
                  `UPDATE dining_tables
                   SET label_normalized = $3, updated_at = now()
                   WHERE id = $1 AND restaurant_id = $2`,
                  [collidingRow.id, restaurantId, buildArchivedLabelNormalized(collidingRow.id)],
                );
              } else if (collidingRow.zone_id !== zoneId) {
                return {
                  kind: "conflict" as const,
                  message: `Le nom de table « ${tbl.label.trim()} » est déjà utilisé dans la zone « ${collidingRow.zone_name} ». Choisissez un nom distinct pour la zone « ${zone.name} ».`,
                };
              } else {
                // Table active dans la même zone qui n'était pas dans submittedZoneIds (ex. recréée sous le même nom sans ID)
                // Si elle n'a pas été supprimée, on évite la collision en vérifiant si l'utilisateur a remplacé la table
                return {
                  kind: "conflict" as const,
                  message: `Une table nommée « ${tbl.label.trim()} » existe déjà dans la zone « ${zone.name} ».`,
                };
              }
            }

            // 3. Neutralisation temporaire des label_normalized des tables existantes mises à jour
            //    pour permettre l'échange de libellés (ex. VIP-1 <-> VIP-2) sans collision transitoire
            const tablesToUpdate = parsed.data.tables.filter(
              (t) => t.id !== undefined && existingIdsInZone.has(t.id),
            );
            if (tablesToUpdate.length > 0) {
              const idsToNeutralize = tablesToUpdate.map((t) => t.id!);
              await client.query(
                `UPDATE dining_tables
                 SET label_normalized = '__tmp_' || substr(id::text, 1, 28)
                 WHERE restaurant_id = $1 AND id = ANY($2::uuid[])`,
                [restaurantId, idsToNeutralize],
              );
            }

            // 4. Mise à jour des tables existantes (conservation des UUIDs) et création des nouvelles tables
            const savedTableIds: string[] = [];
            for (const tbl of parsed.data.tables) {
              const labelTrimmed = tbl.label.trim();
              const labelNorm = normalizeEntityName(labelTrimmed);
              const posX = Math.max(0, Math.min(5000, Math.round(tbl.posX * 100) / 100));
              const posY = Math.max(0, Math.min(5000, Math.round(tbl.posY * 100) / 100));
              const width = Math.max(24, Math.min(2000, Math.round(tbl.width * 100) / 100));
              const height = Math.max(24, Math.min(2000, Math.round(tbl.height * 100) / 100));
              const rotation = Math.max(-360, Math.min(360, Math.round(tbl.rotation * 100) / 100));

              if (tbl.id && existingIdsInZone.has(tbl.id)) {
                await client.query(
                  `UPDATE dining_tables
                   SET label = $3,
                       label_normalized = $4,
                       min_capacity = $5,
                       max_capacity = $6,
                       is_active = $7,
                       shape = $8,
                       pos_x = $9,
                       pos_y = $10,
                       width = $11,
                       height = $12,
                       rotation = $13,
                       is_locked = $14,
                       updated_at = now()
                   WHERE id = $1 AND restaurant_id = $2`,
                  [
                    tbl.id,
                    restaurantId,
                    labelTrimmed,
                    labelNorm,
                    tbl.minCapacity,
                    tbl.maxCapacity,
                    tbl.isActive,
                    tbl.shape,
                    posX,
                    posY,
                    width,
                    height,
                    rotation,
                    tbl.isLocked,
                  ],
                );
                savedTableIds.push(tbl.id);
              } else {
                const ins = await client.query<{ id: string }>(
                  `INSERT INTO dining_tables (
                     restaurant_id, zone_id, label, label_normalized,
                     min_capacity, max_capacity, is_active,
                     shape, pos_x, pos_y, width, height, rotation, is_locked
                   )
                   VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14)
                   RETURNING id`,
                  [
                    restaurantId,
                    zoneId,
                    labelTrimmed,
                    labelNorm,
                    tbl.minCapacity,
                    tbl.maxCapacity,
                    tbl.isActive,
                    tbl.shape,
                    posX,
                    posY,
                    width,
                    height,
                    rotation,
                    tbl.isLocked,
                  ],
                );
                savedTableIds.push(ins.rows[0]!.id);
              }
            }

            // 5. Synchronisation atomique des éléments d'architecture et de mobilier/décor de la zone
            await client.query(
              `DELETE FROM zone_floor_elements WHERE restaurant_id = $1 AND zone_id = $2`,
              [restaurantId, zoneId],
            );

            const savedElementIds: string[] = [];
            for (let idx = 0; idx < parsed.data.elements.length; idx++) {
              const el = parsed.data.elements[idx]!;
              const posX = Math.max(0, Math.min(5000, Math.round(el.posX * 100) / 100));
              const posY = Math.max(0, Math.min(5000, Math.round(el.posY * 100) / 100));
              const width = Math.max(8, Math.min(3000, Math.round(el.width * 100) / 100));
              const height = Math.max(8, Math.min(3000, Math.round(el.height * 100) / 100));
              const rotation = Math.max(-360, Math.min(360, Math.round(el.rotation * 100) / 100));
              const insEl = await client.query<{ id: string }>(
                `INSERT INTO zone_floor_elements (
                   restaurant_id, zone_id, kind, label,
                   pos_x, pos_y, width, height, rotation, is_locked, z_index
                 )
                 VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
                 RETURNING id`,
                [
                  restaurantId,
                  zoneId,
                  el.kind,
                  el.label.trim(),
                  posX,
                  posY,
                  width,
                  height,
                  rotation,
                  el.isLocked,
                  el.zIndex ?? idx,
                ],
              );
              savedElementIds.push(insEl.rows[0]!.id);
            }

            // 6. Mise à jour des dimensions du plan et incrément garanti de layout_version (+1 par transaction)
            const nextPlanWidth = parsed.data.planWidth ?? Number(zone.plan_width ?? 1000);
            const nextPlanHeight = parsed.data.planHeight ?? Number(zone.plan_height ?? 620);
            const targetLayoutVersion = currentVersion + 1;

            const updatedZoneRes = await client.query<{
              layout_version: number;
              plan_width: number;
              plan_height: number;
            }>(
              `UPDATE zones
               SET plan_width = $3,
                   plan_height = $4,
                   layout_version = GREATEST(layout_version, $5),
                   updated_at = now()
               WHERE id = $1 AND restaurant_id = $2
               RETURNING layout_version, plan_width, plan_height`,
              [zoneId, restaurantId, nextPlanWidth, nextPlanHeight, targetLayoutVersion],
            );
            const finalZone = updatedZoneRes.rows[0]!;

            // 7. Trace d'audit sécurité & exploitation
            await client.query(
              `INSERT INTO security_events (restaurant_id, user_id, event_type, risk_level, outcome, metadata_redacted)
               VALUES ($1, $2, 'zone_floor_layout_saved', 'low', 'success', $3::jsonb)`,
              [
                restaurantId,
                authCtx.user.id,
                JSON.stringify({
                  requestId,
                  zoneId,
                  zoneName: zone.name,
                  layoutVersion: Number(finalZone.layout_version),
                  planWidth: Number(finalZone.plan_width),
                  planHeight: Number(finalZone.plan_height),
                  tablesCount: savedTableIds.length,
                  elementsCount: savedElementIds.length,
                  deactivatedCount: deactivatedTableIds.length,
                  deletedCount: deletedTableIds.length,
                }),
              ],
            );

            return {
              kind: "ok" as const,
              data: {
                zoneId,
                zoneName: zone.name,
                layoutVersion: Number(finalZone.layout_version),
                planWidth: Number(finalZone.plan_width),
                planHeight: Number(finalZone.plan_height),
                savedTableIds,
                savedElementIds,
                deactivatedTableIds,
                deletedTableIds,
              },
            };
          },
          { userId: authCtx.user.id },
        );

        if (outcome.kind === "not_found") {
          return apiError(
            404,
            "NOT_FOUND",
            "La zone ou l'établissement demandé est introuvable.",
            requestId,
          );
        }
        if (outcome.kind === "forbidden") {
          return apiError(403, "FORBIDDEN", outcome.message, requestId);
        }
        if (outcome.kind === "conflict") {
          return apiError(409, "CONFLICT", outcome.message, requestId);
        }
        return apiSuccess(outcome.data, requestId);
      } catch (err) {
        if ((err as { code?: string })?.code === "23505") {
          return apiError(
            409,
            "CONFLICT",
            "Une table portant ce nom existe déjà dans l'établissement. Choisissez un nom de table distinct.",
            requestId,
          );
        }
        throw err;
      }
    });
  } catch (error) {
    logServerError("PUT /api/v1/restaurants/[id]/zones/[zoneId]/floor-layout failed", requestId, error);
    return apiError(
      500,
      "PROVIDER_UNAVAILABLE",
      "Impossible d'enregistrer la disposition du plan de salle en raison d'une erreur serveur. Veuillez réessayer.",
      requestId,
    );
  }
}
