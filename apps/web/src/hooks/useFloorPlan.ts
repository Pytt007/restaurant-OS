"use client";

import { reservationActionLabel } from "@/components/l06/reservation-format";
import {
  ApiClientError,
  createDiningTable,
  createOccupancyBlock,
  createTableCombination,
  createZone,
  deleteDiningTable,
  fetchTablesFloor,
  reassignReservation,
  releaseOccupancyBlock,
  saveZoneFloorLayout,
  toggleZoneActive,
  transitionReservation,
  updateDiningTable,
  type FloorOccupancyReservationSummary,
  type FloorPayload,
  type ReservationTransitionAction,
  type SaveZoneFloorLayoutPayload,
} from "@/lib/api-client";
import { utcToLocalDateString } from "@ros/domain";
import { useCallback, useEffect, useState } from "react";

function resolveExplicitMutationErrorMessage(err: unknown): string {
  if (err instanceof ApiClientError && err.message.trim().length > 0) {
    return err.message.trim();
  }
  if (err instanceof Error && err.message.trim().length > 0) {
    const msg = err.message.trim();
    if (msg === "Failed to fetch" || msg.includes("NetworkError")) {
      return "Impossible de contacter le serveur lors de l'enregistrement. Vérifiez que le serveur est actif et réessayez.";
    }
    return msg;
  }
  if (
    typeof err === "object" &&
    err !== null &&
    "message" in err &&
    typeof (err as { message?: unknown }).message === "string" &&
    (err as { message: string }).message.trim().length > 0
  ) {
    return (err as { message: string }).message.trim();
  }
  return "L'enregistrement de la disposition n'a pas pu aboutir. Vérifiez les propriétés des tables de la zone et réessayez.";
}

