"use client";

import { ApiClientError, fetchDashboard } from "@/lib/api-client";
import type { DashboardResponseData } from "@ros/contracts";
import { useCallback, useEffect, useRef, useState } from "react";

export function useDashboard(restaurantId: string | null) {
  const [date, setDate] = useState<string>("");
  const [serviceId, setServiceId] = useState<string>("");
  const [range, setRange] = useState<"day" | "week">("day");
  const [data, setData] = useState<DashboardResponseData | null>(null);
  const [loading, setLoading] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [forbidden, setForbidden] = useState<boolean>(false);
  const reqSeqRef = useRef(0);

  useEffect(() => {
    setData(null);
    setError(null);
    setForbidden(false);
  }, [restaurantId]);

  const refresh = useCallback(async () => {
    if (!restaurantId) return;
    const seq = ++reqSeqRef.current;
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const payload = await fetchDashboard(restaurantId, {
        date: date || undefined,
        serviceId: serviceId || undefined,
        range,
      });
      if (seq !== reqSeqRef.current) return;
      // N'appelle pas `setDate(payload.period.date)` ici : évite le double appel `/dashboard` au chargement initial
      setData(payload);
    } catch (err) {
      if (seq !== reqSeqRef.current) return;
      if (err instanceof ApiClientError && err.status === 403) {
        setForbidden(true);
        setError(err.message);
      } else {
        setError(
          err instanceof Error ? err.message : "Impossible de charger le tableau de bord.",
        );
      }
    } finally {
      if (seq === reqSeqRef.current) {
        setLoading(false);
      }
    }
  }, [restaurantId, date, serviceId, range]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const effectiveDate = date || data?.period.date || "";

  return {
    data,
    loading,
    error,
    forbidden,
    date: effectiveDate,
    setDate,
    serviceId,
    setServiceId,
    range,
    setRange,
    refresh,
  };
}
