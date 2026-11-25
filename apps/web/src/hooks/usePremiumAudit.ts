"use client";

import {
  ApiClientError,
  fetchAdminIncidents,
  fetchAdminOrganizations,
  fetchAdminRestaurants,
  fetchPremiumAudit,
} from "@/lib/api-client-l12";
import type {
  AdminIncidentsListData,
  AdminOrganizationsListData,
  AdminRestaurantsListData,
  AuditEventFamilyDto,
  PremiumAuditListData,
} from "@ros/contracts";
import { useCallback, useEffect, useState } from "react";

export function usePremiumAudit(restaurantId: string | null, isSaasAdmin: boolean) {
  const [data, setData] = useState<PremiumAuditListData | null>(null);
  const [family, setFamily] = useState<"all" | AuditEventFamilyDto>("all");
  const [actorUserId, setActorUserId] = useState<string>("");
  const [dateFrom, setDateFrom] = useState<string>("");
  const [dateTo, setDateTo] = useState<string>("");
  const [loading, setLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [forbidden, setForbidden] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [adminOrgs, setAdminOrgs] = useState<AdminOrganizationsListData | null>(null);
  const [adminRestaurants, setAdminRestaurants] = useState<AdminRestaurantsListData | null>(null);
  const [adminIncidents, setAdminIncidents] = useState<AdminIncidentsListData | null>(null);
  const [adminLoading, setAdminLoading] = useState(false);
  const [adminError, setAdminError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    if (!restaurantId) return;
    setLoading(true);
    setError(null);
    setForbidden(false);
    try {
      const res = await fetchPremiumAudit(restaurantId, {
        family,
        actorUserId: actorUserId || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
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
            : "Impossible de charger le journal d'audit Premium.",
        );
      }
    } finally {
      setLoading(false);
    }
  }, [restaurantId, family, actorUserId, dateFrom, dateTo]);

  useEffect(() => {
    void refresh();
  }, [refresh]);

  const loadMore = useCallback(async () => {
    if (!restaurantId || !data?.pagination.nextCursor) return;
    setLoadingMore(true);
    try {
      const res = await fetchPremiumAudit(restaurantId, {
        family,
        actorUserId: actorUserId || undefined,
        dateFrom: dateFrom || undefined,
        dateTo: dateTo || undefined,
        cursor: data.pagination.nextCursor,
      });
      setData((prev) =>
        prev
          ? {
              ...res,
              events: [...prev.events, ...res.events],
            }
          : res,
      );
    } catch (err) {
      setError(
        err instanceof ApiClientError ? err.message : "Impossible de charger la page suivante.",
      );
    } finally {
      setLoadingMore(false);
    }
  }, [restaurantId, data?.pagination.nextCursor, family, actorUserId, dateFrom, dateTo]);

  const refreshAdminSupervision = useCallback(async () => {
    if (!isSaasAdmin) return;
    setAdminLoading(true);
    setAdminError(null);
    try {
      const [orgs, restos, incidents] = await Promise.all([
        fetchAdminOrganizations(),
        fetchAdminRestaurants(),
        fetchAdminIncidents(),
      ]);
      setAdminOrgs(orgs);
      setAdminRestaurants(restos);
      setAdminIncidents(incidents);
    } catch (err) {
      setAdminError(
        err instanceof ApiClientError
          ? err.message
          : "Impossible de charger la supervision Super Admin SaaS.",
      );
    } finally {
      setAdminLoading(false);
    }
  }, [isSaasAdmin]);

  useEffect(() => {
    if (isSaasAdmin) {
      void refreshAdminSupervision();
    }
  }, [isSaasAdmin, refreshAdminSupervision]);

  return {
    data,
    family,
    setFamily,
    actorUserId,
    setActorUserId,
    dateFrom,
    setDateFrom,
    dateTo,
    setDateTo,
    loading,
    loadingMore,
    forbidden,
    error,
    refresh,
    loadMore,
    adminOrgs,
    adminRestaurants,
    adminIncidents,
    adminLoading,
    adminError,
    refreshAdminSupervision,
  };
}
