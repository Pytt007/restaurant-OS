"use client";

import {
  reservationActionLabel,
  reservationStateLabel,
} from "@/components/l06/reservation-format";
import {
  ApiClientError,
  createStaffReservation,
  fetchReservationDetail,
  fetchReservationsList,
  fetchSchedulesSummary,
  fetchStaffAvailability,
  fetchTablesFloor,
  patchReservation,
  reassignReservation,
  rescheduleReservation,
  transitionReservation,
  type FloorPayload,
  type ReservationDetailPayload,
  type ReservationsListPayload,
  type ReservationTransitionAction,
  type SchedulesSummaryPayload,
  type StaffAvailabilityPayload,
} from "@/lib/api-client";
import type { OperationalReservationItem } from "@ros/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

export function useReservationsManager(
  restaurantId: string | null,
  initialFilters?: {
    state?: string | undefined;
    date?: string | undefined;
    reservationId?: string | undefined;
    search?: string | undefined;
  },
) {
  const [dateFilter, setDateFilter] = useState<string>(initialFilters?.date ?? "");
  const [serviceFilter, setServiceFilter] = useState<string>("");
  const [zoneFilter, setZoneFilter] = useState<string>("");
  const [stateFilter, setStateFilter] = useState<string>(initialFilters?.state ?? "all");
  const [searchQuery, setSearchQuery] = useState<string>(initialFilters?.search ?? "");
  const [debouncedSearch, setDebouncedSearch] = useState<string>(initialFilters?.search ?? "");

  const [data, setData] = useState<ReservationsListPayload | null>(null);
  const [floorData, setFloorData] = useState<FloorPayload | null>(null);
  const [schedulesData, setSchedulesData] = useState<SchedulesSummaryPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<{ type: "success" | "danger"; message: string } | null>(
    null,
  );
  const [lastPrivateLinkNotice, setLastPrivateLinkNotice] = useState<{ ref: string } | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(
    initialFilters?.reservationId ?? null,
  );
  const [detail, setDetail] = useState<ReservationDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);

  const reqSeqRef = useRef(0);
  const staticLoadedForRestaurantRef = useRef<string | null>(null);

  useEffect(() => {
    const timer = setTimeout(() => {
      setDebouncedSearch(searchQuery);
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery]);

  useEffect(() => {
    setData(null);
    setFloorData(null);
    setSchedulesData(null);
    setLoadError(null);
    staticLoadedForRestaurantRef.current = null;
  }, [restaurantId]);

  const refresh = useCallback(async () => {
    if (!restaurantId) return;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setLoadError(null);
    try {
      const resPayload = await fetchReservationsList(restaurantId, {
        date: dateFilter || undefined,
        serviceId: serviceFilter || undefined,
        zoneId: zoneFilter || undefined,
        state: stateFilter === "all" ? undefined : stateFilter,
        search: debouncedSearch.trim() || undefined,
        limit: 100,
      });
      if (seq !== reqSeqRef.current) return;
      setData(resPayload);

      // Ne charge les tables et services qu'une seule fois par restaurant (évite 3 requêtes Worker concurrentes à chaque filtre)
      if (staticLoadedForRestaurantRef.current !== restaurantId) {
        staticLoadedForRestaurantRef.current = restaurantId;
        const [tablesPayload, schedPayload] = await Promise.all([
          fetchTablesFloor(restaurantId).catch(() => null),
          fetchSchedulesSummary(restaurantId).catch(() => null),
        ]);
        if (seq === reqSeqRef.current) {
          if (tablesPayload) setFloorData(tablesPayload);
          if (schedPayload) setSchedulesData(schedPayload);
        }
      }
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      setLoadError(
        err instanceof Error ? err.message : "Accès refusé ou erreur lors du chargement.",
      );
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [restaurantId, dateFilter, serviceFilter, zoneFilter, stateFilter, debouncedSearch]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadDetail = useCallback(
    async (reservationId: string) => {
      if (!restaurantId) return;
      setSelectedId(reservationId);
      setDetailLoading(true);
      try {
        const d = await fetchReservationDetail(restaurantId, reservationId);
        setDetail(d);
      } catch (err) {
        setFeedback({
          type: "danger",
          message:
            err instanceof Error ? err.message : "Impossible de charger le détail de réservation.",
        });
      } finally {
        setDetailLoading(false);
      }
    },
    [restaurantId],
  );

  useEffect(() => {
    if (restaurantId && initialFilters?.reservationId) {
      void loadDetail(initialFilters.reservationId);
    }
  }, [restaurantId, initialFilters?.reservationId, loadDetail]);

  const closeDetail = useCallback(() => {
    setSelectedId(null);
    setDetail(null);
  }, []);

  const handleCreate = useCallback(
    async (payload: {
      name: string;
      phone?: string;
      email?: string;
      notes?: string;
      partySize: number;
      startsAt: string;
      preferredZoneId?: string;
      preferredTableId?: string;
    }) => {
      if (!restaurantId) return null;
      setBusy(true);
      setFeedback(null);
      setLastPrivateLinkNotice(null);
      try {
        const created = await createStaffReservation(restaurantId, payload);
        if (created.privateToken) {
          setLastPrivateLinkNotice({ ref: created.reservation.publicReference });
        }
        setFeedback({
          type: "success",
          message: `Réservation ${created.reservation.publicReference} créée (${reservationStateLabel(created.reservation.state)}, tables : ${created.reservation.tableLabels.join(" + ")}).`,
        });
        await refresh();
        return created.reservation;
      } catch (err) {
        setFeedback({
          type: "danger",
          message: err instanceof ApiClientError ? err.message : "Création refusée.",
        });
        return null;
      } finally {
        setBusy(false);
      }
    },
    [restaurantId, refresh],
  );

  const handleTransition = useCallback(
    async (
      reservation: OperationalReservationItem,
      action: ReservationTransitionAction,
      extra?: { reason?: string | undefined; tableId?: string | undefined },
    ) => {
      if (!restaurantId) return false;
      setBusy(true);
      setFeedback(null);
      try {
        await transitionReservation(restaurantId, reservation.id, action, {
          expectedVersion: reservation.version,
          reason: extra?.reason,
          tableId: extra?.tableId,
        });
        setFeedback({
          type: "success",
          message: `${reservationActionLabel(action)} enregistrée pour ${reservation.publicReference}.`,
        });
        await refresh();
        if (selectedId === reservation.id) {
          await loadDetail(reservation.id);
        }
        return true;
      } catch (err) {
        setFeedback({
          type: "danger",
          message: err instanceof ApiClientError ? err.message : "Transition refusée.",
        });
        await refresh();
        return false;
      } finally {
        setBusy(false);
      }
    },
    [restaurantId, refresh, selectedId, loadDetail],
  );

  const handleReassign = useCallback(
    async (
      reservation: OperationalReservationItem,
      target: { tableId?: string | undefined; destinationZoneId?: string | undefined },
    ) => {
      if (!restaurantId) return false;
      setBusy(true);
      setFeedback(null);
      try {
        const updated = await reassignReservation(restaurantId, reservation.id, {
          expectedVersion: reservation.version,
          tableId: target.tableId,
          destinationZoneId: target.destinationZoneId,
        });
        setFeedback({
          type: "success",
          message: `Réservation ${updated.publicReference} réaffectée vers ${updated.tableLabels.join(" + ") || "nouvelle allocation"}.`,
        });
        await refresh();
        if (selectedId === reservation.id) {
          await loadDetail(reservation.id);
        }
        return true;
      } catch (err) {
        setFeedback({
          type: "danger",
          message: err instanceof ApiClientError ? err.message : "Réaffectation refusée.",
        });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [restaurantId, refresh, selectedId, loadDetail],
  );

  const handleUpdate = useCallback(
    async (
      reservation: OperationalReservationItem,
      patch: { partySize?: number | undefined; notes?: string | null | undefined },
    ) => {
      if (!restaurantId) return false;
      setBusy(true);
      setFeedback(null);
      try {
        const updated = await patchReservation(restaurantId, reservation.id, {
          expectedVersion: reservation.version,
          ...patch,
        });
        setFeedback({
          type: "success",
          message: `Réservation ${updated.publicReference} mise à jour.`,
        });
        await refresh();
        if (selectedId === reservation.id) {
          await loadDetail(reservation.id);
        }
        return true;
      } catch (err) {
        setFeedback({
          type: "danger",
          message: err instanceof ApiClientError ? err.message : "Mise à jour refusée.",
        });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [restaurantId, refresh, selectedId, loadDetail],
  );

  const loadAvailability = useCallback(
    async (params: {
      date: string;
      partySize: number;
      zoneId?: string | undefined;
      excludeReservationId?: string | undefined;
    }): Promise<StaffAvailabilityPayload | null> => {
      if (!restaurantId) return null;
      return fetchStaffAvailability(restaurantId, params);
    },
    [restaurantId],
  );

  const handleReschedule = useCallback(
    async (
      reservation: OperationalReservationItem,
      payload: {
        startsAt: string;
        partySize?: number | undefined;
        preferredZoneId?: string | undefined;
        preferredTableId?: string | undefined;
        reason?: string | undefined;
      },
    ) => {
      if (!restaurantId) return false;
      setBusy(true);
      setFeedback(null);
      try {
        const result = await rescheduleReservation(restaurantId, reservation.id, {
          expectedVersion: reservation.version,
          ...payload,
        });
        const tablesLabel = result.reservation.tableLabels.join(" + ") || "table attribuée";
        setFeedback({
          type: "success",
          message: `Réservation ${result.reservation.publicReference} replanifiée (${result.reservation.serviceName}, ${tablesLabel}).`,
        });
        await refresh();
        if (selectedId === reservation.id) {
          await loadDetail(reservation.id);
        }
        return true;
      } catch (err) {
        setFeedback({
          type: "danger",
          message:
            err instanceof ApiClientError
              ? err.message
              : "Replanification refusée : la réservation initiale a été conservée.",
        });
        await refresh();
        return false;
      } finally {
        setBusy(false);
      }
    },
    [restaurantId, refresh, selectedId, loadDetail],
  );

  return {
    data,
    floorData,
    schedulesData,
    loading,
    busy,
    loadError,
    feedback,
    setFeedback,
    lastPrivateLinkNotice,
    dateFilter,
    setDateFilter,
    serviceFilter,
    setServiceFilter,
    zoneFilter,
    setZoneFilter,
    stateFilter,
    setStateFilter,
    searchQuery,
    setSearchQuery,
    selectedId,
    detail,
    detailLoading,
    loadDetail,
    closeDetail,
    refresh,
    handleCreate,
    handleTransition,
    handleReassign,
    handleUpdate,
    loadAvailability,
    handleReschedule,
  };
}
