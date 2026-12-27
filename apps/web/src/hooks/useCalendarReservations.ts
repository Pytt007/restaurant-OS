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
import { addDaysToLocalDate, getWeekStartMonday, utcToLocalDateString } from "@ros/domain";
import { useCallback, useEffect, useState } from "react";

export type CalendarViewMode = "day" | "week";

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

export function useCalendarReservations(restaurantId: string | null, defaultTimeZone = "Africa/Abidjan") {
  const [date, setDate] = useState<string>(() => utcToLocalDateString(new Date(), defaultTimeZone));
  const [viewMode, setViewMode] = useState<CalendarViewMode>("day");
  const [serviceId, setServiceId] = useState<string>("");
  const [zoneId, setZoneId] = useState<string>("");
  const [stateFilter, setStateFilter] = useState<string>("all");

  const [listData, setListData] = useState<ReservationsListPayload | null>(null);
  const [floorData, setFloorData] = useState<FloorPayload | null>(null);
  const [schedulesData, setSchedulesData] = useState<SchedulesSummaryPayload | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [busy, setBusy] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<{ type: "success" | "danger"; message: string } | null>(
    null,
  );

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ReservationDetailPayload | null>(null);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);

  const safeDate = ISO_DATE_RE.test(date) ? date : utcToLocalDateString(new Date(), defaultTimeZone);
  const weekStart = getWeekStartMonday(safeDate);
  const weekEnd = addDaysToLocalDate(weekStart, 6);

  const refresh = useCallback(async () => {
    if (!restaurantId || !ISO_DATE_RE.test(date)) return;
    setLoading(true);
    try {
      const [resPayload, tablesPayload, schedPayload] = await Promise.all([
        fetchReservationsList(restaurantId, {
          ...(viewMode === "day" ? { date } : { dateFrom: weekStart, dateTo: weekEnd }),
          serviceId: serviceId || undefined,
          zoneId: zoneId || undefined,
          state: stateFilter === "all" ? undefined : stateFilter,
          limit: 200,
        }),
        fetchTablesFloor(restaurantId).catch(() => null),
        fetchSchedulesSummary(restaurantId).catch(() => null),
      ]);
      setListData(resPayload);
      if (tablesPayload) setFloorData(tablesPayload);
      if (schedPayload) setSchedulesData(schedPayload);
    } catch (err) {
      setFeedback({
        type: "danger",
        message:
          err instanceof Error
            ? err.message
            : "Impossible de charger le calendrier opérationnel.",
      });
    } finally {
      setLoading(false);
    }
  }, [restaurantId, date, viewMode, weekStart, weekEnd, serviceId, zoneId, stateFilter]);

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
          message: err instanceof Error ? err.message : "Impossible de charger le détail.",
        });
      } finally {
        setDetailLoading(false);
      }
    },
    [restaurantId],
  );

  const closeDetail = useCallback(() => {
    setSelectedId(null);
    setDetail(null);
  }, []);

  const stepDate = useCallback(
    (direction: -1 | 1) => {
      const delta = viewMode === "week" ? direction * 7 : direction;
      setDate((prev) =>
        addDaysToLocalDate(
          ISO_DATE_RE.test(prev) ? prev : utcToLocalDateString(new Date(), defaultTimeZone),
          delta,
        ),
      );
    },
    [viewMode, defaultTimeZone],
  );

  const goToday = useCallback(() => {
    const tz = listData?.restaurant.timezone ?? defaultTimeZone;
    setDate(utcToLocalDateString(new Date(), tz));
  }, [listData?.restaurant.timezone, defaultTimeZone]);

  const runTransition = useCallback(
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
          message:
            err instanceof ApiClientError
              ? err.message
              : "Transition refusée par le serveur.",
        });
        await refresh();
        return false;
      } finally {
        setBusy(false);
      }
    },
    [restaurantId, refresh, selectedId, loadDetail],
  );

  const runReassign = useCallback(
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
          message: `Réservation ${updated.publicReference} réaffectée vers ${updated.tableLabels.join(" + ") || "nouvelle table"}.`,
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
              : "Réaffectation refusée par le serveur.",
        });
        return false;
      } finally {
        setBusy(false);
      }
    },
    [restaurantId, refresh, selectedId, loadDetail],
  );

  const runCreate = useCallback(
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
      try {
        const created = await createStaffReservation(restaurantId, payload);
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

  const runUpdate = useCallback(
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

  const runReschedule = useCallback(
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
        const tz = listData?.restaurant.timezone ?? defaultTimeZone;
        const newLocalDate = utcToLocalDateString(new Date(result.reservation.startsAt), tz);
        if (newLocalDate !== date) {
          setDate(newLocalDate);
        } else {
          await refresh();
        }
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
    [restaurantId, listData?.restaurant.timezone, defaultTimeZone, date, refresh, selectedId, loadDetail],
  );

  return {
    date,
    setDate,
    viewMode,
    setViewMode,
    weekStart,
    weekEnd,
    serviceId,
    setServiceId,
    zoneId,
    setZoneId,
    stateFilter,
    setStateFilter,
    listData,
    floorData,
    schedulesData,
    loading,
    busy,
    feedback,
    setFeedback,
    selectedId,
    detail,
    detailLoading,
    loadDetail,
    closeDetail,
    stepDate,
    goToday,
    refresh,
    runTransition,
    runReassign,
    runCreate,
    runUpdate,
    loadAvailability,
    runReschedule,
  };
}
