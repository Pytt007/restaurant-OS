"use client";

import { ApiClientError } from "@/lib/api-client";
import {
  fetchNotificationsOverview,
  processNotificationsOutbox,
  scheduleReservationReminder,
} from "@/lib/api-client-l10";
import type {
  NotificationOutboxStateDto,
  NotificationsOverviewData,
  ProcessNotificationsBody,
  ScheduleReminderBody,
} from "@ros/contracts";
import { useCallback, useEffect, useState } from "react";

export function useNotifications(restaurantId: string | null) {
  const [data, setData] = useState<NotificationsOverviewData | null>(null);
  const [stateFilter, setStateFilter] = useState<"all" | NotificationOutboxStateDto>("all");
  const [loading, setLoading] = useState(false);
  const [processing, setProcessing] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!restaurantId) {
      setData(null);
      return;
    }
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const res = await fetchNotificationsOverview(restaurantId, {
        state: stateFilter,
        limit: 50,
      });
      setData(res);
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setForbidden(true);
        setError(err.message);
      } else {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Impossible de charger les notifications et rappels.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, [restaurantId, stateFilter]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const handleProcessOutbox = useCallback(
    async (options: Partial<ProcessNotificationsBody> = {}) => {
      if (!restaurantId) return;
      setProcessing(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await processNotificationsOutbox(restaurantId, options);
        setFeedback(
          `Lot local traité (${res.processedCount} tâche(s) : ${res.deliveredCount} acceptée(s), ${res.reconciledCount} rapprochée(s), ${res.uncertainCount} incertaine(s), ${res.retryScheduledCount} retry planifié(s)).`,
        );
        await refresh();
      } catch (err) {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Impossible d'exécuter le traitement de l'outbox locale.",
        );
      } finally {
        setProcessing(false);
      }
    },
    [restaurantId, refresh],
  );

  const handleScheduleReminder = useCallback(
    async (reservationId: string, options: Partial<ScheduleReminderBody> = {}) => {
      if (!restaurantId) return;
      setProcessing(true);
      setError(null);
      setFeedback(null);
      try {
        const res = await scheduleReservationReminder(restaurantId, reservationId, options);
        setFeedback(
          res.scheduled
            ? res.idempotentReplay
              ? "Un rappel logique unique est déjà planifié pour cette réservation."
              : `Rappel unique programmé (${res.reason}).`
            : `Aucun rappel programmé (${res.reason}).`,
        );
        await refresh();
      } catch (err) {
        setError(
          err instanceof ApiClientError
            ? err.message
            : "Impossible de planifier le rappel de réservation.",
        );
      } finally {
        setProcessing(false);
      }
    },
    [restaurantId, refresh],
  );

  return {
    data,
    stateFilter,
    setStateFilter,
    loading,
    processing,
    forbidden,
    error,
    feedback,
    refresh,
    handleProcessOutbox,
    handleScheduleReminder,
  };
}