export function useFloorPlan(restaurantId: string | null, defaultTimeZone = "Africa/Abidjan") {
  const [date, setDate] = useState<string>(() => utcToLocalDateString(new Date(), defaultTimeZone));
  const [serviceId, setServiceId] = useState<string>("");
  const [timeSlot, setTimeSlot] = useState<string>("");
  const [data, setData] = useState<FloorPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "danger"; message: string } | null>(
    null,
  );

  const refresh = useCallback(async () => {
    if (!restaurantId) return;
    setLoading(true);
    try {
      const payload = await fetchTablesFloor(restaurantId, {
        includeOccupancy: true,
        date: date || undefined,
        serviceId: serviceId || undefined,
        time: timeSlot || undefined,
      });
      setData(payload);
    } catch (err) {
      setFeedback({
        type: "danger",
        message:
          err instanceof Error
            ? err.message
            : "Impossible de charger la configuration et l'état de la salle.",
      });
    } finally {
      setLoading(false);
    }
  }, [restaurantId, date, serviceId, timeSlot]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const runMutation = useCallback(
    async (action: () => Promise<unknown>, successMessage: string) => {
      setBusy(true);
      setFeedback(null);
      try {
        await action();
        setFeedback({ type: "success", message: successMessage });
        await refresh();
        return true;
      } catch (err) {
        setFeedback({
          type: "danger",
          message: resolveExplicitMutationErrorMessage(err),
        });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [refresh],
  );

  const addZone = useCallback(
    (name: string) =>
      restaurantId
        ? runMutation(() => createZone(restaurantId, name), "Zone ajoutée avec succès.")
        : Promise.resolve(false),
    [restaurantId, runMutation],
  );

  const toggleZone = useCallback(
    (zoneId: string, nextActive: boolean) =>
      restaurantId
        ? runMutation(
            () => toggleZoneActive(restaurantId, zoneId, nextActive),
            "Statut de la zone mis à jour.",
          )
        : Promise.resolve(false),
    [restaurantId, runMutation],
  );

  const addTable = useCallback(
    (body: Record<string, unknown>) =>
      restaurantId
        ? runMutation(() => createDiningTable(restaurantId, body), "Table enregistrée.")
        : Promise.resolve(false),
    [restaurantId, runMutation],
  );

  const toggleTable = useCallback(
    (tableId: string, nextActive: boolean) =>
      restaurantId
        ? runMutation(
            () => updateDiningTable(restaurantId, tableId, { isActive: nextActive }),
            "Statut de la table mis à jour.",
          )
        : Promise.resolve(false),
    [restaurantId, runMutation],
  );

  const editTable = useCallback(
    (tableId: string, body: Record<string, unknown>) =>
      restaurantId
        ? runMutation(
            () => updateDiningTable(restaurantId, tableId, body),
            "Table mise à jour avec succès.",
          )
        : Promise.resolve(false),
    [restaurantId, runMutation],
  );

  const updateTablePosition = useCallback(
    (tableId: string, posX: number, posY: number) =>
      restaurantId
        ? runMutation(
            () => updateDiningTable(restaurantId, tableId, { posX, posY }),
            "Coordonnées 2D de la table enregistrées côté serveur.",
          )
        : Promise.resolve(false),
    [restaurantId, runMutation],
  );

  const removeTable = useCallback(
    (tableId: string) =>
      restaurantId
        ? runMutation(
            () => deleteDiningTable(restaurantId, tableId),
            "Table retirée ou désactivée (historique préservé).",
          )
        : Promise.resolve(false),
    [restaurantId, runMutation],
  );

  const saveZoneLayout = useCallback(
    (zoneId: string, payload: SaveZoneFloorLayoutPayload) =>
      restaurantId
        ? runMutation(
            () => saveZoneFloorLayout(restaurantId, zoneId, payload),
            "Disposition du plan de salle enregistrée avec succès.",
          )
        : Promise.resolve(false),
    [restaurantId, runMutation],
  );

  const addCombination = useCallback(
    (body: {
      name: string;
      tableIds: string[];
      minCapacity: number;
      totalCapacity: number;
      isActive: boolean;
    }) =>
      restaurantId
        ? runMutation(
            () => createTableCombination(restaurantId, body),
            "Combinaison explicite créée.",
          )
        : Promise.resolve(false),
    [restaurantId, runMutation],
  );

  const addBlock = useCallback(
    (body: { tableId: string; startsAt: string; endsAt: string; reason: string }) =>
      restaurantId
        ? runMutation(
            () => createOccupancyBlock(restaurantId, body),
            "Bloc d'occupation posé sur l'intervalle [début, fin).",
          )
        : Promise.resolve(false),
    [restaurantId, runMutation],
  );

  const removeBlock = useCallback(
    (blockId: string) =>
      restaurantId
        ? runMutation(() => releaseOccupancyBlock(restaurantId, blockId), "Bloc d'occupation levé.")
        : Promise.resolve(false),
    [restaurantId, runMutation],
  );

  const runReservationTransition = useCallback(
    (
      reservation: FloorOccupancyReservationSummary,
      action: ReservationTransitionAction,
      extra?: { reason?: string | undefined; tableId?: string | undefined },
    ) =>
      restaurantId
        ? runMutation(
            () =>
              transitionReservation(restaurantId, reservation.id, action, {
                expectedVersion: reservation.version,
                reason: extra?.reason,
                tableId: extra?.tableId,
              }),
            `${reservationActionLabel(action)} enregistrée pour ${reservation.publicReference}.`,
          )
        : Promise.resolve(false),
    [restaurantId, runMutation],
  );

  const assignReservationToTable = useCallback(
    (reservation: FloorOccupancyReservationSummary, targetTableId: string, targetTableLabel: string) => {
      if (!restaurantId) return Promise.resolve(false);
      // Si la réservation est en `checked_in`, le placement via `/seat` avec `tableId` valide table + passage à `seated` atomiquement.
      if (reservation.state === "checked_in") {
        return runMutation(
          () =>
            transitionReservation(restaurantId, reservation.id, "seat", {
              expectedVersion: reservation.version,
              tableId: targetTableId,
            }),
          `Réservation ${reservation.publicReference} placée sur ${targetTableLabel} (validation serveur).`,
        );
      }
      return runMutation(
        () =>
          reassignReservation(restaurantId, reservation.id, {
            expectedVersion: reservation.version,
            tableId: targetTableId,
          }),
        `Réservation ${reservation.publicReference} réaffectée vers ${targetTableLabel} (validation serveur).`,
      );
    },
    [restaurantId, runMutation],
  );

  return {
    date,
    setDate,
    serviceId,
    setServiceId,
    timeSlot,
    setTimeSlot,
    data,
    loading,
    busy,
    feedback,
    setFeedback,
    refresh,
    addZone,
    toggleZone,
    addTable,
    toggleTable,
    editTable,
    updateTablePosition,
    removeTable,
    saveZoneLayout,
    addCombination,
    addBlock,
    removeBlock,
    runReservationTransition,
    assignReservationToTable,
  };
}
