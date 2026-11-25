"use client";

import { ApiClientError, fetchDashboard } from "@/lib/api-client";
import type { DashboardResponseData } from "@ros/contracts";
import { useCallback, useEffect, useState } from "react";

export function useDashboard(restaurantId: string | null) {
  const [date, setDate] = useState<string>("");
  const [serviceId, setServiceId] = useState<string>("");
  const [range, setRange] = useState<"day" | "week">("day");
  const [data, setData] = useState<DashboardResponseData | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState<boolean>(false);

  const refresh = useCallback(async () => {
    if (!restaurantId) return;
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const payload = await fetchDashboard(restaurantId, {
        date: date || undefined,
        serviceId: serviceId || undefined,
        range,
      });
      setData(payload);
      if (!date) {
        setDate(payload.period.date);
      }
    } catch (err) {
      if (err instanceof ApiClientError && err.status === 403) {
        setForbidden(true);
        setError(err.message);
      } else {
        setError(
          err instanceof Error ? err.message : "Impossible de charger le tableau de bord.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, [restaurantId, date, serviceId, range]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  return {
    data,
    loading,
    error,
    forbidden,
    date,
    setDate,
    serviceId,
    setServiceId,
    range,
    setRange,
    refresh,
  };
}
